const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'),'utf8');
const html=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/index.html'),'utf8');
const css=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.css'),'utf8');
function slice(a,b){return source.slice(source.indexOf('  function '+a+'('),source.indexOf('  function '+b+'('));}
function node(id,classes=[]){
 const attrs=new Map(),set=new Set(classes),events={};
 return {id,textContent:'',attrs,set,events,classList:{
  contains:k=>set.has(k),toggle(k,on){if(on)set.add(k);else set.delete(k)},add:k=>set.add(k),remove:k=>set.delete(k)
 },setAttribute:(k,v)=>attrs.set(k,String(v)),getAttribute:k=>attrs.get(k)??null,setAttributeNS:(_,k,v)=>attrs.set(k,v),addEventListener:(k,fn)=>events[k]=fn};
}
function fixture(platform='android',mode='quick'){
 const hero=node('hero'),feed=node('hero-feed-focus'),full=node('tv-quick-fullscreen',['is-hidden']),status=node('player-status',['is-hidden']),video=node('hero-video'),shell=node('shell'),sidebar=node('sidebar'),label=node('label'),use=node('use');
 const card=node('tv-quick-control-settings',['is-hidden']),settingStatus=node('tv-quick-control-state'),quick=node('quick'),classic=node('classic');
 quick.setAttribute('data-mode','quick');classic.setAttribute('data-mode','classic');card.querySelectorAll=()=>[quick,classic];feed.querySelector=k=>k==='use'?use:label;video.setAttribute('src','synthetic-test');video.paused=false;video.ended=false;
 const nodes=new Map([hero,feed,full,status,video,card,settingStatus].map(n=>[n.id,n]));
 const document={activeElement:feed,getElementById:id=>nodes.get(id)};
 let focused=0,saves=true;
 const c=vm.createContext({androidShell:platform==='android',webosShell:platform==='webos',desktopShell:platform==='desktop',
  playbackPreferences:{tv_control_mode:mode},shell,document,isPlaybackPage:()=>true,applicationInBackground:false,applicationHidden:()=>false,
  detailModalOpen:false,actorWorksOpen:false,confirmOpen:false,playerOptionsOpen:false,discussionOpen:false,playbackCommandMenuOpen:false,
  scanModalOpen:()=>false,supportModalOpen:false,coreConnectionModalOpen:false,accountCountryModalOpen:false,accountKeypadOpen:()=>false,
  rankFilterOpen:false,detailCastOpen:false,aiSearchModalOpen:()=>false,endRecommendations:{isOpen:()=>false},activePlayback:{started:true},
  uiText:(_key,fallback)=>fallback,goFocus(n){document.activeElement=n;focused++;},savePlaybackPreferences:()=>saves
 });
 vm.runInContext(slice('tvQuickControlsSupported','scheduleControlsHide'),c);
 vm.runInContext(slice('initTvQuickControlSettings','initRecommendationAutoCinemaSettings'),c);
 return {c,hero,feed,full,status,video,shell,sidebar,label,use,card,quick,classic,settingStatus,document,focused:()=>focused,failSave(){saves=false}};
}
test('only Android and webOS non-cinema playback has the original play anchor and a visible extra shortcut',()=>{
 for(const platform of ['android','webos','desktop','preview']){
  const f=fixture(platform);f.c.syncTvQuickControls();f.c.initTvQuickControlSettings();
  const tv=platform==='android'||platform==='webos';
  assert.equal(f.c.tvQuickControlsVisible(),tv);
  assert.equal(f.full.classList.contains('is-hidden'),!tv);
  assert.equal(f.card.classList.contains('is-hidden'),!tv);
  if(tv){assert.equal(f.quick.getAttribute('aria-pressed'),'true');assert.equal(f.feed.getAttribute('aria-label'),'暂停');assert.equal(f.use.getAttribute('href'),'#icon-pause');}
 }
});
test('pause, explicit clear, buffering, full screen, modal and other focus never leave stale shortcut focus',()=>{
 const f=fixture();f.c.syncTvQuickControls();
 f.video.paused=true;f.c.syncTvQuickControls();assert.equal(f.label.textContent,'播放');assert.equal(f.use.getAttribute('href'),'#icon-play');
 f.document.activeElement=f.full;f.status.classList.add('is-loading');f.c.syncTvQuickControls();
 assert.equal(f.full.classList.contains('is-hidden'),true);assert.equal(f.document.activeElement,f.feed);assert.equal(f.focused(),1);
 f.status.classList.remove('is-loading');f.c.syncTvQuickControls();assert.equal(f.c.tvQuickControlsVisible(),true);
 f.shell.classList.add('is-controls-hidden');f.c.syncTvQuickControls();assert.equal(f.c.tvQuickControlsVisible(),false);assert.equal(f.feed.getAttribute('aria-label'),'当前推荐短剧');
 f.shell.classList.remove('is-controls-hidden');f.c.syncTvQuickControls();assert.equal(f.c.tvQuickControlsVisible(),true);
 f.document.activeElement=f.full;f.shell.classList.add('is-cinema');f.c.syncTvQuickControls();assert.equal(f.document.activeElement,f.feed);assert.equal(f.c.tvQuickControlsVisible(),false);
 f.shell.classList.remove('is-cinema');f.document.activeElement=f.sidebar;f.c.syncTvQuickControls();assert.equal(f.c.tvQuickControlsVisible(),false);
 f.document.activeElement=f.feed;f.c.syncTvQuickControls();f.document.activeElement=f.full;f.c.playerOptionsOpen=true;f.c.syncTvQuickControls();
 assert.equal(f.full.classList.contains('is-hidden'),true);assert.equal(f.document.activeElement,f.full,'must not steal a modal focus handoff');
});
test('classic mode immediately hides shortcuts; new mode is selected by default, failed save rolls back',()=>{
 for (const platform of ['android','webos']){
  const f=fixture(platform);f.c.initTvQuickControlSettings();f.c.syncTvQuickControls();
  f.classic.events.click();assert.equal(f.c.playbackPreferences.tv_control_mode,'classic');assert.equal(f.classic.getAttribute('aria-pressed'),'true');assert.equal(f.c.tvQuickControlsVisible(),false);
  f.quick.events.click();assert.equal(f.c.playbackPreferences.tv_control_mode,'quick');assert.equal(f.c.tvQuickControlsVisible(),true);
  f.failSave();f.classic.events.click();assert.equal(f.c.playbackPreferences.tv_control_mode,'quick');assert.equal(f.quick.getAttribute('aria-pressed'),'true');assert.match(f.settingStatus.textContent,/保存/);
 }
});
test('default and saved preference are restored using the native-backed JSON without affecting desktop',()=>{
 const restore=slice('restorePlaybackPreferences','cancelDiagnosticRead');
 for(const platform of ['android','webos','desktop'])for(const stored of [undefined,'quick','classic']){
  const pref={};const saved=JSON.stringify(stored?{tv_control_mode:stored}:{});
  const c=vm.createContext({playbackPreferences:pref,androidShell:platform==='android',webosShell:platform==='webos',desktopShell:platform==='desktop',
   window:{HongguoTVPreferences:{read:()=>saved}},localStorage:{getItem:()=>saved},playbackSpeeds:[1],
   HongguoEpisodePrefetchSettings:{normalize:()=> 'range',supports:()=>true},episodePrefetchPlatform:()=>platform,
   normalizeDanmakuRegion:()=> 'current',normalizeDanmakuSize:()=>100,normalizeDanmakuOpacity:()=>100,
   document:{getElementById:()=>({}),querySelector:()=>({classList:{toggle(){}}})},tvQuickControlsSupported:()=>platform!=='desktop',
   playbackSpeedAvailable:()=>true,savePlaybackPreferences(){},setPlaybackMuted(){},updateDanmakuButton(){},updatePlaybackControls(){}});
  vm.runInContext(restore,c);c.restorePlaybackPreferences();
  assert.equal(pref.tv_control_mode,platform==='desktop'?undefined:stored==='classic'?'classic':'quick');
 }
});
test('the shortcut is a feed-zone route only, the existing footer and full screen back remain unchanged',()=>{
 assert.match(html,/id="hero-feed-focus"/);assert.match(html,/id="tv-quick-fullscreen"/);assert.match(html,/class="tv-quick-fullscreen is-hidden"/);
 assert.equal((html.match(/data-action="fullscreen" /g)||[]).length,1,'do not hijack existing footer fullscreen icon lookup');
 assert.match(source,/feed: '\.hero-feed-focus, #tv-quick-fullscreen'/);
 assert.match(source,/current\.id === 'tv-quick-fullscreen' && direction === 'left'/);
 assert.match(source,/current\.id === 'hero-feed-focus' && direction === 'right'/);
 assert.match(source,/zoneOf\(current\) === 'feed' && pageMode\(\) === 'player' && \(direction === 'up' \|\| direction === 'down'\)/);
 assert.match(css,/\.tv-shell:not\(\.desktop-shell\) \.app-shell:not\(\.is-cinema\):not\(\.is-controls-hidden\)/);
});

test('TV shortcuts hide only painted labels, preserving the original circle placement and accessible names',()=>{
 assert.match(css,/\.tv-quick-label\s*\{\s*visibility:\s*hidden;\s*pointer-events:\s*none;\s*margin-top:\s*8px;/);
 assert.match(css,/\.tv-quick-fullscreen\s*\{\s*\n?\s*position:\s*absolute;\s*z-index:\s*5;\s*top:\s*50%;/);
 assert.match(html,/id="tv-quick-fullscreen"[^>]*aria-label="全屏"/);
 const f=fixture();f.c.syncTvQuickControls();
 assert.equal(f.feed.getAttribute('aria-label'),'暂停');f.video.paused=true;f.c.syncTvQuickControls();assert.equal(f.feed.getAttribute('aria-label'),'播放');
});

test('browsing suppression survives buffering and repeated control refresh without clearing the ordinary controls',()=>{
 for(const platform of ['android','webos']){
  const f=fixture(platform);f.c.syncTvQuickControls();f.document.activeElement=f.full;
  f.c.setTvQuickControlsSuppressed(true);assert.equal(f.document.activeElement,f.feed);assert.equal(f.c.tvQuickControlsVisible(),false);
  assert.equal(f.shell.classList.contains('is-controls-hidden'),false);
  f.status.classList.add('is-loading');f.c.syncTvQuickControls();f.status.classList.remove('is-loading');
  for(let i=0;i<5;i++)f.c.syncTvQuickControls();assert.equal(f.c.tvQuickControlsVisible(),false);
  f.c.setTvQuickControlsSuppressed(false);assert.equal(f.c.tvQuickControlsVisible(),true);
 }
});
