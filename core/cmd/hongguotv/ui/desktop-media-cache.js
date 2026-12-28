(function(root,factory){
  'use strict';
  var api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.HongguoDesktopMediaCache=api;
}(typeof window!=='undefined'?window:this,function(){
  'use strict';
  function format(bytes){
    var n=Math.max(0,Number(bytes)||0);
    return n>=1073741824?(n/1073741824).toFixed(2)+' GiB':(n/1048576).toFixed(1)+' MiB';
  }
  function create(win){
    var doc=win.document,card=doc.getElementById('desktop-media-cache-settings'),busy=false;
    var cfg=win.HongguoDesktop,enabled=!!(cfg&&cfg.platform!=='preview'&&card),status=null,preferences=null;
    if(!enabled)return {refresh:function(){}};
    function t(key,text,params){return win.HongguoI18n&&win.HongguoI18n.t?win.HongguoI18n.t(key,params,text):text;}
    function node(id){return doc.getElementById(id);}
    function bridge(){return win.go&&win.go.main&&win.go.main.desktopApp;}
    function message(text){node('desktop-cache-state').textContent=text;}
    function render(){
      if(!status||!preferences)return;
      node('desktop-cache-used').textContent=format(status.disk_bytes);
      node('desktop-cache-directory').textContent=status.directory||'—';
      var pending=preferences.configured&&preferences.configured!==status.directory;
      node('desktop-cache-pending-row').classList.toggle('is-hidden',!pending);
      node('desktop-cache-pending').textContent=pending?preferences.configured:'';
    }
    function request(clear){
      return win.fetch('/api/v1/playback/media-cache',clear?{method:'POST',headers:{'X-Hongguo-Cache-Action':'clear-idle'}}:{method:'GET'}).then(function(resp){
        if(!resp.ok)throw new Error('unavailable');return resp.json();
      }).then(function(value){if(!value||!value.ok)throw new Error('unavailable');status=value;});
    }
    function readPreferences(){
      var app=bridge();if(!app||!app.GetMediaCacheSettings)throw new Error('unavailable');
      return Promise.resolve(app.GetMediaCacheSettings()).then(function(raw){
        var value=JSON.parse(raw);
        if(!value.ok)throw new Error('unavailable');preferences=value;
      });
    }
    function finish(action){
      render();
      if(preferences&&status&&preferences.configured!==status.directory)message(t('cache.pendingRestart','重启应用后使用新目录，旧目录闲置缓存将自动回收。'));
      else if(action==='clear')message(t('cache.cleared','已清理闲置视频缓存，正在使用的缓存已保留。'));
      else if(status&&status.previous_bytes>0)message(t('cache.remaining','正在使用或等待自动回收的旧缓存：{size}',{size:format(status.previous_bytes)}));
      else message('');
    }
    function operate(action){
      if(busy)return Promise.resolve(false);
      busy=true;card.setAttribute('aria-busy','true');message(t('cache.busy','正在处理缓存…'));
      var cancelled=false;
      return Promise.resolve().then(function(){
        if(action==='choose'||action==='reset'){
          var app=bridge(),method=action==='choose'?'ChooseMediaCacheDirectory':'ResetMediaCacheDirectory';
          if(!app||!app[method])throw new Error('unavailable');
          return Promise.resolve(app[method]()).then(function(raw){
            var value=JSON.parse(raw);if(!value.ok)throw new Error('unavailable');
            cancelled=!!value.cancelled;
          });
        }
      }).then(function(){
        if(cancelled){message('');return false;}
        return Promise.all([request(action==='clear'),readPreferences()]).then(function(){finish(action);return true;});
      }).catch(function(){message(t('cache.failed','暂时无法读取或管理缓存，请重试。'));return false;}).then(function(result){busy=false;card.setAttribute('aria-busy','false');return result;});
    }
    card.classList.remove('is-hidden');
    ['clear','choose','reset','refresh'].forEach(function(action){node('desktop-cache-'+action).addEventListener('click',function(){operate(action);});});
    return {refresh:function(){return operate('refresh');},operate:operate};
  }
  return {create:create,format:format};
}));
