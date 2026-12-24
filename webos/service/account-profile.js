// Optional account display metadata. Never used to authenticate a session.
(function () {
  'use strict';
  var url = require('url');
  function map(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  function text(value) { return typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim() : ''; }
  function placeholder(name) { return !name || name === '红果用户' || /^用户[0-9]{5,}$/.test(name); }
  function avatar(value) {
    var s = typeof value === 'string' ? value.trim() : '', parsed;
    try { parsed = url.parse(s); } catch (error) { return ''; }
    return s.length <= 4096 && parsed.protocol === 'https:' && parsed.hostname && !parsed.auth && !/[\\\s]/.test(s) ? s : '';
  }
  function extract(payload, uid) {
    var data = map(payload && payload.data), ugc = map(data.ugc_user), user = map(data.user_info);
    var candidates = [map(ugc.base_info), map(user.base_info), user, map(data.profile), map(data.author_info), data];
    var mismatch = [ugc].concat(candidates).some(function (candidate) {
      return ['user_id_str', 'user_id'].some(function (key) { return Object.prototype.hasOwnProperty.call(candidate, key) && String(candidate[key]) !== uid; });
    });
    var result = { name: '', avatar: '' };
    if (mismatch) return result;
    candidates.forEach(function (candidate) {
      ['user_name', 'screen_name', 'name', 'nickname'].forEach(function (key) {
        var name = text(candidate[key]);
        if (name.length <= 256 && name && (!result.name || placeholder(result.name) && !placeholder(name))) result.name = name;
      });
      ['user_avatar', 'expand_user_avatar', 'avatar_url', 'expand_avatar_url', 'avatar'].forEach(function (key) {
        if (!result.avatar) result.avatar = avatar(candidate[key]);
      });
    });
    return result;
  }
  function merge(current, incoming) {
    var next = Object.assign({}, current);
    if (incoming.name && (!placeholder(incoming.name) || placeholder(next.name))) next.name = incoming.name;
    if (incoming.avatar) next.avatar = incoming.avatar;
    return next;
  }
  function bounded(request, timeout) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('profile timeout')); }, timeout);
      Promise.resolve().then(request).then(function (value) { clearTimeout(timer); resolve(value); }, function (error) { clearTimeout(timer); reject(error); });
    });
  }
  function fetchProfile(request, uid, current, timeout) {
    var incoming = { name: '', avatar: '' };
    function read(path, query) {
      if (!current()) return Promise.resolve();
      return bounded(function () { return request(path, query); }, timeout || 4000).then(function (payload) {
        if (!current() || String(payload && payload.code) !== '0' || payload.error_code && String(payload.error_code) !== '0' || map(payload.data).error_code && String(payload.data.error_code) !== '0') return;
        var more = extract(payload, uid);
        if (!placeholder(incoming.name)) more.name = '';
        if (incoming.avatar) more.avatar = '';
        incoming = merge(incoming, more);
      }).catch(function () {});
    }
    return read('/reading/user/info/v1/', {}).then(function () {
      if (current() && (placeholder(incoming.name) || !incoming.avatar)) return read('/reading/user/profile/get/v', { target_user_id: uid, user_id: uid });
    }).then(function () { return incoming; });
  }
  module.exports = { extract: extract, merge: merge, fetch: fetchProfile };
})();
