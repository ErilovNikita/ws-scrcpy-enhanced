// Run: node tests/stream-ambient.test.cjs
require('ts-node').register({transpileOnly:true});
const assert=require('assert');
const {EventEmitter}=require('events');
const {StreamAmbientBackground}=require('../src/app/player/StreamAmbientBackground');
const original={document:global.document,window:global.window,performance:global.performance};
let now=0,draws=0,interval,cleared=false,pixels=new Uint8ClampedArray([200,100,50,255]);
let unreadable=false;
const context={clearRect(){},drawImage(){draws++;if(unreadable){const error=new Error();error.name='SecurityError';throw error;}},getImageData(){return {data:pixels};}};
const background={style:{},setAttribute(){},remove(){this.removed=true;}};
const source={tagName:'CANVAS',width:400,height:800};
const video={querySelector(){return source;}};
const view={isConnected:true,prepend(item){this.background=item;}};
global.document={hidden:false,createElement(tag){return tag==='canvas'?{getContext(){return context;}}:background;}};
global.window={setInterval(callback){interval=callback;return 1;},clearInterval(){cleared=true;}};
global.performance={now:()=>now};
try {
    const player=new EventEmitter();
    const ambient=new StreamAmbientBackground(video,view,player);
    assert.equal(player.listenerCount('video-presented'),1);
    player.emit('video-presented');
    assert.equal(background.style.backgroundColor,'rgb(110, 55, 28)');
    now=100;player.emit('video-presented');assert.equal(draws,1);
    now=1000;document.hidden=true;interval();assert.equal(draws,1);
    document.hidden=false;pixels=new Uint8ClampedArray([255,0,0,0]);interval();
    assert.equal(background.style.backgroundColor,'rgb(110, 55, 28)','transparent cleared frames preserve the previous color');
    now=2000;pixels=new Uint8ClampedArray([0,100,200,255]);interval();
    assert.equal(background.style.backgroundColor,'rgb(0, 55, 110)');
    now=3000;unreadable=true;interval();const afterError=draws;
    now=4000;interval();assert.equal(draws,afterError,'CORS read failures do not repeat every frame');
    ambient.dispose();ambient.dispose();
    assert(cleared);assert(background.removed);assert.equal(player.listenerCount('video-presented'),0);
    console.log('Stream ambient sampling, throttling, visibility and cleanup tests passed');
} finally {global.document=original.document;global.window=original.window;global.performance=original.performance;}
