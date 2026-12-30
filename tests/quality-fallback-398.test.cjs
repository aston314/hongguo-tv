const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');
const app=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'),'utf8');
const provider=fs.readFileSync(require.resolve('../webos/service/provider.js'),'utf8');
function block(src,a,b){const start=src.indexOf('  function '+a+'('),end=src.indexOf('  function '+b+'(',start+1);assert(start>=0&&end>start);return src.slice(start,end);}
function switchFixture(actual,preferred,reply){
 const requests=[],saved=[],video={paused:true,ended:false,currentTime:12,pause(){this.paused=true;},load(){},setSourceCodec(){}};
 const state={playbackQuality:actual,playbackQualities:['480P','720P','1080P'],playbackPreferences:{quality:preferred},activePlayback:{item:{series_id:'1'},vid:'2'},qualityPrevious:null,qualityRequest:null,qualityEpoch:0,feedGeneration:1,playerOptionsOpen:true,playbackRequest:{},video,requests,saved,URLSearchParams,AbortController,
 episodePrefetch:{cancel(){}},document:{getElementById(id){return id==='hero-video'?video:{textContent:''};}},clearRangeStallTimer(){},uiText(k,defaultText){return defaultText;},rangePlaybackEnabled(){return false;},
 fetchData(url){requests.push(url);return Promise.resolve(reply||{path:'/video',quality:'720P',qualities:['480P','720P','1080P']});},savePlaybackPreferences(){saved.push(state.playbackPreferences.quality);},updatePlaybackControls(){},closePlayerOptions(){},bindPlaybackPresentation(){},stageNativePlaybackStartPosition(){},setPlayerStatus(){},episodeLoadingText(){return '';},applicationHidden(){return false;},applicationInBackground:false,playMedia(){return Promise.resolve();},localizedError(e){return String(e);}};
 const c=vm.createContext(state);vm.runInContext(block(app,'switchQuality','sendDanmaku'),c);return c;
}
test('#398 selecting saved 720P while actual 1080P requests the rendition and does not discard preference',async()=>{
 const c=switchFixture('1080P','720P');
 c.switchQuality('720P');assert.equal(c.requests.length,1);assert.match(c.requests[0],/quality=720P/);
 await new Promise(r=>setImmediate(r));assert.equal(c.playbackQuality,'720P');assert.equal(c.playbackPreferences.quality,'720P');assert.equal(c.activePlayback.position,12);
});
test('selecting the already playing quality saves explicit preference without reloading',()=>{
 const c=switchFixture('1080P','720P');c.switchQuality('1080P');assert.equal(c.requests.length,0);assert.equal(c.playbackPreferences.quality,'1080P');
});
test('selecting Auto when already Auto does not reload',()=>{
 const c=switchFixture('1080P','');c.switchQuality('');assert.equal(c.requests.length,0);
});
test('webOS nearest fallback matches Go policy and preserves strict manual and Auto logic',()=>{
 const c=vm.createContext({crypto,fail:m=>new Error(m)});
 vm.runInContext(block(provider,'choose','ensureCacheRoot'),c);
 const choices=[{quality:'480P',height:480},{quality:'1080P',height:1080},{quality:'2160P',height:2160}];
 assert.equal(c.choose(choices,'720P',true).quality,'480P');
 assert.equal(c.choose(choices.slice(1),'720P',true).quality,'1080P');
 assert.throws(()=>c.choose(choices,'720P',false));
 assert.equal(c.choose(choices,'',false).quality,'1080P');
 assert.equal(c.choose(choices,'2160P',false).quality,'2160P');
 const old=crypto.createHash('sha256').update('1:2:720P:true:auto1080').digest('hex').slice(0,24);
 assert.notEqual(c.mediaToken('1','2','720P',true,'full','1004'),old);
 assert.equal(c.mediaToken('1','2','','true','full','1004'),crypto.createHash('sha256').update('1:2:auto1080').digest('hex').slice(0,24));
});
