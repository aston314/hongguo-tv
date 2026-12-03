'use strict';

var v5 = require('./playback-v5-sign');

// Only this public metadata POST needs V5. Keep every existing query field
// and the exact transmitted body; unrelated Passport requests stay unchanged.
function sign(pathname, method, values, body, stamp) {
  if (method !== 'POST' || pathname !== '/novel/player/multi_video_detail/preload/v1') return null;
  var keys = Object.keys(values).filter(function (key) { return key !== '_rticket'; }).sort();
  keys.push('_rticket');
  return v5.signKeys(values, body, stamp, keys);
}

module.exports = sign;
