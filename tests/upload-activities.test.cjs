require('ts-node').register({transpileOnly:true});
const assert = require('assert');
const { UploadActivities } = require('../src/server/integrations/UploadActivities');
(async () => {
    const originalNow = Date.now;
    const originalTimeout = global.setTimeout;
    let now = 100000;
    Date.now = () => now;
    const sent = [];
    const pendingTimers = [];
    global.setTimeout = (callback, delay) => { pendingTimers.push({callback,delay}); return {unref(){}}; };
    const mappings = {alice:'ha-alice',bob:'ha-bob'};
    const service = new UploadActivities({}, sub => mappings[sub], async (device,payload) => sent.push({device,payload}));
    const transfer = {uploadId:'unique_upload_123456',udid:'phone',fileName:'report.pdf',progress:0,status:'uploading'};
    try {
        assert.equal(await service.update('unmapped',transfer),false);
        await service.update('alice',transfer);
        await service.update('alice',{...transfer,progress:10});
        assert.equal(sent.length,1);
        now += 3001;
        await service.update('alice',{...transfer,progress:40});
        assert.equal(sent[1].payload.data.progress,40);
        now += 3001;
        await service.update('alice',{...transfer,progress:20});
        assert.equal(sent.length,2); // Progress cannot move backwards.
        await service.update('bob',transfer);
        assert.equal(sent[2].device,'ha-bob');
        assert.notEqual(sent[0].payload.data.tag,sent[2].payload.data.tag);
        await assert.rejects(service.update('alice',{...transfer,udid:'another-phone'}));
        await service.update('alice',{...transfer,status:'completed',progress:99});
        assert.equal(sent[3].payload.data.progress,100);
        assert.equal(sent[3].payload.data.tag,sent[0].payload.data.tag);
        assert.equal(pendingTimers[0].delay,10000);
        pendingTimers[0].callback();
        await Promise.resolve();
        assert.equal(sent[4].payload.message,'clear_notification');
        assert.equal(sent[4].payload.data.tag,sent[0].payload.data.tag);
        now += 31 * 60000;
        service.cleanup();
        await Promise.resolve();
        assert.equal(sent[5].device,'ha-bob');
        assert.equal(sent[5].payload.message,'clear_notification');
        assert.equal(service.transfers.size,0);
        console.log('Upload activity lifecycle tests passed');
    } finally {Date.now=originalNow;global.setTimeout=originalTimeout;}
})().catch(error=>{console.error(error);process.exitCode=1;});
