(function(root,factory){var api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.HongguoMySeries=api;})(typeof window==='object'?window:this,function(){
  'use strict';
  var TTL=6*60*60*1000, ERROR_TTL=20*60*1000;
  function valid(id){return typeof id==='string'&&/^[1-9][0-9]*$/.test(id);}
  function history(entries){
    var map=Object.create(null);
    (entries||[]).forEach(function(e){var id=e&&e.drama&&e.drama.series_id;if(valid(id)&&Number(e.last_played_at)>0&&(!map[id]||map[id].last_played_at<e.last_played_at))map[id]=e;});
    return map;
  }
  function compact(item){
    if(!item||!valid(item.series_id))return null;
    return {series_id:item.series_id,title:String(item.title||''),cover:String(item.cover||''),cover_fallback:String(item.cover_fallback||''),season_index:Math.max(0,Number(item.season_index)||0),label:String(item.label||''),episode_count:Math.max(0,Number(item.episode_count)||0),upcoming:item.upcoming===true,playable:item.playable===true&&item.upcoming!==true,reservation_id:valid(item.reservation_id)?item.reservation_id:'',reserved:item.reserved===true};
  }
  function rows(result){
    if(!result||!Array.isArray(result.items))throw Error('invalid series catalog');
    if(result.source&&['related-seasons','related-no-seasons','official','plan','webos-plan'].indexOf(result.source)<0)throw Error('unverified catalog');
    var seen=Object.create(null);
    return result.items.map(compact).filter(function(x){if(!x||seen[x.series_id])return false;seen[x.series_id]=true;return true;});
  }
  function has(items,id){return items.some(function(x){return x.series_id===id;});}
  function chronological(a,b){var aa=a.season_index||999999,bb=b.season_index||999999;return aa-bb||a.series_id.localeCompare(b.series_id);}
  function validate(items){
    var seasons=Object.create(null);
    items.forEach(function(item){var index=item.season_index;if(index>0&&seasons[index]&&seasons[index]!==item.series_id)throw Error('conflicting season identities');if(index>0)seasons[index]=item.series_id;});
    return items.slice().sort(chronological);
  }
  // Some official same-IP responses omit the requested season; require one
  // reciprocal catalog to confirm its membership before creating a group.
  function resolve(id,fetch){
    return fetch(id).then(function(result){
      var items=rows(result);
      if(!items.length||has(items,id))return validate(items);
      var sibling=items.filter(function(x){return x.playable;})[0]||items[0];
      return fetch(sibling.series_id).then(function(reciprocal){
        var next=rows(reciprocal);if(!has(next,id))throw Error('unconfirmed reciprocal series');
        var merged=items.slice();next.forEach(function(x){if(!has(merged,x.series_id))merged.push(x);});
        return validate(merged);
      });
    });
  }
  function prune(records,entries){
    var watched=history(entries),out=Object.create(null);
    Object.keys(records||{}).forEach(function(id){var r=records[id];if(r&&(watched[id]||(r.items||[]).some(function(x){return watched[x.series_id];})))out[id]=r;});
    return out;
  }
  function freshest(records,id){
    var found=null;Object.keys(records||{}).forEach(function(key){var r=records[key];if(key===id||has(r.items||[],id)){if(!found||r.checked>found.record.checked)found={key:key,record:r};}});return found;
  }
  function due(entries,records,now,force){
    var watched=history(entries),list=[],covered=Object.create(null),byID=Object.create(null);
    Object.keys(records||{}).forEach(function(key){var r=records[key],ids=[key].concat((r.items||[]).map(function(x){return x.series_id;}));ids.forEach(function(id){if(!byID[id]||r.checked>byID[id].record.checked)byID[id]={key:key,record:r};});});
    Object.keys(watched).forEach(function(id){var f=byID[id],r=f&&f.record;if(force||!r||now-(r.errorAt||r.checked||0)>=(r.errorAt?ERROR_TTL:TTL))list.push({id:id,key:f&&f.key||id,time:r&&r.checked||0,last:watched[id].last_played_at});});
    // A known series needs only one refresh, even if many seasons were watched.
    list.sort(function(a,b){return a.time-b.time||b.last-a.last||a.id.localeCompare(b.id);});
    return list.filter(function(x){if(covered[x.key])return false;covered[x.key]=true;return true;}).map(function(x){return x.id;});
  }
  function completed(entry,item){var total=Number(item.episode_count||entry&&entry.drama&&entry.drama.episode_count)||0;return !!(entry&&total>0&&Number(entry.episode)>=total);}
  function nextEpisode(entry,item){if(!entry||!entry.episode)return 1;return entry.completed&&!completed(entry,item)?Number(entry.episode)+1:Number(entry.episode);}
  function groups(entries,records){
    var watched=history(entries),used=Object.create(null),out=[];
    Object.keys(records||{}).sort(function(a,b){return records[b].checked-records[a].checked;}).forEach(function(key){
      var r=records[key],items=r.items||[];
      if(items.length<2||items.some(function(x){return used[x.series_id];}))return;
      var seen=items.filter(function(x){return watched[x.series_id];});if(!seen.length)return;
      items.forEach(function(x){used[x.series_id]=true;});
      var anchor=seen.slice().sort(function(a,b){return watched[b.series_id].last_played_at-watched[a.series_id].last_played_at;})[0];
      var maxSeason=seen.reduce(function(n,x){return Math.max(n,x.season_index||0);},0);
      var fresh=items.filter(function(x){return x.playable&&!watched[x.series_id]&&maxSeason>0&&x.season_index>maxSeason;})[0];
      var resume=seen.filter(function(x){return x.playable&&!completed(watched[x.series_id],x);}).sort(function(a,b){return watched[b.series_id].last_played_at-watched[a.series_id].last_played_at;})[0];
      var unwatched=items.filter(function(x){return x.playable&&!watched[x.series_id];})[0];
      var waiting=items.filter(function(x){return x.upcoming;})[0];
      var state=r.errorAt?'failed':fresh?'new':resume?'progress':unwatched?'available':waiting?'waiting':items.every(function(x){return x.playable&&completed(watched[x.series_id],x);})?'complete':'unavailable';
      var target=fresh||resume||unwatched||waiting||anchor;
      out.push({key:items[0].series_id,cover:items[0],anchor:anchor,target:target,state:state,count:items.length,episode:resume&&nextEpisode(watched[resume.series_id],resume)||0,last:watched[anchor.series_id].last_played_at});
    });
    var order={new:0,progress:1,available:2,waiting:3,failed:4,unavailable:5,complete:6};
    return out.sort(function(a,b){return order[a.state]-order[b.state]||b.last-a.last||a.key.localeCompare(b.key);});
  }
  function storeResult(records,id,items,now){
    var prior=freshest(records,id);if(items.length<2&&prior&&prior.record.items.length>=2){prior.record.errorAt=now;return;}
    // Replace overlapping verified snapshots; do not let stale siblings
    // reintroduce an obsolete membership or duplicate a group.
    Object.keys(records).forEach(function(k){if(k===id||has(records[k].items||[],id)||items.some(function(x){return has(records[k].items||[],x.series_id);}))delete records[k];});
    records[id]={items:items,checked:now,errorAt:0};
  }
  function storeFailure(records,id,now){var f=freshest(records,id);if(f)f.record.errorAt=now;else records[id]={items:[],checked:0,errorAt:now};}
  function load(raw,owner){
    try{var p=JSON.parse(raw||'null');if(!p||p.owner!==owner||!p.records)return Object.create(null);var out=Object.create(null);Object.keys(p.records).forEach(function(id){if(!valid(id))return;var r=p.records[id];if(!r||!Array.isArray(r.items))return;out[id]={items:validate(r.items.map(compact).filter(Boolean)),checked:Number(r.checked)||0,errorAt:Number(r.errorAt)||0};});return out;}catch(e){return Object.create(null);}
  }
  return {history:history,resolve:resolve,prune:prune,due:due,groups:groups,storeResult:storeResult,storeFailure:storeFailure,load:load,completed:completed,nextEpisode:nextEpisode};
});
