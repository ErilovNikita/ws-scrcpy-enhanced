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
    const notifications = [];
    let rejectNotifications = false;
    mock.on('connection', ws => {
        ws.send(JSON.stringify({ type: 'auth_required' }));
        ws.on('message', raw => {
            const message = JSON.parse(raw);
            if (message.type === 'auth') {
                ws.send(JSON.stringify({ type: message.access_token === 'secret' ? 'auth_ok' : 'auth_invalid' }));
            } else if (message.type === 'execute_script') {
                notifications.push(message);
                ws.send(JSON.stringify({id:message.id,type:'result',success:!rejectNotifications}));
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
    const integration = new HomeAssistant(config, { isRequestAdmin: req => req.headers.authorization === 'admin', getKnownUsers: () => ({ alice: 'Alice' }), getKnownProfiles: () => ({ alice: {name:'Alice',admin:false} }), getRequestUser: req => req.headers.authorization === 'anonymous' ? undefined : {sub:'alice'}, canRequestUse: (_req, udid) => udid === 'scrcpy-phone' });
    const app = express();
    integration.install(app);
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const request = (endpoint, method = 'GET', body, admin = true) => new Promise((resolve, reject) => {
        const req = http.request({hostname:'127.0.0.1',port:server.address().port,path:endpoint.startsWith('/') ? endpoint : `/api/home-assistant/${endpoint}`,method,headers:{authorization:admin === null ? 'anonymous' : admin?'admin':'user','Content-Type':'application/json'}}, res => {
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
        const upload = {uploadId:'upload_1234567890123456',udid:'scrcpy-phone',fileName:'{{ secret }}.zip',progress:0,status:'uploading',deviceId:'attacker-supplied-id',sub:'bob'};
        const endpoint = '/api/uploads/live-activity';
        assert.equal((await request(endpoint,'POST',upload,null)).status,401);
        assert.equal((await request(endpoint,'POST',{...upload,udid:'forbidden'},false)).status,403);
        assert.equal((await request(endpoint,'POST',{...upload,progress:101},false)).status,400);
        assert.equal((await request(endpoint,'POST',upload,false)).status,200);
        assert.equal(notifications.length,1);
        assert.equal(notifications[0].sequence[0].device_id,'phone');
        assert.equal(notifications[0].sequence[0].domain,'mobile_app');
        assert.equal(notifications[0].sequence[0].message,'{{ upload_message }}');
        assert(notifications[0].variables.upload_message.includes('{{ secret }}.zip'));
        assert.equal(notifications[0].sequence[0].data.live_update,true);
        assert.equal(notifications[0].sequence[0].data.progress_max,100);
        assert.equal((await request(endpoint,'POST',{...upload,progress:20},false)).status,200);
        assert.equal(notifications.length,1); // Progress is throttled on the server too.
        assert.equal((await request(endpoint,'POST',{...upload,progress:100,status:'completed'},false)).status,200);
        assert.equal(notifications.length,2);
        assert.equal(notifications[1].sequence[0].data.tag,notifications[0].sequence[0].data.tag);
        assert.equal(notifications[1].sequence[0].data.progress,100);
        assert.equal((await request(endpoint,'POST',{...upload,status:'completed'},false)).status,200);
        assert.equal(notifications.length,2); // Repeated completion does not create another activity.
        rejectNotifications = true;
        assert.equal((await request(endpoint,'POST',{...upload,uploadId:'different_upload_123456'},false)).status,503);
        rejectNotifications = false;

        assert.deepEqual(JSON.parse((await request('mappings')).data).grants,{alice:['phone']});
        assert.equal((await request('mappings','PUT',{grants:{alice:[42]}})).status,400);
        assert.deepEqual(JSON.parse(fs.readFileSync(config.mappingsFile)),{alice:['phone']});
        assert.equal((await request('mappings','PUT',{grants:{alice:['phone','lamp']}})).status,400);
        assert.equal((await request('mappings','PUT',{grants:{alice:['phone'],bob:['phone']}})).status,400);
        assert.deepEqual(JSON.parse(fs.readFileSync(config.mappingsFile)),{alice:['phone']});
        assert.equal((await request('mappings','PUT',{grants:{alice:[],bob:['phone']}})).status,200);
        assert.equal((await request('mappings','PUT',{grants:{alice:[]}})).status,200);
        assert.equal((await request('/api/uploads/live-activity','POST',{uploadId:'no_mapping_123456789',udid:'scrcpy-phone',fileName:'test',progress:0,status:'uploading'},false)).status,204);
        console.log('Home Assistant integration tests passed');
    } finally {
        await new Promise(resolve => server.close(resolve));
        await new Promise(resolve => mock.close(resolve));
        fs.rmSync(dir,{recursive:true,force:true});
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
