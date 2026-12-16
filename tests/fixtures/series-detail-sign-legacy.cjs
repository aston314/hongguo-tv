'use strict';
// Executed unchanged in the actual webOS Node 0.12 and 8 runtimes by CI.
var assert = require('assert'), crypto = require('crypto'), querystring = require('querystring');
require('../../webos/service/runtime-compat');
var sign = require('../../webos/service/series-detail-sign');
var passport = require('../../webos/service/passport-sign');
var values = { aid: '8662', device_id: '123', iid: '456', version_name: '7.3.5.32', os_version: '16', device_type: '25053RT47C', channel: 'update_64', custom: '中文 / +&', _rticket: 'stale' };
var original = JSON.stringify(values), body = Buffer.from('{"series_id":"9000000000000000001"}');
var signed = sign('/novel/player/multi_video_detail/preload/v1', 'POST', values, body, 1800000000000);
assert.strictEqual(JSON.stringify(values), original);
var parsed = querystring.parse(signed.query), parts = signed.query.split('&');
assert.strictEqual(parsed.custom, values.custom);
assert.strictEqual(parsed.device_id, '123');
assert.strictEqual(parsed.iid, '456');
assert.strictEqual(parsed.version_name, values.version_name);
assert(Number(parsed._rticket) >= 1800000000000 && Number(parsed._rticket) < 1800000001024);
assert.strictEqual(parts.pop().indexOf('_rticket='), 0);
assert.deepEqual(parts, parts.slice().sort());
assert.strictEqual(signed.headers['X-Gorgon'], undefined);
assert.strictEqual(signed.headers['X-SS-STUB'], crypto.createHash('md5').update(body).digest('hex').toUpperCase());
assert.strictEqual(passport.branch(signed.query, body, 1800000000).iv & 15, 12);
var medusa = Buffer.from(signed.headers['X-Medusa'], 'base64');
assert.strictEqual((medusa.readUInt32LE(0) ^ 1800000000) >>> 0, 5);
assert(signed.headers['X-Helios']);
var single = sign('/novel/player/video_detail/v1/', 'POST', values, body, 1800000000000);
assert(single && single.headers['X-Helios']);
assert.strictEqual(single.headers['X-Gorgon'], undefined);
assert.strictEqual(single.headers['X-SS-STUB'], signed.headers['X-SS-STUB']);
assert.strictEqual(passport.branch(single.query, body, 1800000000).iv & 15, 12);
[
  ['GET', '/novel/player/multi_video_detail/preload/v1'],
  ['POST', '/novel/player/multi_video_detail/preload/v1/extra'],
  ['GET', '/novel/player/video_detail/v1/'],
  ['POST', '/novel/player/video_detail/v1'],
  ['POST', '/novel/player/video_detail/v1/extra'],
  ['POST', '/passport/mobile/sms_login/'],
  ['POST', '/reading/bookapi/bookshelf/video/update/v'],
  ['POST', '/novel/articleapi/do_action/v1/'],
  ['POST', '/novel/player/album_detail/v1/'],
  ['POST', '/novel/player/multi_video_model/player/v1']
].forEach(function (request) {
  assert.strictEqual(sign(request[1], request[0], values, body, 1800000000000), null);
});
console.log(process.version + ': metadata V5 and endpoint isolation PASS');
