// Run: node tests/home-assistant.test.cjs
require('ts-node').register({ transpileOnly: true });
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
const { HomeAssistant } = require('../src/server/integrations/HomeAssistant');
const { Auth } = require('../src/server/auth/Auth');
(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ha-test-'));
    const mock = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise(resolve => mock.once('listening', resolve));
    mock.on('connection', ws => {
        ws.send(JSON.stringify({ type: 'auth_required' }));
        ws.on('message', raw => {
            const message = JSON.parse(raw);
            if (message.type === 'auth') {
                ws.send(JSON.stringify({ type: message.access_token === 'secret' ? 'auth_ok' : 'auth_invalid' }));
            } else {
                assert(['config/device_registry/list', 'config/entity_registry/list'].includes(message.type));
                const result = message.id === 1
                    ? [{id: 'phone', name: 'Default', name_by_user: 'My phone'}, {id: 'lamp', name: 'Lamp'}, {id:'other',name:'Other'}]
                    : [{entity_id:'notify.phone',device_id:'phone'}, {entity_id:'notify.phone_2',device_id:'phone'},
                        {entity_id:'light.lamp',device_id:'lamp'}, {entity_id:'sensor.notify_other',device_id:'other'},
                        {entity_id:'notify.unlinked',device_id:null}];
                ws.send(JSON.stringify({ id: message.id, type: 'result', success: true, result }));
            }
        });
    });
    const config = { enabled: true, url: `http://127.0.0.1:${mock.address().port}`, token: 'secret', mappingsFile: path.join(dir, 'mappings.json') };
    const integration = new HomeAssistant(config, { isRequestAdmin: req => req.headers.authorization === 'admin', getKnownUsers: () => ({ alice: 'Alice' }), getKnownProfiles: () => ({ alice: {name:'Alice',admin:false} }) });
    const app = express();
    integration.install(app);
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const request = (endpoint, method = 'GET', body, admin = true) => new Promise((resolve, reject) => {
        const req = http.request({hostname:'127.0.0.1',port:server.address().port,path:`/api/home-assistant/${endpoint}`,method,headers:{authorization:admin?'admin':'user','Content-Type':'application/json'}}, res => {
            let data = ''; res.on('data', chunk => data += chunk); res.on('end', () => resolve({status:res.statusCode,data}));
        });
        req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
    });
    try {
        assert.equal(new Auth({}).isRequestAdmin({headers:{}}), false);
        assert.deepEqual(await integration.devices(), [{udid:'phone',name:'My phone',type:'home-assistant',state:'',entityIds:['notify.phone','notify.phone_2']}]);
        await assert.rejects(new HomeAssistant({...config,token:'wrong'}, {}).devices());
        for (const endpoint of ['status','devices','mappings']) assert.equal((await request(endpoint,'GET',undefined,false)).status,403);
        assert.equal((await request('mappings','PUT',{grants:{alice:['phone']}},false)).status,403);
        assert.strictEqual(JSON.parse((await request('mappings')).data).profiles.alice.admin, false);
        assert.equal((await request('status')).data,'{"connected":true}');
        assert.equal((await request('mappings','PUT',{grants:{alice:['phone']}})).status,200);
        assert.deepEqual(JSON.parse(fs.readFileSync(config.mappingsFile)),{alice:['phone']});
        assert.deepEqual(JSON.parse((await request('mappings')).data).grants,{alice:['phone']});
        assert.equal((await request('mappings','PUT',{grants:{alice:[42]}})).status,400);
        assert.deepEqual(JSON.parse(fs.readFileSync(config.mappingsFile)),{alice:['phone']});
        assert.equal((await request('mappings','PUT',{grants:{alice:['phone','lamp']}})).status,400);
        assert.equal((await request('mappings','PUT',{grants:{alice:['phone'],bob:['phone']}})).status,400);
        assert.deepEqual(JSON.parse(fs.readFileSync(config.mappingsFile)),{alice:['phone']});
        assert.equal((await request('mappings','PUT',{grants:{alice:[],bob:['phone']}})).status,200);
        assert.equal((await request('mappings','PUT',{grants:{alice:[]}})).status,200);
        console.log('Home Assistant integration tests passed');
    } finally {
        await new Promise(resolve => server.close(resolve));
        await new Promise(resolve => mock.close(resolve));
        fs.rmSync(dir,{recursive:true,force:true});
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
