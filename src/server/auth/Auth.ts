import { randomBytes, createHash } from 'crypto';
import * as http from 'http';
import * as https from 'https';
import * as fs from 'fs';
import * as path from 'path';
import express, { Express, Request, Response } from 'express';
import { Config } from '../Config';
import { KeycloakConfiguration } from '../../types/Configuration';

type Identity = { sub: string; name: string; admin: boolean; expires: number };
type Session = Identity & { sockets: Set<{ close(code?: number, reason?: string): void }> };
const random = () => randomBytes(32).toString('hex');

export class Auth {
    private static instance: Auth;
    public static getInstance(): Auth {
        if (!this.instance) this.instance = new Auth(Config.getInstance().auth);
        return this.instance;
    }
    private deviceProviders = new Map<string, () => { udid: string; name: string; state: string }[]>();
    public registerDeviceProvider(type: string, provider: () => { udid: string; name: string; state: string }[]): void {
        this.deviceProviders.set(type, provider);
    }
    private sessions = new Map<string, Session>();
    private pending = new Map<string, { verifier: string; expires: number }>();
    private contexts = new WeakMap<object, Session>();
    private grants: Record<string, string[]> = Object.create(null);
    private users: Record<string, string> = Object.create(null);
    public readonly enabled: boolean;
    constructor(private config: KeycloakConfiguration) {
        this.enabled = config.enabled === true;
        if (!this.enabled) return;
        for (const key of ['issuer', 'clientId', 'clientSecret', 'publicUrl', 'permissionsFile'] as const) {
            if (!config[key]) throw Error(`auth.${key} is required`);
        }
        for (const value of [config.issuer, config.publicUrl]) {
            const url = new URL(value!);
            if (
                url.protocol !== 'https:' &&
                !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
            ) {
                throw Error('Keycloak authentication requires HTTPS (HTTP allowed on localhost)');
            }
        }
        if (fs.existsSync(config.permissionsFile!)) {
            const saved = JSON.parse(fs.readFileSync(config.permissionsFile!, 'utf8'));
            this.validateGrants(saved.grants);
            this.grants = saved.grants;
            this.users = saved.users || Object.create(null);
        }
        const timer = setInterval(() => {
            for (const [id, session] of this.sessions) if (session.expires <= Date.now()) this.removeSession(id);
            for (const [id, state] of this.pending) if (state.expires <= Date.now()) this.pending.delete(id);
        }, 1000);
        timer.unref();
    }
    private endpoint(name: string): string {
        return `${this.config.issuer!.replace(/\/$/, '')}/protocol/openid-connect/${name}`;
    }
    private callback(): string {
        return `${this.config.publicUrl!.replace(/\/$/, '')}/auth/callback`;
    }
    private cookie(req: http.IncomingMessage, name: string): string {
        return (
            (req.headers.cookie || '')
                .split(';')
                .map((v) => v.trim())
                .find((v) => v.startsWith(`${name}=`))
                ?.slice(name.length + 1) || ''
        );
    }
    private setCookie(res: Response, name: string, value: string, maxAge: number): void {
        res.cookie(name, value, {
            httpOnly: true,
            sameSite: 'lax',
            secure: this.config.publicUrl!.startsWith('https:'),
            path: '/',
            maxAge,
        });
    }
    private session(req: http.IncomingMessage): Session | undefined {
        const session = this.sessions.get(this.cookie(req, 'scrcpy_session'));
        return session && session.expires > Date.now() ? session : undefined;
    }
    private removeSession(id: string): void {
        const session = this.sessions.get(id);
        this.sessions.delete(id);
        session?.sockets.forEach((ws) => ws.close(1008, 'Session ended'));
    }
    private async post(endpoint: string, values: Record<string, string>): Promise<any> {
        const body = new URLSearchParams({
            ...values,
            client_id: this.config.clientId!,
            client_secret: this.config.clientSecret!,
        }).toString();
        return new Promise((resolve, reject) => {
            const url = new URL(this.endpoint(endpoint));
            const request = (url.protocol === 'https:' ? https : http).request(
                url,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                        'Content-Length': Buffer.byteLength(body),
                    },
                },
                (response) => {
                    let data = '';
                    response.on('data', (chunk) => {
                        data += chunk;
                        if (data.length > 1024 * 1024) request.destroy(Error('Response too large'));
                    });
                    response.on('end', () => {
                        try {
                            if (response.statusCode !== 200) {
                                throw Error(`Keycloak ${endpoint}: HTTP ${response.statusCode}`);
                            }
                            let parsed: unknown;
                            try {
                                parsed = JSON.parse(data);
                            } catch {
                                throw Error(`Keycloak ${endpoint}: invalid JSON response`);
                            }
                            resolve(parsed);
                        } catch (error) {
                            reject(error);
                        }
                    });
                    response.on('error', reject);
                },
            );
            request.setTimeout(10000, () => request.destroy(Error('Keycloak timeout')));
            request.on('error', reject);
            request.end(body);
        });
    }
    public install(app: Express): void {
        app.get('/auth/me', (req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            const session = this.session(req);
            res.json({
                enabled: this.enabled,
                user: session ? { sub: session.sub, name: session.name, admin: session.admin } : null,
            });
        });
        if (!this.enabled) return;
        app.use('/auth', (_req, res, next) => {
            res.setHeader('Cache-Control', 'no-store');
            next();
        });
        app.get('/auth/login', (_req, res) => {
            const state = random();
            const verifier = random();
            this.pending.set(state, { verifier, expires: Date.now() + 300000 });
            this.setCookie(res, 'scrcpy_state', state, 300000);
            const url = new URL(this.endpoint('auth'));
            url.search = new URLSearchParams({
                client_id: this.config.clientId!,
                redirect_uri: this.callback(),
                response_type: 'code',
                scope: 'openid profile',
                state,
                code_challenge: createHash('sha256')
                    .update(verifier)
                    .digest('base64')
                    .replace(/=/g, '')
                    .replace(/\+/g, '-')
                    .replace(/\//g, '_'),
                code_challenge_method: 'S256',
            }).toString();
            res.redirect(url.toString());
        });
        app.get('/auth/callback', (req, res) => {
            const state = typeof req.query.state === 'string' ? req.query.state : '';
            const pending = this.pending.get(state);
            this.pending.delete(state);
            if (
                !pending ||
                pending.expires <= Date.now() ||
                state !== this.cookie(req, 'scrcpy_state') ||
                typeof req.query.code !== 'string'
            ) {
                res.status(400).send('Invalid login state');
                return;
            }
            this.setCookie(res, 'scrcpy_state', '', 0);
            this.login(req.query.code, pending.verifier, req, res).catch((error: Error & { code?: string }) => {
                // Never log authorization codes, tokens, client secrets or raw Keycloak responses.
                console.error('[Auth] Login failed:', error.code || error.message);
                res.status(403).send('Login failed or required role missing');
            });
        });
        app.use((req, res, next) => {
            const session = this.session(req);
            if (!session) {
                if (req.method === 'GET' && req.accepts('html')) res.redirect('/auth/login');
                else res.status(401).json({ error: 'Authentication required' });
                return;
            }
            if (req.method !== 'GET' && req.headers.origin !== new URL(this.config.publicUrl!).origin) {
                res.status(403).json({ error: 'Invalid origin' });
                return;
            }
            next();
        });
        app.post('/auth/logout', (_req, res) => {
            this.removeSession(this.cookie(_req, 'scrcpy_session'));
            this.setCookie(res, 'scrcpy_session', '', 0);
            res.json({ success: true });
        });
        app.get('/auth/admin', (req, res) => {
            if (!this.session(req)?.admin) {
                res.sendStatus(403);
                return;
            }
            res.type('html').send(ADMIN_PAGE);
        });
        app.get('/auth/devices', (req, res) => {
            if (!this.session(req)?.admin) {
                res.sendStatus(403);
                return;
            }
            try {
                const devices = Array.from(this.deviceProviders.entries()).reduce<
                    { udid: string; name: string; state: string; type: string }[]
                >((list, [type, provider]) => list.concat(provider().map((device) => ({ ...device, type }))), []);
                res.json({ devices });
            } catch {
                res.status(503).json({ error: 'Unable to load devices' });
            }
        });
        app.get('/auth/permissions', (req, res) => {
            if (!this.session(req)?.admin) {
                res.sendStatus(403);
                return;
            }
            res.json({ grants: this.grants, users: this.users });
        });
        app.put('/auth/permissions', express.json({ limit: '128kb' }), (req, res) => {
            if (!this.session(req)?.admin) {
                res.sendStatus(403);
                return;
            }
            try {
                this.validateGrants(req.body.grants);
                const file = this.config.permissionsFile!;
                fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
                fs.writeFileSync(
                    `${file}.tmp`,
                    JSON.stringify({ grants: req.body.grants, users: this.users }, null, 2),
                    { mode: 0o600 },
                );
                fs.renameSync(`${file}.tmp`, file);
                this.grants = req.body.grants;
                for (const session of this.sessions.values())
                    if (!session.admin)
                        session.sockets.forEach((ws) => ws.close(1008, 'Device permissions changed; reload'));
                res.json({ success: true });
            } catch {
                res.status(400).json({ error: 'Unable to save permissions: expected subject → device ID array' });
            }
        });
        app.use('/mjpeg/:udid', (req, res, next) => {
            if (!this.allowed(this.session(req), req.params.udid)) {
                res.sendStatus(403);
                return;
            }
            next();
        });
    }
    private async login(code: string, verifier: string, req: Request, res: Response): Promise<void> {
        const token = await this.post('token', {
            grant_type: 'authorization_code',
            code,
            code_verifier: verifier,
            redirect_uri: this.callback(),
        });
        const claims = await this.post('token/introspect', { token: token.access_token });
        const roles = claims.resource_access?.[this.config.clientId!]?.roles || [];
        const admin = roles.includes(this.config.adminRole || 'admin');
        if (!claims.active) throw Error('Invalid token: inactive');
        if (typeof claims.sub !== 'string' || !claims.sub) throw Error('Invalid token: missing subject');
        if (claims.iss !== this.config.issuer!.replace(/\/$/, '')) throw Error('Invalid token: issuer mismatch');
        if (claims.client_id !== this.config.clientId) throw Error('Invalid token: client ID mismatch');
        if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now())
            throw Error('Invalid token: expired or missing expiry');
        if (!admin && !roles.includes(this.config.userRole || 'user')) {
            throw Error(
                'Invalid token: required client role missing in introspection (check role assignments and mapper)',
            );
        }
        this.removeSession(this.cookie(req, 'scrcpy_session'));
        const id = random();
        this.sessions.set(id, {
            sub: claims.sub,
            name: claims.preferred_username || claims.sub,
            admin,
            expires: claims.exp * 1000,
            sockets: new Set(),
        });
        this.users[claims.sub] = claims.preferred_username || claims.sub;
        this.setCookie(res, 'scrcpy_session', id, claims.exp * 1000 - Date.now());
        res.redirect('/');
    }
    private validateGrants(grants: unknown): void {
        if (
            !grants ||
            typeof grants !== 'object' ||
            Array.isArray(grants) ||
            !Object.values(grants).every(
                (v) => Array.isArray(v) && v.every((id) => typeof id === 'string' && id.length > 0),
            )
        )
            throw Error('Invalid permissions');
    }
    private allowed(session: Identity | undefined, udid: string): boolean {
        return (
            !this.enabled ||
            !!(
                session &&
                session.expires > Date.now() &&
                (session.admin ||
                    (udid &&
                        Object.prototype.hasOwnProperty.call(this.grants, session.sub) &&
                        this.grants[session.sub].includes(udid)))
            )
        );
    }
    public canUse(socket: object, udid: string): boolean {
        return this.allowed(this.contexts.get(socket), udid);
    }
    public isAdmin(socket: object): boolean {
        const session = this.contexts.get(socket);
        return !this.enabled || !!(session?.admin && session.expires > Date.now());
    }
    public inherit(parent: object, child: object): void {
        const session = this.contexts.get(parent);
        if (session) this.contexts.set(child, session);
    }
    public attach(
        ws: { close(code?: number, reason?: string): void; once(event: string, callback: () => void): unknown },
        req: http.IncomingMessage,
    ): boolean {
        if (!this.enabled) return true;
        const session = this.session(req);
        if (!session || req.headers.origin !== new URL(this.config.publicUrl!).origin) return false;
        this.contexts.set(ws, session);
        session.sockets.add(ws);
        ws.once('close', () => session.sockets.delete(ws));
        return true;
    }
    public allowRequest(socket: object, url: URL): boolean {
        if (!this.enabled) return true;
        const action = url.searchParams.get('action');
        if (action === 'multiplex' || action === 'goog-device-list' || action === 'appl-device-list') return true;
        if (action === 'proxy-ws') return this.isAdmin(socket);
        if (action === 'stream-webrtc') return this.canUse(socket, url.searchParams.get('udid') || '');
        if (url.pathname.startsWith('/proxy-adb/')) {
            try {
                return this.canUse(socket, decodeURIComponent(url.pathname.split('/')[2]));
            } catch {
                return false;
            }
        }
        if (action === 'proxy-adb' || action === 'devtools')
            return this.canUse(socket, url.searchParams.get('udid') || '');
        return this.isAdmin(socket);
    }
    public allowChannel(socket: object, code: string, data?: ArrayBuffer): boolean {
        if (!this.enabled) return true;
        if (['HSTS', 'GTRC', 'ATRC', 'SHEL'].includes(code)) return true;
        if (!['FSLS', 'WDAP', 'QVHS'].includes(code) || !data || data.byteLength < 4) return false;
        const buffer = Buffer.from(data);
        const length = buffer.readInt32LE(0);
        return (
            length > 0 &&
            length <= buffer.length - 4 &&
            this.canUse(socket, buffer.slice(4, 4 + length).toString('utf8'))
        );
    }
}
const ADMIN_PAGE = String.raw`<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Доступ к устройствам</title>
<style>
:root{color-scheme:light;--surface:#fff;--text:hsl(215,28%,18%);--muted:hsl(215,14%,48%);--border:hsl(216,20%,88%);--accent:hsl(207,87%,48%);--tint:hsl(210,60%,97%)}
*{box-sizing:border-box}body{margin:0;min-height:100vh;padding:40px 20px;display:grid;place-items:center;font-family:"Segoe UI","Segoe UI Variable",system-ui,sans-serif;color:var(--text);background:var(--surface)}
.panel{width:min(100%,580px);padding:28px;border:0;border-radius:0;background:var(--surface)}
.heading{display:flex;align-items:center;justify-content:space-between;margin-bottom:18px}.symbol{display:grid;place-items:center;width:44px;height:44px;border-radius:13px;background:var(--tint);color:var(--accent)}svg{width:25px;height:25px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.close{display:grid;place-items:center;width:32px;height:32px;border-radius:50%;color:var(--muted);text-decoration:none;font-size:24px}.close:hover{background:var(--tint)}
h1{margin:0 0 8px;font-size:22px;font-weight:650;letter-spacing:-.025em}.description{margin:0;color:var(--muted);font-size:13px;line-height:1.6}fieldset{min-width:0;margin:24px 0 0;padding:0;border:0}.field{display:flex;flex-direction:column;gap:8px;margin-bottom:18px}label,.label{font-size:12px;font-weight:600}.optional{color:var(--muted);font-weight:400}.hint{margin:0;color:var(--muted);font-size:11px;line-height:1.6}
input,select,textarea{width:100%;border:1px solid var(--border);border-radius:9px;padding:10px 12px;background:var(--surface);color:var(--text);font:400 14px "Segoe UI",system-ui,sans-serif}input,select{height:42px}select{text-overflow:ellipsis}textarea{min-height:160px;resize:vertical;line-height:1.65;font-family:ui-monospace,SFMono-Regular,Consolas,monospace}input::placeholder,textarea::placeholder{color:#97a3b3}a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.device-heading{display:flex;align-items:center;justify-content:space-between;gap:12px}.count{padding:3px 8px;border-radius:999px;background:var(--tint);color:var(--muted);font-size:11px;font-weight:500}.note{display:flex;gap:10px;margin:6px 0 0;padding:12px 14px;border:1px solid #e4edf8;border-radius:10px;background:var(--tint);color:var(--muted);font-size:12px;line-height:1.6}.note svg{flex-shrink:0;width:18px;height:18px;margin-top:1px;color:var(--accent)}
.status{margin:18px 0 0;padding:12px 14px;border-radius:10px;background:var(--tint);font-size:13px;line-height:1.5;overflow-wrap:anywhere}.status.error{background:#fff0f1;color:#a82d36}.status.success{background:#edf8f1;color:#257044}[hidden]{display:none!important}.footer{display:flex;justify-content:flex-end;gap:8px;margin-top:24px;padding-top:20px;border-top:1px solid var(--border)}button,.cancel{min-height:36px;padding:8px 16px;border:1px solid var(--border);border-radius:999px;background:var(--surface);color:var(--text);font:600 13px "Segoe UI",system-ui,sans-serif;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center}button:hover,.cancel:hover{background:var(--tint)}.primary{background:var(--accent);border-color:var(--accent);color:#fff}.primary:hover{background:hsl(207,87%,42%)}button:disabled{opacity:.55;cursor:wait}fieldset:disabled{opacity:.6}.retry{margin-top:10px}.eyebrow{font-size:11px;color:var(--muted)}
@media(max-width:600px){body{padding:20px 12px;align-items:start}.panel{padding:24px 20px}.footer{flex-wrap:wrap}.footer>*{flex:1}h1{font-size:21px}}
.device-picker{border:1px solid var(--border);border-radius:9px}.device-picker summary{padding:12px;cursor:pointer;font-size:14px;list-style:none;display:flex;justify-content:space-between;align-items:center;gap:12px}.device-picker summary::-webkit-details-marker{display:none}.device-picker summary:after{content:'⌄';color:var(--muted);font-size:18px}.device-picker[open] summary{border-bottom:1px solid var(--border)}.device-picker[open] summary:after{transform:rotate(180deg)}.device-picker summary:focus-visible{outline:2px solid var(--accent);outline-offset:3px;border-radius:9px}.picker-content{padding:10px}.device-options{max-height:240px;overflow:auto;margin-top:8px}.device-option{display:flex;align-items:center;gap:10px;padding:10px 8px;border-radius:7px;cursor:pointer}.device-option:hover{background:var(--tint)}.device-option input{width:17px;height:17px;flex-shrink:0;accent-color:var(--accent);margin:0}.device-option span{min-width:0;display:flex;flex-direction:column;gap:4px}.device-option strong{font-size:13px;font-weight:500;overflow-wrap:anywhere}.device-option small{font-size:11px;font-weight:400;color:var(--muted);overflow-wrap:anywhere}.empty{padding:12px 8px;color:var(--muted);font-size:13px;line-height:1.6}fieldset:disabled summary{pointer-events:none}
</style>
</head>
<body>
<main class="panel" aria-labelledby="title">
<div class="heading"><span class="symbol" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg></span><a class="close" href="/" aria-label="Закрыть настройки">×</a></div>
<h1 id="title">Доступ к устройствам</h1>
<p class="description">Выберите пользователя и укажите устройства, с которыми он сможет работать.</p>
<form id="access-form">
<fieldset id="fields" disabled>
<div class="field"><label for="users">Пользователь</label><select id="users"><option value="">Выбрать из вошедших пользователей</option></select></div>
<div class="field"><label for="subject">User ID <span class="optional">· из Keycloak</span></label><input id="subject" placeholder="Например, 82fd0a14-…" autocomplete="off" spellcheck="false" required aria-describedby="subject-help"><p class="hint" id="subject-help">Заполнится при выборе пользователя. Можно указать ID вручную, даже если пользователь ещё не входил.</p></div>
<div class="field"><div class="device-heading"><label for="devices">Разрешённые устройства</label><span class="count" id="count">Устройств: 0</span></div><details id="devices" class="device-picker"><summary id="device-summary">Выбрать устройства</summary><div class="picker-content"><input id="device-search" type="search" placeholder="Найти устройство…" aria-label="Поиск устройств" autocomplete="off"><div id="device-options" class="device-options"></div></div></details><p class="hint" id="devices-help">Отметьте устройства, доступные пользователю. Если ничего не выбрано, доступ закрыт.</p></div>
</fieldset>
<div class="note"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/></svg><span>Ограничения действуют для пользователей. Администраторы имеют доступ ко всем устройствам.</span></div>
<p id="status" class="status" role="status" aria-live="polite">Загружаем настройки…</p><button id="retry" class="retry" type="button" hidden>Повторить загрузку</button>
<div class="footer"><a class="cancel" href="/">К устройствам</a><button id="save" class="primary" type="submit" disabled>Сохранить доступ</button></div>
</form>
</main>
<script>
(() => {
let availableDevices = [], selected = new Set();
let grants = {}, dirty = false, loading = true, saving = false;
const form = document.getElementById('access-form'), fields = document.getElementById('fields'), users = document.getElementById('users'), subject = document.getElementById('subject'), devices = document.getElementById('devices'), status = document.getElementById('status'), save = document.getElementById('save'), retry = document.getElementById('retry'), count = document.getElementById('count');
const options = document.getElementById('device-options'), search = document.getElementById('device-search'), summary = document.getElementById('device-summary');
const selectedDevices = () => [...selected];
function renderDevices() {
 options.replaceChildren();
 const known = new Map(availableDevices.map(device => [device.udid, device]));
 for (const id of selected) if (!known.has(id)) known.set(id, {udid:id, name:id, state:'unavailable', type:''});
 const query = search.value.trim().toLocaleLowerCase('ru');
 const matches = [...known.values()].filter(device => (device.name + ' ' + device.udid).toLocaleLowerCase('ru').includes(query));
 for (const device of matches) {
  const row = document.createElement('label'); row.className = 'device-option';
  const check = document.createElement('input'); check.type = 'checkbox'; check.value = device.udid; check.checked = selected.has(device.udid);
  check.onchange = () => { if(check.checked) selected.add(device.udid); else selected.delete(device.udid); dirty = true; showStatus(''); update(); };
  const text = document.createElement('span'), name = document.createElement('strong'), description = document.createElement('small');
  name.textContent = device.name || device.udid;
  description.textContent = [device.udid, device.type === 'android' ? 'Android' : device.type === 'ios' ? 'iOS' : '', device.state === 'unavailable' ? 'Сейчас недоступно' : device.state === 'offline' ? 'Не в сети' : device.state === 'unauthorized' ? 'Нужна авторизация на устройстве' : ''].filter(Boolean).join(' · ');
  text.append(name,description); row.append(check,text); options.appendChild(row);
 }
 if(!matches.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = query ? 'Устройства не найдены.' : 'На сервере пока нет устройств. Добавьте устройство на главной странице.'; options.appendChild(empty); }
}
search.addEventListener('input', renderDevices);

function showStatus(text, kind = '') { status.textContent = text; status.className = 'status ' + kind; status.hidden = !text; }
function update() { count.textContent = 'Устройств: ' + selected.size; summary.textContent = selected.size ? 'Выбрано устройств: ' + selected.size : 'Выбрать устройства'; save.disabled = loading || saving || !subject.value.trim(); }
function show() { const id = subject.value.trim(); selected = new Set(Object.hasOwn(grants, id) ? grants[id] : []); search.value = ''; renderDevices(); dirty = false; showStatus(''); update(); }
async function load() {
 loading = true; fields.disabled = true; retry.hidden = true; update(); showStatus('Загружаем настройки…');
 try {
  const [response, deviceResponse] = await Promise.all([fetch('/auth/permissions'), fetch('/auth/devices')]);
  if (!response.ok) throw Error(response.status === 401 || response.redirected ? 'Сессия завершена. Вернитесь к устройствам и войдите снова.' : response.status === 403 ? 'Для настройки доступа нужна роль администратора.' : 'Не удалось загрузить настройки. Попробуйте ещё раз.');
  if(!deviceResponse.ok || deviceResponse.redirected) throw Error('Не удалось загрузить устройства. Попробуйте ещё раз.');
  const [data, deviceData] = await Promise.all([response.json(), deviceResponse.json()]); grants = data.grants; availableDevices = deviceData.devices;
  selected = new Set(); subject.value = ''; renderDevices();
  users.replaceChildren(new Option('Выбрать из вошедших пользователей', ''));
  const knownUsers = {...Object.fromEntries(Object.keys(grants).map(id => [id, id])), ...data.users};
  Object.entries(knownUsers).sort((a,b) => a[1].localeCompare(b[1], 'ru')).forEach(([id,name]) => users.add(new Option(name === id ? id : name + ' · ' + id, id)));
  fields.disabled = false; showStatus('');
 } catch(error) { showStatus(error instanceof SyntaxError ? 'Сессия завершена. Вернитесь к устройствам и войдите снова.' : error.message, 'error'); retry.hidden = false; }
 finally { loading = false; update(); }
}
users.onchange = () => { subject.value = users.value; show(); };
subject.addEventListener('input', () => { users.value = subject.value.trim(); show(); });
document.addEventListener('click', event => { if (!devices.contains(event.target)) devices.open = false; });
devices.addEventListener('keydown', event => { if(event.key === 'Escape') { devices.open = false; summary.focus(); } });
form.addEventListener('submit', async event => {
 event.preventDefault(); if (loading || saving || !form.reportValidity()) return;
 const id = subject.value.trim(); if (!id) { subject.focus(); return; }
 const next = {...grants, [id]: selectedDevices()}; saving = true; fields.disabled = true; update(); save.textContent = 'Сохраняем…'; showStatus('');
 try {
  const response = await fetch('/auth/permissions', {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({grants:next})});
  if (!response.ok || response.redirected) throw Error(response.status === 401 || response.status === 403 || response.redirected ? 'Сессия завершена или недостаточно прав. Войдите снова.' : 'Не удалось сохранить доступ. Попробуйте ещё раз.');
  grants = next; dirty = false; renderDevices();
  showStatus('Доступ сохранён. Пользователям нужно обновить страницу устройств.', 'success');
 } catch(error) { showStatus(error.message, 'error'); }
 finally { saving = false; fields.disabled = false; save.textContent = 'Сохранить доступ'; update(); }
});
window.addEventListener('beforeunload', event => { if (dirty || saving) { event.preventDefault(); event.returnValue = ''; } });
retry.onclick = load;
load();
})();
</script>
</body>
</html>
`;
