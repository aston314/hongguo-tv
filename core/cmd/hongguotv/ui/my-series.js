(function(root,factory){var api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.HongguoMySeries=api;})(typeof window==='object'?window:this,function(){
  'use strict';
  var TTL=6*60*60*1000, ERROR_TTL=20*60*1000, DAY=24*60*60*1000;
  // A negative lookup is useful evidence, but not permanent: a reserved drama
  // can acquire another season later. Revisit negatives daily or on explicit refresh.
  function interval(record,last,now){
    if(record.errorAt)return ERROR_TTL;
    if(record.items.length>=2)return TTL;
    return DAY;
  }
  function isDue(record,last,now){return !record||now-(record.errorAt||record.checked||0)>=interval(record,last,now);}
  function valid(id){return typeof id==='string'&&/^[1-9][0-9]*$/.test(id);}
  function reservations(items){
    var map=Object.create(null);
    (items||[]).forEach(function(item){if(item&&valid(item.series_id))map[item.series_id]=item;});
    return map;
  }
  // Only a complete traversal of both official personal-reservation lists
  // can establish that a season has not been reserved. Never use history.
  function readReservations(read){
    var all=[],totals=Object.create(null);
    function mode(which){
      var seen=Object.create(null),pages=0,key=which==='online'?'online_total_count':'offline_total_count';
      function page(offset,session){
        if(++pages>64)return Promise.reject(Error('reservation page limit'));
        return read(which,offset,session).then(function(result){
          if(!result||!Array.isArray(result.items))throw Error('incomplete reservations');
          ['online_total_count','offline_total_count'].forEach(function(k){
            if(result[k]===undefined)return;
            if(typeof result[k]!=='number'||!isFinite(result[k])||result[k]<0)throw Error('invalid reservation count');
            // Live personal-reservation API supplies totals on the first page
            // only, then emits zero placeholders on continuation pages.
            // Keep the first-page truth; final unique-count and cursor checks
            // still reject partial, duplicated or changing lists.
            if(offset>0&&result[k]===0)return;
            if(totals[k]!==undefined&&totals[k]!==result[k])throw Error('reservation totals changed');
            totals[k]=result[k];
          });
          result.items.forEach(function(item){
            if(!item||!valid(item.series_id))throw Error('invalid reservation identity');
            var identity=valid(item.reservation_id)?'reservation:'+item.reservation_id:'series:'+item.series_id;
            if(seen[identity])throw Error('duplicate reservation');
            seen[identity]=true;all.push(item);
          });
          if(result.has_more){
            var next=Number(result.next_offset);
            if(!result.items.length||!isFinite(next)||next<=offset)throw Error('reservation cursor stalled');
            return page(next,result.session_id||session);
          }
          if(Object.keys(seen).length!==totals[key])throw Error('incomplete reservation count');
        });
      }
      return page(0,'');
    }
    return mode('online').then(function(){return mode('upcoming');}).then(function(){
      var ids=Object.create(null);
      all.forEach(function(item){var identity=valid(item.reservation_id)?'reservation:'+item.reservation_id:'series:'+item.series_id;if(ids[identity])throw Error('reservation moved during reading');ids[identity]=true;});
      return all;
    });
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
    var watched=reservations(entries),out=Object.create(null);
    Object.keys(records||{}).forEach(function(id){var r=records[id];if(r&&(watched[id]||(r.items||[]).some(function(x){return watched[x.series_id];})))out[id]=r;});
    return out;
  }
  function freshest(records,id){
    var found=null;Object.keys(records||{}).forEach(function(key){var r=records[key];if(key===id||has(r.items||[],id)){if(!found||r.checked>found.record.checked)found={key:key,record:r};}});return found;
  }
  function candidates(entries,records,now,force){
    var watched=reservations(entries),list=[],covered=Object.create(null),byID=Object.create(null);
    Object.keys(records||{}).forEach(function(key){var r=records[key],ids=[key].concat((r.items||[]).map(function(x){return x.series_id;}));ids.forEach(function(id){if(!byID[id]||r.checked>byID[id].record.checked)byID[id]={key:key,record:r};});});
    Object.keys(watched).forEach(function(id){
      var f=byID[id],r=f&&f.record,last=Number(watched[id].publish_time)||0,known=!!(r&&r.items.length>=2);
      if(force||isDue(r,last,now))list.push({id:id,key:f&&f.key||id,time:r&&r.checked||0,last:last,known:known,priority:known?0:!r?(watched[id].is_multi_season||Number(watched[id].season_index)>0?1:2):r.errorAt?4:3});
    });
    // Known series first, then explicit multi-season hints and unchecked reservations.
    // Expired negatives and failures cannot starve unchecked reservations.
    list.sort(function(a,b){return a.priority-b.priority||(a.known||a.priority>2?a.time-b.time:0)||b.last-a.last||a.id.localeCompare(b.id);});
    return list.filter(function(x){if(covered[x.key])return false;covered[x.key]=true;return true;});
  }
  function due(entries,records,now,force){return candidates(entries,records,now,force).map(function(x){return x.id;});}
  function knownRefresh(entries,records,now){return candidates(entries,records,now,true).filter(function(x){return x.known;}).map(function(x){return x.id;});}
  function manualRefresh(entries,records,now){return due(entries,records,now,true);}
  function batch(entries,records,now){
    var all=candidates(entries,records,now,false),known=all.filter(function(x){return x.known;}),other=all.filter(function(x){return !x.known;});
    // Reserve discovery slots even when many known series expire together.
    var selected=known.slice(0,other.length?2:8);
    selected=selected.concat(other.slice(0,8-selected.length));
    if(selected.length<8&&other.length)selected=selected.concat(known.slice(2,2+8-selected.length));
    return selected.map(function(x){return x.id;});
  }
  function stillDue(records,id,last,now){var f=freshest(records,id);return isDue(f&&f.record,last,now);}
    function groups(entries,records,excluded){
    var booked=reservations(entries),reservedIDs=Object.create(null),used=Object.create(null),out=[];
    (entries||[]).forEach(function(item){if(item&&item.reservation_id)reservedIDs[item.reservation_id]=true;});
    Object.keys(records||{}).sort(function(a,b){return records[b].checked-records[a].checked;}).forEach(function(key){
      var r=records[key],items=r.items||[];
      if(r.errorAt||items.length<2||items.some(function(x){return used[x.series_id];}))return;
      var seen=items.filter(function(x){return booked[x.series_id]||reservedIDs[x.reservation_id];});
      if(!seen.length)return;
      items.forEach(function(x){used[x.series_id]=true;});
      // Only later seasons with official season numbers. Earlier seasons,
      // same-season duplicates, currently reserved items and disabled
      // episodes do not get labeled as missed reservations.
      var earliest=seen.reduce(function(n,x){return x.season_index>0?Math.min(n,x.season_index):n;},Infinity);
      if(!isFinite(earliest))return;
      var missing=items.filter(function(x){return x.season_index>earliest&&!booked[x.series_id]&&!reservedIDs[x.reservation_id]&&!x.reserved&&!(excluded&&excluded(x))&&(x.playable||x.upcoming);});
      if(!missing.length)return;
      var available=missing.filter(function(x){return x.playable;}),upcoming=missing.filter(function(x){return x.upcoming;});
      var target=available[0]||upcoming[0],anchor=seen.filter(function(x){return x.season_index>0&&x.season_index<target.season_index;}).pop()||seen[0];
      out.push({key:items[0].series_id,cover:items[0],anchor:anchor,target:target,state:available.length?'new':'waiting',count:items.length,availableCount:available.length,upcomingCount:upcoming.length});
    });
    return out.sort(function(a,b){return (a.state==='new'?0:1)-(b.state==='new'?0:1)||a.target.season_index-b.target.season_index||a.key.localeCompare(b.key);});
  }
  function storeResult(records,id,items,now){
    var prior=freshest(records,id);if(items.length<2&&prior&&prior.record.items.length>=2){prior.record.errorAt=now;return;}
    // Replace overlapping verified snapshots; do not let stale siblings
    // reintroduce an obsolete membership or duplicate a group.
    Object.keys(records).forEach(function(k){if(k===id||has(records[k].items||[],id)||items.some(function(x){return has(records[k].items||[],x.series_id);}))delete records[k];});
    records[id]={items:items.length>=2?items:[],checked:now,errorAt:0};
  }
  function storeFailure(records,id,now){var f=freshest(records,id);if(f)f.record.errorAt=now;else records[id]={items:[],checked:0,errorAt:now};}
  function load(raw,owner){
    try{var p=JSON.parse(raw||'null');if(!p||p.owner!==owner||!p.records)return Object.create(null);var out=Object.create(null);Object.keys(p.records).forEach(function(id){if(!valid(id))return;var r=p.records[id];if(!r||!Array.isArray(r.items))return;var items=validate(r.items.map(compact).filter(Boolean));out[id]={items:items.length>=2?items:[],checked:Number(r.checked)||0,errorAt:Number(r.errorAt)||0};});return out;}catch(e){return Object.create(null);}
  }
  return {reservations:reservations,readReservations:readReservations,resolve:resolve,prune:prune,due:due,batch:batch,knownRefresh:knownRefresh,manualRefresh:manualRefresh,stillDue:stillDue,groups:groups,storeResult:storeResult,storeFailure:storeFailure,load:load};
});
