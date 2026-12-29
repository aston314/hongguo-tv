'use strict';
var https = require('https');
var url = require('url');
var fs = require('fs');
var path = require('path');
var manifest = require('./update-manifest');
var CHANNEL = 'https://raw.githubusercontent.com/aston314/hongguo-tv-releases/main/webos-update.json';
var PROXIES = ['https://gh-proxy.com/', 'https://v4.gh-proxy.org/', 'https://gh-proxy.org/', 'https://ghfast.top/'];
var FIRST_BYTE_DEADLINE = 5000;
var MANIFEST_DEADLINE = 10000;
var MANIFEST_LIMIT = 65536;
var ROUTE_TTL = 24 * 60 * 60 * 1000;

// A manifest probe is a complete, bounded JSON GET. HEAD/HTTP status alone
// cannot establish a usable route, and webOS never downloads an IPK itself.
function requestJSON(target, control, firstByteMs, totalMs) {
  return new Promise(function (resolve, reject) {
    var settled = false, active = null, firstByte = false, started = Date.now();
    firstByteMs = firstByteMs || FIRST_BYTE_DEADLINE;
    totalMs = totalMs || MANIFEST_DEADLINE;
    var timer = setTimeout(function () { finish(new Error('Update first byte timed out')); }, Math.min(firstByteMs, totalMs));
    function stop(attempt) {
      if (!attempt) return;
      attempt.retired = true;
      // Older webOS Node runtimes expose abort() rather than destroy().
      if (attempt.response && typeof attempt.response.destroy === 'function') attempt.response.destroy();
      if (attempt.request && typeof attempt.request.destroy === 'function') attempt.request.destroy();
      else if (attempt.request && typeof attempt.request.abort === 'function') attempt.request.abort();
    }
    function finish(error, value) {
      if (settled) return;
      settled = true; clearTimeout(timer);
      control.cancel = null;
      if (error) { stop(active); reject(error); } else resolve(value);
    }
    control.cancel = function () { finish(new Error('Update request cancelled')); };
    function open(address, redirects) {
      if (settled) return;
      var parsed;
      try { parsed = url.parse(address); } catch (error) { finish(error); return; }
      if (redirects > 3 || parsed.protocol !== 'https:' || !parsed.hostname || parsed.auth) {
        finish(new Error('Unsafe update redirect')); return;
      }
      var attempt = { retired: false, request: null, response: null }, chunks = [], size = 0;
      active = attempt;
      try {
        attempt.request = https.get({ protocol: parsed.protocol, hostname: parsed.hostname, port: parsed.port || 443, path: parsed.path || '/',
          headers: { Accept: 'application/json', 'Accept-Encoding': 'identity', 'Cache-Control': 'no-cache', 'User-Agent': 'Hongguo-webOS-update-check' } }, function (response) {
          attempt.response = response;
          function failed(error) { if (!attempt.retired) finish(error); }
          response.on('error', failed);
          if (settled || attempt.retired) { stop(attempt); return; }
          if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
            // Retire before opening the next hop. Do not let a redirect body
            // stream indefinitely or reset the original route deadline.
            stop(attempt);
            try { open(url.resolve(address, response.headers.location), redirects + 1); } catch (error) { finish(error); }
            return;
          }
          if (response.statusCode !== 200) { finish(new Error('Update HTTP ' + response.statusCode)); return; }
          response.on('data', function (chunk) {
            if (settled || attempt.retired) return;
            if (!firstByte && chunk.length > 0) {
              firstByte = true; clearTimeout(timer);
              var remaining = totalMs - (Date.now() - started);
              if (remaining <= 0) { finish(new Error('Update manifest timed out')); return; }
              timer = setTimeout(function () { finish(new Error('Update manifest timed out')); }, remaining);
            }
            size += chunk.length;
            if (size > MANIFEST_LIMIT) { finish(new Error('Update manifest too large')); return; }
            chunks.push(chunk);
          });
          response.on('aborted', function () { failed(new Error('Update response aborted')); });
          response.on('end', function () {
            if (settled || attempt.retired) return;
            try { finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
            catch (error) { finish(error); }
          });
        });
        attempt.request.on('error', function (error) { if (!attempt.retired) finish(error); });
        if (settled || attempt.retired) stop(attempt);
      } catch (error) { finish(error); }
    }
    open(target, 0);
  });
}

// Store just the validated route prefix, success time and highest observed version in the
// existing service data directory. A missing/unwritable hint never prevents
// checks. Direct success is not remembered as a preferred proxy.
function readRouteState(file) {
  try {
    if (!file || fs.statSync(file).size > 1024) return {};
    var saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    manifest.compare(saved.version, saved.version);
    return { version: saved.version, route: PROXIES.indexOf(saved.route) >= 0 ? saved.route : '',
      successAt: typeof saved.success_at === 'number' && isFinite(saved.success_at) && saved.success_at > 0 ? saved.success_at : 0 };
  } catch (ignored) { return {}; }
}
function saveRouteState(file, state) {
  if (!file) return;
  var temp = file + '.tmp';
  try { fs.writeFileSync(temp, JSON.stringify(state), { mode: 384 }); fs.renameSync(temp, file); }
  catch (ignored) { try { fs.unlinkSync(temp); } catch (ignoredCleanup) {} }
}
function failedCheck(cancelled) {
  var error = new Error(cancelled ? 'webOS 更新检查已取消' : 'webOS 更新检查失败，请稍后重试');
  error.code = cancelled ? 'WEBOS_UPDATE_CHECK_CANCELLED' : 'WEBOS_UPDATE_CHECK_FAILED';
  error.status = cancelled ? 503 : 502;
  return error;
}

module.exports = function (options) {
  options = options || {};
  var read = options.requestJSON || requestJSON, now = options.now || Date.now, pending = null, cancelPending = null;
  var file = options.dataDir ? path.join(options.dataDir, 'update-route.json') : '';
  var saved = readRouteState(file), preferred = saved.route || '', latestVersion = saved.version || '', successAt = saved.successAt || 0;
  if (options.currentVersion && (!latestVersion || manifest.compare(options.currentVersion, latestVersion) > 0)) latestVersion = options.currentVersion;
  function remember(route, version) {
    preferred = route;
    latestVersion = version;
    successAt = route ? now() : 0;
    saveRouteState(file, { route: preferred, version: latestVersion, success_at: successAt });
  }
  function check() {
    if (pending) return pending;
    var stamp = now();
    // Clear an expired, un-timestamped or future-dated hint permanently so a
    // wall-clock rollback cannot revive it later. Keep the independent version
    // floor even when the route is no longer fresh.
    if (preferred && (!successAt || stamp < successAt || stamp - successAt >= ROUTE_TTL)) remember('', latestVersion);
    var address = CHANNEL + '?check=' + stamp, settled = false, active = [], index = 0, directTried = false;
    var remembered = preferred;
    var proxies = PROXIES.filter(function (route) { return route !== remembered; });
    var operation = new Promise(function (resolve, reject) {
      function finish(error, route, value) {
        if (settled) return;
        settled = true;
        active.forEach(function (attempt) { if (attempt.cancel) attempt.cancel(); });
        active = [];
        if (error) reject(error);
        else { remember(route, value.version_name); resolve(value); }
      }
      cancelPending = function () { finish(failedCheck(true)); };
      function attempt(route, failure) {
        var control = { cancel: null };
        active.push(control);
        function remove() { var position = active.indexOf(control); if (position >= 0) active.splice(position, 1); }
        Promise.resolve().then(function () {
          if (settled) throw failedCheck(true);
          return read(route + address, control, options.firstByteMs || FIRST_BYTE_DEADLINE, options.totalMs || MANIFEST_DEADLINE);
        }).then(function (value) {
          value = manifest.validate(value);
          if (latestVersion && manifest.compare(value.version_name, latestVersion) < 0) throw new Error('Stale update catalog');
          return value;
        }).then(function (value) {
          remove(); finish(null, route, value);
        }, function () {
          remove(); if (!settled) failure();
        });
      }
      function pump() {
        if (settled) return;
        // Probe at most two small manifests in flight. A successful probe is
        // already a fully validated result, so no second GET is necessary.
        while (active.length < 2 && index < proxies.length) attempt(proxies[index++], pump);
        if (!active.length && index === proxies.length && !directTried) {
          directTried = true;
          attempt('', function () { finish(failedCheck(false)); });
        }
      }
      if (remembered) attempt(remembered, function () { remember('', latestVersion); pump(); });
      else pump();
    });
    pending = operation.then(function (value) { pending = null; cancelPending = null; return value; }, function (error) { pending = null; cancelPending = null; throw error; });
    return pending;
  }
  function close() {
    var previous = pending;
    if (cancelPending) cancelPending();
    return previous ? previous.then(function () {}, function () {}) : Promise.resolve();
  }
  return { check: check, close: close };
};
