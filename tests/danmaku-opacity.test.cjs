const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const content = require('../core/cmd/hongguotv/ui/danmaku-content.js');
const engagement = require('../core/cmd/hongguotv/ui/engagement.js');
const source = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'), 'utf8');
const slice = (a,b) => source.slice(source.indexOf('  function '+a+'('), source.indexOf('  function '+b+'('));
const presets = [100,90,80,70,60,50,40,30,20,10];
function node(tag) {
  const classes = new Set();
  return {tag,children:[],attrs:{},events:{},style:{},textContent:'',
    appendChild(child){this.children.push(child);return child;},
    set innerHTML(value){assert.equal(value,'');this.children=[];},
    setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k];},
    addEventListener(k,v){this.events[k]=v;},
    classList:{add(k){classes.add(k);},remove(...keys){keys.forEach(k=>classes.delete(k));},toggle(k,v){v?classes.add(k):classes.delete(k);},contains:k=>classes.has(k)}
  };
}
const descendants = n => [n,...n.children.flatMap(descendants)];
function fixture({android=false,webos=false,saved={},fail=false}={}) {
  let stored=JSON.stringify(saved), resets=0,ticks=0,writes=0,notices=0,localeChange;
  const nodes={};
  const buttons=presets.map(size=>{const b=node('button');b.attrs['data-opacity']=String(size);return b;});
  const video={};
  const document={
    createElement:node,createElementNS:(_,tag)=>node(tag),createTextNode:text=>Object.assign(node('#text'),{textContent:text}),
    getElementById:id=>id==='hero-video'?video:nodes[id]||(nodes[id]=node('div')),
    querySelector:()=>node('button'),querySelectorAll:()=>buttons
  };
  function write(value){writes++;if(fail)throw Error('storage full');stored=value;}
  const c=vm.createContext({
    document,window:{HongguoTVPreferences:{read:()=>stored,write},HongguoI18n:{onChange(fn){localeChange=fn;}}},
    androidShell:android,webosShell:webos,localStorage:{getItem:()=>stored,setItem:(_,v)=>write(v)},
    HongguoDanmakuContent:content,HongguoEngagement:engagement,HongguoEpisodePrefetchSettings:{normalize:()=> 'full',supports:()=>true},
    episodePrefetchPlatform:()=>android?'android':webos?'webos':'desktop',
    playbackPreferences:{speed:1,volume:100,quality:'',danmaku:false,danmaku_region:'current',danmaku_size:100,danmaku_opacity:100},
    playbackSpeeds:[1,1.25,1.5,2],playbackSpeedAvailable:()=>true,showNotice:()=>notices++,
    uiText:(_,fallback,params)=>params?fallback.replace('{value}',params.value):fallback,
    setPlaybackMuted:()=>{},updateDanmakuButton:()=>{},updatePlaybackControls:()=>{}
  });
  vm.runInContext(slice('normalizeDanmakuRegion','resetDanmaku')+slice('savePlaybackPreferences','cancelDiagnosticRead')+slice('initDanmakuOpacitySettings','initEpisodePrefetchSettings'),c);
  c.resetDanmaku=()=>resets++;c.tickDanmaku=()=>ticks++;
  c.restorePlaybackPreferences();c.initDanmakuOpacitySettings();
  return {c,buttons,nodes,video,choose:size=>buttons[presets.indexOf(size)].events.click(),
    locale:()=>localeChange(),get saved(){return JSON.parse(stored);},get counts(){return {resets,ticks,writes,notices};}};
}

test('missing and malformed settings preserve original unattenuated layer (100%)',()=>{
 for(const value of [undefined,null,'20',0,1,9,11,101,Infinity,{}]) {
  const f=fixture({saved:{danmaku_opacity:value}});assert.equal(f.c.playbackPreferences.danmaku_opacity,100);assert.equal(f.nodes['danmaku-layer'].style.opacity,'1');
 }
});
test('all ten discrete presets save and restore on browser, Android and webOS; whole lines composite without reset or playback restart',()=>{
 for(const platform of [{},{android:true},{webos:true}]) for(const value of presets.slice(1)) {
  const f=fixture({...platform,saved:{speed:1.25,volume:80,quality:'720P',danmaku:true,danmaku_region:'quarter',danmaku_size:125}});
  f.choose(value);assert.equal(f.saved.danmaku_opacity,value);assert.equal(f.saved.danmaku_size,125);assert.equal(f.saved.speed,1.25);assert.equal(f.saved.quality,'720P');assert.equal(f.saved.danmaku,true);
  assert.equal(f.nodes['danmaku-layer'].style.opacity,String(value/100));
  assert.equal(f.nodes['danmaku-opacity-preview'].children[0].style.opacity,String(value/100));
  assert.ok(descendants(f.nodes['danmaku-opacity-preview']).some(n=>n.tag==='img'),'emoji uses real image renderer');
  assert.equal(f.counts.resets,0);assert.equal(f.counts.ticks,0);assert.equal(f.video.playbackRate,1.25);
  assert.equal(fixture({...platform,saved:f.saved}).nodes['danmaku-layer'].style.opacity,String(value/100));
  const before=f.counts.writes;f.choose(value);assert.equal(f.counts.writes,before);
 }
});
test('persist failure does not alter applied opacity or selection; locale refresh preserves selected option',()=>{
 const f=fixture({fail:true});f.choose(10);assert.equal(f.nodes['danmaku-layer'].style.opacity,'1');assert.equal(f.c.playbackPreferences.danmaku_opacity,100);assert.equal(f.buttons[0].attrs['aria-pressed'],'true');
 const good=fixture();good.choose(40);good.locale();assert.equal(good.buttons[presets.indexOf(40)].attrs['aria-pressed'],'true');
});
