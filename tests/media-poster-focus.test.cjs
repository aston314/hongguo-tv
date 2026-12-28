const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'),'utf8');
const css=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.css'),'utf8');
const helper=source.slice(source.indexOf('  function revealMediaPosterFocus('),source.indexOf('  function zoneOf('));
const classes=['catalog-card','search-result-card','new-card','library-card','end-recommendation-card','follow-card','related-card','actor-work-card'];
function fixture(cls,x,y){
 const scroll={scrollTop:100,scrollLeft:100,scrollHeight:1000,scrollWidth:1200,clientHeight:300,clientWidth:400,clientTop:0,clientLeft:0,parentElement:null,getBoundingClientRect:()=>({top:0,left:0,bottom:300,right:400})};
 const node={parentElement:scroll,classList:{contains:n=>n===cls},getBoundingClientRect:()=>({top:y-scroll.scrollTop,bottom:y+160-scroll.scrollTop,height:160,left:x-scroll.scrollLeft,right:x+100-scroll.scrollLeft,width:100})};
 const ctx=vm.createContext({window:{getComputedStyle:()=>({overflowX:'auto',overflowY:'auto'})}});vm.runInContext(helper,ctx);return {scroll,node,run:()=>ctx.revealMediaPosterFocus(node)};
}
test('poster focus reserves legacy scrollport clearance at both horizontal and vertical edges',()=>{
 for(const cls of classes){let f=fixture(cls,95,95);f.run();assert.equal(f.scroll.scrollTop,85,cls);assert.equal(f.scroll.scrollLeft,85,cls);f=fixture(cls,405,260);f.run();assert.equal(f.scroll.scrollTop,130,cls);assert.equal(f.scroll.scrollLeft,115,cls);}
 const row=fixture('rank-row',95,95);row.run();assert.equal(row.scroll.scrollTop,100);assert.equal(row.scroll.scrollLeft,100);
});
test('all media card types use a single artwork-only transform and preserve reduced motion',()=>{
 for(const cls of classes){const art=cls==='catalog-card'?'catalog-card-artwork':'drama-poster';const selector='.'+cls+'.is-focused > .'+art;assert.ok(css.includes(selector),cls);}
 assert.match(css,/transform:scale\(1\.02\); box-shadow:0 0 0 1px #111217,0 0 0 4px #fff/);
 assert.match(css,/@media \(prefers-reduced-motion: reduce\)/);
 assert.doesNotMatch(css,/\.catalog-card[^{}]*\{[^{}]*scale\(1\.035\)/);
});
