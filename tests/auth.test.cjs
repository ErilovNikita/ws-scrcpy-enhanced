// Run: node tests/auth.test.cjs
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const os = require('os');
const path = require('path');
const ts = require('typescript');
const { EventEmitter } = require('events');
const context = { exports: {}, Buffer, URL, URLSearchParams, setInterval, Date, require: (id) => {
    if (id === 'express') return { json: () => (_req, _res, next) => next() };
    if (id === '../Config') return { Config: {} };
    return require(id);
} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/server/auth/Auth.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017, esModuleInterop: true },
}).outputText, context);
const { Auth } = context.exports;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrcpy-auth-'));
const config = { enabled: true, issuer: 'https://sso.example/realms/test', clientId: 'scrcpy', clientSecret: 'secret', publicUrl: 'https://devices.example', permissionsFile: path.join(dir, 'permissions.json') };
const req = { headers: { cookie: 'scrcpy_session=session', origin: config.publicUrl } };
function socket() { const ws = new EventEmitter(); ws.close = (code) => { ws.closed = code; }; return ws; }
(async () => {
    const off = new Auth({});
    assert(off.canUse({}, 'anything'));
    assert(off.allowRequest({}, new URL('https://test/?action=proxy-ws')));
    assert.throws(() => new Auth({ enabled: true }), /required/);
    assert.throws(() => new Auth({ ...config, publicUrl: 'http://devices.example' }), /HTTPS/);
    const auth = new Auth(config);
    assert(!auth.canUse({}, 'phone'));
    const session = { sub: 'user-id', name: 'User', admin: false, expires: Date.now() + 60000, sockets: new Set() };
    auth.sessions.set('session', session);
    const ws = socket();
    assert(!auth.attach(socket(), { headers: {} }));
    assert(!auth.attach(socket(), { headers: { ...req.headers, origin: 'https://evil.example' } }));
    assert(auth.attach(ws, req));
    assert(!auth.canUse(ws, 'phone'));
    assert.strictEqual(auth.getRequestUser(req).sub, 'user-id');
    assert.strictEqual(auth.canRequestUse(req, 'phone'), false);
    auth.grants['user-id'] = ['phone'];
    assert(auth.canUse(ws, 'phone'));
    assert.strictEqual(auth.canRequestUse(req, 'phone'), true);
    auth.users['user-id'] = 'Мария';
    auth.profiles['admin-id'] = {name:'Александр',admin:true,picture:'https://example.test/avatar.png'};
    assert.deepStrictEqual(JSON.parse(JSON.stringify(auth.getDeviceUsers(ws, 'phone'))).map(user => user.sub).sort(), ['admin-id','user-id']);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(auth.getDeviceUsers(ws, 'other'))), []);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(auth.getDeviceUsers({}, 'phone'))), []);

    assert(!auth.canUse(ws, 'other'));
    assert(!auth.isAdmin(ws));
    assert(auth.allowRequest(ws, new URL('https://test/?action=proxy-adb&udid=phone')));
    assert(!auth.allowRequest(ws, new URL('https://test/?action=proxy-adb&udid=other')));
    assert(!auth.allowRequest(ws, new URL('https://test/?action=proxy-ws&udid=phone&ws=ws://private')));
    assert(auth.allowRequest(ws, new URL('https://test/proxy-adb/phone/tcp:8886/')));
    assert(!auth.allowRequest(ws, new URL('https://test/proxy-adb/other/tcp:8886/')));
    const channel = socket(); auth.inherit(ws, channel);
    const encoded = Buffer.alloc(9); encoded.writeInt32LE(5); encoded.write('phone', 4);
    const data = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
    assert(auth.allowChannel(channel, 'FSLS', data));
    assert(!auth.allowChannel(channel, 'FSLS', new ArrayBuffer(2)));
    assert(!auth.allowChannel(channel, 'XXXX', data));
    assert(!auth.allowChannel(channel, 'WDAP', new ArrayBuffer(4)));
    session.expires = Date.now() - 1;
    assert(!auth.canUse(channel, 'phone'));
    session.expires = Date.now() + 60000;
    session.admin = true;
    assert(auth.canUse(ws, 'other'));
    auth.removeSession('session'); assert.strictEqual(ws.closed, 1008);
    // Validate grants strictly, including prototype-like user IDs.
    for (const invalid of [null, [], { user: '*' }, { user: [42] }, { user: [''] }]) assert.throws(() => auth.validateGrants(invalid));
    auth.validateGrants({ 'user-id': ['phone'] });
    // Admin API enforces roles, persists grants and closes existing user sockets.
    const routes = {};
    const middleware = [];
    auth.install({ get: (url, ...handlers) => routes['GET '+url] = handlers.at(-1), put: (url, ...handlers) => routes['PUT '+url] = handlers.at(-1), post: () => {}, use: (...args) => { if (typeof args[0] === 'function') middleware.push(args[0]); } });
    const reply = () => ({ statusCode: 200, status(n) { this.statusCode=n; return this; }, sendStatus(n) { this.statusCode=n; }, json(body) { this.body=body; }, setHeader() {} });
    auth.sessions.set('session', session);
    session.admin = false;
    let result = reply(); routes['GET /auth/permissions'](req, result); assert.strictEqual(result.statusCode, 403);
    result = reply(); middleware[0]({ ...req, method: 'PUT', headers: { ...req.headers, origin: 'https://evil.example' } }, result, () => assert.fail('CSRF bypass')); assert.strictEqual(result.statusCode, 403);
    result = reply(); routes['GET /auth/devices'](req, result); assert.strictEqual(result.statusCode, 403);
    session.admin = true;
    auth.registerDeviceProvider('android', () => [{udid:'phone',name:'Google Pixel',state:'device'}]);
    result = reply(); routes['GET /auth/devices'](req, result);
    assert.strictEqual(result.statusCode, 200);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(result.body.devices)), [{udid:'phone',name:'Google Pixel',state:'device',type:'android'}]);
    const userSocket = socket();
    auth.sessions.set('ordinary', { sub:'ordinary', admin:false, expires: Date.now()+60000, sockets:new Set([userSocket]) });
    result = reply(); routes['PUT /auth/permissions']({ ...req, body: { grants: { 'user-id': ['phone'] } } }, result);
    assert.strictEqual(result.statusCode, 200); assert.strictEqual(userSocket.closed, 1008);
    const restored = new Auth(config);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(restored.grants)), { 'user-id': ['phone'] });
    result = reply(); routes['PUT /auth/permissions']({ ...req, body: { grants: { 'user-id': '*' } } }, result); assert.strictEqual(result.statusCode, 400);
    // Login accepts only an active token issued for this confidential client with a client role.
    let calls = 0;
    auth.post = async () => ++calls === 1 ? { access_token: 'opaque' } : ({ active: true, sub: 'new-user', iss: config.issuer, client_id: config.clientId, exp: Math.floor(Date.now()/1000)+60, resource_access: { scrcpy: { roles: ['user'] } } });
    const cookies = [];
    const res = { cookie: (...args) => cookies.push(args), redirect: (url) => { res.location = url; } };
    await auth.login('code', 'verifier', { headers: {} }, res);
    assert.strictEqual(res.location, '/'); assert(cookies.some(([name]) => name === 'scrcpy_session'));
    assert.strictEqual(auth.getKnownProfiles()['new-user'].admin, false);
    assert.strictEqual(new Auth(config).getKnownProfiles()['new-user'].admin, false);
    assert.strictEqual(JSON.parse(fs.readFileSync(config.permissionsFile)).profiles['new-user'].admin, false);
    const validClaims = { active: true, sub: 'new-user', iss: config.issuer, client_id: config.clientId, exp: Math.floor(Date.now()/1000)+60 };
    for (const [claims, reason] of [
        [validClaims, /required client role missing/],
        [{ ...validClaims, iss: 'https://other.example/realms/test' }, /issuer mismatch/],
        [{ ...validClaims, client_id: 'other-client' }, /client ID mismatch/],
        [{ ...validClaims, exp: 0 }, /expired/],
    ]) {
        let request = 0;
        auth.post = async () => ++request === 1 ? {access_token: 'opaque'} : claims;
        await assert.rejects(auth.login('code', 'verifier', {headers: {}}, res), reason);
    }
    auth.post = async () => ({ active: false });
    await assert.rejects(auth.login('code', 'verifier', { headers: {} }, res), /Invalid token/);
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('Authentication and device authorization tests passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
