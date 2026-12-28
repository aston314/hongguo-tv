const {test}=require('node:test');
const assert=require('node:assert/strict');
const provider=require('../webos/service/provider');
const id='7690163276214176792';
const nested={video_data:[{video_detail:{series_id:id,series_title:'测试剧',episode_cnt:12}}]};
test('webOS discovery uses dynamic server context and continues on advancing false-more pages',async()=>{
 const calls=[];
 const read=async(path,method,query,body,policy)=>{
  calls.push({path,method,query,body,policy});
  if(calls.length===1)return {code:0,data:{tab_item:[{tab_type:99},{tab_type:16,client_template:7,bottom_unlimited:true,bookstore_id:'7650476689721409598',version_tag:'v2',session_id:'s1',cell_data:[{cell_id_str:'7650476176527343678',cell_data:[nested]}]}]}};
  return {code:0,data:{has_more:false,next_offset:6,session_id:'s2',cell_view:{cell_data:[nested]}}};
 };
 const first=await provider.recommend({channel:'16'},read);
 assert.equal(first.feed_mode,'cell');assert.equal(first.items[0].series_id,id);assert.equal(first.has_more,true);
 const second=await provider.recommend({channel:'16',feed_mode:first.feed_mode,feed_cell:first.feed_cell,feed_plan:first.feed_plan,feed_version:first.feed_version,session_id:first.session_id,shown:id},read);
 assert.equal(second.has_more,true);assert.equal(second.next_offset,6);assert.equal(second.session_id,'s2');
 assert.equal(calls[0].path,'/reading/bookapi/bookmall/tab/v1/');assert.equal(calls[0].query.version_code,'74332');assert.equal(calls[0].policy.signatureVersion,'7.4.3.32');
 assert.equal(calls[1].path,'/reading/bookapi/bookmall/cell/change/v1/');assert.equal(calls[1].query.version_tag,'v2');assert.equal(calls[1].query.filter_ids,id);
});
test('webOS categories use independent real/comic discovery without hot ranking',async()=>{
 for(const [channel,scene,genre] of [['36','comic_series','comic_series'],['39','default','short_play']]){
  const result=await provider.recommend({channel,offset:'24',shown:id,session_id:'old'},async(path,method,query,body)=>{
   assert.equal(path,'/reading/distribution/category/landpage/v/');assert.equal(method,'POST');assert.equal(body.req_scene,scene);assert.deepEqual(body.select_items.genre,[genre]);assert.deepEqual(body.select_items.sort,[]);assert.equal(body.filter_ids,id);assert.equal(body.offset,24);
   return {code:0,data:{has_more:true,next_offset:48,session_id:'new',video_data:[nested.video_data[0].video_detail]}};
  });
  assert.equal(result.items[0].series_id,id);assert.equal(result.has_more,true);assert.equal(result.next_offset,48);
 }
});
test('webOS durable history is isolated by account and source and survives service restart',()=>{
 const os=require('os'),fs=require('fs'),path=require('path'),{spawnSync}=require('child_process');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'recommendation-store-'));
 const providerPath=require.resolve('../webos/service/provider');
 const code=`const p=require(${JSON.stringify(providerPath)});const id='7690163276214176792';const ch=process.argv[1],owner=process.argv[2];p.recommend({channel:ch},async()=>({code:0,data:{tab_item:[{tab_type:16,cell_data:[{video_data:[{video_detail:{series_id:id,series_title:'fixture',episode_cnt:4}}]}]}]}}),owner).then(r=>{console.log(r.items.length);p.closeCache()}).catch(e=>{console.error(e);process.exitCode=1})`;
 function run(owner){const r=spawnSync(process.execPath,['-e',code,'16',owner],{encoding:'utf8',env:{...process.env,HONGGUO_WEBOS_DATA_DIR:dir},timeout:10000});assert.equal(r.status,0,r.stderr);return r.stdout.trim();}
 try{assert.equal(run('account:12345678'),'1');assert.equal(run('account:12345678'),'0');assert.equal(run('account:12345679'),'1');
 const saved=JSON.parse(fs.readFileSync(path.join(dir,'recommendation-recent.json'),'utf8'));assert.equal(saved.length,2);assert.deepEqual(saved[0].ids,[id]);assert.equal(Object.keys(saved[0]).length,2);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
