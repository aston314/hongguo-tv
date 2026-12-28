const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const createAccount=require('../webos/service/account');
const id='7690163276214176792',owner='1234567890123456';
function fixture(t) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hongguo-follow-fixture-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'account.json'),JSON.stringify({version:1,profile:{uid:owner,name:'fixture'},session:{device_id:'1234567890123456789',install_id:'1234567890123456788',device:{cdid:'12345678',openudid:'fixture'},cookies:{sessionid:'fixture',passport_csrf_token:'fixture-csrf'},token:'fixture-token',registered:true}}));
 const state={writes:0,present:false,mode:'normal',calls:[]};
 const direct={video:{video_id:id,common:{title:'合成剧目'},expand:{episode_cnt:12,latest_watched_vid_index:4}}};
 const album={album:{album_id:'7650476176527343678',album_name:'合成合集',album_video_list:[{video_id:'12345678',expand:{series_id:id}}]}};
 function response(value){return Promise.resolve({status:200,headers:{},body:Buffer.from(JSON.stringify(value))})}
 const transport=(url,method,headers,body)=>{
  const u=new URL(url); state.calls.push([u.pathname,method]);
  assert(headers['X-Reading-Request']);assert.equal(headers['X-Tt-Passport-Csrf-Token'],'fixture-csrf');
  if(u.pathname==='/novel/articleapi/relation/get_user_action/v1/'){
   assert.equal(u.hostname,'api5-normal-sinfonlineb.fqnovel.com');assert.equal(u.searchParams.get('action_channel'),'9');assert.equal(u.searchParams.get('cursor_str'),'0');
   if(state.mode==='invalid')return response({code:0,data:{mix_data:[]}});
   return response({code:0,data:{mix_data:state.mode==='album'?[album]:state.present?[direct]:[],comment_list_info:{has_more:false}}});
  }
  assert.equal(u.pathname,'/novel/articleapi/do_action/v1/');assert.equal(u.hostname,'api5-normal-lq.fqnovel.com');
  const value=JSON.parse(body.toString());assert.equal(value.object_id,id);assert.equal(value.object_type,10);assert([34,35].includes(value.action_type));state.writes++;
  return response({code:0,data:{}});
 };
 return {dir,state,open:()=>createAccount({dataDir:dir,requestBuffer:transport})};
}
test('real phone-follow contract, album references are not direct memberships',async t=>{
 const f=fixture(t),a=f.open();
 f.state.present=true;
 const page=await a.follow({});assert.equal(page.items[0].series_id,id);assert.equal(page.items[0].latest_watched_episode,4);assert.equal(page.items[0].following_update,true);
 f.state.mode='album';const p=await a.follow({});assert.equal(p.items[0].series_id,id);assert.equal(p.items[0].follow_album_id,'7650476176527343678');assert.equal(p.items[0].following_update,false);assert.equal(await a.followMembership(id),false);
 f.state.mode='invalid';assert.equal(await a.followMembership(id),null);
});
test('unconfirmed change persists across service restart and never automatically replays POST',async t=>{
 const f=fixture(t);let a=f.open();
 await assert.rejects(a.setFollow(id,true),/尚未确认/);assert.equal(f.state.writes,1);
 a=f.open();await assert.rejects(a.setFollow(id,true),/尚未确认/);assert.equal(f.state.writes,1);
 f.state.present=true;const result=await a.setFollow(id,true);assert.equal(result.confirmed,true);assert.equal(f.state.writes,1);
 const saved=JSON.parse(fs.readFileSync(path.join(f.dir,'accounts',owner,'follow-attempts.json'),'utf8'));assert.deepEqual(saved,{});
});
