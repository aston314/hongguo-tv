const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
require('./helpers/app-text.cjs');
const source = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'), 'utf8');
const slice = (a,b) => source.slice(source.indexOf('  function '+a+'('), source.indexOf('  function '+b+'('));
function progress() {
  const c=vm.createContext({activePlayback:null,entry:null});
  vm.runInContext('function libraryEntry(){return entry}'+slice('detailEpisodeNumber','currentDetailEpisode'),c);
  return c;
}
test('selector highlights live playback even while history still refers to an earlier episode',()=>{
  const c=progress();c.entry={episode:4};c.activePlayback={item:{series_id:'100'},episode:205};
  assert.equal(c.detailEpisodeNumber({series_id:'100',episode_count:222}),205);
});
test('another series never borrows the playing episode, and completed history highlights the last watched episode',()=>{
  const c=progress();c.entry={episode:5,completed:true};c.activePlayback={item:{series_id:'200'},episode:205};
  assert.equal(c.detailEpisodeNumber({series_id:'100',episode_count:222}),5);
  c.entry=null;assert.equal(c.detailEpisodeNumber({series_id:'100',episode_count:222}),1);
  c.entry={episode:300};assert.equal(c.detailEpisodeNumber({series_id:'100',episode_count:222}),222);
});
test('delayed detail results focus the current episode only while the opening focus is still owned',()=>{
  const target={episode:205};const c=vm.createContext({detailFocusPending:true,detailTab:'episodes',document:{activeElement:{id:'detail-tab-episodes'}},currentDetailEpisode:()=>target,goFocus:n=>c.focused=n});
  vm.runInContext(slice('focusLoadedDetailEpisode','renderDetail'),c);
  c.focusLoadedDetailEpisode();assert.equal(c.focused,target);assert.equal(c.detailFocusPending,false);
  c.focused=null;c.detailFocusPending=true;c.document.activeElement.id='detail-close';c.focusLoadedDetailEpisode();assert.equal(c.focused,null);
  c.document.activeElement.id='detail-tab-episodes';c.detailFocusPending=false;c.focusLoadedDetailEpisode();assert.equal(c.focused,null);
  c.detailFocusPending=true;c.detailTab='series';c.focusLoadedDetailEpisode();assert.equal(c.focused,null);
});
test('episode-grid Up reaches the episodes tab and tab Down returns to the highlighted episode',()=>{
  const tab={id:'detail-tab-episodes'},close={id:'detail-close'},episode={episode:205};
  const c=vm.createContext({detailTab:'episodes',zoneOf:n=>n.zone,moveGrid:()=>null,currentDetailEpisode:()=>episode,firstVisible:()=>null,document:{getElementById:id=>id===tab.id?tab:close,querySelector:()=>tab}});
  vm.runInContext(slice('moveModalFrom','moveFrom'),c);
  assert.equal(c.moveModalFrom({zone:'episodes'},'up'),tab);
  assert.equal(c.moveModalFrom({zone:'detailTabs'},'down'),episode);
  assert.equal(c.moveModalFrom({zone:'modalActions',id:'detail-close'},'down'),tab);
});
test('icon-only actions retain readable names and counts for both saved states',()=>{
  const button={pressed:'false',count:'70.6万',getAttribute:()=>button.pressed,querySelector:()=>({textContent:button.count}),setAttribute:(key,value)=>button.label=value};
  const c=vm.createContext({document:{querySelector:()=>button}});vm.runInContext(slice('updateActionLabel','currentVideoLiked'),c);
  c.updateActionLabel('favorite');assert.equal(button.label,'收藏 · 70.6万');
  button.pressed='true';c.updateActionLabel('favorite');assert.equal(button.label,'已收藏 · 70.6万');
  button.count='1.5万';c.updateActionLabel('like');assert.equal(button.label,'已点赞 · 1.5万');
  c.updateActionLabel('comment');assert.equal(button.label,'评论 · 1.5万');
});

test('episode jumps group by actual episode numbers, not the advertised total',()=>{
  const c=vm.createContext({});
  vm.runInContext(slice('episodeRangeGroups','episodeRangeForIndex'),c);
  const groups = c.episodeRangeGroups(Array.from({length:222},(_,i)=>({index:i+1})));
  const plain = value=>JSON.parse(JSON.stringify(value));
  assert.equal(groups.length,12);
  assert.deepEqual(plain(groups[0]),{start:1,first:1,end:20});
  assert.deepEqual(plain(groups[10]),{start:201,first:201,end:220});
  assert.deepEqual(plain(groups[11]),{start:221,first:221,end:222});
  assert.deepEqual(plain(c.episodeRangeGroups([{index:42},{index:2},{index:41},{index:2},{index:0},{index:'bad'}])),[
    {start:1,first:2,end:20},{start:41,first:41,end:42}
  ]);
  assert.equal(c.episodeRangeGroups([]).length,0);
  assert.deepEqual(plain(c.episodeRangeGroups([{index:20}])),[{start:1,first:20,end:20}]);
});

test('long-grid toolbar jumps focus without starting playback; short and empty results clear stale groups',()=>{
  function node(id) {
    const classes = new Set();
    let children = [];
    return {id,dataset:{},attributes:{},listeners:{},scrollLeft:0,
      classList:{add:v=>classes.add(v),remove:v=>classes.delete(v),contains:v=>classes.has(v),toggle:(v,on)=>on?classes.add(v):classes.delete(v)},
      setAttribute(k,v){this.attributes[k]=v},addEventListener(k,v){this.listeners[k]=v},
      appendChild(v){children.push(v)},get children(){return children},
      set innerHTML(v){children=[]},getBoundingClientRect(){return {left:0,right:100}}
    };
  }
  const strip=node('detail-episode-ranges'), jumps=node('detail-episode-jumps');
  const episodes=Array.from({length:82},(_,i)=>({dataset:{index:String(i)}}));
  const context=vm.createContext({
    document:{
      getElementById:id=>id===strip.id?strip:jumps,
      querySelectorAll:()=>strip.children,
      createElement:()=>node('')
    },
    firstVisible(selector){
      if(jumps.classList.contains('is-hidden'))return null;
      let match=selector.match(/data-(range-start|index)="(\d+)"/);
      return match && (match[1]==='range-start'?strip.children.find(n=>n.dataset.rangeStart===match[2]):episodes[Number(match[2])]) || null;
    },
    detailEpisodeNumber:()=>63,goFocus:target=>context.focused=target,
    uiText:(_,fallback,args)=>fallback.replace('{start}',args.start).replace('{end}',args.end)
  });
  vm.runInContext(slice('episodeRangeGroups','focusLoadedDetailEpisode'),context);
  context.renderDetailEpisodeJumps({episodes:episodes.map((_,i)=>({index:i+1})),episode_count:200});
  assert.equal(jumps.classList.contains('is-hidden'),false);
  assert.deepEqual(strip.children.map(n=>n.textContent),['1–20','21–40','41–60','61–80','81–82']);
  assert.equal(strip.children[3].attributes['aria-pressed'],'true');
  assert.equal(strip.children[4].attributes['aria-label'],'跳转到第81–82集');
  strip.children[2].listeners.click();
  assert.equal(context.focused,episodes[40]);
  context.selectEpisodeRange(41);
  assert.equal(strip.children[2].attributes['aria-pressed'],'true');
  assert.equal(strip.children[3].attributes['aria-pressed'],'false');
  context.renderDetailEpisodeJumps({episodes:[{index:1}],episode_count:100});
  assert.equal(jumps.classList.contains('is-hidden'),true);
  assert.equal(strip.children.length,0);
  context.renderDetailEpisodeJumps({episodes:[]});
  assert.equal(strip.children.length,0);
});

test('long episode grid makes the range strip and locate-current shortcut reachable with D-pad',()=>{
  const tab={id:'detail-tab-episodes'},close={id:'detail-close'},locate={id:'detail-locate-episode',zone:'episodeJumps'};
  const range={dataset:{rangeStart:'61'},zone:'episodeJumps'};
  const episode={dataset:{index:'62'},zone:'episodes'};
  const first={dataset:{index:'60'},zone:'episodes'};
  const c=vm.createContext({detailTab:'episodes',zoneOf:n=>n.zone,moveGrid:()=>null,currentDetailEpisode:()=>episode,
    episodeRangeFirst:()=>first,episodeRangeForIndex:()=>range,
    moveWithinZone:(_,current,direction)=>direction==='left'?locate:null,
    firstVisible:s=>s==='#detail-locate-episode'?locate:s==='.detail-episode-range.is-active'?range:null,
    document:{getElementById:id=>id===tab.id?tab:close,querySelector:()=>tab}});
  vm.runInContext(slice('moveModalFrom','moveFrom'),c);
  assert.equal(c.moveModalFrom({zone:'detailTabs'},'down'),locate);
  assert.equal(c.moveModalFrom(locate,'right'),range);
  assert.equal(c.moveModalFrom(locate,'down'),episode);
  assert.equal(c.moveModalFrom(locate,'up'),tab);
  assert.equal(c.moveModalFrom(range,'down'),first);
  assert.equal(c.moveModalFrom(range,'up'),locate);
  assert.equal(c.moveModalFrom(episode,'left'),range);
  assert.equal(c.moveModalFrom(episode,'up'),range);
});

test('new episode controls use translated labels without introducing a playback action',()=>{
  const html=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/index.html'),'utf8');
  const locateButton = html.match(/<button[^>]*id="detail-locate-episode"[^>]*>[\s\S]*?<\/button>/)[0];
  assert.match(locateButton, /<use href="#icon-target" xlink:href="#icon-target"/);
  assert.match(locateButton, /class="action-button-label"[^>]*data-i18n="ui\.locateCurrentEpisode"/);
  assert.match(html,/id="detail-episode-ranges"[^>]*data-i18n-aria-label="ui.episodeRanges"/);
  assert.match(source,/getElementById\('detail-locate-episode'\).addEventListener\('click', function \(\) \{ goFocus\(currentDetailEpisode\(\)\); \}/);
  const c=vm.createContext({});
  for(const locale of ['zh-CN','zh-TW','ja-JP']){
    vm.runInContext(fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/locales/'+locale+'.js'),'utf8'),c);
    assert.ok(c.HongguoLocales[locale]['ui.locateCurrentEpisode']);
    assert.ok(c.HongguoLocales[locale]['ui.episodeRanges']);
    assert.match(c.HongguoLocales[locale]['ui.episodeRangeLabel'],/\{start\}.*\{end\}/);
  }
});
