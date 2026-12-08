require('ts-node').register({transpileOnly:true});
const assert = require('assert');
const { UploadActivityReporter } = require('../src/app/googDevice/filePush/UploadActivityReporter');
global.window = {setTimeout,clearTimeout};
(async () => {
    const originalNow = Date.now;
    const originalFetch = global.fetch;
    const originalWarn = console.warn;
    let now = 100000;
    Date.now = () => now;
    const sent = [];
    try {
        let finishFirst;
        global.fetch = async (_url, options) => {
            sent.push(JSON.parse(options.body));
            if (sent.length === 1) await new Promise(resolve => finishFirst = resolve);
            return {ok:true,status:200};
        };
        const reporter = new UploadActivityReporter('phone','test.zip');
        await Promise.resolve();
        reporter.update(20,false,false);
        reporter.update(100,true,false);
        await Promise.resolve();
        assert.equal(sent.length,1); // Completion waits for the initial request.
        finishFirst();
        await reporter.queue;
        assert.deepEqual(sent.map(p=>p.status),['uploading','completed']);
        assert.equal(sent[0].uploadId,sent[1].uploadId);
        reporter.update(100,true,false);
        await reporter.queue;
        assert.equal(sent.length,2);
        global.fetch = async (_url, options) => { sent.push(JSON.parse(options.body)); return {ok:true,status:204}; };
        const unmapped = new UploadActivityReporter('phone','no-map.zip');
        await unmapped.queue;
        unmapped.update(100,true,false);
        await unmapped.queue;
        assert.equal(sent.length,3);
        global.fetch = async (_url, options) => { sent.push(JSON.parse(options.body)); return {ok:true,status:200}; };
        const progress = new UploadActivityReporter('phone','long.zip');
        await progress.queue;
        progress.update(5,false,false);
        now += 3001;
        progress.update(40,false,false);
        await progress.queue;
        progress.update(0,true,true);
        await progress.queue;
        assert.deepEqual(sent.slice(3).map(p=>[p.status,p.progress]),[['uploading',0],['uploading',40],['failed',0]]);
        global.fetch = async () => { throw Error('HA offline'); };
        console.warn = () => {};
        const offline = new UploadActivityReporter('phone','offline.zip');
        await offline.queue; // Reporting errors are contained.
        offline.update(100,true,false);
        await offline.queue;
        console.log('Upload activity reporter tests passed');
    } finally { Date.now=originalNow; global.fetch=originalFetch; console.warn=originalWarn; }
})().catch(error=>{console.error(error);process.exitCode=1;});
