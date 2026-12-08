// Run: node tests/floating-toolbar.test.cjs
require('ts-node').register({transpileOnly:true});
const assert=require('assert');
const {FloatingToolbarDrag,dockToolbar}=require('../src/app/toolbox/FloatingToolbarDrag');
const bounds={left:28,top:28,right:310,bottom:610};
assert.equal(dockToolbar({x:30,y:300},bounds).edge,'left');
assert.equal(dockToolbar({x:309,y:300},bounds).edge,'right');
assert.equal(dockToolbar({x:160,y:30},bounds).edge,'top');
assert.equal(dockToolbar({x:160,y:609},bounds).edge,'bottom');
assert.equal(dockToolbar({x:28,y:28},{left:28,top:28,right:28,bottom:28}).fraction,0);
function element(){const listeners=new Map();return {listeners,addEventListener(type,fn){listeners.set(type,fn);},removeEventListener(type){listeners.delete(type);}};}
const original={window:global.window,document:global.document};
const win=element();global.window=win;
const parent={clientWidth:400,clientHeight:700,getBoundingClientRect(){return {left:0,top:0};},appendChild(){}};
global.document={createElement(){return {style:{},getBoundingClientRect(){return {left:28,top:28,right:parent.clientWidth-28,bottom:parent.clientHeight-28};},remove(){}};}};
const classes=new Set(['is-collapsed']);
const holder=Object.assign(element(),{offsetParent:parent,parentElement:parent,offsetWidth:62,offsetHeight:62,style:{removeProperty(key){delete this[key];}},classList:{contains:key=>classes.has(key),add:key=>classes.add(key),remove:key=>classes.delete(key)},getBoundingClientRect(){return {left:310,top:610};}});
let captured=false;
const handle=Object.assign(element(),{setPointerCapture(){captured=true;},hasPointerCapture(){return captured;},releasePointerCapture(){captured=false;}});
const pointer=(x,y)=>({pointerId:1,isPrimary:true,button:0,clientX:x,clientY:y,preventDefault(){this.prevented=true;},stopPropagation(){}});
try {
    const drag=new FloatingToolbarDrag(holder,handle);
    handle.listeners.get('pointerdown')(pointer(340,640));
    handle.listeners.get('pointerup')(pointer(340,640));
    const tap={detail:1,preventDefault(){this.prevented=true;},stopImmediatePropagation(){}};
    handle.listeners.get('click')(tap);assert(!tap.prevented,'a tap still opens the menu');
    handle.listeners.get('pointerdown')(pointer(340,640));
    handle.listeners.get('pointermove')(pointer(80,300));
    assert.equal(holder.style.left,'50px');
    handle.listeners.get('pointerup')(pointer(80,300));
    assert.equal(holder.style.left,'28px');assert.equal(holder.style.top,'270px');
    const click={detail:1,preventDefault(){this.prevented=true;},stopImmediatePropagation(){}};
    handle.listeners.get('click')(click);assert(click.prevented,'dragging must not open the menu');
    classes.delete('is-collapsed');holder.listeners.get('change')();
    assert.equal(holder.style.left,undefined,'expanded toolbar uses its normal layout');
    classes.add('is-collapsed');holder.listeners.get('change')();
    assert.equal(holder.style.left,'28px');assert.equal(holder.style.top,'270px');
    parent.clientHeight=1000;win.listeners.get('resize')();
    assert.equal(holder.style.left,'28px');assert(parseFloat(holder.style.top)>270);
    handle.listeners.get('pointerdown')(pointer(40,400));
    handle.listeners.get('pointermove')(pointer(-10000,-10000));
    assert.equal(holder.style.left,'28px');assert.equal(holder.style.top,'28px');
    handle.listeners.get('pointercancel')(pointer(-10000,-10000));
    assert(!captured);assert(!classes.has('is-dragging'));
    drag.dispose();assert.equal(handle.listeners.size,0);assert.equal(win.listeners.size,0);
    console.log('Floating toolbar docking, drag/tap, bounds, resize and cleanup tests passed');
} finally {global.window=original.window;global.document=original.document;}
