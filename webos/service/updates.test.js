'use strict';
var assert = require('assert');
var https = require('https');
var EventEmitter = require('events');
var fs = require('fs');
var os = require('os');
var path = require('path');
var PassThrough = require('stream').PassThrough;
var catalog = require('./update-manifest');
var createChecker = require('./updates');
var createBridge = require('../app/webos-updates').create;
function sample(version) {
  version = version || '0.2.118';
  return { schema: 1, platform: 'webos', app_id: 'com.aston314.hongguo.webos', version_name: version,
    release_tag: 'webos-v' + version + '-test.26', release_url: 'https://github.com/aston314/hongguo-tv-releases/releases/tag/webos-v' + version + '-test.26',
    release_notes: '更新说明', artifact_name: 'hongguo-webos-' + version + '-test.26.ipk', artifact_size: 123,
    artifact_sha256: 'a'.repeat(64) };
}
function sampleChannel(version, suffix) {
  return Object.assign(sample(version), {
    release_tag: 'webos-v' + version + '-' + suffix,
    release_url: 'https://github.com/aston314/hongguo-tv-releases/releases/tag/webos-v' + version + '-' + suffix,
    artifact_name: 'hongguo-webos-' + version + '-' + suffix + '.ipk'
  });
}
function fixture() {
  var stored = {}, time = 1000000000, calls = 0, value = sample(), error = false;
  function bridge() { return createBridge({ version: '0.2.117', storage: { getItem: function (k) { return stored[k]; }, setItem: function (k,v) { stored[k] = v; } },
    now: function () { return time; }, check: function () { calls++; return error ? Promise.reject(new Error('offline')) : Promise.resolve(value); } }); }
  return { bridge: bridge, calls: function () { return calls; }, advance: function (ms) { time += ms; }, value: function (v) { value = v; }, fail: function (v) { error = v; } };
}
async function run() {
  assert(catalog.compare('0.2.100', '0.2.99') > 0);
  assert(catalog.compare('0.3.0', '0.2.999') > 0);
  assert(catalog.compare('1.0.0', '0.99.99') > 0);
  assert.throws(function () { catalog.validate(Object.assign(sample(), { platform: 'android' })); });
  assert.throws(function () { catalog.validate(Object.assign(sample(), { release_url: 'javascript:alert(1)' })); });
  assert.throws(function () { catalog.validate(Object.assign(sample(), { version_name: '0.02.118' })); });
  assert.strictEqual(catalog.validate(sampleChannel('0.2.118', 'test.27')).release_tag, 'webos-v0.2.118-test.27');
  assert.throws(function () { catalog.validate(sampleChannel('0.2.118', 'test.28')); });
  assert.throws(function () { catalog.validate(Object.assign(sampleChannel('0.2.118', 'test.27'), { artifact_name: 'hongguo-webos-0.2.118-test.26.ipk' })); });
  var routes = [];
  var checker = createChecker({ requestJSON: function (target) {
    routes.push(target);
    return routes.length < 5 ? Promise.reject(new Error('route down')) : Promise.resolve(sample());
  } });
  var same = await Promise.all([checker.check(), checker.check()]);
  assert.strictEqual(same[0].version_name, '0.2.118'); assert.strictEqual(routes.length, 5);
  assert.strictEqual(routes[4].split('?')[0], 'https://raw.githubusercontent.com/aston314/hongguo-tv-releases/main/webos-update.json');
  assert(/\?check=\d+$/.test(routes[4]));
  await assert.rejects(createChecker({ requestJSON: function () { return Promise.resolve({ platform: 'android' }); } }).check());

  var f = fixture(), b = f.bridge();
  assert.strictEqual(b.download, undefined); assert.strictEqual(b.install, undefined);
  await b.automatic(); await b.automatic(); await f.bridge().automatic();
  assert.strictEqual(f.calls(), 1, 'automatic check persists its hourly limit across restarts');
  assert.strictEqual(JSON.parse(b.getStatus()).state, 'available');
  assert.strictEqual(JSON.parse(b.getStatus()).prompt_allowed, false);
  b.setPromptAllowed(true); assert.strictEqual(JSON.parse(b.getStatus()).prompt_allowed, true);
  b.markNotified('0.2.118'); assert.strictEqual(JSON.parse(f.bridge().getStatus()).notified, true);
  f.advance(3599999); await b.automatic(); assert.strictEqual(f.calls(), 1);
  f.advance(1); await b.automatic(); assert.strictEqual(f.calls(), 2);
  await b.check(); assert.strictEqual(f.calls(), 3, 'manual retry remains available within a day');
  f.fail(true); await b.check();
  assert.strictEqual(JSON.parse(b.getStatus()).state, 'error');
  assert.strictEqual(JSON.parse(b.getStatus()).latest_version, '0.2.118', 'failed checks keep last known release details');
  assert.strictEqual(JSON.parse(f.bridge().getStatus()).state, 'error', 'restart does not turn a failed check into up-to-date');
  f.fail(false); f.value(sample('0.2.117')); await b.check();
  assert.strictEqual(JSON.parse(b.getStatus()).state, 'error', 'stale proxy catalog does not erase a known newer version');
  var equal = fixture(); equal.value(sample('0.2.117'));
  var current = equal.bridge(); await current.check(); assert.strictEqual(JSON.parse(current.getStatus()).state, 'current');
  var failed = fixture(); failed.fail(true); var failBridge = failed.bridge();
  await failBridge.automatic(); await failBridge.automatic();
  assert.strictEqual(failed.calls(), 1); assert.strictEqual(JSON.parse(failBridge.getStatus()).state, 'error');
  var broken = createBridge({ version: '0.2.117', storage: { getItem: function () { throw Error('denied'); }, setItem: function () { throw Error('denied'); } }, check: function () { return Promise.resolve(sample()); } });
  await broken.check(); assert.strictEqual(JSON.parse(broken.getStatus()).state, 'available');

  // The actual checker runs at most two small metadata probes; a warm
  // successful prefix is read alone. No direct request is allowed while
  // any proxy is still untried or unresolved. Each route is tried once.
  var prefixes = ['https://gh-proxy.com/', 'https://v4.gh-proxy.org/', 'https://gh-proxy.org/', 'https://ghfast.top/'];
  var origin = 'https://raw.githubusercontent.com/aston314/hongguo-tv-releases/main/webos-update.json';
  function routeOf(target) { return target.split(origin)[0]; }
  function tick() { return new Promise(function (resolve) { setImmediate(resolve); }); }
  function transport() {
    var calls = [], inFlight = 0, peak = 0;
    function read(target, control, firstByte, total) {
      assert.strictEqual(firstByte, 5000); assert.strictEqual(total, 10000);
      inFlight++; peak = Math.max(peak, inFlight);
      return new Promise(function (resolve, reject) {
        var entry = { route: routeOf(target), finished: false, cancelled: false };
        calls.push(entry);
        function finish(error, value) {
          assert.strictEqual(entry.finished, false);
          inFlight--; entry.finished = true;
          if (error) reject(error); else resolve(value);
        }
        entry.pass = function (value) { finish(null, value); };
        entry.fail = function () { finish(new Error('fixture down')); };
        control.cancel = function () { entry.cancelled = true; if (!entry.finished) entry.fail(); };
      });
    }
    return { read: read, calls: calls, active: function () { return inFlight; }, peak: function () { return peak; } };
  }
  var stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-update-routes-'));
  try {
    var fixtureRoutes = transport(), stamp = 100000000, now = function () { return stamp; };
    var dynamic = createChecker({ requestJSON: fixtureRoutes.read, dataDir: stateDir, currentVersion: '0.2.117', now: now });
    var cold = dynamic.check(); assert.strictEqual(cold, dynamic.check(), 'single-flight returns the existing check');
    await tick(); assert.deepStrictEqual(fixtureRoutes.calls.map(function (x) { return x.route; }), prefixes.slice(0, 2));
    fixtureRoutes.calls[0].pass({ platform: 'android' }); await tick();
    assert.strictEqual(fixtureRoutes.calls[2].route, prefixes[2]);
    fixtureRoutes.calls[2].pass(sample('0.2.118'));
    assert.strictEqual((await cold).version_name, '0.2.118');
    assert.strictEqual(fixtureRoutes.calls[1].cancelled, true, 'the slower live request is cancelled on validated success');
    assert.strictEqual(fixtureRoutes.active(), 0); assert.strictEqual(fixtureRoutes.peak(), 2);
    var persisted = JSON.parse(fs.readFileSync(path.join(stateDir, 'update-route.json'), 'utf8'));
    assert.deepStrictEqual(persisted, { route: prefixes[2], version: '0.2.118', success_at: stamp });
    var warm = dynamic.check(); await tick();
    assert.strictEqual(fixtureRoutes.calls.length, 4); assert.strictEqual(fixtureRoutes.calls[3].route, prefixes[2]);
    fixtureRoutes.calls[3].pass(sample('0.2.119')); await warm;

    // Restart reads the same hint and refuses stale validated JSON, then
    // exhausts all other proxies before direct; direct never becomes first.
    var restoredRoutes = transport();
    var restored = createChecker({ requestJSON: restoredRoutes.read, dataDir: stateDir, currentVersion: '0.2.117', now: now });
    var fallback = restored.check(); await tick();
    assert.deepStrictEqual(restoredRoutes.calls.map(function (x) { return x.route; }), [prefixes[2]]);
    restoredRoutes.calls[0].pass(sample('0.2.118')); await tick();
    assert.deepStrictEqual(restoredRoutes.calls.map(function (x) { return x.route; }), [prefixes[2], prefixes[0], prefixes[1]]);
    restoredRoutes.calls[1].fail(); await tick(); assert.strictEqual(restoredRoutes.calls[3].route, prefixes[3]);
    restoredRoutes.calls[3].fail(); await tick();
    assert.strictEqual(restoredRoutes.calls.length, 4, 'direct waits for the remaining in-flight proxy');
    restoredRoutes.calls[2].fail(); await tick(); assert.strictEqual(restoredRoutes.calls[4].route, '');
    assert.strictEqual(restoredRoutes.active(), 1); restoredRoutes.calls[4].pass(sample('0.2.120'));
    assert.strictEqual((await fallback).version_name, '0.2.120'); assert.strictEqual(restoredRoutes.peak(), 2);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(stateDir, 'update-route.json'), 'utf8')), { route: '', version: '0.2.120', success_at: 0 });

    var afterDirect = restored.check(); await tick();
    assert.deepStrictEqual(restoredRoutes.calls.slice(5).map(function (x) { return x.route; }), prefixes.slice(0, 2));
    var interrupted = assert.rejects(afterDirect, function (e) { return e.code === 'WEBOS_UPDATE_CHECK_CANCELLED'; });
    await restored.close(); await interrupted;
    assert.strictEqual(restoredRoutes.active(), 0); assert.strictEqual(restoredRoutes.calls.length, 7, 'shutdown does not start fallback routes');
  } finally { fs.rmSync(stateDir, { recursive: true, force: true }); }

  // Remembered-route freshness is separate from the highest validated
  // version, including after restart and wall-clock rollback.
  var expiryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-update-expiry-'));
  try {
    var hintPath = path.join(expiryDir, 'update-route.json'), routeStamp = 100000000;
    var ttl = 24 * 60 * 60 * 1000, wall = routeStamp + ttl - 1;
    function clock() { return wall; }
    fs.writeFileSync(hintPath, JSON.stringify({ route: prefixes[3], version: '0.2.120', success_at: routeStamp }));
    var beforeExpiry = transport();
    var expiry = createChecker({ requestJSON: beforeExpiry.read, dataDir: expiryDir, currentVersion: '0.2.117', now: clock });
    var almost = expiry.check(); await tick();
    assert.deepStrictEqual(beforeExpiry.calls.map(function (x) { return x.route; }), [prefixes[3]], 'hint fresh strictly before 24h');
    var almostCancelled = assert.rejects(almost); await expiry.close(); await almostCancelled;
    wall = routeStamp + ttl;
    var expired = expiry.check(); await tick();
    assert.deepStrictEqual(beforeExpiry.calls.slice(1).map(function (x) { return x.route; }), prefixes.slice(0, 2), '24h old hint expires in the running service');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(hintPath, 'utf8')), { route: '', version: '0.2.120', success_at: 0 });
    beforeExpiry.calls[1].pass(sample('0.2.119')); await tick();
    assert.strictEqual(beforeExpiry.calls[3].route, prefixes[2], 'expired route retains highest validated version');
    beforeExpiry.calls[3].pass(sample('0.2.121')); await expired;
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(hintPath, 'utf8')), { route: prefixes[2], version: '0.2.121', success_at: wall });
    wall--;
    var rolledBack = transport();
    var restarted = createChecker({ requestJSON: rolledBack.read, dataDir: expiryDir, currentVersion: '0.2.117', now: clock });
    var rolled = restarted.check(); await tick();
    assert.deepStrictEqual(rolledBack.calls.map(function (x) { return x.route; }), prefixes.slice(0, 2), 'rollback invalidates future-dated persisted preference');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(hintPath, 'utf8')), { route: '', version: '0.2.121', success_at: 0 });
    rolledBack.calls[0].pass(sample('0.2.120')); await tick();
    assert.strictEqual(rolledBack.calls[2].route, prefixes[2], 'clock rollback retains version floor');
    rolledBack.calls[2].pass(sample('0.2.121')); await rolled;

    // Old state files without a timestamp are safe to migrate: no preferred
    // route is trusted without age, but valid highest version is retained.
    fs.writeFileSync(hintPath, JSON.stringify({ route: prefixes[3], version: '0.2.122' }));
    var legacyRoutes = transport();
    var legacyHint = createChecker({ requestJSON: legacyRoutes.read, dataDir: expiryDir, currentVersion: '0.2.117', now: clock });
    var legacyCheck = legacyHint.check(); await tick();
    assert.deepStrictEqual(legacyRoutes.calls.map(function (x) { return x.route; }), prefixes.slice(0, 2));
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(hintPath, 'utf8')), { route: '', version: '0.2.122', success_at: 0 });
    var legacyCancelled = assert.rejects(legacyCheck); await legacyHint.close(); await legacyCancelled;
  } finally { fs.rmSync(expiryDir, { recursive: true, force: true }); }

  // Exercise actual HTTPS transport: a good response is more than headers;
  // invalid data, oversize bodies, stalled body and redirect loops have
  // bounded reads, and cancelled work releases its live HTTP request.
  var original = https.get, seen = [], requests = [];
  https.get = function (target, callback) {
    var request = new EventEmitter(); request.destroyed = false;
    request.destroy = function () { request.destroyed = true; };
    requests.push(request); seen.push(target.hostname);
    process.nextTick(function () {
      if (request.destroyed) return;
      var response = new PassThrough(); response.headers = {}; response.statusCode = 200;
      callback(response);
      if (target.hostname === 'gh-proxy.com') return; // HTTP 200 without body never wins
      if (target.hostname === 'v4.gh-proxy.org') response.end(Buffer.alloc(65537, 32));
      else if (target.hostname === 'gh-proxy.org') response.end('<html>error</html>');
      else if (target.hostname === 'ghfast.top') response.end(JSON.stringify(sample()));
      else throw new Error('unexpected direct probe');
    });
    return request;
  };
  try {
    assert.strictEqual((await createChecker().check()).version_name, '0.2.118');
    assert.deepStrictEqual(seen, ['gh-proxy.com','v4.gh-proxy.org','gh-proxy.org','ghfast.top']);
    assert.strictEqual(requests[0].destroyed, true, 'losing headers-only connection is closed');
  } finally { https.get = original; }

  var realCalls = [], results = [];
  https.get = function (target, callback) {
    var request = new EventEmitter(), response = new PassThrough(), interval;
    request.destroy = function () { clearInterval(interval); results.push(target.hostname); };
    request.abort = request.destroy;
    realCalls.push(target.hostname + target.path);
    process.nextTick(function () {
      response.headers = {}; response.statusCode = 200;
      if (target.hostname === 'gh-proxy.org') { response.statusCode = 302; response.headers.location = 'http://insecure.invalid'; }
      callback(response);
      if (target.hostname === 'gh-proxy.com') return; // first actual byte timeout
      if (target.hostname === 'v4.gh-proxy.org') {
        response.write('{'); // body starts but trickles forever; total deadline must stop it
        interval = setInterval(function () { if (!response.destroyed) response.write(' '); }, 4);
      } else if (target.hostname === 'ghfast.top') response.end('<html>error</html>');
      else if (target.hostname === 'raw.githubusercontent.com') response.end(JSON.stringify(sample()));
    });
    return request;
  };
  try {
    assert.strictEqual((await createChecker({ firstByteMs: 25, totalMs: 55 }).check()).version_name, '0.2.118');
    assert.strictEqual(realCalls.length, 5);
    assert(realCalls[4].indexOf('raw.githubusercontent.com/') === 0, 'direct is last after actual-response failures');
    assert(results.indexOf('gh-proxy.com') >= 0, 'timeout closes stalled first byte');
    assert(results.indexOf('v4.gh-proxy.org') >= 0, 'total timeout closes trickling manifest');
    assert(results.indexOf('gh-proxy.org') >= 0, 'unsafe redirect retires current connection');
    assert(!realCalls.some(function (x) { return x.indexOf('insecure.invalid') >= 0; }));
  } finally { https.get = original; }
  console.log('webOS update catalog, bounded transport, hourly/manual checks, failure and notification persistence: PASS');
}
run().catch(function (error) { console.error(error.stack || error); process.exitCode = 1; });
