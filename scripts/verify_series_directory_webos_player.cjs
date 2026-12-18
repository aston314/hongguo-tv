'use strict';

if (process.env.HONGGUO_LIVE_SERIES_DIRECTORY !== '1') {
  console.log('webOS player-batch live verification: skipped (opt-in)');
  process.exit(0);
}

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const {EventEmitter} = require('node:events');
const originalRequest = https.request.bind(https);
const oldPaths = new Set([
  '/novel/player/multi_video_detail/preload/v1',
  '/novel/player/video_detail/v1/'
]);
const forced = Object.create(null);
https.request = function (options) {
  const pathname = String(options && options.path || '').split('?')[0];
  if (oldPaths.has(pathname)) {
    forced[pathname] = (forced[pathname] || 0) + 1;
    const request = new EventEmitter();
    request.write = function () {};
    request.destroy = function (error) {
      process.nextTick(function () { request.emit('error', error || new Error('closed')); });
    };
    request.end = function () {
      process.nextTick(function () {
        const response = new EventEmitter();
        response.statusCode = 502;
        response.headers = {};
        request.emit('response', response);
        process.nextTick(function () { response.emit('end'); });
      });
    };
    return request;
  }
  return originalRequest(options);
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-webos-player-directory-'));
process.env.HONGGUO_WEBOS_CACHE_DIR = root;
process.env.HONGGUO_WEBOS_DATA_DIR = root;
require('../webos/service/runtime-compat');
const provider = require('../webos/service/provider');

(async function () {
  try {
    const detail = await provider.detail('7712778124802411582');
    if (forced['/novel/player/multi_video_detail/preload/v1'] !== 1 ||
        forced['/novel/player/video_detail/v1/'] !== 1) {
      throw new Error('legacy directory routes were not both forced to HTTP 502');
    }
    if (detail.title !== '大乾烽商录' || detail.episodes.length !== 419 ||
        detail.vid_list.length !== 419 || !/^[0-9]{1,32}$/.test(detail.vid_list[1])) {
      throw new Error('player-batch fallback returned an incomplete directory');
    }
    console.log(JSON.stringify({
      result: 'PASS',
      title: detail.title,
      episodes: detail.episodes.length,
      legacy_preload_http_502: forced['/novel/player/multi_video_detail/preload/v1'],
      legacy_single_http_502: forced['/novel/player/video_detail/v1/'],
      player_batch_fallback: 'complete ordered directory'
    }));
  } catch (error) {
    console.error(JSON.stringify({result: 'FAIL', code: error.code || 'LIVE_DIRECTORY_FAILED'}));
    process.exitCode = 1;
  } finally {
    https.request = originalRequest;
    provider.closeCache();
    fs.rmSync(root, {recursive: true, force: true});
  }
})();
