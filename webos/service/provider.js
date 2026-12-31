// Shared-protocol webOS provider. Playback-v5 signing includes separately
// attributed GPL-3.0-only components; see THIRD_PARTY_NOTICES.md.
(function () {
  'use strict';

  var fs = require('fs');
  var path = require('path');
  var crypto = require('crypto');
  var http = require('http');
  var https = require('https');
  var url = require('url');
  var URLConstructor = typeof URL === 'function' ? URL : url.URL;
  var querystring = require('querystring');
  var createAccount = require('./account');
  var creatorAlbum = require('./creator-album');
  var seriesDirectory = require('./series-directory');
  var relatedSeasons = require('./related-seasons');
  var passportSign = require('./passport-sign');
  var seriesDetailSign = require('./series-detail-sign');
  var createPlaybackIdentity = require('./playback-identity');
  var singleProfile = require('./single-playback-profile');
  var registeredSingleProfile = require('./single-registered-profile');
  var mobileV5 = require('./mobile-playback-v5');
  var sourceMemory = require('./playback-source-memory')();
  var networkDiagnostic = require('./network-diagnostic');
  var rangeMedia = require('./range-media');
  var createMediaCache = require('./media-cache');
  var audioMedia = require('./audio-media');
  var audioRange = require('./audio-range'), audioCancel = require('./audio-cancel');
  var playbackRepair = null;
  var playbackProfile = null;
  var profileIdentity = newPlaybackIdentity();

  var API_BASE = 'https://api5-normal-sinfonlineb.fqnovel.com';
  var WEB_BASE = 'https://hongguoduanju.com';
  var API_PATH = '/novel/player/multi_video_model/v1/';
  var VIDEO_TAB_BASE = 'https://api5-normal-sinfonlineb.fqnovel.com';
  var VIDEO_TAB_PATH = '/reading/bookapi/video_tab/multi_video_model/v1/';
  var APP_UA = 'com.phoenix.read/73532 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)';
  var PLAYBACK_UA = 'com.phoenix.read/71532 (Linux; U; Android 9; SM-N9860; Build/PQ3A.190705.10241111;tt-ok/3.12.13.20)';
  var FALLBACK_UA = 'com.phoenix.read/71332 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)';
  var MAX_JSON = 5 * 1024 * 1024;
  var MAX_MEDIA = 512 * 1024 * 1024;
  var MAX_PREFETCH_FULL_MEDIA = 16 * 1024 * 1024;
  var PREFETCH_WEAK_ETAG_THRESHOLD = 4;
  var WEAK_ETAG_HISTORY_TTL = 60000;
  var jobs = Object.create(null);
  var fullDownloads = Object.create(null);
  var rangeSources = Object.create(null);
  var weakEtagPrefetchHistory = Object.create(null);
  var speculativeFullReady = Object.create(null);
  var activeSpeculativeFull = null;
  var mediaStatus = Object.create(null);
  var audioJobs = Object.create(null), audioCache = [];
  var preparationReports = Object.create(null);
  var lastForegroundPreparation = null;
  var RANGE_PREPARATION_TTL = 120000;
  var cacheRoot = '';
  var mediaCache = null;
  var lastVideoModelDiagnostic = null;
  var playbackIdentityClosed = false;
  var playbackIdentity = newPlaybackIdentity();
  var registeredSingleIdentity = newRegisteredSingleIdentity();
  var mobileV5Identity = newPlaybackIdentity();
  var seriesDirectoryIdentity = newPlaybackIdentity(singleProfile);
  var seriesDirectoryPlayer = require('./series-directory-player');
  function newRegisteredSingleIdentity() { return createPlaybackIdentity(function (signal) {
    return registeredSingleProfile.register(function (target, method, headers, body, limit) { return requestBuffer(target,method,headers,body,limit,signal,8000); });
  }); }
  function newPlaybackIdentity(profile) {
    return createPlaybackIdentity(function (signal) {
      return createAccount.registerPlaybackDevice(function (target, method, headers, body, limit) {
        return requestBuffer(target, method, headers, body, limit, signal, 8000);
      }, profile);
    });
  }

  function fail(message, status, code, stage) { var error = new Error(message); error.code = code || 'PROVIDER_ERROR'; if (status) error.status = status; if (stage) error.stage = stage; return error; }
  function preparationCancelled() {
    var error = fail('播放准备已取消', 499, 'PLAYBACK_PREPARATION_CANCELLED');
    error.name = 'AbortError'; return error;
  }
  function transientVideoModelError(error) {
    if (!error) return false;
    if (error.code === 'VIDEO_MODEL_HTTP' || error.code === 'ACCOUNT_DEVICE') return [408, 425, 429, 500, 502, 503, 504].indexOf(Number(error.status)) >= 0;
    return ['VIDEO_MODEL_EMPTY', 'UPSTREAM_TIMEOUT', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ECONNRESET',
      'ECONNREFUSED', 'EPIPE', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN'].indexOf(error.code) >= 0;
  }
  function freshPlaybackRetryable(error) {
    if (error && error.code === 'VIDEO_MODEL_EMPTY') return !!error.videoModel && error.videoModel.http_status === 200;
    return transientVideoModelError(error);
  }
  function recoveryDelay(signal, delay) {
    return new Promise(function (resolve, reject) {
      var timer;
      if (!signal) { timer = setTimeout(resolve, Number(delay) || 250); return; }
      function aborted() { clearTimeout(timer); signal.removeEventListener('abort', aborted); reject(preparationCancelled()); }
      if (signal.aborted) { reject(preparationCancelled()); return; }
      signal.addEventListener('abort', aborted);
      timer = setTimeout(function () { signal.removeEventListener('abort', aborted); resolve(); }, Number(delay) || 250);
    });
  }
  function parseExactJSON(text) {
    var out = '', inString = false, escaped = false, i = 0;
    while (i < text.length) {
      var ch = text.charAt(i);
      if (inString) { out += ch; if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') inString = false; i++; continue; }
      if (ch === '"') { inString = true; out += ch; i++; continue; }
      if (ch === '-' || ch >= '0' && ch <= '9') { var start = i; while (i < text.length && /[0-9eE+.-]/.test(text.charAt(i))) i++; var token = text.slice(start, i); out += /^-?\d{16,}$/.test(token) ? JSON.stringify(token) : token; continue; }
      out += ch; i++;
    }
    return JSON.parse(out);
  }
  function mkdirp(directory, mode) {
    try { fs.mkdirSync(directory, mode); }
    catch (error) {
      if (error.code === 'EEXIST') { if (!fs.statSync(directory).isDirectory()) throw error; return; }
      if (error.code !== 'ENOENT') throw error;
      var parent = path.dirname(directory); if (parent === directory) throw error;
      mkdirp(parent, mode); fs.mkdirSync(directory, mode);
    }
  }
  function trim(value) { return String(value == null ? '' : value).replace(/^\s+|\s+$/g, ''); }
  function validID(value) { return /^[0-9]{1,32}$/.test(trim(value)); }
  function first() { var i; for (i = 0; i < arguments.length; i++) { if (trim(arguments[i])) return trim(arguments[i]); } return ''; }
  function number(value) { var n = Number(value); return isFinite(n) ? n : 0; }
  function bool(value) { return value === true || value === 1 || value === '1' || value === 'true'; }
  function stringArray(value) {
    if (!Array.isArray(value)) return [];
    return value.map(function (item) {
      if (item && typeof item === 'object') item = first(item.name, item.title, item.content);
      return trim(item);
    }).filter(Boolean);
  }

  function requestBuffer(target, method, headers, body, limit, signal, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var finished = false;
      function finish(error, value) {
        if (finished) return; finished = true;
        if (signal) signal.removeEventListener('abort', aborted);
        if (error) reject(error); else resolve(value);
      }
      function aborted() {
        var error = preparationCancelled(); finish(error);
        if (request) request.destroy(error);
      }
      if (signal && signal.aborted) { finish(preparationCancelled()); return; }
      var parsed = url.parse(target);
      var transport = parsed.protocol === 'http:' ? http : https;
      var options = {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
        path: parsed.path,
        method: method || 'GET',
        headers: headers || {},
        timeout: Math.max(1000, Number(timeoutMs) || 90000)
      };
      // Connection: close alone can still reuse an idle socket. These bounded
      // playback retries must start outside the shared agent's socket pool.
      if (headers && headers.Connection === 'close') options.agent = false;
      var request;
      try { request = transport.request(require('./upstream-tls')(options)); } catch (error) { finish(error); return; }
      if (signal) signal.addEventListener('abort', aborted);
      request.on('timeout', function () { request.destroy(fail('上游请求超时', undefined, 'UPSTREAM_TIMEOUT')); });
      request.on('error', function (error) { finish(error); });
      request.on('response', function (response) {
        response.on('error', function (error) { finish(error); });
        response.on('aborted', function () { var error = fail('上游响应中断', 502, 'ECONNRESET'); finish(error); });
        var chunks = [];
        var total = 0;
        response.on('data', function (chunk) {
          if (finished) return;
          total += chunk.length;
          if (limit && total > limit) {
            request.destroy(fail('上游响应超过大小限制'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', function () {
          finish(null, { status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) });
        });
      });
      if (body) request.write(body);
      request.end();
    });
  }

  function jsonRequest(target, method, body) {
    var raw = body == null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    var headers = {
      'User-Agent': APP_UA,
      Accept: 'application/json',
      'Accept-Encoding': 'identity'
    };
    if (raw) { headers['Content-Type'] = 'application/json; charset=utf-8'; headers['Content-Length'] = raw.length; }
    return requestBuffer(target, method || 'GET', headers, raw, MAX_JSON).then(function (response) {
      if (response.status < 200 || response.status >= 300) throw fail('红果接口 HTTP ' + response.status);
      var text = response.body.toString('utf8');
      if (!trim(text)) throw fail('红果接口返回空响应');
      try { return parseExactJSON(text); } catch (error) { throw fail('红果接口响应不是有效 JSON'); }
    });
  }

  // Signed JSON calls shared by the public metadata endpoints.  The webOS
  // service has no account manager, but public catalogue/metadata APIs still
  // use the same Passport envelope as video_model.  Keep the device identity
  // one-shot for every request, matching the upstream anti-replay behavior.
  function signedJSON(pathName, method, values, body, policy) {
    var raw = body == null ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body), 'utf8');
    var maxAttempts = policy && policy.attempts || 3;
    var attempt = 0;
    function next() {
      attempt++;
      var device = freshDevice();
      var stamp = Date.now();
      var params = appQuery(device);
      Object.keys(values || {}).forEach(function (key) { params[key] = String(values[key]); });
      params._rticket = String(stamp);
      var signed = seriesDetailSign(pathName, method || 'GET', params, raw, stamp) ||
        passportSign.sign(params, raw, stamp, device.deviceID, policy && policy.signatureVersion);
      var headers = signed.headers;
      headers['User-Agent'] = APP_UA;
      headers.Accept = 'application/json';
      headers['Accept-Encoding'] = 'identity';
      if (raw.length) {
        headers['Content-Type'] = 'application/json; charset=utf-8';
        headers['Content-Length'] = raw.length;
      }
      headers['X-XS-From-Web'] = '0'; headers['Sdk-Version'] = '2'; headers['X-SS-DP'] = '8662';
      headers['X-Tt-Store-Region'] = 'cn'; headers['X-Tt-Store-Region-Src'] = 'did';
      return requestBuffer((policy && policy.base || API_BASE) + pathName + '?' + signed.query, method || 'GET', headers, raw.length ? raw : null, MAX_JSON, policy && policy.signal, policy && policy.timeout).then(function (response) {
        if (response.status < 200 || response.status >= 300) throw fail('红果接口 HTTP ' + response.status);
        var text = response.body.toString('utf8');
        if (!trim(text)) {
          if (attempt < maxAttempts) return next();
          throw fail('红果接口返回空响应');
        }
        try { return parseExactJSON(text); } catch (error) { throw fail('红果接口响应不是有效 JSON'); }
      }).catch(function (error) {
        if (attempt < maxAttempts && /返回空响应/.test(String(error && error.message || error))) return next();
        throw error;
      });
    }
    return next();
  }

  function directoryRetryDelay(signal) {
    return new Promise(function (resolve, reject) {
      var timer;
      var finished = false;
      function finish(error) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', aborted);
        if (error) reject(error); else resolve();
      }
      function aborted() { finish(preparationCancelled()); }
      timer = setTimeout(function () {
        if (signal && signal.aborted || playbackIdentityClosed) finish(preparationCancelled());
        else finish();
      }, 300);
      if (signal) {
        signal.addEventListener('abort', aborted);
        if (signal.aborted) aborted();
      }
    });
  }

  function seriesPlayerDirectory(seriesID, signal, attempt) {
    attempt = attempt || 1;
    return seriesDirectoryIdentity.get(signal).then(function (device) {
      if (signal && signal.aborted || playbackIdentityClosed) throw preparationCancelled();
      var built = seriesDirectoryPlayer.build(device, seriesID);
      return requestBuffer(built.url, built.method, built.headers, built.body, 8 * 1024 * 1024, signal, 5000).then(function (response) {
        if (response.status < 200 || response.status >= 300) {
          throw fail('红果分集目录接口 HTTP ' + response.status, response.status, 'SERIES_DIRECTORY_HTTP');
        }
        if (!response.body.length) throw fail('红果分集目录接口返回空响应', 502, 'SERIES_DIRECTORY_EMPTY');
        try { return parseExactJSON(response.body.toString('utf8')); }
        catch (error) { throw fail('红果分集目录响应不是有效 JSON', 502, 'SERIES_DIRECTORY_RESPONSE'); }
      });
    }).catch(function (error) {
      if (signal && signal.aborted || playbackIdentityClosed || error.name === 'AbortError') throw preparationCancelled();
      var retryable = error.code === 'SERIES_DIRECTORY_EMPTY' || error.code === 'UPSTREAM_TIMEOUT' ||
        error.code === 'ECONNRESET' || error.code === 'ETIMEDOUT' ||
        error.code === 'SERIES_DIRECTORY_HTTP' && [408, 425, 429, 500, 502, 503, 504].indexOf(Number(error.status)) >= 0;
      if (!retryable || attempt >= 2) throw error;
      return directoryRetryDelay(signal).then(function () { return seriesPlayerDirectory(seriesID, signal, attempt + 1); });
    });
  }

  function publicJSON(pathName, values) {
    var query = [];
    Object.keys(values || {}).forEach(function (key) { query.push(querystring.escape(key) + '=' + querystring.escape(String(values[key]))); });
    return requestBuffer(WEB_BASE + pathName + (query.length ? '?' + query.join('&') : ''), 'GET', { 'User-Agent': 'Googlebot', Accept: 'application/json' }, null, MAX_JSON).then(function (response) {
      if (response.status < 200 || response.status >= 300) throw fail('官网 HTTP ' + response.status);
      var text = response.body.toString('utf8');
      if (!trim(text)) throw fail('官网接口返回空响应');
      try { return parseExactJSON(text); } catch (error) { throw fail('官网接口响应不是有效 JSON'); }
    });
  }

  function miniJSON(pathName, values) {
    var device = freshDevice();
    var stamp = Date.now();
    var params = appQuery(device);
    delete params._rticket;
    Object.keys(values || {}).forEach(function (key) { params[key] = String(values[key]); });
    params._rticket = String(stamp);
    var query = sortedQuery(params);
    var headers = miniSign(query, Buffer.alloc(0), stamp);
    headers['User-Agent'] = APP_UA;
    headers['X-XS-From-Web'] = '0'; headers['Sdk-Version'] = '2';
    headers.Accept = 'application/json';
    return requestBuffer(API_BASE + pathName + '?' + query, 'GET', headers, null, MAX_JSON).then(function (response) {
      if (response.status < 200 || response.status >= 300) throw fail('红果接口 HTTP ' + response.status);
      var text = response.body.toString('utf8');
      if (!trim(text)) throw fail('红果接口返回空响应');
      try { return parseExactJSON(text); } catch (error) { throw fail('红果接口响应不是有效 JSON'); }
    });
  }

  function sortedQuery(values) {
    var keys = Object.keys(values).sort();
    var out = [];
    keys.forEach(function (key) { out.push(querystring.escape(key) + '=' + querystring.escape(String(values[key]))); });
    return out.join('&');
  }

  function appQuery(device) {
    return {
      _rticket: String(Date.now()), ac: 'wifi', aid: '8662', app_name: 'novelread', channel: 'update_64',
      device_brand: 'Redmi', device_id: device.deviceID, device_platform: 'android', device_type: '25053RT47C',
      dpi: '520', iid: device.installID, language: 'zh', manifest_version_code: '73532', os: 'android',
      os_api: '36', os_version: '16', resolution: '1280*2772', ssmix: 'a', update_version_code: '73532',
      version_code: '73532', version_name: '7.3.5.32'
    };
  }

  function playbackQuery(device, stamp) {
    return {
      _rticket: String(stamp), ac: 'wifi', aid: '8662', app_name: 'novelread', channel: 'update_64', cdid: device.cdid,
      compliance_status: '0', device_brand: 'Redmi', device_id: device.deviceID, device_platform: 'android',
      device_type: '25053RT47C', dpi: '520', dragon_device_type: 'phone', host_abi: 'arm64-v8a', iid: device.installID,
      is_android_pad_screen: '0', language: 'zh', manifest_version_code: '71332', need_personal_recommend: '1',
      os: 'android', os_api: '36', os_version: '16', player_so_load: '1', pv_player: '71332',
      resolution: '1280*2772', ssmix: 'a', update_version_code: '71332', version_code: '71332', version_name: '7.1.3.32'
    };
  }

  function videoTabQuery(device, stamp, vid) {
    var query = playbackQuery(device, stamp);
    Object.assign(query, {
      player_so_load: '1',
      video_id: String(vid),
      video_id_type: '0',
      device_level: '1',
      need_all_video_definition: '1',
      need_mp4_align: '0',
      use_os_player: '0',
      video_platform: '1024',
      source: '0',
      from_video_id: ''
    });
    return query;
  }

  function randomID() {
    var bytes = crypto.randomBytes(16);
    var text = '';
    var i;
    for (i = 0; i < bytes.length; i++) text += String(bytes[i] % 10);
    return '1' + text.slice(1, 16);
  }
  function freshDevice() { return { deviceID: randomID(), installID: randomID(), cookies: {} }; }
  function playbackCookieHeader(cookies) {
    var allowed = { install_id: true, ttreq: true, 'store-region': true, 'store-region-src': true };
    return Object.keys(cookies || {}).filter(function (key) {
      return allowed[key] && trim(cookies[key]);
    }).sort().map(function (key) { return key + '=' + String(cookies[key]); }).join('; ');
  }
  function reverseBits(value) {
    var out = 0, i;
    for (i = 0; i < 8; i++) out |= ((value >> i) & 1) << (7 - i);
    return out;
  }
  function rotateNibble(value) { return ((value << 4) | (value >> 4)) & 255; }

  function miniSign(query, body, stamp) {
    var queryDigest = crypto.createHash('md5').update(query).digest();
    var bodyDigest = crypto.createHash('md5').update(body || '').digest();
    var payload = Buffer.alloc(20);
    queryDigest.copy(payload, 0, 0, 4);
    bodyDigest.copy(payload, 4, 0, 4);
    payload[12] = 0; payload[13] = 6; payload[14] = 11; payload[15] = 28;
    payload.writeUInt32BE(Math.floor(stamp / 1000), 16);
    var mask = Buffer.from('44b9b9d9a4aef9fca493aa757ca3c2c4a496938f', 'hex');
    var i;
    for (i = 0; i < 20; i++) payload[i] ^= mask[i];
    for (i = 0; i < 20; i++) payload[i] = reverseBits(rotateNibble(payload[i]) ^ payload[(i + 1) % 20]) ^ 0xff ^ 20;
    return {
      'X-Khronos': String(Math.floor(stamp / 1000)),
      'X-Gorgon': '8404401c0000' + payload.toString('hex'),
      'X-SS-STUB': bodyDigest.toString('hex').toUpperCase(),
      'X-SS-Req-Ticket': String(stamp)
    };
  }

  function bitCount(value) { var count = 0; while (value) { count++; value &= value - 1; } return count; }
  function base36(value) {
    if (value >= 48 && value <= 57) return value - 48;
    if (value >= 97 && value <= 122) return value - 97 + 10;
    if (value >= 65 && value <= 90) return value - 65 + 10;
    return -1;
  }
  function decodeSpade(value) {
    var raw;
    try { raw = Buffer.from(value, 'base64'); } catch (error) { raw = Buffer.alloc(0); }
    if (!raw.length) { try { raw = Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64'); } catch (ignored) {} }
    if (raw.length < 3 || raw.length > 1024) throw fail('spade_a 无效');
    var tagLength = (raw[0] ^ raw[1] ^ raw[2]) - 48;
    var length = raw.length - tagLength - 1;
    if (tagLength < 1 || length < 33 || length >= raw.length) throw fail('spade_a 结构无效');
    var seed = raw[raw.length - tagLength - 2] ^ raw[raw.length - tagLength - 1];
    var tag = Buffer.alloc(tagLength);
    var i;
    for (i = 0; i < tagLength; i++) tag[i] = raw[raw.length - tagLength + i] ^ seed;
    if (tag.toString() === 'app_v2' || tag.toString() === 'web_v2') throw fail('spade_a 格式不支持');
    var decoded = Buffer.alloc(length);
    var previous = [250, 85];
    for (i = 0; i < length; i++) {
      var current = raw[i + 1];
      decoded[i] = (previous[i % 2] ^ current) - 21 - bitCount(i) & 255;
      previous[i % 2] = current;
    }
    var keyLength = base36(decoded[0]);
    if (keyLength < 0 || keyLength >= 36 || length - keyLength - 1 !== 32) throw fail('spade_a 密钥载荷无效');
    var keyText = decoded.slice(1, 33).toString();
    if (!/^[0-9a-fA-F]{32}$/.test(keyText)) throw fail('CENC 密钥无效');
    return Buffer.from(keyText, 'hex');
  }

  function decodeModel(value) {
    if (typeof value === 'string') {
      try { return parseExactJSON(value); } catch (ignored) {}
    }
    return value;
  }
  function modelString(value) { if (typeof value === 'string') return trim(value); if (value == null) return ''; return String(value); }
  function modelRows(value) {
    if (Array.isArray(value)) return value;
    if (!value || typeof value !== 'object') return [];
    return Object.keys(value).map(function (key) { return value[key]; }).filter(function (row) { return row && typeof row === 'object'; });
  }
  function asMap(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : null; }

  function businessCode(envelope) {
    var code = envelope && (envelope.code == null ? envelope.Code : envelope.code);
    if (modelString(code)) return modelString(code);
    var data = asMap(envelope && envelope.data);
    return modelString(data && (data.code == null ? data.Code : data.code));
  }

  function videoTabEnvelope(vid, root) {
    var data = asMap(root && root.data);
    if (!data) return null;
    var rows = asMap(data.video_model_data) || data;
    var row = asMap(rows[String(vid)]);
    if (!row && data.video_model != null) row = data;
    if (!row) {
      Object.keys(rows).some(function (key) {
        var candidate = asMap(rows[key]);
        if (candidate && candidate.video_model != null) { row = candidate; return true; }
        return false;
      });
    }
    if (!row || row.video_model == null) return null;
    var model = decodeModel(row.video_model);
    return { code: 0, data: (function () { var out = {}; out[String(vid)] = { video_model: model }; return out; }()) };
  }

  // The v1.3.3 recovery must not accept a neighboring row or a direct model
  // convenience shape. The identity was consumed by the failed v5 POST, so a
  // wrong VID here must leave the original empty-response error intact.
  function videoTabEnvelopeExact(vid, root) {
    var data = asMap(root && root.data);
    if (!data) return null;
    var rows = asMap(data.video_model_data) || data;
    var row = asMap(rows[String(vid)]);
    if (!row || row.video_model == null) return null;
    var model = decodeModel(row.video_model);
    if (!model || typeof model !== 'object' || Array.isArray(model)) return null;
    return { code: 0, data: (function () { var out = {}; out[String(vid)] = { video_model: model }; return out; }()) };
  }

  function modelURL(raw, model) {
    if (!modelString(model.key_seed)) {
      if (/^https:\/\//i.test(raw)) return raw;
      try { return Buffer.from(raw, 'base64').toString(); } catch (ignored) { return ''; }
    }
    try {
      var seed = Buffer.from(modelString(model.key_seed), 'base64'), bytes = Buffer.from(raw, 'base64');
      if (!seed.length || bytes.length < 20 || bytes[0] !== 0xa8 || bytes[2] !== 1 || bytes[3] !== 0 || (bytes.length - 4) % 16) return '';
      var hash = crypto.createHash('sha512').update(seed).digest();
      var key = crypto.createHash('sha512').update(Buffer.concat([hash, Buffer.from('4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58', 'hex')])).digest();
      var decipher = crypto.createDecipheriv('aes-128-cbc', key.slice(0, 16), key.slice(16, 32));
      decipher.setAutoPadding(false);
      var plain = Buffer.concat([decipher.update(bytes.slice(4)), decipher.final()]);
      var pad = plain[plain.length - 1];
      if (pad >= 1 && pad <= 16 && pad <= plain.length) {
        for (var i = plain.length - pad; i < plain.length; i++) if (plain[i] !== pad) return '';
        plain = plain.slice(0, plain.length - pad);
      }
      return plain.toString().replace(/\x00+$/, '');
    } catch (ignoredKeySeed) { return ''; }
  }
  function modelOptions(optionModel) {
    var options = [];
    modelRows(optionModel.video_list).forEach(function (row) {
      var meta = row && row.video_meta || {};
      var encryption = row && row.encrypt_info || {};
      if (isByteVC2(row && row.codec_type || meta.codec_type)) return;
      var backup = row && row.backup_url_list;
      var raw = modelString(row && (row.main_url || row.backup_url || (Array.isArray(backup) && backup[0])));
      var mediaURL = modelURL(raw, optionModel);
      if (!/^https:\/\//i.test(mediaURL)) return;
      var key = null;
      var spade = modelString(encryption.spade_a || row.spade_a);
      if (spade) {
        try { key = decodeSpade(spade); } catch (ignoredKey) { return; }
      }
      if (!key && (row.encrypt === true || meta.encrypt === true)) return;
      var height = number(row && (row.vheight || row.height) || meta.vheight || meta.height);
      var definition = modelString(row && (row.quality_desc || row.definition) || meta.definition).match(/(\d{3,4})/);
      if (definition) height = Number(definition[1]);
      options.push({ url: mediaURL, key: key, height: height, quality: height > 0 ? String(height) + 'P' : '', duration: number(optionModel.video_duration) });
    });
    return options;
  }

  function isByteVC2(codec) { return /^(bytevc2|bvc2)$/i.test(String(codec || '')); }
  function onlyByteVC2(model) {
    var rows = modelRows(model.video_list);
    return rows.length > 0 && rows.every(function (row) { return isByteVC2(row && row.codec_type || row && row.video_meta && row.video_meta.codec_type); });
  }
  function sameFallbackVideo(reference, candidate) {
    var a = modelString(reference.video_id), b = modelString(candidate.video_id);
    var x = Number(reference.video_duration), y = Number(candidate.video_duration);
    return !(a && b && a !== b) && !(x > 0 && y > 0 && Math.abs(x - y) > 0.5);
  }
  function fallbackCodecURL(raw, codec) {
    var at = raw.indexOf('?'), base = at < 0 ? raw : raw.slice(0, at), query = at < 0 ? '' : raw.slice(at + 1);
    var parts = query ? query.split('&').filter(function (part) {
      var key = part.split('=')[0];
      try { key = decodeURIComponent(key.replace(/\+/g, ' ')); } catch (ignored) {}
      return key !== 'codec_type' && key !== 'force_codec';
    }) : [];
    // Preserve the raw signed query, including encoding and parameter order.
    return base + '?' + parts.concat([codec]).join('&');
  }
  function compatibleModel(model, signal) {
    if (modelRows(model.video_list).length && !onlyByteVC2(model)) return Promise.resolve(model);
    var fallback = fallbackAPI(model.fallback_api);
    if (!fallback) return Promise.resolve(model);
    return fallbackModel(fallback, signal, 0).then(function (original) {
      if (!sameFallbackVideo(model, original)) {
        if (onlyByteVC2(model)) return model;
        throw fail('fallback_api 分集或时长不匹配', 502, 'FALLBACK_API_MISMATCH', 'fallback_api');
      }
      if (!onlyByteVC2(original)) return original;
      var codecs = ['codec_type=1', 'codec_type=0&force_codec=h264', 'codec_type=3'];
      function next(index) {
        if (signal && signal.aborted) throw preparationCancelled();
        if (index >= codecs.length) return original;
        return fallbackModel(fallbackCodecURL(fallback, codecs[index]), signal, 0).then(function (candidate) {
          if (signal && signal.aborted) throw preparationCancelled();
          if (sameFallbackVideo(model, candidate) && sameFallbackVideo(original, candidate) && modelOptions(candidate).length) return candidate;
          return next(index + 1);
        }, function (error) {
          if (signal && signal.aborted || error && error.name === 'AbortError') throw preparationCancelled();
          if (error && error.code === 'FALLBACK_API_REJECTED') throw error;
          return next(index + 1);
        });
      }
      return next(0);
    }, function (error) {
      // Failure of the extra ByteVC2 fallback must leave the original source
      // sequence available. Business rejection and cancellation still stop.
      if (signal && signal.aborted || error && (error.name === 'AbortError' || error.code === 'FALLBACK_API_REJECTED') || !onlyByteVC2(model)) throw error;
      return model;
    });
  }

  function optionsFromVideoModel(vid, model, signal, stage, recordDiagnostic) {
    var label = stage === 'video_tab' ? 'video_tab' : 'multi_video_model';
    model = decodeModel(model);
    if (!model || typeof model !== 'object') throw fail(label + ' 未返回所选分集的视频数据', 502, 'VIDEO_MODEL_MISSING', label);
    return compatibleModel(model, signal).catch(function (error) {
      if (typeof recordDiagnostic === 'function') recordDiagnostic({ stage: 'fallback_api', code: error && error.code || 'FALLBACK_API_ERROR' });
      throw error;
    }).then(function (optionModel) {
      var options = modelOptions(optionModel);
      if (!options.length) throw fail(label + ' 没有可播放清晰度', 502, 'VIDEO_MODEL_NO_QUALITY', label);
      if (typeof recordDiagnostic === 'function') recordDiagnostic({
        code: stage === 'video_tab' ? 'VIDEO_TAB_OK' : 'VIDEO_MODEL_OK',
        quality_count: options.length,
        qualities: options.map(function (option) { return option.quality; }).filter(Boolean)
      });
      return options;
    });
  }

  function optionsFromEnvelope(vid, envelope, signal, stage, recordDiagnostic) {
    var code = businessCode(envelope);
    if (code && code !== '0') throw fail(stage + ' 拒绝了播放请求（' + code + '）', 502, 'VIDEO_MODEL_REJECTED', stage);
    var data = asMap(envelope && envelope.data);
    var entry = data && data[String(vid)];
    var model = decodeModel(entry && entry.video_model);
    if (!model || typeof model !== 'object') model = decodeModel(data && data.video_model);
    return optionsFromVideoModel(vid, model, signal, stage, recordDiagnostic);
  }

  function videoTabOptions(vid, signal, retry) {
    retry = retry || {};
    var attempt = Number(retry.attemptOffset) || 0;
    var startedAt = Number(retry.startedAt) || Date.now();
    var diagnostic;
    function recordDiagnostic(value) {
      diagnostic = Object.assign({}, value, { video_id: String(vid), attempt: attempt, elapsed_ms: Math.max(0, Date.now() - startedAt) });
      lastVideoModelDiagnostic = Object.assign({}, diagnostic);
      if (typeof retry.onDiagnostic === 'function') {
        var safe = Object.assign({}, diagnostic); delete safe.video_id;
        retry.onDiagnostic(safe);
      }
    }
    function failWithDiagnostic(error) {
      if (signal && signal.aborted || error && error.name === 'AbortError') throw preparationCancelled();
      var stage = error && error.stage || diagnostic && diagnostic.stage || 'video_tab';
      recordDiagnostic(Object.assign({}, diagnostic || {}, {
        stage: stage,
        code: error && error.code || 'VIDEO_TAB_NETWORK', network_reason: networkDiagnostic(error)
      }));
      error.stage = stage;
      error.videoModel = Object.assign({}, diagnostic || {});
      if (error.videoModel.video_id) delete error.videoModel.video_id;
      if (diagnostic && diagnostic.http_status) error.upstreamStatus = diagnostic.http_status;
      throw error;
    }
    recordDiagnostic({ stage: 'device_register', code: 'VIDEO_TAB_REQUEST' });
    return playbackIdentity.get(signal).then(function (device) {
      if (signal && signal.aborted) throw preparationCancelled();
      var stamp = Date.now();
      var params = videoTabQuery(device, stamp, vid);
      var headers = {
        'User-Agent': PLAYBACK_UA,
        Accept: 'application/json; charset=utf-8',
        'Accept-Encoding': 'identity'
      };
      var cookie = playbackCookieHeader(device.cookies);
      if (cookie) headers.Cookie = cookie;
      recordDiagnostic({ stage: 'video_tab', code: 'VIDEO_TAB_REQUEST' });
      return requestBuffer(VIDEO_TAB_BASE + VIDEO_TAB_PATH + '?' + sortedQuery(params), 'GET', headers, null, MAX_JSON, signal);
    }).then(function (response) {
      recordDiagnostic({ stage: 'video_tab', http_status: response.status, response_bytes: response.body.length, code: 'VIDEO_TAB_RESPONSE' });
      if (response.status < 200 || response.status >= 300) throw fail('video_tab HTTP ' + response.status, response.status, 'VIDEO_TAB_HTTP', 'video_tab');
      var responseText = response.body.toString('utf8');
      if (!trim(responseText)) throw fail('video_tab 返回空响应', 502, 'VIDEO_TAB_EMPTY', 'video_tab');
      var root;
      try { root = parseExactJSON(responseText); } catch (error) { throw fail('video_tab 响应不是有效 JSON', 502, 'VIDEO_TAB_INVALID_JSON', 'video_tab'); }
      recordDiagnostic({ stage: 'video_tab', http_status: response.status, response_bytes: response.body.length, code: 'VIDEO_TAB_JSON' });
      if (businessCode(root) && businessCode(root) !== '0') throw fail('video_tab 拒绝了播放请求（' + businessCode(root) + '）', 502, 'VIDEO_TAB_REJECTED', 'video_tab');
      var envelope = videoTabEnvelope(vid, root);
      if (!envelope) throw fail('video_tab 未返回所选分集的视频数据', 502, 'VIDEO_MODEL_MISSING', 'video_tab');
      return optionsFromEnvelope(vid, envelope, signal, 'video_tab', recordDiagnostic);
    }).catch(failWithDiagnostic);
  }

  function fallbackAPI(value) {
    if (typeof value === 'string') {
      var text = trim(value), parsed;
      try { parsed = parseExactJSON(text); } catch (ignored) { return text; }
      if (Array.isArray(parsed)) return fallbackAPI(parsed[0]);
      if (parsed && typeof parsed === 'object') return fallbackAPI(parsed.fallback_api);
      return text;
    }
    if (Array.isArray(value)) return value.length ? fallbackAPI(value[0]) : '';
    if (value && typeof value === 'object') return fallbackAPI(value.fallback_api);
    return '';
  }

  function checkedFallbackURL(target) {
    var parsed;
    try { parsed = URLConstructor ? new URLConstructor(String(target)) : url.parse(String(target)); } catch (ignored) { parsed = null; }
    var host = String(parsed && parsed.hostname || '').toLowerCase();
    function inDomain(domain) { return host === domain || host.slice(-domain.length - 1) === '.' + domain; }
    var trusted = inDomain('fqnovel.com') || inDomain('snssdk.com');
    var hasCredentials = parsed && (parsed.username || parsed.password || parsed.auth);
    if (!parsed || parsed.protocol !== 'https:' || !host || hasCredentials || parsed.hash || parsed.port && parsed.port !== '443' || !trusted) {
      throw fail('fallback_api 地址不在允许的 HTTPS 域名内', 502, 'FALLBACK_API_BLOCKED', 'fallback_api');
    }
    return parsed.href || url.format(parsed);
  }

  function fallbackModel(target, signal, redirects, deadline) {
    var safeTarget;
    try { safeTarget = checkedFallbackURL(target); } catch (error) { return Promise.reject(error); }
    if (signal && signal.aborted) return Promise.reject(preparationCancelled());
    deadline = Number(deadline) || Date.now() + 12000;
    var remaining = deadline - Date.now();
    if (remaining <= 0) return Promise.reject(fail('fallback_api 请求超时', 502, 'ETIMEDOUT', 'fallback_api'));
    var headers = { 'User-Agent': FALLBACK_UA, Accept: 'application/json; charset=utf-8,application/x-protobuf' };
    return requestBuffer(safeTarget, 'GET', headers, null, MAX_JSON, signal, remaining).then(function (response) {
      if ([301, 302, 303, 307, 308].indexOf(Number(response.status)) >= 0) {
        var location = response.headers && (response.headers.location || response.headers.Location);
        if (!location || redirects >= 3) throw fail('fallback_api 跳转次数超限或缺少目标地址', 502, 'FALLBACK_API_REDIRECT', 'fallback_api');
        var next;
        try { next = URLConstructor ? new URLConstructor(location, safeTarget).toString() : url.resolve(safeTarget, location); } catch (ignored) { throw fail('fallback_api 跳转地址无效', 502, 'FALLBACK_API_REDIRECT', 'fallback_api'); }
        try { checkedFallbackURL(next); } catch (error) { throw fail('fallback_api 跳转到不受信任的域名', 502, 'FALLBACK_API_BLOCKED', 'fallback_api'); }
        return fallbackModel(next, signal, redirects + 1, deadline);
      }
      if (response.status !== 200) throw fail('fallback_api HTTP ' + response.status, 502, 'FALLBACK_API_HTTP', 'fallback_api');
      var envelope;
      try { envelope = parseExactJSON(response.body.toString('utf8')); } catch (error) { throw fail('fallback_api 响应不是有效 JSON', 502, 'FALLBACK_API_INVALID_JSON', 'fallback_api'); }
      var responseCode = modelString(envelope && (envelope.Code == null ? envelope.code : envelope.Code));
      if (responseCode && responseCode !== '0') throw fail('fallback_api 拒绝了播放请求（' + responseCode + '）', 502, 'FALLBACK_API_REJECTED', 'fallback_api');
      var videoInfo = envelope && envelope.video_info;
      if (!videoInfo || typeof videoInfo !== 'object') throw fail('fallback_api 未返回 video_info', 502, 'FALLBACK_API_MISSING_MODEL', 'fallback_api');
      var infoCode = modelString(videoInfo.Code == null ? videoInfo.code : videoInfo.Code);
      if (infoCode && infoCode !== '0') throw fail('fallback_api video_info 拒绝了播放请求（' + infoCode + '）', 502, 'FALLBACK_API_REJECTED', 'fallback_api');
      var model = decodeModel(videoInfo.data);
      if (!model || typeof model !== 'object') throw fail('fallback_api 未返回本集视频模型', 502, 'FALLBACK_API_MISSING_MODEL', 'fallback_api');
      return model;
    });
  }

  function legacyVideoOptions(vid, signal, retry) {
    retry = retry || {};
    // This state belongs to one media job, including a prefetch adopted by the
    // foreground. Provider order never resets the legacy request budget.
    var state = retry.identityState || {};
    var maximum = Math.max(1, Math.min(4, Number(retry.maxAttempts) || 4));
    var attempt = 0, startedAt = Number(retry.startedAt) || Date.now(), diagnostic;
    var hosts = [API_BASE, 'https://api5-normal-hl.fqnovel.com'];
    state.attempts = Number(state.attempts) || 0;
    state.rounds = Number(state.rounds) || 0;
    state.host = Number(state.host) || 0;
    function allowed() { return !retry.allowRetry || retry.allowRetry(); }
    function check() { if (playbackIdentityClosed || signal && signal.aborted) throw preparationCancelled(); }
    function recordDiagnostic(value) {
      diagnostic = Object.assign({}, value, { video_id: String(vid), attempt: state.attempts, elapsed_ms: Math.max(0, Date.now() - startedAt) });
      lastVideoModelDiagnostic = Object.assign({}, diagnostic);
      if (typeof retry.onDiagnostic === 'function') {
        var safe = Object.assign({}, diagnostic); delete safe.video_id;
        retry.onDiagnostic(safe);
      }
    }
    function identity() {
      check();
      if (state.legacyDevice && state.host < 2) return Promise.resolve(state.legacyDevice);
      if (state.rounds >= 2) return Promise.reject(state.lastError || fail('播放取源尝试次数已达上限', 502, 'VIDEO_MODEL_EMPTY', 'multi_video_model'));
      state.rounds++; state.host = 0; state.legacyDevice = null;
      if (state.rounds > 1 && typeof retry.onIdentityRefresh === 'function') retry.onIdentityRefresh();
      // A fresh bounded registration for this round. It is never installed in
      // video_tab's reusable cache, and cancellation closes its transport.
      var fresh = newPlaybackIdentity();
      return fresh.get(signal).then(function (device) {
        fresh.close(); check(); state.legacyDevice = device; return device;
      }, function (error) { fresh.close(); throw error; });
    }
    function next() {
      try { check(); } catch (error) { return Promise.reject(error); }
      if (state.attempts >= 4) return Promise.reject(state.lastError);
      recordDiagnostic({ stage: 'device_register', code: 'VIDEO_MODEL_REQUEST' });
      return identity().then(function (device) {
        check();
        var stamp = Date.now(), params = playbackQuery(device, stamp);
        var mixedIDs = {}; mixedIDs[retry.contentType || '1004'] = [String(vid)];
        var body = Buffer.from(JSON.stringify({
          biz_param: { detail_page_version: 0, device_level: 3, disable_digg_stat: false, need_all_video_definition: true, need_mp4_align: false, use_os_player: false, use_server_dns: false, video_platform: 1024 },
          mixed_video_id_map: mixedIDs
        }));
        var signed;
        try { signed = passportSign.signPlayback(params, body, stamp, device.deviceID); }
        catch (error) { throw fail('播放请求签名失败', 502, 'VIDEO_MODEL_SIGN', 'multi_video_model'); }
        var headers = Object.assign({}, signed.headers, {
          'User-Agent': PLAYBACK_UA, Accept: 'application/json; charset=utf-8,application/x-protobuf',
          'Content-Type': 'application/json; charset=UTF-8', 'Passport-Sdk-Version': '50561',
          'X-Tt-Request-Tag': 't=0;n=0', 'X-Vc-Bdturing-Sdk-Version': '3.7.2.cn'
        });
        var endpoint = hosts[state.host++];
        if (state.host > 1) headers.Connection = 'close';
        attempt++; state.attempts++;
        recordDiagnostic({ stage: 'multi_video_model', code: 'VIDEO_MODEL_REQUEST' });
        return requestBuffer(endpoint + API_PATH + '?' + signed.query, 'POST', headers, body, MAX_JSON, signal, 8000);
      }).then(function (response) {
        recordDiagnostic({ stage: 'multi_video_model', http_status: response.status, response_bytes: response.body.length, code: 'VIDEO_MODEL_RESPONSE' });
        if (response.status < 200 || response.status >= 300) throw fail('multi_video_model HTTP ' + response.status, response.status, 'VIDEO_MODEL_HTTP', 'multi_video_model');
        var responseText = response.body.toString('utf8');
        if (!trim(responseText)) throw fail('multi_video_model 返回空响应', 502, 'VIDEO_MODEL_EMPTY', 'multi_video_model');
        var envelope;
        try { envelope = parseExactJSON(responseText); } catch (error) { throw fail('multi_video_model 响应不是有效 JSON', 502, 'VIDEO_MODEL_INVALID_JSON', 'multi_video_model'); }
        return optionsFromEnvelope(vid, envelope, signal, 'multi_video_model', recordDiagnostic).then(function (options) { state.source = "multi_video_model"; return options; });
      }).catch(function (error) {
        check();
        if (error && error.name === 'AbortError') throw preparationCancelled();
        var stage = error && error.stage || (diagnostic && diagnostic.stage === 'device_register' ? 'device_register' : 'multi_video_model_transport');
        // Registration failures must not inherit the previous host's HTTP 200.
        recordDiagnostic(Object.assign({}, stage === 'device_register' ? {} : diagnostic, {
          stage: stage, code: error && error.code === 'ACCOUNT_DEVICE' ? 'DEVICE_REGISTRATION_FAILED' : error && error.code || 'VIDEO_MODEL_NETWORK',
          network_reason: networkDiagnostic(error)
        }));
        error.stage = stage;
        error.videoModel = Object.assign({}, diagnostic); delete error.videoModel.video_id;
        if (diagnostic.http_status) error.upstreamStatus = diagnostic.http_status;
        state.lastError = error;
        var retryable = freshPlaybackRetryable(error);
        // A failed registration consumes a round even before a model request.
        // Do not retry an exhausted identity merely because its host is zero.
        if (state.attempts < 4 && attempt < maximum && allowed() && retryable && ((state.legacyDevice && state.host < 2) || state.rounds < 2)) {
          var delay = state.attempts <= 1 ? 250 : 1000;
          if (typeof retry.onRetry === 'function') retry.onRetry(error, delay, state.attempts);
          return recoveryDelay(signal, delay).then(function () { check(); if (!allowed()) throw error; return next(); });
        }
        throw error;
      });
    }
    return next();
  }

  function sourceFallbackAllowed(error) {
    if (!error || error.name === 'AbortError') return false;
    return freshPlaybackRetryable(error) || ['VIDEO_MODEL_NO_QUALITY', 'VIDEO_MODEL_MISSING', 'VIDEO_MODEL_INVALID_JSON'].indexOf(error.code) >= 0;
  }
  function mobileVideoTabRecoveryOptions(vid, device, signal, report) {
    var request = mobileV5.videoTabRecovery(String(vid), device, Date.now());
    report({ stage: 'video_tab', code: 'VIDEO_TAB_REQUEST' });
    var cookie = playbackCookieHeader(device.cookies);
    var headers = Object.assign({}, request.headers);
    if (cookie) headers.Cookie = cookie;
    return requestBuffer(request.url, 'GET', headers, null, mobileV5.maxJSON, signal, 15000).then(function (response) {
      report({ stage: 'video_tab', http_status: response.status, response_bytes: response.body.length, code: 'VIDEO_TAB_RESPONSE' });
      if (response.status < 200 || response.status >= 300) throw fail('video_tab HTTP ' + response.status, response.status, 'VIDEO_TAB_HTTP', 'video_tab');
      var text = response.body.toString('utf8');
      if (!trim(text)) throw fail('video_tab 返回空响应', 502, 'VIDEO_TAB_EMPTY', 'video_tab');
      var root;
      try { root = parseExactJSON(text); } catch (error) { throw fail('video_tab 响应不是有效 JSON', 502, 'VIDEO_TAB_INVALID_JSON', 'video_tab'); }
      var code = businessCode(root);
      if (code && code !== '0') throw fail('video_tab 拒绝了播放请求（' + code + '）', 502, 'VIDEO_TAB_REJECTED', 'video_tab');
      var envelope = videoTabEnvelopeExact(vid, root);
      if (!envelope) throw fail('video_tab 未返回所选分集的视频数据', 502, 'VIDEO_MODEL_EMPTY', 'video_tab');
      report({ stage: 'video_tab', code: 'VIDEO_TAB_JSON' });
      return optionsFromEnvelope(vid, envelope, signal, 'video_tab', report);
    });
  }
  function mobileVideoOptions(vid, signal, retry) {
    var state = retry.identityState, diagnostic = {stage:'multi_video_model',code:'VIDEO_MODEL_REQUEST'};
    if (state.multiLegacyPending) { state.multiLegacyPending = false; return legacyVideoOptions(vid,signal,retry); }
    var current = audioCancel.create(), expired = false;
    var timer = setTimeout(function () { expired = true; current.abort(); },8000);
    function aborted() { current.abort(); }
    if (signal) { signal.addEventListener('abort',aborted); if (signal.aborted) current.abort(); }
    function finish() { clearTimeout(timer); if (signal) signal.removeEventListener('abort',aborted); }
    function report(value) {
      diagnostic = Object.assign({},diagnostic,value,{elapsed_ms:Date.now()-retry.startedAt});
      lastVideoModelDiagnostic = Object.assign({video_id:String(vid)},diagnostic);
      if (retry.onDiagnostic) retry.onDiagnostic(Object.assign({},diagnostic));
    }
    function next(device,attempt,originalEmpty) {
      if (current.signal.aborted || playbackIdentityClosed) throw preparationCancelled();
      var contentType = retry.contentType || '1004', request = mobileV5.build(String(vid),contentType,device,Date.now(),attempt === 2);
      return requestBuffer(request.url,'POST',request.headers,request.body,mobileV5.maxJSON,current.signal,8000).catch(function (error) {
        // requestBuffer's bounded-body rejection is generic. Classify it only
        // for this protocol, so malformed v5 data can use the retained sources.
        if (error.code === 'PROVIDER_ERROR') { error.code = 'VIDEO_MODEL_INVALID_JSON'; error.stage = 'multi_video_model'; }
        throw error;
      }).then(function (response) {
        report({attempt:attempt,http_status:response.status,response_bytes:response.body.length,code:'VIDEO_MODEL_RESPONSE'});
        if (response.status !== 200) throw fail('mobile video_model HTTP '+response.status,response.status,'VIDEO_MODEL_HTTP','multi_video_model');
        if (!trim(response.body.toString('utf8'))) {
          var empty = fail('mobile video_model 返回空响应',502,'VIDEO_MODEL_EMPTY','multi_video_model');
          empty.retryAfter = !!(response.headers && (response.headers['retry-after'] || response.headers['Retry-After']));
          throw empty;
        }
        var envelope;
        try { envelope = parseExactJSON(response.body.toString('utf8')); } catch (ignored) { throw fail('mobile video_model 响应无效',502,'VIDEO_MODEL_INVALID_JSON','multi_video_model'); }
        if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw fail('mobile video_model 响应无效',502,'VIDEO_MODEL_INVALID_JSON','multi_video_model');
        return optionsFromEnvelope(vid,mobileV5.normalize(envelope,String(vid),contentType),current.signal,'multi_video_model',report);
      }).catch(function (error) {
        error.videoModel = Object.assign({},diagnostic);
        if (current.signal.aborted || error && error.name === 'AbortError') throw preparationCancelled();
        if (error.code === 'VIDEO_MODEL_EMPTY' && diagnostic.http_status === 200 && !error.retryAfter) {
          // v7.7 retries V5 on the alternate host before the signed bodyless
          // video_tab recovery. All three requests reuse this registration.
          if (attempt === 1) return next(device, 2, error);
          return mobileVideoTabRecoveryOptions(vid, device, current.signal, report).catch(function (recoveryError) {
            if (current.signal.aborted || recoveryError && recoveryError.name === 'AbortError') throw preparationCancelled();
            throw originalEmpty || error;
          });
        }
        throw originalEmpty || error;
      });
    }
    return mobileV5Identity.get(current.signal).then(function (d) { return next(d,1); }).then(function (options) {
      finish(); state.multiLegacyPending = true; return options;
    },function (error) {
      finish(); if (signal && signal.aborted || playbackIdentityClosed) throw preparationCancelled();
      // A recovery GET can fail with another HTTP status. Keep the V5
      // failure that selected this fallback, so the legacy path stays usable.
      if (error.videoModel) diagnostic = Object.assign({}, error.videoModel);
      if (error.code === 'ACCOUNT_DEVICE') diagnostic = {stage:'device_register'};
      report({code:error.code || 'VIDEO_MODEL_NETWORK',network_reason:networkDiagnostic(error)});
      error.videoModel = Object.assign({},diagnostic); state.lastError = error;
      if (!expired && error.code !== 'PLAYBACK_IDENTITY_COOLDOWN' && !sourceFallbackAllowed(error)) throw error;
      return legacyVideoOptions(vid,signal,retry);
    });
  }
  function legacySingleVideoOptions(vid, signal, retry) {
    var state = retry.identityState, diagnostic, attempt = 0;
    function check() { if (playbackIdentityClosed || signal && signal.aborted) throw preparationCancelled(); }
    function report(value) {
      diagnostic = Object.assign({}, value, { stage: value.stage || 'video_model', attempt: state.singleAttempts, elapsed_ms: Date.now() - retry.startedAt });
      lastVideoModelDiagnostic = Object.assign({video_id:String(vid)}, diagnostic);
      if (retry.onDiagnostic) retry.onDiagnostic(Object.assign({}, diagnostic));
    }
    function next() {
      check(); if ((state.singleAttempts || 0) >= 2) throw state.lastError;
      state.singleAttempts = (state.singleAttempts || 0) + 1; attempt++;
      report({stage:'device_register',code:'VIDEO_MODEL_REQUEST'});
      var fresh = newPlaybackIdentity(singleProfile);
      return fresh.get(signal).then(function (device) {
        fresh.close(); check();
        report({code:'VIDEO_MODEL_REQUEST'});
        var stamp = Date.now(), body = Buffer.from(JSON.stringify({ video_id: String(vid), biz_param: { video_id_type: 0, need_all_video_definition: true, video_platform: 3 } }));
        var signed = passportSign.signPlayback(singleProfile.query(device), body, stamp, device.deviceID);
        var cookies = device.cookies || {}, cookie = Object.keys(cookies).filter(function (key) { return ['install_id','ttreq','store-region','store-region-src'].indexOf(key) >= 0; }).sort().map(function (key) { return key + '=' + cookies[key]; }).join('; ');
        var headers = Object.assign({}, signed.headers, { 'User-Agent': singleProfile.ua, Accept: 'application/json; charset=utf-8,application/x-protobuf',
          'Content-Type': 'application/json; charset=UTF-8', 'Passport-Sdk-Version': '50561', 'X-Vc-Bdturing-Sdk-Version': '3.7.2.cn', 'X-Tt-Request-Tag': 't=0;n=0',
          'X-SS-DP': '8662', Lc: '101', Cookie: cookie, 'X-Reading-Request': String(stamp) + '-' + String(crypto.randomBytes(4).readUInt32LE(0) & 0x7fffffff) });
        return requestBuffer(singleProfile.endpoint + '?' + signed.query, 'POST', headers, body, MAX_JSON, signal, 8000);
      }, function (error) { fresh.close(); throw error; }).then(function (response) {
        report({http_status:response.status,response_bytes:response.body.length,code:'VIDEO_MODEL_RESPONSE'});
        if (response.status < 200 || response.status >= 300) throw fail('video_model HTTP ' + response.status, response.status, 'VIDEO_MODEL_HTTP', 'video_model');
        if (!trim(response.body.toString('utf8'))) throw fail('video_model 返回空响应', 502, 'VIDEO_MODEL_EMPTY', 'video_model');
        var envelope; try { envelope = parseExactJSON(response.body.toString('utf8')); } catch (error) { throw fail('video_model 响应无效',502,'VIDEO_MODEL_INVALID_JSON','video_model'); }
        return optionsFromEnvelope(vid,envelope,signal,'video_model',report);
      }).then(function (options) { state.source = 'video_model'; return options; }).catch(function (error) {
        check(); report(Object.assign({},diagnostic,{code:error.code || 'VIDEO_MODEL_NETWORK',network_reason:networkDiagnostic(error)}));
        error.videoModel = Object.assign({},diagnostic); error.stage = diagnostic.stage; if (diagnostic.http_status) error.upstreamStatus = diagnostic.http_status; state.lastError = error;
        // An answered but incompatible model must not churn identities.
        if (attempt < 2 && state.singleAttempts < 2 && (!retry.allowRetry || retry.allowRetry()) && freshPlaybackRetryable(error)) return next();
        throw error;
      });
    }
    return Promise.resolve().then(next);
  }
  function singleVideoOptions(vid, signal, retry) {
    var state=retry.identityState, diagnostic={stage:'video_model',code:'VIDEO_MODEL_REQUEST'};
    function report(value){diagnostic=Object.assign({},diagnostic,value,{stage:value.stage||'video_model',elapsed_ms:Date.now()-retry.startedAt});lastVideoModelDiagnostic=Object.assign({video_id:String(vid)},diagnostic);if(retry.onDiagnostic)retry.onDiagnostic(Object.assign({},diagnostic));}
    if(state.singleLegacyPending){state.singleLegacyPending=false;return legacySingleVideoOptions(vid,signal,retry);}
    var current=audioCancel.create(), expired=false, timer=setTimeout(function(){expired=true;current.abort();},4000);
    function aborted(){current.abort();} if(signal)signal.addEventListener('abort',aborted);
    function finish(){clearTimeout(timer);if(signal)signal.removeEventListener('abort',aborted);}
    function next(device,attempt){
      if(current.signal.aborted||playbackIdentityClosed)throw preparationCancelled();
      var raw=Buffer.from(JSON.stringify({video_id:String(vid),content_type:1,biz_param:{need_all_video_definition:true,video_platform:3}}));
      var signed=registeredSingleProfile.sign(registeredSingleProfile.query(device),raw,Date.now());
      var headers=Object.assign({},signed.headers,{'User-Agent':registeredSingleProfile.ua,Accept:'application/json','Content-Type':'application/json; charset=utf-8','X-XS-From-Web':'0','Sdk-Version':'2'});
      return requestBuffer(registeredSingleProfile.endpoint+'?'+signed.query,'POST',headers,raw,MAX_JSON,current.signal,4000).then(function(response){
        var diag={stage:'video_model',attempt:attempt,http_status:response.status,response_bytes:response.body.length,code:'VIDEO_MODEL_RESPONSE'};
        report(diag);
        if(response.status!==200){var e=fail('video_model HTTP '+response.status,response.status,'VIDEO_MODEL_HTTP','video_model');e.videoModel=diag;throw e;}
        if(!trim(response.body.toString('utf8'))){var empty=fail('video_model 返回空响应',502,'VIDEO_MODEL_EMPTY','video_model');empty.videoModel=diag;throw empty;}
        var envelope;try{envelope=parseExactJSON(response.body.toString('utf8'));}catch(ignored){throw fail('video_model 响应无效',502,'VIDEO_MODEL_INVALID_JSON','video_model');}
        if(!envelope || typeof envelope!=='object' || Array.isArray(envelope))throw fail('video_model 响应无效',502,'VIDEO_MODEL_INVALID_JSON','video_model');
        var data=envelope.data;
        if(data){if(typeof data.video_model==='string'&&data.video_model.charAt(0)!=='{'){try{data.video_model=parseExactJSON(Buffer.from(data.video_model,'base64').toString('utf8'));}catch(ignored){}}
          if(!data.video_model&&(data.video_list||data.fallback_api))envelope.data={video_model:data};}
        return optionsFromEnvelope(vid,envelope,current.signal,'video_model',report);
      }).catch(function(error){
        if(attempt===1 && error.code==='VIDEO_MODEL_EMPTY' && error.videoModel.http_status===200 && !current.signal.aborted){
          return registeredSingleIdentity.refreshAfterEmpty(device,current.signal).then(function(fresh){return next(fresh,2);});
        }
        throw error;
      });
    }
    return registeredSingleIdentity.get(current.signal).then(function(d){return next(d,1);}).then(function(options){finish();state.singleLegacyPending=true;return options;},function(error){
      finish();if(signal&&signal.aborted||playbackIdentityClosed)throw preparationCancelled();
      if(error.code==='ACCOUNT_DEVICE')diagnostic={stage:'device_register'};
      report({stage:diagnostic.stage,code:error.code||'VIDEO_MODEL_NETWORK',network_reason:networkDiagnostic(error)});error.videoModel=Object.assign({},diagnostic);
      if(error.code==='ACCOUNT_DEVICE')error.stage='device_register';
      if(!expired && error.code!=='PLAYBACK_IDENTITY_COOLDOWN' && !sourceFallbackAllowed(error))throw error;
      return legacySingleVideoOptions(vid,signal,retry);
    });
  }
  function resolveProfile(profile, request, signal) {
    var vid=String(request.vid), content=String(request.content_type||'1004');
    if(!/^\d{1,32}$/.test(vid)||!/^\d{1,16}$/.test(content))return Promise.reject(fail('分集无效',400,'INVALID_VIDEO_ID'));
    return profileIdentity.get(signal).then(function(device){
      var identity={device_id:device.deviceID,iid:device.installID,cdid:device.cdid,klink_egdi:''};
      var gates=profile.tabHosts.map(function(host){return {tab:true,host:host};}).concat([{tab:false,host:''}]);
      function next(index){
        if(signal&&signal.aborted||playbackIdentityClosed)throw preparationCancelled();
        var gate=gates[index],built=profile.build(identity,vid,content,gate.tab,gate.host),stage=gate.tab?'video_tab':'multi_video_model';
        return requestBuffer(built.url,built.method,built.headers,built.body,2*1024*1024,signal,3000).then(function(response){
          if(response.status!==200)throw fail('播放接口暂不可用',502,'VIDEO_MODEL_HTTP',stage);
          if(!response.body.length)throw fail('播放接口空响应',502,response.headers&&response.headers['retry-after']?'VIDEO_MODEL_THROTTLED':'VIDEO_MODEL_EMPTY',stage);
          var root=parseExactJSON(response.body.toString('utf8'));
          if(businessCode(root)&&businessCode(root)!=='0')throw fail('播放接口拒绝请求',502,'VIDEO_MODEL_BUSINESS',stage);
          var envelope;
          if(gate.tab)envelope=videoTabEnvelopeExact(vid,root);
          else{var data=asMap(root.data),entries=asMap(data[content]||data),entry=entries[vid];if(entry&&entry.video_model!=null){var exact={};exact[vid]=entry;envelope={data:exact};}}
          if(!envelope)throw fail('缺少所选分集',502,'VIDEO_MODEL_MISSING',stage);
          return optionsFromEnvelope(vid,envelope,signal,stage,function(){});
        }).catch(function(error){
          if(signal&&signal.aborted||playbackIdentityClosed||error.name==='AbortError')throw preparationCancelled();
          if(['VIDEO_MODEL_BUSINESS','VIDEO_MODEL_THROTTLED'].indexOf(error.code)>=0||index+1>=gates.length)throw error;
          return next(index+1);
        });
      }
      return next(0);
    });
  }
  function videoOptions(vid, signal, retry) {
    retry = retry || {}; var state = retry.identityState || (retry.identityState = {});
    retry.startedAt = retry.startedAt || Date.now();
    if (signal && signal.aborted || playbackIdentityClosed) return Promise.reject(preparationCancelled());
    if (!state.plan) state.plan = sourceMemory.plan('');
    state.cursor = state.cursor || 0;
    if (!state.repairTried) {
      state.repairTried = true;
      if (playbackRepair) {
        var repairStarted = Date.now();
        var repairFinished = function () { state.resolveSpent = (state.resolveSpent || 0) + Date.now() - repairStarted; };
        return playbackRepair.resolve({vid:vid,codec_mode:'default',content_type:String(retry.contentType || '1004')},signal).then(function(options){
          repairFinished();
          if(signal&&signal.aborted||playbackIdentityClosed)throw preparationCancelled();
          if(options&&options.length){state.source='repair';return options;}
          return videoOptions(vid,signal,retry);
        },function(error){
          repairFinished();if(signal&&signal.aborted||playbackIdentityClosed)throw preparationCancelled();
          return videoOptions(vid,signal,retry);
        });
      }
    }
    if (!state.profileTried && playbackProfile) {
      state.profileTried=true;var profileStarted=Date.now();
      var profileFinished=function(){state.resolveSpent=(state.resolveSpent||0)+Date.now()-profileStarted;};
      return playbackProfile.resolve({vid:vid,codec_mode:'default',content_type:String(retry.contentType||'1004')},signal).then(function(options){profileFinished();if(signal&&signal.aborted)throw preparationCancelled();if(options&&options.length){state.source='repair';return options;}return videoOptions(vid,signal,retry);},function(error){profileFinished();if(signal&&signal.aborted||playbackIdentityClosed)throw preparationCancelled();return videoOptions(vid,signal,retry);});
    }
    if (state.cursor >= state.plan.order.length && !state.singleLegacyPending && !state.multiLegacyPending) return Promise.reject(state.lastError || fail('片源已尝试完毕',502,'VIDEO_MODEL_NO_QUALITY'));
    var legacyOnly=!!(state.singleLegacyPending || state.multiLegacyPending);
    var provider = state.multiLegacyPending ? 'multi_video_model' : state.singleLegacyPending ? 'video_model' : state.plan.order[state.cursor], single = provider === 'video_model';
    var remaining = 30000 - (state.resolveSpent || 0);
    if (remaining <= 0) return Promise.reject(fail('播放取源超时',504,'UPSTREAM_TIMEOUT'));
    // Preserve the existing 22-second tab/legacy group and 8-second single
    // budget, regardless of which provider this series remembers first.
    var group = single ? 'singleSpent' : 'primarySpent';
    var limit = Math.min(remaining, (single ? 8000 : 22000) - (state[group] || 0));
    if (limit <= 0) { state.singleLegacyPending=false; state.multiLegacyPending=false; if(!legacyOnly)state.cursor++; return videoOptions(vid, signal, retry); }
    var current = audioCancel.create(), started = Date.now(), expired = false;
    function aborted() { current.abort(); }
    if (signal) signal.addEventListener('abort',aborted);
    var timer = setTimeout(function () { expired = true; current.abort(); }, limit);
    function finish() {
      clearTimeout(timer); if (signal) signal.removeEventListener('abort',aborted);
      var spent = Date.now() - started;
      state.resolveSpent = (state.resolveSpent || 0) + spent;
      state[group] = (state[group] || 0) + spent;
    }
    var request = provider === 'video_tab' ? videoTabOptions : single ? singleVideoOptions : mobileVideoOptions;
    return request(vid,current.signal,retry).then(function (options) {
      finish(); state.source = provider; if(!legacyOnly)state.cursor++; return options;
    }, function (error) {
      finish();
      if (signal && signal.aborted || playbackIdentityClosed) throw preparationCancelled();
      if (expired) error = fail('播放取源超时',504,'UPSTREAM_TIMEOUT');
      var tab = provider === 'video_tab';
      var exhausted = single || state.attempts >= 4 || (!state.legacyDevice && state.rounds >= 2) || !freshPlaybackRetryable(error) || expired;
      if (tab ? (error.code === 'ACCOUNT_DEVICE' && !transientVideoModelError(error)) || error.name === 'AbortError' : !sourceFallbackAllowed(error)) throw error;
      if (error.code !== 'VIDEO_TAB_REJECTED') state.plan.observe(provider,false);
      state.lastError = error;
      // A speculative legacy request may be resumed by its foreground users,
      // retaining its host/identity counters and frozen provider order.
      if (!tab && !exhausted) throw error;
      if (tab && typeof retry.onVideoTabFallback === 'function') retry.onVideoTabFallback(error);
      if(!legacyOnly)state.cursor++;
      if (state.cursor >= state.plan.order.length) throw error;
      return videoOptions(vid,signal,retry);
    });
  }
  function mediaSourceFallbackAllowed(error) {
    if (!error || error.name === 'AbortError' || ['ENOSPC','EDQUOT','EACCES','EROFS','MEDIA_CACHE_FULL'].indexOf(error.code) >= 0) return false;
    return error.stage === 'download' || error.stage === 'decrypt' || ['UPSTREAM_TIMEOUT','MEDIA_HTTP','MEDIA_DOWNLOAD_FAILED'].indexOf(error.code) >= 0;
  }

  function choose(options, quality, fallback) {
    var requested = String(quality || '').toUpperCase();
    if (requested && requested !== 'AUTO') {
      for (var i = 0; i < options.length; i++) if (options[i].quality === requested) return options[i];
      if (!fallback) throw fail('本集不提供 ' + requested);
      var ceiling = /^\d+P$/.test(requested) ? parseInt(requested, 10) : 0;
      if (ceiling > 0) {
        var lower = null, higher = null;
        for (var j = 0; j < options.length; j++) {
          var option = options[j];
          if (option.height > 0 && option.height <= ceiling && (!lower || option.height > lower.height)) lower = option;
          else if (option.height > ceiling && (!higher || option.height < higher.height)) higher = option;
        }
        if (lower || higher) return lower || higher;
      }
    }
    var candidates = options.filter(function (option) { return option.height > 0 && option.height <= 1080; });
    if (!candidates.length) candidates = options.slice();
    return candidates.sort(function (a, b) { return a.height - b.height; })[candidates.length - 1];
  }

  function mediaToken(seriesID, vid, quality, fallback, mode, contentType) {
    quality = String(quality || '').trim().toUpperCase();
    if (quality === 'AUTO') quality = '';
    var suffix = quality ? ':' + quality + ':' + String(!!fallback) : '';
    // Changing AUTO selection must not reuse a complete-file cache from the old 720P policy.
    if (!quality) suffix += ':auto1080';
    else if (fallback) suffix += ':manual-nearest-v1';
    if (contentType && contentType !== '1004') suffix += ':content_type=' + contentType;
    var token = crypto.createHash('sha256').update(String(seriesID) + ':' + String(vid) + suffix).digest('hex').slice(0, 24);
    return mode === 'range' ? crypto.createHash('sha256').update(token + ':range').digest('hex').slice(0, 24) : token;
  }
  function ensureCacheRoot() {
    if (cacheRoot) return cacheRoot;
    var candidates = [];
    if (process.env.HONGGUO_WEBOS_CACHE_DIR) candidates.push(process.env.HONGGUO_WEBOS_CACHE_DIR);
    candidates.push('/var/palm/data/com.aston314.hongguo.webos.service/media');
    candidates.push(path.join(process.cwd(), 'media-cache'));
    for (var i = 0; i < candidates.length; i++) {
      try {
        mkdirp(candidates[i], 448);
        var stat = fs.lstatSync(candidates[i]);
        if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
        cacheRoot = candidates[i];
        mediaCache = createMediaCache(cacheRoot);
        mediaCache.start();
        return cacheRoot;
      } catch (ignored) {}
    }
    throw fail('webOS 媒体缓存目录不可写');
  }
  function fileExists(file) { try { return fs.statSync(file).isFile(); } catch (ignored) { return false; } }

  function downloadFile(target, destination, token, signal, maxBytes) {
    return rangeMedia.downloadFile(target, destination, { 'User-Agent': APP_UA }, maxBytes || MAX_MEDIA, function (size) { mediaCache.reserve(token, size); }, { signal: signal });
  }

  function readU32(buffer, offset) { return buffer.readUInt32BE(offset); }
  function readU64(buffer, offset) { var high = buffer.readUInt32BE(offset); var low = buffer.readUInt32BE(offset + 4); return high * 4294967296 + low; }
  function box(buffer, offset, limit) {
    if (offset + 8 > limit) return null;
    var size = readU32(buffer, offset); var header = 8;
    if (size === 1) { if (offset + 16 > limit) return null; size = readU64(buffer, offset + 8); header = 16; }
    if (size === 0) size = limit - offset;
    if (size < header || offset + size > limit) return null;
    return { start: offset, size: size, header: header, type: buffer.toString('ascii', offset + 4, offset + 8), payload: offset + header, end: offset + size };
  }
  function boxes(buffer, start, end) { var out = []; for (var at = start; at < end;) { var item = box(buffer, at, end); if (!item) return null; out.push(item); at += item.size; } return out; }
  function child(buffer, parent, type) { var list = boxes(buffer, parent.payload, parent.end) || []; for (var i = 0; i < list.length; i++) if (list[i].type === type) return list[i]; return null; }
  function pathBox(buffer, parent, names) { var current = parent; for (var i = 0; i < names.length; i++) { current = child(buffer, current, names[i]); if (!current) return null; } return current; }
  function allChildren(buffer, parent) { return boxes(buffer, parent.payload, parent.end) || []; }

  function trackSamples(buffer, stbl, senc) {
    var stsc = child(buffer, stbl, 'stsc'), stsz = child(buffer, stbl, 'stsz'), stco = child(buffer, stbl, 'stco') || child(buffer, stbl, 'co64');
    if (!stsc || !stsz || !stco) throw fail('CENC MP4 缺少样本表');
    var p = stco.payload + 4, count = readU32(buffer, p), offsets = [], wide = stco.type === 'co64'; p += 4;
    for (var i = 0; i < count; i++) { offsets.push(wide ? readU64(buffer, p) : readU32(buffer, p)); p += wide ? 8 : 4; }
    p = stsz.payload + 4; var constant = readU32(buffer, p), sizesCount = readU32(buffer, p + 4); p += 8; var sizes = [];
    for (i = 0; i < sizesCount; i++) { sizes.push(constant || readU32(buffer, p)); if (!constant) p += 4; }
    p = stsc.payload + 8; var entryCount = readU32(buffer, stsc.payload + 4), entries = [];
    for (i = 0; i < entryCount; i++) { entries.push({ first: readU32(buffer, p), perChunk: readU32(buffer, p + 4) }); p += 12; }
    var positions = [], sample = 0;
    for (var chunk = 1; chunk <= offsets.length && sample < sizes.length; chunk++) {
      var entry = entries[entries.length - 1];
      for (i = 0; i < entries.length; i++) if (entries[i].first <= chunk) entry = entries[i];
      var at = offsets[chunk - 1];
      for (var n = 0; n < entry.perChunk && sample < sizes.length; n++) { positions.push(at); at += sizes[sample++]; }
    }
    if (sample !== sizes.length) throw fail('CENC MP4 样本数量不一致');
    p = senc.payload; var flags = readU32(buffer, p) & 0xffffff; var sencCount = readU32(buffer, p + 4); p += 8;
    if (sencCount !== sizes.length) throw fail('CENC MP4 IV 数量不一致');
    var ivSize = (senc.end - p === sencCount * 16) ? 16 : 8; var ivs = [];
    for (i = 0; i < sencCount; i++) { ivs.push(buffer.slice(p, p + ivSize)); p += ivSize; if (flags & 2) throw fail('暂不支持带 subsample 的 CENC MP4'); }
    return sizes.map(function (size, index) { return { offset: positions[index], size: size, iv: ivs[index] }; });
  }

  function zeroProtection(buffer, entry) {
    var header = entry.type === 'encv' ? 78 : 28;
    var list = boxes(buffer, entry.payload + header, entry.end) || [];
    list.forEach(function (item) { if (item.type === 'sinf') { buffer.write('free', item.start + 4, 4, 'ascii'); buffer.fill(0, item.payload, item.end); } });
  }
  function originalFormat(buffer, entry) {
    var list = boxes(buffer, entry.payload + 78, entry.end) || [];
    var sinf = list.filter(function (x) { return x.type === 'sinf'; })[0];
    if (!sinf) return 'hvc1';
    var frma = child(buffer, sinf, 'frma');
    return frma && frma.payload + 4 <= frma.end ? buffer.toString('ascii', frma.payload, frma.payload + 4) : 'hvc1';
  }
  function decryptMP4(file, key) {
    var buffer = fs.readFileSync(file);
    var root = boxes(buffer, 0, buffer.length) || [];
    var moov = root.filter(function (x) { return x.type === 'moov'; })[0];
    if (!moov) throw fail('MP4 缺少 moov');
    var tracks = allChildren(buffer, moov); var decrypted = 0;
    tracks.forEach(function (trak) {
      if (trak.type !== 'trak') return;
      var stbl = pathBox(buffer, trak, ['mdia', 'minf', 'stbl']); if (!stbl) return;
      var senc = child(buffer, stbl, 'senc'); if (!senc) return;
      var samples = trackSamples(buffer, stbl, senc);
      var stsd = child(buffer, stbl, 'stsd');
      samples.forEach(function (sample) {
        if (sample.offset < 0 || sample.offset + sample.size > buffer.length) throw fail('MP4 样本越界');
        var iv = Buffer.alloc(16); sample.iv.copy(iv, 0);
        var decipher = crypto.createDecipheriv('aes-128-ctr', key, iv); decipher.setAutoPadding(false);
        var plain = Buffer.concat([decipher.update(buffer.slice(sample.offset, sample.offset + sample.size)), decipher.final()]);
        plain.copy(buffer, sample.offset);
      });
      if (stsd) {
        var entries = allChildren(buffer, { payload: stsd.payload + 8, end: stsd.end });
        entries.forEach(function (entry) {
          if (entry.type === 'encv') { buffer.write(originalFormat(buffer, entry), entry.start + 4, 4, 'ascii'); zeroProtection(buffer, entry); }
          if (entry.type === 'enca') { buffer.write('mp4a', entry.start + 4, 4, 'ascii'); zeroProtection(buffer, entry); }
        });
      }
      decrypted++;
    });
    if (!decrypted) throw fail('MP4 没有可解密的 senc 轨道');
    fs.writeFileSync(file, buffer, { mode: 384 });
  }

  function rememberPreparation(token, report) {
    delete preparationReports[token];
    preparationReports[token] = report;
    var keys = Object.keys(preparationReports);
    while (keys.length > 16) delete preparationReports[keys.shift()];
  }

  function measurePreparation(report, stage, field, action) {
    var start = Date.now();
    report.media_preparation_stage = stage;
    return Promise.resolve().then(action).then(function (value) {
      report[field] = Math.max(0, Date.now() - start);
      return value;
    }, function (error) {
      report[field] = Math.max(0, Date.now() - start);
      if (error && error.name !== 'AbortError') {
        report.media_preparation_error_code = String(error.code || 'PROVIDER_ERROR');
        report.media_preparation_error_stage = String(error.stage || stage);
      }
      throw error;
    });
  }

  function recordWeakEtagOutcome(token, error) {
    var now = Date.now();
    Object.keys(weakEtagPrefetchHistory).forEach(function (key) {
      if (now - weakEtagPrefetchHistory[key].firstAt > WEAK_ETAG_HISTORY_TTL) delete weakEtagPrefetchHistory[key];
    });
    if (!error || !error.requiresFullFile) {
      delete weakEtagPrefetchHistory[token];
      return;
    }
    var existing = weakEtagPrefetchHistory[token];
    if (!existing || now - existing.firstAt > WEAK_ETAG_HISTORY_TTL) {
      var keys = Object.keys(weakEtagPrefetchHistory);
      while (keys.length >= 16) delete weakEtagPrefetchHistory[keys.shift()];
      weakEtagPrefetchHistory[token] = { count: 1, firstAt: now, lastAt: now };
    } else {
      existing.count++;
      existing.lastAt = now;
    }
  }

  function hasExhaustedWeakEtagRetries(token) {
    var entry = weakEtagPrefetchHistory[token];
    if (!entry) return false;
    if (Date.now() - entry.firstAt > WEAK_ETAG_HISTORY_TTL) {
      delete weakEtagPrefetchHistory[token];
      return false;
    }
    return entry.count >= PREFETCH_WEAK_ETAG_THRESHOLD;
  }

  function abortActiveSpeculativeFull(reason) {
    var slot = activeSpeculativeFull;
    if (!slot || slot.released || (slot.record && slot.record.foregroundUsers > 0)) return null;
    slot.cancelling = true;
    slot.record.resolveCancel.abort(reason || 'PLAYBACK_PREPARATION_CANCELLED');
    return slot.done;
  }

  function acquireSpeculativeFullSlot(record, jobKey) {
    function tryAcquire() {
      if (record.resolveCancel.signal.aborted) return Promise.reject(preparationCancelled());
      var current = activeSpeculativeFull;
      if (current && current.record !== record && !current.released) {
        if (current.record && current.record.foregroundUsers > 0) {
          current.release();
        } else {
          var waitForCleanup = abortActiveSpeculativeFull('SPECULATIVE_PREFETCH_SUPERSEDED') || current.done;
          return waitForCleanup.then(tryAcquire);
        }
      }
      var resolveDone;
      var done = new Promise(function (resolve) { resolveDone = resolve; });
      var slot = {
        key: jobKey,
        record: record,
        done: done,
        released: false,
        cancelling: false,
        release: function () {
          if (slot.released) return;
          slot.released = true;
          if (activeSpeculativeFull === slot) activeSpeculativeFull = null;
          resolveDone();
        }
      };
      activeSpeculativeFull = slot;
      return Promise.resolve(slot);
    }
    return tryAcquire();
  }

  function pruneSpeculativeFullReady() {
    var now = Date.now();
    var keys = Object.keys(speculativeFullReady);
    keys.forEach(function (key) {
      if (now - speculativeFullReady[key].preparedAt >= RANGE_PREPARATION_TTL) delete speculativeFullReady[key];
    });
    keys = Object.keys(speculativeFullReady);
    while (keys.length > 2) delete speculativeFullReady[keys.shift()];
  }

  function prepare(seriesID, vid, quality, fallback, mode, prefetch, signal, contentType, options) {
    if (signal && signal.aborted) return Promise.reject(preparationCancelled());
    if (!validID(seriesID) || !validID(vid)) return Promise.reject(fail('播放参数无效'));
    contentType = String(contentType || '1004');
    if (!/^[0-9]{1,16}$/.test(contentType)) return Promise.reject(fail('播放类型无效'));
    quality = String(quality || '').trim().toUpperCase();
    if (quality === 'AUTO') quality = '';
    var wantsRange = String(mode || '') === 'range';
    var allowUnversionedFullPrefetch = !!(prefetch && options && options.allowUnversionedFullPrefetch);
    var fullToken = mediaToken(seriesID, vid, quality, fallback, 'full', contentType);
    var token = wantsRange ? mediaToken(seriesID, vid, quality, fallback, 'range', contentType) : fullToken;
    var jobKey = token;
    var root = ensureCacheRoot(); var dir = path.join(root, token); var file = path.join(dir, token + '.mp4');
    mediaCache.prune(false);
    if (!prefetch && activeSpeculativeFull && activeSpeculativeFull.key !== jobKey && !activeSpeculativeFull.record.foregroundUsers) {
      abortActiveSpeculativeFull('FOREGROUND_PLAYBACK_PRIORITY');
    }
    function resultWithReport(result, report, shared, cached) {
      // In-flight reports were selected when the request began. A late result
      // from an older drama must not replace a newer foreground diagnostic.
      if (!prefetch && cached) lastForegroundPreparation = report;
      var value = Object.assign({}, result, { preparation_timing: Object.assign({}, report), preparation_shared: !!shared, preparation_cached: !!cached });
      var source = wantsRange && rangeSources[token];
      if (!prefetch || !source || typeof rangeMedia.prefetchHead !== 'function') return value;
      return rangeMedia.prefetchHead(source, signal).then(function () {
        Object.assign(value.preparation_timing, rangeMedia.headDiagnostics(source));
        return value;
      }, function (error) {
        if (signal && signal.aborted) throw preparationCancelled();
        // Source metadata remains usable when speculative bytes fail. Only
        // foreground playback decides whether a complete-file fallback is needed.
        value.preparation_timing.media_head_prefetch_failed = true;
        return value;
      });
    }
    function useJob(record, shared) {
      record.users++;
      if (!prefetch) {
        record.foreground = true;
        record.foregroundUsers++;
        lastForegroundPreparation = record.report;
        if (activeSpeculativeFull && activeSpeculativeFull.record === record) activeSpeculativeFull.release();
      }
      return new Promise(function (resolve, reject) {
        var done = false;
        function leave() {
          if (done) return false; done = true;
          if (signal) signal.removeEventListener('abort', aborted);
          if (record.users === 1) clearTimeout(record.deadlineTimer);
          if (--record.users === 0 && (!record.settled || record.fullRecovery || record.speculativeFullActive)) {
            record.resolveCancel.abort('PLAYBACK_PREPARATION_CANCELLED');
            if (record.cleanup) record.cleanup();
          }
          if (!prefetch && --record.foregroundUsers === 0 && (!record.settled || record.fullRecovery) && record.recoveryCancel) {
            record.recoveryCancel.abort('PLAYBACK_PREPARATION_CANCELLED');
          }
          return true;
        }
        function aborted() { if (leave()) reject(preparationCancelled()); }
        function ready(result) {
          if (!leave()) return;
          record.report.media_preparation_stage = 'ready';
          delete record.report.media_preparation_error_code;
          delete record.report.media_preparation_error_stage;
          resolve(resultWithReport(result, record.report, shared, false));
        }
        function failed(error) {
          if (!leave()) return;
          if (record.timedOut) error = fail('播放准备超时，请重试', 504, 'MEDIA_PREPARATION_TIMEOUT');
          if (!prefetch || !record.foreground) {
            record.report.media_preparation_error_stage = error.stage || record.report.media_preparation_stage;
            record.report.media_preparation_error_code = String(error.code || 'PROVIDER_ERROR');
            record.report.media_preparation_stage = 'failed';
          }
          reject(error);
        }
        if (signal) { signal.addEventListener('abort', aborted); if (signal.aborted) { aborted(); return; } }
        record.promise.then(ready, function (error) {
          if (done) return;
          var allowSpeculativeFull = !!(prefetch && record.allowSpeculativeFull && error && error.requiresFullFile === true);
          // Only an active foreground caller may start the existing full-file
          // fallback, except when missing-strong-ETag retries are exhausted on
          // both client and server and the caller permits the bounded 16 MiB
          // background download.
          if (!wantsRange || (prefetch && !allowSpeculativeFull) || !record.fullFallback || error.name === 'AbortError' || record.resolveCancel.signal.aborted) { failed(error); return; }
          Promise.resolve().then(function () {
            if (done) throw preparationCancelled();
            return record.fullFallback(error, !(!prefetch || record.foregroundUsers > 0));
          }).then(ready, failed);
        });
      });
    }
    if (rangeSources[token] && wantsRange && Date.now() - rangeSources[token].preparedAt < RANGE_PREPARATION_TTL) {
      rangeSources[token].lastUsedAt = Date.now();
      mediaCache.touch(token, true);
      return Promise.resolve(resultWithReport({ path: '/minireel-proxy/media/' + token + '.mp4', quality: rangeSources[token].quality || quality || '', qualities: [], vid: vid, mode: 'range' }, rangeSources[token].preparationTiming, false, true));
    }
    if (jobs[jobKey] && !jobs[jobKey].resolveCancel.signal.aborted) return useJob(jobs[jobKey], true);
    pruneSpeculativeFullReady();
    if (wantsRange && speculativeFullReady[token]) {
      var readyFull = speculativeFullReady[token];
      var readyFullFile = path.join(root, readyFull.fullToken, readyFull.fullToken + '.mp4');
      if (Date.now() - readyFull.preparedAt < RANGE_PREPARATION_TTL && fileExists(readyFullFile)) {
        mediaCache.touch(readyFull.fullToken, true);
        return Promise.resolve(resultWithReport({
          path: readyFull.path, quality: readyFull.quality || quality || '', qualities: readyFull.qualities || [],
          vid: vid, mode: 'full', range_fallback: readyFull.rangeFallback
        }, readyFull.preparationTiming || { media_mode: 'full', media_preparation_stage: 'ready' }, false, true));
      }
      delete speculativeFullReady[token];
    }
    if (!wantsRange && fileExists(file)) {
      mediaCache.touch(token, true);
      return Promise.resolve(resultWithReport({ path: '/minireel-proxy/media/' + token + '.mp4', quality: quality || '', qualities: [], vid: vid, mode: 'full' }, preparationReports[token] || { media_mode: 'full', media_preparation_stage: 'ready' }, false, true));
    }
    var record = { users: 0, foregroundUsers: 0, speculative: !!prefetch, settled: false, resolveCancel: audioCancel.create(),
      identityState: { plan: sourceMemory.plan([seriesID, 'default', contentType, quality, String(!!fallback)].join('\x00')) },
      report: { media_mode: wantsRange ? 'range' : 'full', media_preparation_stage: 'resolve' } };
    record.deadlineTimer = setTimeout(function () {
      record.timedOut = true; record.resolveCancel.abort('PLAYBACK_PREPARATION_CANCELLED');
    }, 45000);
    rememberPreparation(token, record.report);
    var resolveStartedAt = Date.now();
    function diagnostic(value) { record.report.media_video_model = value; }
    function retried(error, delay, count) {
      record.report.media_resolve_retries = count;
      record.report.media_resolve_retry_reason = error && error.code || 'VIDEO_MODEL_TRANSIENT';
      record.report.media_resolve_retry_delay_ms = delay;
    }
    function foregroundWaiting() { return record.foregroundUsers > 0; }
    function identityRefreshing() { record.recoveryCancel = record.resolveCancel; }
    var job = measurePreparation(record.report, 'resolve', 'media_resolve_ms', function () {
      return videoOptions(vid, record.resolveCancel.signal, {
        identityState: record.identityState, contentType: contentType, maxAttempts: prefetch ? 1 : 4,
        startedAt: resolveStartedAt, onRetry: retried, onDiagnostic: diagnostic, onIdentityRefresh: identityRefreshing, allowRetry: foregroundWaiting
      }).catch(function (error) {
        if (!record.speculative || !record.foregroundUsers || record.identityState.attempts >= 4 || !freshPlaybackRetryable(error)) throw error;
        record.recoveryCancel = record.resolveCancel;
        // Keep this same job registered during backoff and recovery, so all
        // foreground callers share the remaining budget. No page retry loop.
        retried(error, 250, 1);
        return recoveryDelay(record.recoveryCancel.signal).then(function () {
          if (!record.foregroundUsers || record.recoveryCancel.signal.aborted) throw preparationCancelled();
          return videoOptions(vid, record.recoveryCancel.signal, {
            identityState: record.identityState, contentType: contentType, maxAttempts: 4 - record.identityState.attempts,
            startedAt: resolveStartedAt, onRetry: retried, onDiagnostic: diagnostic, onIdentityRefresh: identityRefreshing, allowRetry: foregroundWaiting
          });
        });
      }).catch(function (error) {
        // The provider owns the preparation retry budget. Do not restart it
        // again in the page after it has already been consumed here.
        if (error.videoModel) error.recoveryComplete = true;
        throw error;
      });
    }).then(prepareOptions);
    function prepareOptions(options) {
      if (record.resolveCancel.signal.aborted) throw preparationCancelled();
      var provider = record.identityState.source;
      function rememberReady() {
        if (provider !== 'repair' && !playbackIdentityClosed && !record.resolveCancel.signal.aborted) record.identityState.plan.observe(provider,true);
      }
      var selected;
      try { selected = choose(options, quality, fallback); }
      catch (error) {
        if(provider !== 'repair')throw error;
        return videoOptions(vid,record.resolveCancel.signal,{identityState:record.identityState,contentType:contentType,startedAt:resolveStartedAt,onDiagnostic:diagnostic,allowRetry:foregroundWaiting}).then(prepareOptions);
      }
      record.report.media_resolver = provider === 'repair' ? 'signed-js' : 'native';
      var qualities = options.map(function (x) { return x.quality; }).filter(Boolean);
      function prepareFull(rangeError, fullOptions) {
        var maxBytes = fullOptions && fullOptions.maxBytes > 0 ? fullOptions.maxBytes : MAX_MEDIA;
        var settledCalled = false;
        function notifyUnderlyingSettled() {
          if (settledCalled) return;
          settledCalled = true;
          if (fullOptions && typeof fullOptions.onSettled === 'function') fullOptions.onSettled();
        }
        record.report.media_mode = 'full';
        rememberPreparation(fullToken, record.report);
        if (rangeError) record.report.media_range_fallback = String(rangeError.message || '按需读取不可用，已使用整集播放模式').replace(/https?:\/\/\S+/gi, '[redacted]').slice(0, 180);
        var fullDir = path.join(root, fullToken);
        var fullFile = path.join(fullDir, fullToken + '.mp4');
        function withFallback(result) {
          var output = Object.assign({}, result);
          if (rangeError) output.range_fallback = record.report.media_range_fallback;
          return output;
        }
        if (fileExists(fullFile)) {
          mediaCache.touch(fullToken, true);
          notifyUnderlyingSettled();
          return Promise.resolve(withFallback({ path: '/minireel-proxy/media/' + fullToken + '.mp4', quality: selected.quality, qualities: qualities, vid: vid, mode: 'full' }));
        }
        function joinDownload(shared) {
          shared.users++;
          var signal = record.resolveCancel.signal;
          return new Promise(function (resolve, reject) {
            var done = false;
            function leave() {
              if (done) return false; done = true;
              signal.removeEventListener('abort', aborted);
              if (--shared.users === 0 && !shared.settled) shared.cancel.abort('PLAYBACK_PREPARATION_CANCELLED');
              return true;
            }
            function aborted() { if (leave()) reject(preparationCancelled()); }
            signal.addEventListener('abort', aborted);
            if (signal.aborted) { aborted(); return; }
            shared.promise.then(function (result) { if (leave()) resolve(withFallback(result)); }, function (error) { if (leave()) reject(error); });
          });
        }
        var existing = fullDownloads[fullToken];
        if (existing) {
          // An abandoned write must close before a retry reuses its path/lease.
          if (existing.cancel.signal.aborted) return existing.promise.catch(function () {}).then(function () {
            if (record.resolveCancel.signal.aborted) { notifyUnderlyingSettled(); throw preparationCancelled(); }
            return prepareFull(rangeError, fullOptions);
          });
          existing.promise.then(notifyUnderlyingSettled, notifyUnderlyingSettled);
          return joinDownload(existing).catch(function (error) {
            if (error && error.code === 'MEDIA_TOO_LARGE' && existing.maxBytes < maxBytes && !record.resolveCancel.signal.aborted) {
              return prepareFull(rangeError, fullOptions);
            }
            throw error;
          });
        }
        var shared = { users: 0, settled: false, maxBytes: maxBytes, cancel: audioCancel.create() };
        var releaseDownload = mediaCache.protect(fullToken);
        var temp = fullFile + '.part';
        var download = measurePreparation(record.report, 'download', 'media_download_ms', function () {
          mediaCache.reserve(fullToken, 1);
          mkdirp(fullDir, 448);
          audioCancel.check(shared.cancel.signal);
          return downloadFile(selected.url, temp, fullToken, shared.cancel.signal, maxBytes);
        }).then(function () {
          audioCancel.check(shared.cancel.signal);
          return measurePreparation(record.report, 'decrypt', 'media_decrypt_ms', function () { if (selected.key) decryptMP4(temp, selected.key); });
        }).then(function () {
          fs.renameSync(temp, fullFile);
          mediaCache.touch(fullToken, true);
          rememberReady();
          return { path: '/minireel-proxy/media/' + fullToken + '.mp4', quality: selected.quality, qualities: qualities, vid: vid, mode: 'full' };
        }).catch(function (error) {
          try { fs.unlinkSync(temp); } catch (ignored) {}
          try { fs.rmdirSync(fullDir); } catch (ignoredDir) {}
          if (error && (error.code === 'ENOSPC' || error.code === 'EDQUOT')) throw mediaCache.fullError();
          if (!error.stage && ['download','decrypt'].indexOf(record.report.media_preparation_stage) >= 0) error.stage = record.report.media_preparation_stage;
          throw error;
        });
        var sharedDownload = download.then(function (result) {
          shared.settled = true;
          if (fullDownloads[fullToken] === shared) delete fullDownloads[fullToken];
          mediaCache.finishDownload(fullToken); releaseDownload(); mediaCache.prune(true);
          notifyUnderlyingSettled();
          return result;
        }, function (error) {
          shared.settled = true;
          if (fullDownloads[fullToken] === shared) delete fullDownloads[fullToken];
          mediaCache.finishDownload(fullToken); releaseDownload(); mediaCache.prune(true);
          notifyUnderlyingSettled();
          throw error;
        });
        shared.promise = sharedDownload;
        fullDownloads[fullToken] = shared;
        return joinDownload(shared);
      }
      if (!wantsRange) return prepareFull(null).catch(recoverMedia);
      record.fullFallback = function (error, speculativeOnly) {
        function finishFallback(result) { record.cleanup(); return result; }
        function failFallback(err) { record.cleanup(); throw err; }
        if (record.fullRecovery) return record.fullRecovery;
        if (speculativeOnly && !record.foregroundUsers) {
          if (error && Number(error.mediaLength) > MAX_PREFETCH_FULL_MEDIA) {
            record.cleanup();
            return Promise.reject(fail('后台整集预取超过 16 MiB 限制', 413, 'MEDIA_TOO_LARGE'));
          }
          if (!record.speculativeFullRecovery) {
            record.speculativeFullActive = true;
            record.speculativeFullRecovery = acquireSpeculativeFullSlot(record, jobKey).then(function (slot) {
              if (record.resolveCancel.signal.aborted) {
                slot.release();
                throw preparationCancelled();
              }
              return prepareFull(error, { maxBytes: MAX_PREFETCH_FULL_MEDIA, onSettled: slot.release }).then(function (result) {
                record.speculativeFullActive = false;
                speculativeFullReady[token] = {
                  fullToken: fullToken, path: result.path, quality: result.quality, qualities: result.qualities,
                  vid: vid, preparedAt: Date.now(), rangeFallback: result.range_fallback || '',
                  preparationTiming: Object.assign({}, record.report)
                };
                pruneSpeculativeFullReady();
                if (!record.fullRecovery) record.cleanup();
                return result;
              }, function (mediaError) {
                record.speculativeFullActive = false;
                if (!record.fullRecovery && !record.foregroundUsers) record.cleanup();
                throw mediaError;
              });
            }, function (slotError) {
              record.speculativeFullActive = false;
              if (!record.fullRecovery && !record.foregroundUsers) record.cleanup();
              throw slotError;
            });
          }
          return record.speculativeFullRecovery;
        }
        if (activeSpeculativeFull && activeSpeculativeFull.record === record) activeSpeculativeFull.release();
        record.recoveryCancel = record.resolveCancel;
        if (record.speculativeFullRecovery) {
          record.fullRecovery = record.speculativeFullRecovery.catch(function (mediaError) {
            if (record.resolveCancel.signal.aborted) throw preparationCancelled();
            if (mediaError && mediaError.code === 'MEDIA_TOO_LARGE') {
              return prepareFull(error).catch(recoverMedia);
            }
            return recoverMedia(mediaError);
          }).then(finishFallback, failFallback);
          return record.fullRecovery;
        }
        record.fullRecovery = prepareFull(error).catch(recoverMedia).then(finishFallback, failFallback);
        return record.fullRecovery;
      };
      return measurePreparation(record.report, 'range_init', 'media_range_init_ms', function () {
        if (!selected.key) throw fail('当前视频没有 CENC key');
        return rangeMedia.open(selected.url, selected.key, { vid: vid, quality: selected.quality }, { signal: record.resolveCancel.signal });
      }).then(function (source) {
        if (record.resolveCancel.signal.aborted) throw preparationCancelled();
        source.quality = selected.quality;
        source.refresh = function () {
          return videoOptions(vid, null, { contentType: contentType }).then(function (freshOptions) {
            var fresh = choose(freshOptions, selected.quality, false);
            return { url: fresh.url, key: fresh.key };
          });
        };
        source.lastUsedAt = Date.now();
        source.preparedAt = Date.now();
        source.preparationTiming = record.report;
        trimRangeSources(token, source);
        rangeSources[token] = source;
        mediaCache.touch(token, true);
        rememberReady();
        return { path: '/minireel-proxy/media/' + token + '.mp4', quality: selected.quality, qualities: qualities, vid: vid, mode: 'range' };
      });
    }
    function recoverMedia(error) {
      if (record.resolveCancel.signal.aborted) throw preparationCancelled();
      if (!mediaSourceFallbackAllowed(error)) throw error;
      if(record.identityState.source !== 'repair')record.identityState.plan.observe(record.identityState.source,false);
      if (record.identityState.cursor >= record.identityState.plan.order.length && !record.identityState.singleLegacyPending && !record.identityState.multiLegacyPending) throw error;
      record.identityState.lastError = fail('原片源媒体不可用',502,'VIDEO_MODEL_MISSING');
      return videoOptions(vid,record.resolveCancel.signal,{identityState:record.identityState,contentType:contentType,startedAt:resolveStartedAt,onDiagnostic:diagnostic,allowRetry:foregroundWaiting}).then(prepareOptions);
    }
    record.cleanup = function () {
      if (jobs[jobKey] === record) delete jobs[jobKey];
    };
    job = job.then(function (result) {
      record.settled = true;
      if (wantsRange) delete weakEtagPrefetchHistory[token];
      record.cleanup();
      return result;
    }, function (error) {
      record.settled = true;
      if (wantsRange && record.speculative && !record.foregroundUsers) {
        if (!allowUnversionedFullPrefetch) recordWeakEtagOutcome(token, error);
        else if (!error || !error.requiresFullFile) delete weakEtagPrefetchHistory[token];
      }
      var canSpeculativeFull = !!(wantsRange && allowUnversionedFullPrefetch && error && error.requiresFullFile === true &&
        hasExhaustedWeakEtagRetries(token) && !record.resolveCancel.signal.aborted && record.fullFallback);
      var canForegroundFull = !!(wantsRange && record.foregroundUsers > 0 && error && error.name !== 'AbortError' &&
        !record.resolveCancel.signal.aborted && record.fullFallback);
      if (canSpeculativeFull) {
        delete weakEtagPrefetchHistory[token];
        record.allowSpeculativeFull = true;
      }
      if (!canSpeculativeFull && !canForegroundFull) record.cleanup();
      throw error;
    });
    record.promise = job;
    jobs[jobKey] = record;
    return useJob(record, false);
  }

  var fmp4Busy = false;
  function prepareFmp4(mediaPath, signal) {
    var match = /^\/minireel-proxy\/media\/([a-f0-9]{24})\.mp4$/.exec(String(mediaPath || ''));
    if (!match) return Promise.reject(fail('媒体路径无效', 400, 'WEBOS_FMP4_SOURCE'));
    if (fmp4Busy) return Promise.reject(fail('媒体转换忙碌', 503, 'WEBOS_FMP4_BUSY'));
    var token = match[1], root = ensureCacheRoot(), file = path.join(root, token, token + '.mp4');
    if (rangeSources[token] || !fileExists(file)) return Promise.reject(fail('完整媒体尚未准备', 404, 'WEBOS_FMP4_NOT_READY'));
    var stat;
    try { stat = fs.lstatSync(file); if (!stat.isFile() || stat.size > 64 * 1024 * 1024 || fs.lstatSync(path.dirname(file)).isSymbolicLink()) throw new Error('invalid file'); }
    catch (error) { return Promise.reject(fail('媒体不支持转换', 415, 'WEBOS_FMP4_SOURCE')); }
    fmp4Busy = true;
    var release = mediaCache.protect(token);
    function done() { fmp4Busy = false; release(); }
    return new Promise(function (resolve, reject) {
      fs.readFile(file, function (error, bytes) {
        if (error) { reject(error); return; }
        try { audioCancel.check(signal); resolve(require('./fmp4-remux').remuxMp4ToFmp4(bytes)); } catch (error) { reject(fail('媒体格式不支持连续播放', 415, 'WEBOS_FMP4_FORMAT')); }
      });
    }).then(function (result) { done(); return result; }, function (error) { done(); throw error; });
  }

  function prepareAudio(mediaPath, signal) {
    if (signal && signal.aborted) return Promise.reject(audioCancel.error(signal));
    var match = /^\/minireel-proxy\/media\/([a-f0-9]{24})\.mp4$/.exec(String(mediaPath || ''));
    if (!match) return Promise.reject(fail('音频请求不是当前本机媒体', 400, 'WEBOS_AUDIO_SOURCE'));
    var token = match[1], now = Date.now();
    audioCache = audioCache.filter(function (entry) { return now - entry.at < 120000; });
    var cached = audioCache.filter(function (entry) { return entry.token === token; })[0];
    if (cached) { cached.at = now; return Promise.resolve(cached.value); }
    function join(record) {
      record.users++;
      return new Promise(function (resolve, reject) {
        var finished = false;
        function leave() {
          if (finished) return false; finished = true;
          if (signal) signal.removeEventListener('abort', aborted);
          record.users--;
          if (!record.done && !record.users) record.cancel.abort();
          return true;
        }
        function aborted() { if (leave()) reject(audioCancel.error(signal)); }
        if (signal) { signal.addEventListener('abort', aborted); if (signal.aborted) aborted(); }
        record.promise.then(function (value) { if (leave()) resolve(value); }, function (error) { if (leave()) reject(error); });
      });
    }
    if (audioJobs[token] && !audioJobs[token].cancel.signal.aborted) return join(audioJobs[token]);
    if (Object.keys(audioJobs).length >= 2) return Promise.reject(fail('音频准备繁忙，请稍后重试', 503, 'WEBOS_AUDIO_BUSY'));
    var root = ensureCacheRoot(), source = rangeSources[token], file = path.join(root, token, token + '.mp4');
    if (!source && !fileExists(file)) return Promise.reject(fail('当前播放源尚未准备好', 404, 'WEBOS_AUDIO_NOT_READY'));
    var release = mediaCache.protect(token);
    var record = { users: 0, done: false, cancel: audioCancel.create() };
    var deadline = setTimeout(function () { record.cancel.abort('WEBOS_AUDIO_TIMEOUT'); }, 18000);
    function finish() { record.done = true; clearTimeout(deadline); if (audioJobs[token] === record) delete audioJobs[token]; release(); }
    record.promise = Promise.resolve().then(function () {
      audioCancel.check(record.cancel.signal);
      return source ? audioMedia.buildBatched(source.prefix, source.length, function (spans, currentSignal) { return audioRange.read(source, spans, currentSignal); }, record.cancel.signal) : audioMedia.fromFile(file, record.cancel.signal);
    }).then(function (value) {
      audioCancel.check(record.cancel.signal);
      audioCache.push({ token: token, at: Date.now(), value: value });
      audioCache.sort(function (a, b) { return a.at - b.at; });
      while (audioCache.length > 2 || audioCache.reduce(function (n, entry) { return n + entry.value.body.length; }, 0) > 16 * 1024 * 1024) audioCache.shift();
      return value;
    }).then(function (value) { finish(); return value; }, function (error) { record.cancel.abort(); finish(); throw error; });
    audioJobs[token] = record; return join(record);
  }

  function parseMediaByteRange(value, length) {
    if (value == null) return { start: 0, end: length - 1, partial: false };
    if (length <= 0) return null;
    var match = /^bytes=(\d*)-(\d*)$/i.exec(String(value).trim());
    if (!match || match[1] === '' && match[2] === '') return null;
    function safeInteger(raw) {
      if (!/^\d+$/.test(raw)) return null;
      var parsed = Number(raw);
      return isFinite(parsed) && Math.floor(parsed) === parsed && parsed <= 9007199254740991 ? parsed : null;
    }
    if (match[1] === '') {
      var suffix = safeInteger(match[2]);
      if (suffix == null || suffix <= 0) return null;
      suffix = Math.min(suffix, length);
      return { start: length - suffix, end: length - 1, partial: true };
    }
    var start = safeInteger(match[1]);
    if (start == null || start >= length) return null;
    var end = match[2] === '' ? length - 1 : safeInteger(match[2]);
    if (end == null || end < start) return null;
    return { start: start, end: Math.min(end, length - 1), partial: true };
  }

  function ifRangeMatches(value, etag, modifiedAt) {
    if (!value) return true;
    if (String(value).trim() === etag) return true;
    var date = Date.parse(value);
    return isFinite(date) && Math.floor(modifiedAt / 1000) <= Math.floor(date / 1000);
  }

  function serveMedia(req, res, token) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return jsonResponse(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
    }
    if (!/^[a-f0-9]{24}$/.test(token)) return jsonResponse(res, 400, { ok: false, error: '媒体标识无效' });
    ensureCacheRoot();
    mediaCache.touch(token);
    var releaseRead = mediaCache.protect(token);
    res.once('close', releaseRead);
    res.once('finish', releaseRead);
    if (rangeSources[token]) {
      rangeSources[token].lastUsedAt = Date.now();
      return rangeMedia.serve(req, res, rangeSources[token], function (status) {
        mediaStatus[token] = { status: status, at: Date.now(), mode: 'range' };
      });
    }
    var file = path.join(ensureCacheRoot(), token, token + '.mp4');
    var stat;
    try { stat = fs.statSync(file); } catch (error) { mediaStatus[token] = { status: 404, at: Date.now() }; return jsonResponse(res, 404, { ok: false, error: '媒体尚未准备好' }); }
    if (!stat.isFile() || stat.size <= 0) { mediaStatus[token] = { status: 404, at: Date.now() }; return jsonResponse(res, 404, { ok: false, error: '媒体缓存无效' }); }
    var range = parseMediaByteRange(req.headers.range, stat.size);
    if (!range) {
      mediaStatus[token] = { status: 416, at: Date.now() };
      res.statusCode = 416;
      res.setHeader('Content-Range', 'bytes */' + stat.size);
      return res.end();
    }
    var modifiedAt = stat.mtime.getTime();
    var etag = '"' + stat.size + '-' + modifiedAt + '"';
    if (range.partial && req.headers['if-range'] && !ifRangeMatches(req.headers['if-range'], etag, modifiedAt)) {
      range = { start: 0, end: stat.size - 1, partial: false };
    }
    var start = range.start;
    var end = range.end;
    res.statusCode = range.partial ? 206 : 200;
    mediaStatus[token] = { status: res.statusCode, at: Date.now() };
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', String(end - start + 1));
    res.setHeader('Cache-Control', 'private, max-age=900');
    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', stat.mtime.toUTCString());
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range, If-Range');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    if (range.partial) res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + stat.size);
    if (req.method === 'HEAD') return res.end();
    var stream = fs.createReadStream(file, { start: start, end: end });
    res.once('close', function () { stream.destroy(); });
    stream.on('error', function (error) {
      mediaStatus[token] = { status: 500, at: Date.now() };
      if (res.headersSent) { if (typeof res.destroy === 'function') res.destroy(error); return; }
      jsonResponse(res, 500, { ok: false, error: '媒体缓存读取失败' });
    });
    stream.pipe(res);
  }

  function jsonResponse(res, status, payload) { var body = JSON.stringify(payload); res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range'); res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS'); res.end(body); }
  function fetchHTML(target, signal, timeout) { return requestBuffer(target, 'GET', { 'User-Agent': 'Googlebot', Accept: 'text/html' }, null, 12 * 1024 * 1024, signal, timeout).then(function (response) { if (response.status < 200 || response.status >= 300) throw fail('官网 HTTP ' + response.status); return response.body.toString('utf8'); }); }
  function routerData(html) { var marker = html.indexOf('_ROUTER_DATA'); if (marker < 0) throw fail('页面缺少 _ROUTER_DATA'); var start = html.indexOf('{', marker); if (start < 0) throw fail('页面数据起点无效'); var depth = 0, string = false, escaped = false, end = start; for (; end < html.length; end++) { var c = html.charAt(end); if (string) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') string = false; continue; } if (c === '"') string = true; else if (c === '{' || c === '[') depth++; else if (c === '}' || c === ']') { depth--; if (!depth) break; } } try { return parseExactJSON(html.slice(start, end + 1)); } catch (error) { throw fail('页面数据解析失败'); } }
  // Deferred detail loader is inert HTML data, never a script to execute.
  // Decode the HTML attribute once, then the nested JSON using exact IDs.
  function htmlAttributeText(text) {
    var named = { quot: '"', apos: "'", amp: '&', lt: '<', gt: '>' };
    return String(text).replace(/&(#x[0-9a-f]+|#[0-9]+|quot|apos|amp|lt|gt);/gi, function (entity, value) {
      if (value.charAt(0) !== '#') return named[value.toLowerCase()] || entity;
      var code = value.charAt(1).toLowerCase() === 'x' ? parseInt(value.slice(2), 16) : parseInt(value.slice(1), 10);
      if (!(code > 0 && code <= 1114111) || code >= 55296 && code <= 57343) return entity;
      if (code <= 65535) return String.fromCharCode(code);
      code -= 65536;
      return String.fromCharCode(55296 + (code >> 10), 56320 + (code & 1023));
    });
  }
  function extractDeferredRecommendations(html) {
    var tags = /<script\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, tag;
    while ((tag = tags.exec(html))) {
      var pattern = /\s([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, match, attributes = {};
      while ((match = pattern.exec(tag[0]))) attributes[match[1].toLowerCase()] = htmlAttributeText(match[2] === undefined ? match[3] : match[2]);
      if (attributes['data-fn-name'] !== 'mergeLoaderData' || !attributes['data-fn-args']) continue;
      try {
        var args = parseExactJSON(attributes['data-fn-args']);
        if (!Array.isArray(args) || args[0] !== 'detail_page' || !Array.isArray(args[1])) continue;
        for (var i = 0; i < args[1].length; i++) {
          var entry = args[1][i];
          if (!entry || entry.key !== 'recommendations' || entry.routerDataFnName !== 'p' || !Array.isArray(entry.routerDataFnArgs) || typeof entry.routerDataFnArgs[0] !== 'string') continue;
          var data = parseExactJSON(entry.routerDataFnArgs[0]);
          if (data && typeof data === 'object' && !Array.isArray(data) && (data.isSuccess === undefined || bool(data.isSuccess))) return data;
        }
      } catch (ignored) { /* A malformed optional loader does not break detail playback. */ }
    }
    return null;
  }
  function findObject(value, key) { if (!value || typeof value !== 'object') return null; if (!Array.isArray(value) && value[key] && typeof value[key] === 'object' && !Array.isArray(value[key])) return value[key]; var keys = Object.keys(value); for (var i = 0; i < keys.length; i++) { var found = findObject(value[keys[i]], key); if (found) return found; } return null; }
  function findArray(value, key) { if (!value || typeof value !== 'object') return null; if (!Array.isArray(value) && Array.isArray(value[key])) return value[key]; var keys = Object.keys(value); for (var i = 0; i < keys.length; i++) { var found = findArray(value[keys[i]], key); if (found) return found; } return null; }
  // Match the Go core's HEIC alternative without changing the signed original.
  function browserCoverFallback(cover) {
    var parsed;
    try { parsed = url.parse(cover); } catch (ignored) { return ''; }
    var pathname = parsed.pathname || '';
    var hostname = String(parsed.hostname || '').toLowerCase();
    if (!/\.heic$/i.test(pathname) || !/\.(?:fqnovelpic|byteimg)\.com$/.test(hostname) ||
        pathname.indexOf('/novel-pic/') !== 0 || pathname.indexOf('~') < 0) return '';
    return 'https://p3-novel.byteimg.com' + pathname.split('~')[0] + '~tplv-shrink:640:0.image';
  }
  function rankBadge(object) {
    var rows = object && Array.isArray(object.rec_tags) ? object.rec_tags : [];
    for (var i = 0; i < rows.length; i++) {
      var tag = rows[i];
      if (!tag || String(tag.rec_type) !== '9' || typeof tag.content !== 'string') continue;
      var label = tag.content.trim();
      if (label.indexOf('榜') >= 0 && Array.from(label).length <= 80 && !/[\x00-\x1f\x7f-\x9f<>/\\]/.test(label)) return label;
    }
    return '';
  }
  function dramaTags(object) {
    var tags = stringArray(object.tags);
    if (tags.length) return tags;
    if (typeof object.category_schema !== 'string' || object.category_schema.length > 65536) return [];
    try {
      var categories = JSON.parse(object.category_schema);
      if (!Array.isArray(categories)) return [];
      categories.some(function (category) {
        var name = category && typeof category.name === 'string' ? category.name.trim() : '';
        if (name && Array.from(name).length <= 40 && tags.indexOf(name) < 0) tags.push(name);
        return tags.length >= 8;
      });
    } catch (error) { return []; }
    return tags;
  }
  function normalize(value) {
    if (!value || typeof value !== 'object') return null;
    var object = value.video_data && typeof value.video_data === 'object' ? value.video_data : value;
    if (first(object.content_type, object.contentType) === '1003') {
      var album = creatorAlbum.normalize(object.album_info, object);
      if (album) { album.tags = dramaTags(object.album_info || {}); var albumCoverFallback = browserCoverFallback(album.cover); if (albumCoverFallback) album.cover_fallback = albumCoverFallback; }
      return album;
    }
    var id = first(object.series_id_str, object.series_id, object.seriesId, object.book_id, object.id);
    if (!id) return null;
    var vids = stringArray(object.vid_list); if (!vids.length) vids = stringArray(object.episodeVids);
    var episodeCount = number(first(object.episode_cnt, object.episode_total_cnt)) || vids.length;
    var item = { series_id: id, title: first(object.series_title, object.series_name, object.title, '未命名短剧'), cover: first(object.series_cover, object.cover, object.cover_url), intro: first(object.series_intro, object.video_desc, object.description), score: first(object.score, object.rating, object.scoreText).replace(/^评分/, ''), play_count: number(object.play_cnt), episode_count: episodeCount, accessible_episode_cnt: number(object.accessible_episode_cnt) || episodeCount, vid: first(object.vid, object.video_id, vids[0]), vid_list: vids, tags: dramaTags(object), content_type: first(object.content_type, object.contentType), video_category_type: first(object.video_category_type, object.videoCategoryType), rank: number(object.rank), heat: first(object.heatText), season_index: number(object.season_index), is_multi_season: bool(object.is_multi_season), followed: bool(object.followed) || bool(object.is_subscribed), following_update: bool(object.following_update), follow_count: number(object.follow_count), series_status: first(object.series_status, object.status) };
    var fallback = browserCoverFallback(item.cover);
    var badge = rankBadge(object);
    if (badge) item.rank_badge = badge;
    if (fallback) item.cover_fallback = fallback;
    return item;
  }
  function normalizeRows(rows) { var seen = {}; return (rows || []).map(normalize).filter(function (item) { if (!item || seen[item.series_id]) return false; seen[item.series_id] = true; return true; }); }
  function normalizeSeriesActors(value) {
    var actors = [], seen = {};
    function append(raw) {
      if (!raw || typeof raw !== 'object') return;
      var person = raw;
      if (person.user_info && typeof person.user_info === 'object') person = person.user_info;
      if (person.base_info && typeof person.base_info === 'object') person = person.base_info;
      var id = first(person.celebrity_id, person.actor_id, person.actor_id_str, person.person_id);
      var name = first(person.nickname, person.user_name, person.celebrity_name, person.actor_name, person.name);
      if (!name) return;
      var key = id || name;
      if (seen[key]) return;
      seen[key] = true;
      actors.push({ id: id, name: name, avatar: first(person.user_avatar, person.avatar, person.avatar_url, person.cover_url) });
    }
    function walk(node) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      ['celebrities', 'celebrity_list', 'actors', 'actor_list'].forEach(function (key) {
        if (Array.isArray(node[key])) node[key].forEach(append);
      });
      Object.keys(node).forEach(function (key) {
        if (['celebrities', 'celebrity_list', 'actors', 'actor_list'].indexOf(key) < 0) walk(node[key]);
      });
    }
    walk(value);
    return actors;
  }
  function arraysByKeys(value, names, output) {
    if (!value || typeof value !== 'object') return output;
    if (Array.isArray(value)) { value.forEach(function (item) { arraysByKeys(item, names, output); }); return output; }
    Object.keys(value).forEach(function (key) {
      var child = value[key];
      if (names.indexOf(key) >= 0 && Array.isArray(child)) output.push.apply(output, child);
      else if (child && typeof child === 'object') arraysByKeys(child, names, output);
    });
    return output;
  }
  function normalizeSeriesReviews(value) {
    return arraysByKeys(value, ['reviews', 'review_list'], []).map(function (raw) {
      var review = raw && raw.review && typeof raw.review === 'object' ? raw.review : raw || {};
      var common = review.common || {}, content = common.content || {};
      var text = first(review.content, review.text, content.text);
      if (!text) return null;
      return { id: first(review.review_id, review.comment_id, review.id), user_name: first(review.user_name, review.username, review.name), avatar: first(review.avatar, review.user_avatar), content: text, rating: number(review.rating), digg_count: number(review.digg_count) || number(review.like_count), reply_count: number(review.reply_count), create_time: number(review.create_time) || number(review.create_timestamp) };
    }).filter(Boolean);
  }
  function normalizeRelatedDramas(value, currentID) {
    var seen = Object.create(null), rows = [];
    // Prefer the dedicated drama list, not the mixed relatedItems UI rows.
    ['relatedDramas', 'related_list', 'videoList', 'related', 'detail_page_more_related', 'related_video', 'rawRelatedVideo'].forEach(function (key) {
      var found = findArray(value, key);
      if (found) rows.push.apply(rows, found);
    });
    return rows.map(function (raw) {
      if (raw && raw.model && typeof raw.model === 'object') raw = raw.model;
      var item = normalize(raw);
      if (!item || item.title === '未命名短剧') return null;
      var object = raw && raw.video_data && typeof raw.video_data === 'object' ? raw.video_data : raw;
      if (object.playable !== undefined && !bool(object.playable) || bool(object.disable_play) || bool(object.upcoming) || item.content_type === '1007') return null;
      var count = /^共([0-9]{1,5})集$/.exec(first(object.episode_right_text));
      if (!item.episode_count && count) item.episode_count = Number(count[1]);
      return item;
    }).filter(function (item) {
      if (!item || !validID(item.series_id) || /^0+$/.test(item.series_id) || item.series_id === currentID || seen[item.series_id]) return false;
      seen[item.series_id] = true;
      return true;
    });
  }

  var categoryFilterNames = {
    genre: '体裁', category_dim_theme: '主题', category_dim_role: '设定',
    category_dim_epoch: '背景', sort: '推荐', gender: '受众',
    online_time: '时间', creation_status: '状态'
  };
  function validCategoryFilter(type, value) {
    if (!Object.prototype.hasOwnProperty.call(categoryFilterNames, type)) return false;
    if (!value) return true;
    if (type === 'genre') return ['short_play', 'comic_series', 'ai_series'].indexOf(value) >= 0;
    if (type === 'category_dim_theme' || type === 'category_dim_role' || type === 'category_dim_epoch') return /^cate_[0-9]{1,8}$/.test(value);
    if (type === 'sort') return ['hot_score', 'online_time', 'hot_collect'].indexOf(value) >= 0;
    if (type === 'gender') return value === '0' || value === '1';
    if (type === 'online_time') return ['days_7', 'days_14', 'days_30', 'days_90'].indexOf(value) >= 0;
    if (type === 'creation_status') return value === 'creation_status_0' || value === 'creation_status_1';
    return false;
  }
  function normalizeCategoryFilters(raw) {
    var result = [], statusIndex = -1;
    (Array.isArray(raw) ? raw : []).forEach(function (row) {
      if (!row || !Object.prototype.hasOwnProperty.call(categoryFilterNames, row.type)) return;
      var options = [], seen = Object.create(null);
      (Array.isArray(row.items) ? row.items : []).forEach(function (item) {
        var id = first(item && item.selector_item_id), label = first(item && item.show_name);
        if (!id || !label || seen[id] || !validCategoryFilter(row.type, id)) return;
        seen[id] = true; options.push({ id: id, label: label });
      });
      if (!options.length) return;
      if (row.type === 'creation_status') statusIndex = result.length;
      result.push({ type: row.type, label: categoryFilterNames[row.type], options: options });
    });
    var status = { type: 'creation_status', label: categoryFilterNames.creation_status, options: [
      { id: 'creation_status_0', label: '已完结' }, { id: 'creation_status_1', label: '连载中' }
    ] };
    if (statusIndex < 0) {
      statusIndex = result.findIndex ? result.findIndex(function (row) { return row.type === 'online_time'; }) : -1;
      if (statusIndex < 0) statusIndex = result.length;
      result.splice(statusIndex, 0, status);
    } else {
      result[statusIndex] = status;
    }
    return result;
  }

  function category(pathName, offset, filters, selectors) {
    filters = filters || {};
    var scene = pathName === '/category/comic' ? 'comic' : pathName.indexOf('comic') >= 0 ? 'comic_series' : pathName.indexOf('ai') >= 0 ? 'ai_series' : 'default';
    var defaultGenre = scene === 'comic_series' ? 'comic_series' : scene === 'ai_series' ? 'ai_series' : scene === 'comic' ? 'comic' : 'short_play';
    var selection = { genre: [defaultGenre], sort: [pathName.indexOf('/new/') === 0 ? 'online_time' : 'hot_score'], category_dim_theme: [], category_dim_role: [], category_dim_epoch: [], gender: [], online_time: [], creation_status: [] };
    Object.keys(categoryFilterNames).forEach(function (key) {
      if (filters[key] === undefined) return;
      var value = trim(filters[key]);
      if (!validCategoryFilter(key, value)) throw fail('分类筛选参数无效: ' + key);
      selection[key] = value ? [value] : [];
    });
    var pageOffset = Number(offset) || 0;
    // Category is an app API endpoint, so it needs the same one-shot device
    // identity and Passport envelope as the other catalogue calls. An
    // unsigned POST may return an empty body even though the endpoint exists.
    var body = { filter_ids: first(filters.shown), req_scene: scene, offset: pageOffset, need_selector_panel: !!selectors, limit: 15, select_items: selection, session_id: first(filters.session_id), req_type: selectors ? 'default' : 'only_content', client_req_type: 3 };
    return signedJSON('/reading/distribution/category/landpage/v/', 'POST', {}, body).then(function (payload) {
      var data = payload && payload.data || {};
      var items = normalizeRows(data.video_data);
      var hasMore = bool(data.has_more);
      var nextOffset = number(data.next_offset);
      if (!nextOffset && hasMore) nextOffset = pageOffset + items.length;
      return { items: items, has_more: hasMore, next_offset: nextOffset, session_id: first(data.session_id), filters: selectors ? normalizeCategoryFilters(data.selector_rows) : undefined, source: 'webos-category' };
    });
  }
  function rankOptions(selector) {
    var outer = selector && selector.outer_row || {};
    return (outer.items || []).map(function (row) {
      var item = { id: first(row.selector_item_id), label: first(row.show_name), selected: !!row.is_selected, children: rankOptions(row.sub_cell_selector), panels: [] };
      var panelRows = row.panel_selector && row.panel_selector.inner_rows || [];
      item.panels = panelRows.map(function (panel) { return { type: first(panel.type), label: first(panel.row_name), options: (panel.items || []).map(function (option) { return { id: first(option.selector_item_id), label: first(option.show_name) }; }).filter(function (option) { return option.label; }) }; });
      return item;
    }).filter(function (item) { return item.label; });
  }
  function rank(query) {
    query = query || {};
    var offset = Number(query.offset) || 0;
    var params = { tab_type: offset > 0 ? '18' : '26', client_req_type: '2', client_template: '2', background_selected_items: '', category_id: '0', limit: '20', cell_sub_id: '0', gender: '2', cell_id: '7470092475068071998', selected_items: query.rank || '', sub_selected_items: query.rank_sub || '', panel_selected_items: query.rank_panel || '', offset: String(offset), session_id: query.session_id || '', filter_ids: query.shown || '', unlimited_selector_change_type: '0' };
    return signedJSON('/reading/bookapi/bookmall/cell/change/v', 'GET', params, null).then(function (payload) {
      var data = payload && payload.data || {}; var view = data.cell_view || {}; var items = [];
      (view.cell_data || []).forEach(function (cell) {
        var videos = cell && cell.video_data;
        if (videos && !Array.isArray(videos)) videos = [videos];
        (videos || []).forEach(function (video) { var item = normalize(video); if (item) items.push(item); });
        (cell && cell.ugc_user_data || []).forEach(function (actor) {
          var user = actor.user_info || {}; var base = user.base_info || {}; var id = first(base.actor_id_str, base.actor_id);
          if (!validID(id)) return;
          var rec = actor.rec_text_item || {};
          items.push({ series_id: 'actor-' + id, actor_id: id, title: first(base.user_name), cover: first(base.user_avatar), intro: first(actor.intro), heat: first(rec.RecommendText), tags: stringArray(actor.sub_title_list) });
        });
      });
      var hasMore = payload && data.next_offset != null ? bool(data.has_more) : bool(view.has_more);
      var nextOffset = data.next_offset == null ? number(view.next_offset) : number(data.next_offset);
      var sessionID = first(data.session_id, view.session_id);
      if (nextOffset <= offset) hasMore = false;
      return { items: items, has_more: hasMore, next_offset: nextOffset, session_id: sessionID, ranks: rankOptions(view.cell_selector), source: 'webos-rank-api' };
    });
  }

  // The public reservation board is distinct from the signed playable rank.
  // Keep exact IDs and never reinterpret a trailer as a playable future title.
  function reservationRank(query) {
    query = query || {};
    var offset = Number(query.offset) || 0;
    if (offset < 0 || offset % 20 || offset > 1980) return Promise.reject(fail('预约榜分页参数无效', 400, 'RESERVATION_RANK_FORMAT'));
    var page = offset / 20 + 1, target = WEB_BASE + '/rank/subscribe-drama' + (page > 1 ? '?page=' + page : '');
    function formatError() { return fail('预约榜上游数据格式异常', 502, 'RESERVATION_RANK_FORMAT'); }
    function parse(body) {
      var content;
      try { content = findObject(routerData(body), 'content'); } catch (_) { throw formatError(); }
      if (!content || !Array.isArray(content.rankList) || content.isSuccess !== undefined && !bool(content.isSuccess)) throw formatError();
      var items = [], seen = Object.create(null);
      content.rankList.forEach(function (row) {
        if (!row || !bool(row.reservationOnly)) return;
        var drama = normalize(row);
        if (!drama || !validID(drama.series_id) || drama.series_id === '0' || seen[drama.series_id]) return;
        seen[drama.series_id] = true;
        var id = first(row.item_id, row.itemId, row.seriesId, row.id, drama.series_id);
        drama.reservation_id = validID(id) && id !== '0' ? id : '';
        drama.upcoming = true; drama.vid = ''; drama.vid_list = [];
        drama.publish_text = first(row.expectedPublishText, row.expected_publish_text, row.publishText);
        drama.reservation_text = first(row.subscribeText, row.subscribe_text, row.reservationText);
        if (Array.isArray(row.tags) && row.tags.length) drama.tags = row.tags;
        items.push(drama);
      });
      var pages = Math.max(1, number(content.pagination && content.pagination.totalPages));
      return { items: items, has_more: page < pages, next_offset: page * 20 };
    }
    var deadline = Date.now() + 12000;
    function attempt(n) {
      var cancel = audioCancel.create(), remaining = Math.max(1, Math.min(6000, deadline - Date.now()));
      var timer = setTimeout(function () { cancel.abort(); }, remaining);
      return requestBuffer(target, 'GET', {'User-Agent':'Googlebot',Accept:'text/html'}, null, 4*1024*1024, cancel.signal, remaining)
        .then(function (response) {
          clearTimeout(timer);
          if (response.status !== 200) { var error = fail('预约榜上游 HTTP ' + response.status, 502, 'RESERVATION_RANK_HTTP'); error.upstreamStatus = response.status; throw error; }
          return parse(response.body.toString('utf8'));
        }, function (error) {
          clearTimeout(timer);
          throw fail(cancel.signal.aborted || error.code === 'UPSTREAM_TIMEOUT' ? '预约榜请求超时' : '无法连接红果官网预约榜', 502, cancel.signal.aborted || error.code === 'UPSTREAM_TIMEOUT' ? 'RESERVATION_RANK_TIMEOUT' : 'RESERVATION_RANK_NETWORK');
        }).catch(function (error) {
          var retry = error.code === 'RESERVATION_RANK_TIMEOUT' || error.code === 'RESERVATION_RANK_NETWORK' || error.code === 'RESERVATION_RANK_HTTP' && error.upstreamStatus >= 500;
          if (n === 0 && retry && Date.now()+250 < deadline) return new Promise(function (resolve) { setTimeout(resolve,250); }).then(function () { return attempt(1); });
          throw error;
        });
    }
    return attempt(0);
  }

  function newSeries(query) {
    query = query || {};
    var offset = Number(query.offset) || 0;
    var params = { change_type: '1', selected_items: 'firstonlinetime_new', client_req_type: '1', cell_id: '7431550523368554558', limit: '20', offset: String(offset), cell_gender: query.gender || '2', session_id: query.session_id || '' };
    return signedJSON('/reading/bookapi/bookmall/cell/change/v1/', 'GET', params, null).then(function (payload) {
      var data = payload && payload.data || {}; var view = data.cell_view || {};
      var items = normalizeRows(view.video_data || []);
      return { items: items, has_more: bool(data.has_more), next_offset: number(data.next_offset), session_id: first(data.session_id), source: 'webos-new-api' };
    });
  }

  function feedRows(cells, allowMissingVid) {
    var items = [], seen = {};
    function append(raw, disabled, parent) {
      var value = raw && raw.video_detail || raw;
      var item = normalize(value);
      if (!item || disabled || !validID(item.series_id) || !item.episode_count || seen[item.series_id]) return;
      item.vid = first(raw && raw.first_vid, item.vid);
      var badge = rankBadge(parent);
      if (badge) item.rank_badge = badge;
      if (!allowMissingVid && !validID(item.vid)) return;
      seen[item.series_id] = true; items.push(item);
    }
    function walk(rows) {
      (rows || []).forEach(function (cell) {
        if (!cell) return;
        if (cell.video_detail) append(cell.video_detail, cell.disable_play, cell);
        (cell.video_data || []).forEach(function (video) { if (!video || !video.video_detail) return; append(video.video_detail, video.disable_play, video); });
        walk(cell.cell_data);
      });
    }
    walk(cells); return items;
  }

  function legacyRecommend(query) {
    query = query || {};
    var tab = first(query.channel, '16');
    if (['16', '36', '39', '45'].indexOf(tab) < 0) return Promise.reject(fail('推荐频道无效'));
    var cell = first(query.feed_cell), plan = first(query.feed_plan);
    if (tab === '16') { cell = '7294257141911650341'; plan = '7294257258253254693'; }
    if (!cell || !plan) {
      var init = { bottom_tab_type: '7', landing_bottom_tab_type: '7', need_personal_recommend: '1', device_level: '3', screen_width_px: '1078', is_horizontal_screen: 'false', disable_digg_stat: 'false', auth_aweme: 'true', auth_backward: 'true', has_video_cache: 'false', last_tab_type: '0', last_tab_index: '0', tab_index: '0', req_rank_category_id: '0', video_type_preferences_str: '[]', tab_type: tab, offset: '0', session_id: '', client_req_type: '1' };
      return signedJSON('/reading/bookapi/bookmall/tab/v', 'GET', init, null).then(function (payload) {
        var data = payload && payload.data || {}; var tabs = data.tab_item || [];
        var selected = tabs.filter(function (item) { return String(item.tab_type) === tab; })[0];
        if (!selected) throw fail('推荐响应没有对应频道');
        var cells = selected.cell_data || [];
        var foundCell = '';
        cells.some(function (item) { var id = first(item.cell_id_str, item.cell_id); if (validID(id) && id !== '0') { foundCell = id; return true; } return false; });
        return { items: feedRows(cells), has_more: bool(selected.bottom_unlimited), next_offset: 0, session_id: first(selected.session_id), feed_cell: foundCell, feed_plan: first(data.bookstore_id), source: 'webos-recommend-api' };
      });
    }
    if (!validID(cell) || !validID(plan)) return Promise.reject(fail('推荐分页标识无效'));
    var params = { bottom_tab_type: '7', client_req_type: '2', client_template: '7', change_type: '0', category_id: '0', cell_sub_id: '0', limit: '0', need_personal_recommend: '1', video_type_preferences_str: '[]', cell_id: cell, plan_id: plan, tab_type: tab, offset: String(Number(query.offset) || 0), session_id: query.session_id || '', filter_ids: query.shown || '' };
    return signedJSON('/reading/bookapi/bookmall/cell/change/v', 'GET', params, null).then(function (payload) {
      var data = payload && payload.data || {}; var view = data.cell_view || {};
      return { items: feedRows(view.cell_data || []), has_more: bool(data.has_more), next_offset: number(data.next_offset), session_id: first(data.session_id), feed_cell: cell, feed_plan: plan, source: 'webos-recommend-api' };
    });
  }

  // Same discovery protocol as the Go core. Authenticated/guest reads use the
  // stable account adapter provided by the loopback service, never a fresh
  // playback identity for each page.
  function discoverRecommend(query, read) {
    query = query || {};
    if (typeof read !== 'function') return legacyRecommend(query); // legacy adapter for standalone tools
    var tab = first(query.channel, '16'), offset = Number(query.offset) || 0;
    if (['16','36','39'].indexOf(tab) < 0 || offset < 0 || offset > 100000 || Math.floor(offset) !== offset) return Promise.reject(fail('推荐分页无效'));
    var shown = first(query.shown);
    if (shown.length > 12000 || shown.split(',').some(function (id) { return id && (!validID(id) || id.length > 24); })) return Promise.reject(fail('推荐去重标识无效'));
    if (tab !== '16') {
      var scene = tab === '36' ? 'comic_series' : 'default';
      var body = { req_scene: scene, offset: offset, limit: 24, req_type: 'only_content', need_selector_panel: false, client_req_type: 3, select_items: {genre:[tab === '36' ? 'comic_series' : 'short_play'],sort:[],gender:[],category_dim_theme:[],category_dim_role:[],category_dim_epoch:[],online_time:[],creation_status:[]}, session_id:first(query.session_id), filter_ids:shown };
      return read('/reading/distribution/category/landpage/v/', 'POST', {}, body).then(function(payload) {
        var data = payload && payload.data; if (!data) throw fail('推荐数据缺失');
        var next = number(data.next_offset);
        return {items:normalizeRows(data.video_data),has_more:bool(data.has_more) && next>offset,next_offset:next,session_id:first(data.session_id),feed_mode:'category'};
      });
    }
    var mode = first(query.feed_mode), cell = first(query.feed_cell), plan = first(query.feed_plan), version = first(query.feed_version);
    if (version.length>4096 || /[\r\n\x00]/.test(version)) return Promise.reject(fail('推荐版本标识无效'));
    var params = {version_code:'74332',version_name:'7.4.3.32',manifest_version_code:'74332',update_version_code:'74332',bottom_tab_type:'7',landing_bottom_tab_type:'7',tab_type:'16',client_template:'7',need_personal_recommend:'1',offset:String(offset),session_id:first(query.session_id),filter_ids:shown,client_req_type:offset>0?'2':'1'};
    var endpoint = '/reading/bookapi/bookmall/tab/v1/';
    if (mode === 'cell') {
      if (!validID(cell)||cell==='0'||cell.length>30||!validID(plan)||plan==='0'||plan.length>30) return Promise.reject(fail('推荐分页标识无效'));
      endpoint = '/reading/bookapi/bookmall/cell/change/v1/';
      params.cell_id=cell;params.plan_id=plan;params.version_tag=version;params.change_type='0';params.client_req_type='2';
    } else if (mode && mode!=='tab') return Promise.reject(fail('推荐分页模式无效'));
    function rawCount(cells) {
      var count=0;
      (cells||[]).forEach(function(row){ if (!row) return; if (row.video_detail) count++; if (Array.isArray(row.video_data)) count+=row.video_data.length; if (Array.isArray(row.cell_data)) count+=rawCount(row.cell_data); });
      return count;
    }
    return read(endpoint,'GET',params,null,{signatureVersion:'7.4.3.32'}).then(function(payload){
      var data=payload && payload.data;if (!data) throw fail('推荐数据缺失');
      if (mode==='cell') {
        var view=data.cell_view;if (!view) throw fail('推荐续页数据缺失');
        var rows=Array.isArray(view.cell_data)?view.cell_data:[view], next=number(data.next_offset);
        return {items:feedRows(rows,true),has_more:next>offset && rawCount(rows)>0,next_offset:next,session_id:first(data.session_id),feed_mode:'cell',feed_cell:cell,feed_plan:plan,feed_version:version};
      }
      var selected=(data.tab_item||[]).filter(function(t){return String(t.tab_type)==='16';})[0];
      if (!selected) throw fail('推荐响应没有对应频道');
      var cells=selected.cell_data||[], count=rawCount(cells), result={items:feedRows(cells,true),has_more:count>0,next_offset:offset+count,session_id:first(selected.session_id),feed_mode:'tab',feed_version:first(selected.version_tag)};
      if (result.feed_version.length>4096 || /[\r\n\x00]/.test(result.feed_version)) throw fail('推荐版本标识无效');
      if (bool(selected.bottom_unlimited) && Number(selected.client_template)===7) {
        plan=first(selected.bookstore_id,data.bookstore_id);
        cells.some(function(entry){cell=first(entry.cell_id_str,entry.cell_id);if (!validID(cell)||cell==='0'||cell.length>30||!validID(plan)||plan==='0'||plan.length>30) return false;
          result.feed_mode='cell';result.feed_cell=cell;result.feed_plan=plan;result.next_offset=0;result.has_more=true;return true;
        });
      }
      return result;
    });
  }

  var recommendationRecent = null;
  function recentRecommendationIDs(ids) {
    var seen=Object.create(null),out=[];
    (Array.isArray(ids)?ids:[]).slice().reverse().some(function(id){
      if(typeof id==='string' && validID(id) && id.length<=24 && !seen[id]){seen[id]=true;out.push(id);}
      return out.length>=540;
    });
    return out.reverse();
  }
  function recentRecommendations() {
    if (recommendationRecent!==null) return recommendationRecent;
    try {
      var file=path.join(ensureDataRoot(),'recommendation-recent.json');
      if (fs.statSync(file).size>1024*1024) throw fail('推荐去重缓存过大');
      var parsed=readData('recommendation-recent.json',[]);
      recommendationRecent=Array.isArray(parsed)?parsed.slice(-54).filter(function(e){return e && typeof e.scope==='string' && e.scope.length<=80;}).map(function(e){return {scope:e.scope,ids:recentRecommendationIDs(e.ids)};}):[];
    }catch(ignored){recommendationRecent=[];}
    return recommendationRecent;
  }
  function recommend(query,read,owner) {
    if (typeof read!=='function'||typeof owner!=='string') return discoverRecommend(query,read);
    query=Object.assign({},query||{});
    var tab=first(query.channel,'16'), scope=owner+':'+tab;
    if (['16','36','39'].indexOf(tab)<0 || !/^(?:guest|account:[0-9]{1,32})$/.test(owner)) return discoverRecommend(query,read);
    var entries=recentRecommendations(), older=entries.filter(function(e){return e.scope===scope;})[0];
    var ids=older?older.ids.slice():[];
    query.shown=recentRecommendationIDs(ids.concat(first(query.shown).split(','))).slice(-200).join(',');
    return discoverRecommend(query,read).then(function(result){
      var current=recentRecommendations(), entry=current.filter(function(e){return e.scope===scope;})[0];
      var ids=entry?entry.ids.slice():[],seen=Object.create(null);
      ids.forEach(function(id){seen[id]=true;});
      var fresh=(result.items||[]).filter(function(item){
        var id=item&&item.series_id;
        if(!validID(id)||id.length>24||seen[id])return false;
        seen[id]=true;ids.push(id);return true;
      });
      if(fresh.length){
        recommendationRecent=current.filter(function(e){return e.scope!==scope;});
        recommendationRecent.push({scope:scope,ids:recentRecommendationIDs(ids)});
        recommendationRecent=recommendationRecent.slice(-54);
        try{writeData('recommendation-recent.json',recommendationRecent);}catch(ignored){}
      }
      result.items=fresh;
      return result;
    });
  }

  function publicationItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var sub = raw.subscribe_data || {};
    var item = normalize(sub);
    if (!item && validID(String(raw.item_id || ''))) item = { series_id: String(raw.item_id), title: first(raw.name), cover: first(raw.cover), intro: first(raw.item_desc), episode_count: 0, vid: '' };
    if (!item || !item.title) return null;
    item.reservation_id = validID(String(raw.item_id || '')) && String(raw.item_id) !== '0' ? String(raw.item_id) : '';
    item.upcoming = !(raw.is_online === true || raw.is_online === 1);
    item.reserved = !!(raw.has_subscribed === true || raw.has_subscribed === 1);
    item.publish_time = number(raw.schedule_publish_time) || number(raw.expected_publish_time);
    item.publish_text = first(raw.sub_info, raw.expected_rec_text);
    item.tags = stringArray(item.tags);
    if (!item.tags.length) item.tags = stringArray(raw.categories).length ? stringArray(raw.categories) : stringArray(raw.sub_title_list);
    return item;
  }

  function calendar(query) {
    query = query || {};
    var offset = Number(query.offset) || 0;
    var params = { offset: String(offset), session_id: query.session_id || '', tab_type: '5', tab_style: '2', active_panel: '6', gender_type: '2', need_calendar_schema: 'true' };
    if (query.subscribe_offset != null && query.subscribe_offset !== '') params.subscribe_offset = String(query.subscribe_offset);
    if (query.date) params.target_date = String(query.date);
    return signedJSON('/reading/user/subscribe/list/v1/', 'GET', params, null).then(function (payload) {
      var data = payload && payload.data || {}; var loc = data.calendar_loc_info || {}; var schema = data.calendar_schema || {};
      var next = number(data.next_offset); var subOffset = loc.subscribe_offset == null ? null : number(loc.subscribe_offset);
      var advances = next > offset || subOffset != null && (query.subscribe_offset == null || subOffset > Number(query.subscribe_offset));
      return { items: (data.subscribe_items || []).map(publicationItem).filter(Boolean), has_more: (bool(data.has_more) || bool(loc.down_has_more)) && advances, next_offset: next, session_id: first(data.session_id), next_subscribe_offset: subOffset, calendar: { dates: stringArray(schema.date_list), default_date: first(schema.default_date), current_date: first(schema.current_date) }, source: 'webos-calendar-api' };
    });
  }
  function appendSearchRows(value, items, seen, depth) {
    if (depth > 6 || value == null) return;
    if (typeof value === 'string') {
      try { appendSearchRows(parseExactJSON(value), items, seen, depth + 1); } catch (ignored) {}
      return;
    }
    if (Array.isArray(value)) { value.forEach(function (row) { appendSearchRows(row, items, seen, depth + 1); }); return; }
    if (typeof value !== 'object') return;
    if (Array.isArray(value.video_data)) {
      value.video_data.forEach(function (row) { appendSearchRows(row, items, seen, depth + 1); });
    } else {
      var drama = normalize(value);
      if (drama && validID(drama.series_id) && drama.series_id !== '0' && drama.episode_count > 0 && !seen[drama.series_id]) {
        seen[drama.series_id] = true; items.push(drama);
      }
    }
    ['cell_data', 'data', 'items'].forEach(function (key) { if (value[key] != null) appendSearchRows(value[key], items, seen, depth + 1); });
    if (value.lynx_data) appendSearchRows(value.lynx_data, items, seen, depth + 1);
  }

  function parseAppSearch(payload, offset) {
    var data = payload && payload.data || {};
    var tabs = Array.isArray(data.search_tabs) ? data.search_tabs : Array.isArray(payload && payload.search_tabs) ? payload.search_tabs : [];
    var tab = tabs.filter(function (item) { return Number(item && item.tab_type) === 11; })[0];
    if (!tab) throw fail('App 搜索响应没有短剧分区', 502, 'APP_SEARCH_EMPTY', 'search');
    var items = [], seen = {};
    appendSearchRows(tab.data || [], items, seen, 0);
    var next = number(tab.next_offset);
    var hasMore = bool(tab.has_more);
    if (next <= offset) hasMore = false;
    return { items: items, has_more: hasMore, next_offset: next, search_id: first(tab.search_id), passback: first(tab.passback), source: 'app' };
  }

  function searchApp(query) {
    var offset = Number(query.offset) || 0;
    var params = {
      bookshelf_search_plan: '4', use_correct: 'true', user_is_login: '0', query: trim(query.q),
      count: '20', offset: String(offset), tab_type: '11', search_id: first(query.search_id), passback: first(query.passback)
    };
    return signedJSON('/reading/bookapi/search/tab/v', 'GET', params, null).then(function (payload) {
      return parseAppSearch(payload, offset);
    });
  }

  function parseWebSearch(payload, page) {
    var rows = payload && payload.searchList;
    var pageNumber = number(payload && payload.pageNum);
    var totalPages = number(payload && payload.totalPages);
    if (!Array.isArray(rows) || pageNumber !== page || totalPages < 0) throw fail('官网搜索响应缺少有效分页信息', 502, 'WEB_SEARCH_INVALID', 'search');
    var items = [], seen = {};
    rows.forEach(function (row) {
      if (!row || typeof row !== 'object' || !row.video_data || typeof row.video_data !== 'object') return;
      appendSearchRows(row.video_data, items, seen, 0);
    });
    var hasMore = bool(payload.hasMore) && (totalPages === 0 || page < totalPages) && rows.length > 0;
    return { items: items, has_more: hasMore, next_offset: page, source: 'web' };
  }

  function searchWebsite(query, page) {
    var target = WEB_BASE + '/api/search/result?query=' + querystring.escape(trim(query));
    if (page > 1) target += '&page=' + String(page);
    var attempt = 0;
    function requestPage() {
      attempt++;
      return requestBuffer(target, 'GET', { 'User-Agent': 'Mozilla/5.0 (Android TV; HongguoTV)', Accept: 'application/json', Referer: WEB_BASE + '/' }, null, MAX_JSON).then(function (response) {
        if (response.status < 200 || response.status >= 300) {
          var statusError = fail('官网搜索 HTTP ' + response.status, response.status, 'WEB_SEARCH_HTTP', 'search');
          if (attempt < 2 && response.status >= 500) return requestPage();
          throw statusError;
        }
        var text = response.body.toString('utf8');
        if (!trim(text)) throw fail('官网搜索返回空响应', 502, 'WEB_SEARCH_EMPTY', 'search');
        try { return parseWebSearch(parseExactJSON(text), page); } catch (error) {
          if (error && error.code === 'WEB_SEARCH_INVALID') throw error;
          throw fail('官网搜索响应不是有效 JSON', 502, 'WEB_SEARCH_INVALID', 'search');
        }
      }).catch(function (error) {
        if (attempt < 2 && error && ['ECONNRESET', 'ETIMEDOUT', 'UPSTREAM_TIMEOUT', 'EAI_AGAIN', 'ENETUNREACH'].indexOf(error.code) >= 0) return requestPage();
        throw error;
      });
    }
    return requestPage();
  }

  function search(query) {
    query = query || {};
    var text = trim(query.q);
    if (!text || text.length > 80) return Promise.reject(fail('搜索关键词无效', 400, 'SEARCH_PARAMETERS'));
    var source = first(query.source);
    if (source && source !== 'app' && source !== 'web') return Promise.reject(fail('搜索来源无效', 400, 'SEARCH_SOURCE_INVALID'));
    var rawOffset = query.offset == null || query.offset === '' ? '0' : String(query.offset);
    if (!/^\d{1,6}$/.test(rawOffset) || Number(rawOffset) > 100000) return Promise.reject(fail('搜索分页位置无效', 400, 'SEARCH_PARAMETERS'));
    var offset = Number(rawOffset);
    if (source === 'web') return searchWebsite(text, offset + 1);
    if (source === 'app') return searchApp(query);
    if (offset !== 0) return Promise.reject(fail('搜索分页来源缺失', 400, 'SEARCH_SOURCE_REQUIRED'));
    return searchApp({ q: text, offset: 0 }).catch(function (error) {
      // Website JSON is a deliberate first-page fallback. It has no App
      // device identity, cookie, search_id, or passback cursor.
      return searchWebsite(text, 1).catch(function (webError) {
        var combined = fail('App 搜索失败：' + String(error && error.message || error) + '；官网搜索失败：' + String(webError && webError.message || webError), 502, 'SEARCH_FAILED', 'search');
        throw combined;
      });
    });
  }
  function detail(seriesID, contentType) {
    if (!validID(seriesID) || String(seriesID) === '0') return Promise.reject(fail('series_id 无效'));
    if (String(contentType) === '1003') {
      return signedJSON('/novel/player/album_detail/v1/', 'POST', {}, { album_id: seriesID, series_ids: [], need_video_detail_info: true, biz_param: { video_platform: 3 } }).then(function (payload) {
        var item = creatorAlbum.parse(payload, seriesID);
        item.tags = dramaTags(payload.data.album_data);
        var fallback = browserCoverFallback(item.cover); if (fallback) item.cover_fallback = fallback;
        return item;
      });
    }
    var web = null, webCancel = audioCancel.create(), directoryCancel = audioCancel.create(), preloadCancel = audioCancel.create(), preloadTimer = null;
    var webTimer = setTimeout(function () { webCancel.abort(); }, 6000);
    var totalTimer = setTimeout(function () { directoryCancel.abort(); webCancel.abort(); }, 20000);
    function stopPreload() { preloadCancel.abort(); }
    directoryCancel.signal.addEventListener('abort', stopPreload);
    function cleanup() { clearTimeout(webTimer); clearTimeout(totalTimer); clearTimeout(preloadTimer); directoryCancel.signal.removeEventListener('abort', stopPreload); }
    return fetchHTML(WEB_BASE + '/detail?series_id=' + encodeURIComponent(seriesID), webCancel.signal, 6000).then(function (html) {
      var router = routerData(html), raw = findObject(router, 'seriesDetail'), drama = normalize(raw);
      if (!drama) throw fail('详情响应缺少剧集信息');
      if (drama.series_id !== seriesID) throw fail('详情返回的剧集与请求不一致', 502, 'DETAIL_IDENTITY_MISMATCH');
      drama.episodes = (drama.vid_list || []).map(function (vid, index) { var inferred = index >= drama.accessible_episode_cnt; return { index: index + 1, video_id: vid, title: '第' + (index + 1) + '集', locked: inferred, locked_inferred: inferred }; });
      var actors = normalizeSeriesActors(raw); if (!actors.length) actors = normalizeSeriesActors(router);
      var detailPage = findObject(router, 'detail_page') || router;
      drama.actors = actors; drama.related = normalizeRelatedDramas(detailPage, seriesID);
      if (!drama.related.length) drama.related = normalizeRelatedDramas(extractDeferredRecommendations(html), seriesID);
      drama.reviews = normalizeSeriesReviews(router);
      web = drama;
    }).catch(function (error) {
      if (error.code === 'DETAIL_IDENTITY_MISMATCH') throw error;
      // The App directory remains usable if website metadata is unavailable.
    }).then(function () {
      clearTimeout(webTimer);
      if (directoryCancel.signal.aborted) throw fail('分集目录读取超时，请重试', 504, 'DETAIL_TIMEOUT');
      if (web && seriesDirectory.complete(web)) return web;
      preloadTimer = setTimeout(stopPreload, 5000);
      return signedJSON('/novel/player/multi_video_detail/preload/v1', 'POST', {}, {
        dr_scene: 'preload', series_id: seriesID,
        biz_param: { detail_page_version: 0, disable_digg_stat: false, disable_video_relate_book: false, need_all_video_definition: false, need_mp4_align: false, source: 7, use_os_player: false, use_server_dns: false }
      }, { attempts: 1, timeout: 5000, signal: preloadCancel.signal }).then(function (payload) {
        clearTimeout(preloadTimer);
        return seriesDirectory.parse(payload, seriesID);
      }).catch(function () {
        clearTimeout(preloadTimer);
        if (directoryCancel.signal.aborted) throw fail('分集目录读取超时，请重试', 504, 'DETAIL_TIMEOUT');
        return signedJSON('/novel/player/video_detail/v1/', 'POST', {}, {
          series_id: seriesID,
          biz_param: { caller_scene: 'single_col', detail_page_version: 0, from_video_id: '', need_all_video_definition: false, need_mp4_align: false, source: 4, video_id_type: 1 }
        }, { attempts: 1, timeout: 5000, signal: directoryCancel.signal }).then(function (payload) {
          return seriesDirectory.parseSingle(payload, seriesID);
        }).catch(function () {
          if (directoryCancel.signal.aborted) throw fail('分集目录读取超时，请重试', 504, 'DETAIL_TIMEOUT');
          return seriesPlayerDirectory(seriesID, directoryCancel.signal).then(function (payload) {
            return seriesDirectory.parse(payload, seriesID);
          });
        });
      }).then(function (parsed) {
        if (directoryCancel.signal.aborted) throw fail('分集目录读取超时，请重试', 504, 'DETAIL_TIMEOUT');
        var app = normalize(parsed.video), result = web || app;
        Object.keys(parsed.directory).forEach(function (key) { result[key] = parsed.directory[key]; });
        if (!result.actors || !result.actors.length) result.actors = normalizeSeriesActors(parsed.video);
        if (!result.tags || !result.tags.length) result.tags = app.tags;
        if (!result.content_type) result.content_type = app.content_type;
        if (!result.video_category_type) result.video_category_type = app.video_category_type;
        return result;
      });
    }).then(function (result) { cleanup(); return result; }, function (error) { cleanup(); throw error; });
  }

  function seasonLabelRows(value) {
    return (Array.isArray(value) ? value : []).map(function (entry) {
      if (entry && typeof entry === 'object') return first(entry.content, entry.name, entry.show_name, entry.text);
      return trim(entry);
    }).filter(Boolean);
  }

  function parseOfficialSeasons(payload) {
    if (!payload || String(payload.code) !== '0') throw fail('官方系列剧未确认请求成功');
    var blocks = payload.data;
    if (!Array.isArray(blocks)) throw fail('官方系列剧响应缺少列表');
    var seen = {}, items = [];
    blocks.forEach(function (block) {
      (block && Array.isArray(block.video_data) ? block.video_data : []).forEach(function (row) {
        var item = normalize(row);
        if (!item || !validID(item.series_id) || seen[item.series_id]) return;
        seen[item.series_id] = true;
        var labels = seasonLabelRows(row.secondary_info_list);
        item.label = labels.filter(function (x) { return /^第[1-9][0-9]*季$/.test(x); })[0] || '';
        item.season_index = Number(item.season_index) || Number((item.label.match(/[0-9]+/) || [0])[0]) || 0;
        item.subtitle = seasonLabelRows(row.sub_title_list).join(' · ');
        item.is_multi_season = true;
        var subscribe = row.subscribe_item && typeof row.subscribe_item === 'object' ? row.subscribe_item : null;
        item.upcoming = !!subscribe || !item.vid || !item.episode_count;
        item.playable = !item.upcoming && !row.disable_play;
        item.reservation_id = item.upcoming && subscribe ? item.series_id : '';
        item.reserved = !!(subscribe && (subscribe.is_subscribed === true || subscribe.is_subscribed === 1));
        if (item.upcoming) item.vid = '';
        items.push(item);
      });
    });
    return items;
  }

  function loadSeasonRows(seriesID, complete) {
    var params = { scene: '10', from: 'single_col_same_ip_series', offset: '0', limit: '0', total_chapter_num: '0', current_chapter_num: '0', post_id: '0', is_horizontal_screen: 'false', bookstore_tab: '0', bookstore_tab_type: '0', book_id: seriesID, filter_ids: seriesID };
    // Keep the legacy nextSeason route unchanged; only the complete selector
    // uses the signed same-series request shared with the Go implementation.
    if (!complete) params.from = 'series_short_play_info';
    var reading = complete ? signedJSON('/reading/bookapi/plan/v', 'GET', params, null, { attempts: 1, timeout: 6000 }) : miniJSON('/reading/bookapi/plan/v', params);
    return reading.then(parseOfficialSeasons).then(function (items) {
      if (!items.length) throw fail('官方系列剧列表为空');
      return items;
    });
  }

  function seriesSeasons(seriesID) {
    if (!validID(seriesID)) return Promise.reject(fail('series_id 无效'));
    return loadSeasonRows(seriesID, true).then(function (items) {
      return { items: items, source: 'webos-plan' };
    }).catch(function () {
      var cancel = audioCancel.create(), deadline = setTimeout(function () { cancel.abort(); }, 12000);
      var related = relatedSeasons.create({
        normalize: normalize,
        request: function (values) {
          var hosts = ['https://api5-normal-sinfonlinec.fqnovel.com', 'https://api5-normal-hl.fqnovel.com', 'https://api5-normal-lf.fqnovel.com'], index = 0;
          function attempt() {
            if (cancel.signal.aborted) return Promise.reject(fail('相关作品读取超时'));
            return signedJSON('/reading/bookapi/plan/v:version/', 'GET', values, null, { attempts: 1, timeout: 4000, signal: cancel.signal, base: hosts[index++], signatureVersion: '7.2.2.32' }).then(function (payload) {
              relatedSeasons.parse(payload, values.book_id, normalize);
              return payload;
            }).catch(function (error) { if (index < hosts.length && !cancel.signal.aborted) return attempt(); throw error; });
          }
          return attempt();
        }
      });
      return related.load(seriesID).then(function (result) { clearTimeout(deadline); return result; }, function (error) { clearTimeout(deadline); throw error; });
    });
  }

  function nextSeason(seriesID) {
    if (!validID(seriesID)) return Promise.reject(fail('series_id 无效'));
    return loadSeasonRows(seriesID).then(function (items) {
      var current = items.filter(function (item) { return String(item.series_id) === String(seriesID); })[0];
      var currentIndex = current && Number(current.season_index) || 0;
      var sibling = items.filter(function (item) { return String(item.series_id) !== String(seriesID) && item.playable && Number(item.season_index) > 0; }).sort(function (a, b) { return Number(a.season_index) - Number(b.season_index); })[0];
      if (!sibling) return { current_season: currentIndex, next: null };
      function choose() {
        var next = items.filter(function (item) { return String(item.series_id) !== String(seriesID) && item.playable && Number(item.season_index) > currentIndex; }).sort(function (a, b) { return Number(a.season_index) - Number(b.season_index); })[0] || null;
        return { current_season: currentIndex, next: next };
      }
      if (currentIndex > 0) return choose();
      // plan/v can omit the requested current season. Confirm its number from
      // a sibling's reciprocal relation before crossing to another season.
      return loadSeasonRows(sibling.series_id).then(function (reciprocal) {
        var confirmed = reciprocal.filter(function (item) { return String(item.series_id) === String(seriesID); })[0];
        if (!confirmed || Number(confirmed.season_index) <= 0) throw fail('官方季关系未确认当前季，已停止自动跨季');
        currentIndex = Number(confirmed.season_index);
        return choose();
      });
    });
  }

  var searchDiscovery = require('./search-discovery').create({
    request: function (values) { return signedJSON('/reading/bookapi/plan/v1/', 'GET', values, null, { attempts: 1, timeout: 6000 }); },
    normalize: normalize, decode: parseExactJSON
  });

  function suggestions(query) {
    query = trim(query);
    if (!query) return Promise.resolve({ items: [] });
    if (query.length > 100) return Promise.reject(fail('搜索关键词过长'));
    return publicJSON('/incent_resource/suggestion', { app_id: '8662', query: query, count: '10' }).then(function (payload) {
      var rows = payload && (payload.suggest_list || payload.suggestions) || [];
      return { items: rows.map(function (row) {
        row = row || {};
        var name = first(row.name, Array.isArray(row.display_words) && row.display_words[0]);
        if (!name) return null;
        var kind = first(row.word_type, 'common_query');
        var item = { kind: kind, key: first(row.keyword, name), name: name };
        if (kind === 'short_play_actor') item.actor_id = item.key;
        if (row.video_data && typeof row.video_data === 'object') {
          item.drama = normalize(row.video_data);
          item.meta = stringArray(row.video_data.category_list).slice(0, 3).join(' · ');
        }
        return item;
      }).filter(Boolean) };
    });
  }

  function actorWorks(actorID) {
    if (!validID(actorID)) return Promise.reject(fail('actor_id 无效'));
    return fetchHTML(WEB_BASE + '/character/' + encodeURIComponent(actorID)).then(function (html) {
      var router = routerData(html); var root = router && router.loaderData || {};
      var page = root['character_(id)/page'] || {};
      var user = page.userInfo || {};
      var id = first(user.actor_id, user.actor_id_str, user.person_id);
      if (id && id !== actorID) throw fail('演员作品响应与请求不一致');
      var rows = Array.isArray(page.videoList) ? page.videoList : [];
      return { actor: { id: actorID, name: first(user.user_name, user.name, '未知演员'), avatar: first(user.user_avatar, user.avatar), description: first(user.description, user.intro) }, items: normalizeRows(rows) };
    });
  }

  function engagementCount(value) {
    var count;
    if (typeof value === 'string') {
      if (!/^(0|[1-9][0-9]*)$/.test(value)) return null;
      count = Number(value);
    } else if (typeof value === 'number') count = value;
    else return null;
    if (!isFinite(count) || Math.floor(count) !== count || count < 0 || count > 9007199254740991) return null;
    return count;
  }
  function playerSeriesEngagement(seriesID, vid) {
    return seriesPlayerDirectory(seriesID, null, 1).then(function (payload) {
      var parsed = seriesDirectory.parse(payload, seriesID);
      var video = parsed.video || {};
      var rows = Array.isArray(video.video_list) ? video.video_list : [];
      var match = null;
      rows.forEach(function (row) {
        if (String(row.vid) !== vid) return;
        if (match) throw fail('player batch 包含重复的当前集', 502, 'ENGAGEMENT_IDENTITY');
        if (row.series_id != null && String(row.series_id) !== seriesID ||
            row.series_id_str != null && String(row.series_id_str) !== seriesID) {
          throw fail('player batch 当前集身份不一致', 502, 'ENGAGEMENT_IDENTITY');
        }
        match = row;
      });
      if (!match) throw fail('player batch 未返回当前集统计', 502, 'ENGAGEMENT_MISSING_EPISODE');
      var out = {
        series_id: seriesID,
        vid: vid,
        likes: engagementCount(match.digged_count),
        favorites: engagementCount(video.followed_cnt),
        comments: engagementCount(match.comment_count),
        episode_cover: first(match.episode_cover)
      };
      var badge = rankBadge(video);
      if (badge) out.rank_badge = badge;
      var metadata = { content_type: first(video.content_type), video_category_type: first(video.video_category_type), tags: dramaTags(video) };
      if (metadata.content_type || metadata.video_category_type || metadata.tags.length) out.metadata = metadata;
      return out;
    });
  }
  function engagement(seriesID, vid) {
    if (!validID(seriesID) || !validID(vid)) return Promise.reject(fail('短剧或视频 ID 无效'));
    return playerSeriesEngagement(seriesID, vid);
  }

  function discussion(seriesID, vid, query, danmaku) {
    query = query || {};
    if (!validID(seriesID) || !validID(vid)) return Promise.reject(fail('缺少短剧或集的视频 ID'));
    var cursor = first(query.cursor, '0');
    var params = { comment_source: danmaku ? '601' : '4', server_channel: danmaku ? '1000' : '18', group_id: vid, group_type: '30', comment_type: danmaku ? '20' : '4', sort: '1', need_count: 'true', book_id: seriesID, req_type: '0', count: danmaku ? '90' : '20', cursor: danmaku ? '0' : cursor, aid: '8662', compliance_status: '0' };
    if (danmaku) {
      var start = Number(query.start || 0), duration = Number(query.duration || 600000);
      if (!isFinite(start) || start < 0 || start > 86400000 || !isFinite(duration) || duration < 1 || duration > 86400000) return Promise.reject(fail('弹幕时间无效'));
      params.start_offset_time = String(start); params.playlet_item_duration = String(duration); params.need_danmaku_guide_type = '24';
    }
    params.business_param = JSON.stringify({ need_count: true, book_id: seriesID, req_type: 0 });
    return signedJSON('/novel/commentapi/comment/list/' + encodeURIComponent(vid) + '/v1/', 'GET', params, null).then(function (payload) {
      var data = payload && payload.data || {}, info = data.common_list_info || {};
      var rows = Array.isArray(data.data_list) ? data.data_list : [];
      return { items: rows.map(function (row) {
        var comment = row && (row.comment || row) || {}, common = comment.common || comment.Common || {}, content = common.content || {}, expand = comment.expand || {}, stat = comment.stat || {};
        var user = common.user_info || {}, base = user.base_info || {};
        return { comment_id: first(comment.comment_id), text: first(content.text), author: first(base.user_name), avatar: first(base.expand_user_avatar, base.user_avatar), created: number(common.create_timestamp), likes: number(stat.digg_count), replies: number(stat.reply_count), offset_ms: number(expand.offset_time), liked: !!(comment.user_action && comment.user_action.user_digg) };
      }).filter(function (item) { return validID(item.comment_id) && item.text; }), has_more: bool(info.has_more), next_cursor: first(info.cursor), total: number(info.total), window_end: 0 };
    });
  }

  function replies(seriesID, vid, commentID, query) {
    query = query || {};
    if (!validID(seriesID) || !validID(vid) || !validID(commentID)) return Promise.reject(fail('回复参数无效'));
    var body = { comment_source: 504, server_channel: 18, comment_id: commentID, comment_type: 4, group_id: vid, group_type: 30, business_param: { need_count: true, book_id: seriesID }, count: 10, cursor: first(query.cursor, '0'), aid: 8662, compliance_status: 0 };
    return signedJSON('/novel/commentapi/reply/list/' + encodeURIComponent(commentID) + '/v1/', 'POST', {}, body).then(function (payload) {
      var data = payload && payload.data || {}, info = data.comment_list_info || {}, rows = Array.isArray(data.reply_list) ? data.reply_list : [];
      return { items: rows.map(function (row) { var reply = row && (row.reply || row) || {}, common = reply.common || reply.Common || {}, content = common.content || {}, user = common.user_info || {}, base = user.base_info || {}; return { comment_id: first(reply.reply_id), text: first(content.text), author: first(base.user_name), avatar: first(base.expand_user_avatar, base.user_avatar), created: number(common.create_timestamp), likes: number((reply.stat || {}).digg_count), replies: number((reply.stat || {}).reply_count), offset_ms: 0, liked: !!(reply.user_action && reply.user_action.user_digg) }; }).filter(function (item) { return validID(item.comment_id) && item.text; }), has_more: bool(info.has_more), next_cursor: first(info.cursor), total: number(info.total) };
    });
  }

  function mediaDiagnostics(mediaPath) {
    var result = { version: 'webos-service', os: 'webos', arch: 'unknown', media_prepared: false, media_bytes: 0, media_http_status: 0, media_age_seconds: 0, media_state: 'none' };
    var match = /^\/minireel-proxy\/media\/([a-f0-9]{24})\.mp4$/.exec(String(mediaPath || ''));
    ensureCacheRoot();
    result.media_cache = mediaCache.diagnostics();
    var report = match ? preparationReports[match[1]] : lastForegroundPreparation;
    if (report && (match || report.media_preparation_stage !== 'ready')) Object.assign(result, report);
    if (!match) return result;
    var token = match[1], file = path.join(ensureCacheRoot(), token, token + '.mp4'), stat;
    try { stat = fs.statSync(file); result.media_prepared = stat.isFile(); result.media_bytes = stat.size; result.media_state = result.media_prepared ? 'ready' : 'missing'; } catch (ignored) { result.media_state = jobs[token] ? 'preparing' : 'missing'; }
    var status = mediaStatus[token];
    if (status) { result.media_http_status = status.status; result.media_age_seconds = Math.max(0, Math.floor((Date.now() - status.at) / 1000)); result.media_mode = status.mode || 'full'; }
    var rangeSource = rangeSources[token];
    if (rangeSource) {
      if (typeof rangeMedia.headDiagnostics === 'function') Object.assign(result, rangeMedia.headDiagnostics(rangeSource));
      result.media_mode = 'range';
      result.media_prepared = true;
      result.media_bytes = 0;
      result.media_range_length = rangeSource.length;
      result.media_init_bytes = rangeSource.prefix.length;
      result.media_sample_count = rangeSource.samples.length;
      result.media_metadata_bytes = rangeSource.prefix.length + rangeSource.samples.length * 128 + (rangeSource.key ? rangeSource.key.length : 0);
      result.media_state = 'range-ready';
    }
    return result;
  }

  function trimRangeSources(keepToken, keepSource) {
    var now = Date.now();
    var metadataBytes = keepSource ? keepSource.prefix.length + keepSource.samples.length * 128 + (keepSource.key ? keepSource.key.length : 0) : 0;
    if (metadataBytes > 24 * 1024 * 1024) throw fail('MP4 Range 索引超过内存限制');
    Object.keys(rangeSources).forEach(function (key) {
      if (key !== keepToken && !mediaCache.isActive(key) && now - Number(rangeSources[key].lastUsedAt || 0) > 15 * 60 * 1000) delete rangeSources[key];
    });
    var keys = Object.keys(rangeSources).filter(function (key) { return key !== keepToken && !mediaCache.isActive(key); });
    keys.sort(function (a, b) { return Number(rangeSources[a].lastUsedAt || 0) - Number(rangeSources[b].lastUsedAt || 0); });
    function totalBytes() {
      return Object.keys(rangeSources).reduce(function (total, key) {
        if (key === keepToken) return total;
        var source = rangeSources[key];
        return total + source.prefix.length + source.samples.length * 128 + (source.key ? source.key.length : 0);
      }, metadataBytes);
    }
    function otherCount() { return Object.keys(rangeSources).filter(function (key) { return key !== keepToken; }).length; }
    while ((otherCount() >= 2 || totalBytes() > 24 * 1024 * 1024) && keys.length) delete rangeSources[keys.shift()];
    if (otherCount() >= 2) throw fail('正在使用的 Range 索引已占满缓存，请稍后重试');
    if (totalBytes() > 24 * 1024 * 1024) throw fail('Range 索引缓存超过内存限制');
  }

  function videoModelDiagnostics() {
    if (!lastVideoModelDiagnostic) return { stage: 'idle', code: 'NOT_RUN' };
    return JSON.parse(JSON.stringify(lastVideoModelDiagnostic));
  }

  function foregroundVideoModelDiagnostics() {
    var diagnostic = lastForegroundPreparation && lastForegroundPreparation.media_video_model;
    return diagnostic ? JSON.parse(JSON.stringify(diagnostic)) : { stage: 'idle', code: 'NOT_RUN' };
  }

  function inspectVideoModel(vid) {
    var diagnostic;
    return videoOptions(String(vid || ''), null, { onDiagnostic: function (value) { diagnostic = value; } }).then(function () {
      return { ok: true, diagnostic: diagnostic };
    }, function (error) {
      return { ok: false, diagnostic: diagnostic, error: { status: Number(error && error.status) || 502, code: String(error && error.code || 'VIDEO_MODEL_ERROR'), stage: String(error && error.stage || 'video_model'), message: String(error && error.message || 'video_model 请求失败') } };
    });
  }

  function radar() {
    function remote(name) {
      var targets = ['https://ghfast.top/https://raw.githubusercontent.com/2252399314-cyber/hongguo-radar/main/data/derived/' + name + '.json', 'https://raw.githubusercontent.com/2252399314-cyber/hongguo-radar/main/data/derived/' + name + '.json'];
      var index = 0;
      function next() {
        if (index >= targets.length) return Promise.reject(fail('榜单雷达数据源不可用'));
        return requestBuffer(targets[index++], 'GET', { Accept: 'application/json', 'User-Agent': 'HongguoTV-Radar/1.0' }, null, 5 * 1024 * 1024).then(function (response) {
          if (response.status < 200 || response.status >= 300 || !response.body.length) throw fail('榜单雷达响应无效');
          try { return parseExactJSON(response.body.toString('utf8')); } catch (error) { throw fail('榜单雷达 JSON 无效'); }
        }).catch(next);
      }
      return next();
    }
    return Promise.all([remote('ranks_latest'), remote('growth_latest')]).then(function (values) {
      return { ranks: values[0], growth: values[1], ranks_stale: false, growth_stale: false };
    });
  }

  var dataRoot = '';
  function ensureDataRoot() {
    if (dataRoot) return dataRoot;
    var candidates = [];
    if (process.env.HONGGUO_WEBOS_DATA_DIR) candidates.push(process.env.HONGGUO_WEBOS_DATA_DIR);
    candidates.push('/var/palm/data/com.aston314.hongguo.webos.service/data');
    candidates.push(path.join(process.cwd(), 'data'));
    for (var i = 0; i < candidates.length; i++) { try { mkdirp(candidates[i], 448); dataRoot = candidates[i]; return dataRoot; } catch (ignored) {} }
    throw fail('webOS 数据目录不可写');
  }
  function dataDirectory() { return ensureDataRoot(); }
  function readData(name, fallback) {
    var file = path.join(ensureDataRoot(), name);
    try { return parseExactJSON(fs.readFileSync(file, 'utf8')); }
    catch (error) { if (error && error.code === 'ENOENT') return fallback; throw fail('本地数据文件损坏，未覆盖原记录'); }
  }
  function writeData(name, value) { var file = path.join(ensureDataRoot(), name); var temp = file + '.tmp'; fs.writeFileSync(temp, JSON.stringify(value), { mode: 384 }); fs.renameSync(temp, file); }

  function library() { var value = readData('library.json', { version: 1, entries: [], owner_id: '' }); if (!Array.isArray(value.entries)) value.entries = []; return value; }
  function changeLibrary(change) {
    change = change || {};
    var data = library(); var id = String(change.series_id || change.drama && change.drama.series_id || ''); var index = -1; data.entries.forEach(function (entry, i) { if (entry.drama && String(entry.drama.series_id) === id) index = i; });
    function clearEntry(entry, kind) {
      if (!kind || kind === 'history') { entry.last_played_at = 0; entry.episode = 0; entry.position = 0; entry.duration = 0; entry.video_id = ''; entry.completed = false; }
      if (!kind || kind === 'favorites') entry.favorite_at = 0;
      if (!kind || kind === 'likes') { entry.liked_at = 0; entry.liked_videos = []; }
    }
    if (change.action === 'clear' || change.action === 'remove') {
      if (['history', 'favorites', 'likes'].indexOf(change.kind) < 0) throw fail('记录类型无效');
      if (change.action === 'remove' && !validID(id)) throw fail('series_id 无效');
      if (change.action === 'clear') data.entries.forEach(function (entry) { clearEntry(entry, change.kind); });
      else if (index >= 0) clearEntry(data.entries[index], change.kind);
    } else {
      if (['progress', 'favorite', 'like'].indexOf(change.action) < 0) throw fail('记录操作无效');
      if (!change.drama || !validID(String(change.drama.series_id || '')) || !change.drama.title) throw fail('短剧信息无效');
      if (change.action !== 'progress' && typeof change.value !== 'boolean') throw fail('缺少收藏/点赞状态');
      if (index < 0) { data.entries.push({ drama: change.drama || {}, liked_videos: [] }); index = data.entries.length - 1; }
      var entry = data.entries[index]; entry.drama = change.drama || entry.drama;
      var now = Date.now();
      if (change.action === 'progress') {
        entry.episode = Number(change.episode) || 0; entry.video_id = String(change.video_id || ''); entry.position = Number(change.position) || 0; entry.duration = Number(change.duration) || 0; entry.completed = !!change.completed; entry.last_played_at = now;
        if (entry.episode < 1 || !validID(entry.video_id) || entry.position < 0 || entry.position > 86400 || entry.duration < 0 || entry.duration > 86400) throw fail('播放进度无效');
      }
      if (change.action === 'favorite') entry.favorite_at = change.value ? now : 0;
      if (change.action === 'like') {
        var videoID = String(change.video_id || '');
        if (videoID) {
          var episode = Number(change.episode) || 0;
          if (!validID(videoID) || videoID === '0' || episode < 1 || episode > 10000) throw fail('缺少当前播放集');
          entry.liked_videos = Array.isArray(entry.liked_videos) ? entry.liked_videos : [];
          entry.liked_videos = entry.liked_videos.filter(function (item) { return String(item.video_id) !== videoID; });
          if (change.value) entry.liked_videos.push({ video_id: videoID, episode: episode, liked_at: now });
          entry.liked_at = entry.liked_videos.reduce(function (latest, item) { return Math.max(latest, Number(item.liked_at) || 0); }, 0);
        } else {
          entry.liked_at = change.value ? now : 0;
        }
      }
    }
    data.entries = data.entries.filter(function (entry) { return entry.last_played_at || entry.favorite_at || entry.liked_at || entry.liked_videos && entry.liked_videos.length; });
    writeData('library.json', data); return data;
  }
  function searchHistory(method, query) {
    var data = readData('search-history.json', { items: [] }); if (!Array.isArray(data.items)) data.items = [];
    if (method === 'GET') return { items: data.items, limit: 10 };
    if (method === 'DELETE') { data.items = []; writeData('search-history.json', data); return { items: [], limit: 10 }; }
    query = trim(query); if (!query || query.length > 100 || /[\u0000-\u001f\u007f]/.test(query)) throw fail('请输入不超过100字的剧名或关键词'); data.items = [query].concat(data.items.filter(function (item) { return item !== query; })).slice(0, 10); writeData('search-history.json', data); return { items: data.items, limit: 10 };
  }

  module.exports = {
    prepare: prepare, prepareFmp4: prepareFmp4, prepareAudio: prepareAudio, serveMedia: serveMedia, category: category,
    recommend: recommend, newSeries: newSeries, calendar: calendar,
    rank: rank, reservationRank: reservationRank, search: search, detail: detail, seasons: seriesSeasons, nextSeason: nextSeason,
    suggestions: suggestions, searchDiscovery: searchDiscovery, actorWorks: actorWorks, engagement: engagement, discussion: discussion, replies: replies,
    radar: radar, library: library, changeLibrary: changeLibrary,
    dataDirectory: dataDirectory,
    setPlaybackRepair: function (repair) { playbackRepair = repair; },
    setPlaybackProfile: function (profile) { playbackProfile = profile; },
    resolveProfile: resolveProfile,
    startCache: function () {
      // Luna may wake the same JS Service instance after shutdown, without
      // restarting its process. Never leave its playback identity closed.
      if (playbackIdentityClosed) { playbackIdentity = newPlaybackIdentity(); registeredSingleIdentity = newRegisteredSingleIdentity(); mobileV5Identity = newPlaybackIdentity(); seriesDirectoryIdentity = newPlaybackIdentity(singleProfile); profileIdentity = newPlaybackIdentity(); playbackIdentityClosed = false; }
      ensureCacheRoot(); mediaCache.start();
    },
    closeCache: function () {
      playbackIdentityClosed = true; playbackIdentity.close(); registeredSingleIdentity.close(); mobileV5Identity.close(); seriesDirectoryIdentity.close(); profileIdentity.close();
      sourceMemory.clear();
      abortActiveSpeculativeFull('PLAYBACK_PREPARATION_CANCELLED');
      weakEtagPrefetchHistory = Object.create(null);
      speculativeFullReady = Object.create(null);
      Object.keys(jobs).forEach(function (key) { jobs[key].resolveCancel.abort('PLAYBACK_PREPARATION_CANCELLED'); });
      Object.keys(fullDownloads).forEach(function (key) { fullDownloads[key].cancel.abort('PLAYBACK_PREPARATION_CANCELLED'); });
      Object.keys(audioJobs).forEach(function (key) { audioJobs[key].cancel.abort(); });
      audioRange.close(); audioCache = [];
      if (typeof rangeMedia.clearHeadCache === 'function') rangeMedia.clearHeadCache();
      if (mediaCache) mediaCache.close();
    },
    cacheSession: function (body) { ensureCacheRoot(); return mediaCache.updateSession(body); },
    searchHistory: searchHistory, mediaDiagnostics: mediaDiagnostics, parseMediaByteRange: parseMediaByteRange,
    videoModelDiagnostics: videoModelDiagnostics, foregroundVideoModelDiagnostics: foregroundVideoModelDiagnostics, inspectVideoModel: inspectVideoModel,
    status: function () { return { playback_verified: false, provider: 'first-party-js-port', media: 'cenc-aes-ctr-range-with-full-download-fallback', data: 'real-public-metadata-plus-local-library' }; }
  };
}());
