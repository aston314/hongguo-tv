'use strict';
var assert = require('assert'), querystring = require('querystring');
require('../../webos/service/runtime-compat');
var player = require('../../webos/service/series-directory-player');
var built = player.build({
  deviceID: '7100000000000001',
  installID: '7100000000000002',
  cdid: '11111111-1111-4111-8111-111111111111',
  openudid: '2222222222222222',
  cookies: { install_id: '7100000000000002', ttreq: 'guest' }
}, '9000000000000000001', 1800000000000);
var query = querystring.parse(built.url.split('?')[1]);
var body = JSON.parse(built.body.toString('utf8'));
assert.strictEqual(built.path, '/novel/player/multi_video_detail/player/v1');
assert.strictEqual(built.method, 'POST');
assert.strictEqual(query.series_id, undefined);
assert.strictEqual(query.ts, '1800000000');
assert(Number(query._rticket) >= 1800000000000 && Number(query._rticket) < 1800000001000);
assert.strictEqual(body.series_id, '9000000000000000001');
assert.strictEqual(body.dr_scene, 'player');
assert.strictEqual(built.headers['X-Gorgon'], undefined);
assert(built.headers['X-Helios']);
assert(built.headers['X-Medusa']);
assert(built.headers.Cookie.indexOf('ttreq=guest') >= 0);
console.log(process.version + ': registered player-batch signature PASS');
