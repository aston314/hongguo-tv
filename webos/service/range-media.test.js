'use strict';

var assert = require('assert');
var crypto = require('crypto');
var fs = require('fs');
var http = require('http');
var os = require('os');
var path = require('path');
var rangeMedia = require('./range-media');

var ETAG = '"range-fixture-v1"';

function mp4Box(type, payload) {
  payload = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '');
  var result = Buffer.alloc(8 + payload.length);
  result.writeUInt32BE(result.length, 0);
  result.write(type, 4, 4, 'ascii');
  payload.copy(result, 8);
  return result;
}

function makeFixture() {
  var key = Buffer.from('29292929292929292929292929292929', 'hex');
  var iv = Buffer.from('0807060504030201', 'hex');
  var plain = Buffer.from('Range CENC decrypts only the requested sample fragments.');
  var counter = Buffer.alloc(16); iv.copy(counter);
  var cipher = crypto.createCipheriv('aes-128-ctr', key, counter);
  var encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  var ftyp = mp4Box('ftyp', Buffer.from([105, 115, 111, 109, 0, 0, 2, 0, 105, 115, 111, 109, 105, 115, 111, 50]));

  function makeMoov(dataOffset) {
    var fullBox = Buffer.from([0, 0, 0, 0]);
    var stsdEntry = mp4Box('encv', Buffer.concat([Buffer.alloc(78), mp4Box('sinf', mp4Box('frma', Buffer.from('hvc1')))]));
    var stsd = mp4Box('stsd', Buffer.concat([fullBox, uint32(1), stsdEntry]));
    var stsc = mp4Box('stsc', Buffer.concat([fullBox, uint32(1), uint32(1), uint32(1), uint32(1)]));
    var stsz = mp4Box('stsz', Buffer.concat([fullBox, uint32(0), uint32(1), uint32(encrypted.length)]));
    var stco = mp4Box('stco', Buffer.concat([fullBox, uint32(1), uint32(dataOffset)]));
    var senc = mp4Box('senc', Buffer.concat([fullBox, uint32(1), iv]));
    var stbl = mp4Box('stbl', Buffer.concat([stsd, stsc, stsz, stco, senc]));
    return mp4Box('moov', mp4Box('trak', mp4Box('mdia', mp4Box('minf', stbl))));
  }

  var moov = makeMoov(0);
  moov = makeMoov(ftyp.length + moov.length + 8);
  var media = Buffer.concat([ftyp, moov, mp4Box('mdat', encrypted)]);
  return { bytes: media, key: key, plain: plain, sampleOffset: ftyp.length + moov.length + 8 };
}

function uint32(value) {
  var out = Buffer.alloc(4);
  out.writeUInt32BE(value, 0);
  return out;
}

function listen(server) {
  return new Promise(function (resolve) { server.listen(0, '127.0.0.1', function () { resolve(server.address().port); }); });
}

function close(server) {
  return new Promise(function (resolve) { server.close(resolve); });
}

function get(port, pathName, headers, method) {
  return new Promise(function (resolve, reject) {
    var requestHeaders = Object.assign({ Connection: 'close' }, headers || {});
    var request = http.request({ host: '127.0.0.1', port: port, path: pathName, method: method || 'GET', headers: requestHeaders }, function (response) {
      var chunks = [];
      response.on('data', function (chunk) { chunks.push(chunk); });
      response.on('end', function () { resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }); });
    });
    request.on('error', reject);
    request.end();
  });
}

async function testRangeCENCThroughRedirect() {
  var fixture = makeFixture();
  var seenRanges = [];
  var droppedSampleRange = false;
  var mediaServer = http.createServer(function (request, response) {
    var match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range || '');
    assert(match, 'upstream receives a byte range');
    var start = Number(match[1]);
    var end = Math.min(Number(match[2]), fixture.bytes.length - 1);
    seenRanges.push({ start: start, end: end, ifRange: request.headers['if-range'] || '' });
    response.statusCode = 206;
    response.setHeader('ETag', ETAG);
    response.setHeader('Accept-Ranges', 'bytes');
    response.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + fixture.bytes.length);
    response.setHeader('Content-Length', end - start + 1);
    if (!droppedSampleRange && start === fixture.sampleOffset + 7 && end === fixture.sampleOffset + 36) {
      droppedSampleRange = true;
      response.write(fixture.bytes.slice(start, start + 10));
      setTimeout(function () { response.connection.destroy(); }, 10);
      return;
    }
    response.end(fixture.bytes.slice(start, end + 1));
  });
  var mediaPort = await listen(mediaServer);
  var redirectServer = http.createServer(function (request, response) {
    assert(/^bytes=/.test(request.headers.range || ''), 'redirect request retains Range');
    response.statusCode = 302;
    response.setHeader('Location', 'http://127.0.0.1:' + mediaPort + '/media');
    response.end();
  });
  var redirectPort = await listen(redirectServer);
  try {
    var source = await rangeMedia.open('http://127.0.0.1:' + redirectPort + '/signed', fixture.key, { vid: '123', quality: '720P' });
    assert.strictEqual(source.etag, ETAG);
    assert.strictEqual(source.length, fixture.bytes.length);
    assert.strictEqual(source.samples.length, 1);
    assert(source.prefix.toString('ascii').indexOf('hvc1') >= 0, 'encrypted sample entry is patched in the memory prefix');
    assert(source.prefix.toString('ascii').indexOf('sinf') < 0, 'protection box is removed without moving media offsets');

    var lastStatus = 0;
    var local = http.createServer(function (request, response) {
      rangeMedia.serve(request, response, source, function (status) { lastStatus = status; });
    });
    var localPort = await listen(local);
    try {
      var sampleStart = source.samples[0].offset;
      var start = sampleStart + 7;
      var end = sampleStart + 36;
      var result = await get(localPort, '/media', { Range: 'bytes=' + start + '-' + end });
      assert.strictEqual(result.status, 206);
      assert.strictEqual(result.headers['content-range'], 'bytes ' + start + '-' + end + '/' + fixture.bytes.length);
      assert.strictEqual(result.body.toString(), fixture.plain.slice(7, 37).toString());
      assert.strictEqual(lastStatus, 206, 'diagnostics receive the actual partial response status');
      assert(seenRanges.some(function (range) { return range.start === start && range.ifRange === ETAG; }), 'upstream fetch is on demand and carries If-Range');
      assert(seenRanges.some(function (range) { return range.start === start + 10 && range.end === end; }), 'a broken response resumes from the first missing byte: ' + JSON.stringify(seenRanges));

      var head = await get(localPort, '/media', { Range: 'bytes=0-1' }, 'HEAD');
      assert.strictEqual(head.status, 206);
      assert.strictEqual(head.body.length, 0);

      var invalid = await get(localPort, '/media', { Range: 'bytes=0-1,5-6' });
      assert.strictEqual(invalid.status, 416);
      assert.strictEqual(invalid.headers['content-range'], 'bytes */' + fixture.bytes.length);
      assert.strictEqual(lastStatus, 416, 'diagnostics receive the actual invalid-range status');
      await rangeMedia.prefetchHead(source);
      var readsAfterWarm = seenRanges.length;
      var cached = await get(localPort, '/media', { Range: 'bytes=' + start + '-' + end });
      assert.deepStrictEqual(cached.body, fixture.plain.slice(7, 37), 'cached CENC samples are not decrypted twice');
      assert.strictEqual(seenRanges.length, readsAfterWarm, 'the proxy actually consumes warmed data');
      assert(rangeMedia.headDiagnostics(source).media_head_cache_hits > 0);
      rangeMedia.clearHeadCache();
    } finally { await close(local); }
  } finally {
    await close(redirectServer);
    await close(mediaServer);
  }
}

async function testFullDownloadRedirectFallbackHelper() {
  var fixture = makeFixture();
  var mediaServer = http.createServer(function (_, response) { response.statusCode = 200; response.end(fixture.bytes); });
  var mediaPort = await listen(mediaServer);
  var redirectServer = http.createServer(function (_, response) {
    response.statusCode = 302;
    response.setHeader('Location', 'http://127.0.0.1:' + mediaPort + '/full');
    response.end();
  });
  var redirectPort = await listen(redirectServer);
  var root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-range-fallback-'));
  var destination = path.join(root, 'episode.part');
  try {
    await rangeMedia.downloadFile('http://127.0.0.1:' + redirectPort + '/signed', destination, { 'User-Agent': 'fixture-agent' }, 1024 * 1024);
    assert.deepStrictEqual(fs.readFileSync(destination), fixture.bytes);
    fs.unlinkSync(destination);
    var checked = 0;
    await assert.rejects(rangeMedia.downloadFile('http://127.0.0.1:' + redirectPort + '/signed', destination, {}, 1024 * 1024, function (size) {
      checked = size;
      var full = new Error('cache full'); full.code = 'MEDIA_CACHE_FULL'; throw full;
    }), function (error) { return error.code === 'MEDIA_CACHE_FULL'; });
    // The capacity guard also survives redirects and prevents the first chunk
    // from being written, rather than discovering the overflow after download.
    await new Promise(function (resolve) { setTimeout(resolve, 10); });
    assert.strictEqual(checked, fixture.bytes.length);
    assert(!fs.existsSync(destination) || fs.statSync(destination).size === 0);
  } finally {
    try { fs.unlinkSync(destination); } catch (ignored) {}
    fs.rmdirSync(root);
    await close(redirectServer);
    await close(mediaServer);
  }
}

async function testPersistentMediaResponses() {
  var fixture = makeFixture();
  var upstream = http.createServer(function (request, response) {
    var range = rangeMedia.parseByteRange(request.headers.range, fixture.bytes.length);
    response.statusCode = 206;
    response.setHeader('ETag', ETAG);
    response.setHeader('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + fixture.bytes.length);
    response.end(fixture.bytes.slice(range.start, range.end + 1));
  });
  var upstreamPort = await listen(upstream);
  var local, agent, sockets = [], finished = 0;
  try {
    var source = await rangeMedia.open('http://127.0.0.1:' + upstreamPort + '/media', fixture.key);
    // More than two output chunks also exercises ServerResponse backpressure.
    var largeBytes = Buffer.alloc(1024 * 1024 + 17, 37);
    var largeSource = { prefix: largeBytes, length: largeBytes.length, samples: [], etag: ETAG };
    local = http.createServer(function (request, response) {
      response.once('finish', function () { finished++; });
      rangeMedia.serve(request, response, request.url === '/large' ? largeSource : source);
    });
    local.on('connection', function (socket) { sockets.push(socket); });
    var localPort = await listen(local);
    agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    function read(pathName, headers, method) {
      return new Promise(function (resolve, reject) {
        var request = http.request({ host: '127.0.0.1', port: localPort, path: pathName,
          method: method || 'GET', agent: agent, headers: headers || {} }, function (response) {
          var chunks = [];
          response.on('data', function (chunk) { chunks.push(chunk); });
          response.on('error', reject);
          response.on('end', function () {
            resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) });
          });
        });
        var deadline = setTimeout(function () {
          request.destroy(new Error('a subsequent media request is blocked on the persistent connection'));
        }, 2000);
        request.on('close', function () { clearTimeout(deadline); });
        request.on('error', reject);
        request.end();
      });
    }
    // A player can probe the MP4 prefix, then ask for sample data on the same
    // connection. Receiving Content-Length bytes does not end Node's response.
    var probe = await read('/media', { Range: 'bytes=0-1' });
    assert.strictEqual(probe.status, 206);
    assert.deepStrictEqual(probe.body, source.prefix.slice(0, 2));
    var start = fixture.sampleOffset + 7, end = fixture.sampleOffset + 36;
    var sample = await read('/media', { Range: 'bytes=' + start + '-' + end, 'If-Range': ETAG });
    assert.strictEqual(sample.status, 206);
    assert.deepStrictEqual(sample.body, fixture.plain.slice(7, 37));
    var head = await read('/media', { Range: 'bytes=0-1' }, 'HEAD');
    assert.strictEqual(head.status, 206);
    assert.strictEqual(head.body.length, 0);
    var full = await read('/media');
    assert.strictEqual(full.status, 200);
    assert.strictEqual(full.body.length, source.length);
    assert.deepStrictEqual(full.body.slice(fixture.sampleOffset), fixture.plain);
    var large = await read('/large', { Range: 'bytes=0-' });
    assert.strictEqual(large.status, 206);
    assert.deepStrictEqual(large.body, largeBytes);
    var afterLarge = await read('/media', { Range: 'bytes=-3' });
    assert.deepStrictEqual(afterLarge.body, fixture.plain.slice(-3));
    assert.strictEqual(sockets.length, 1, 'all six requests must reuse one TCP connection');
    assert.strictEqual(finished, 6, 'each media response must finish and release its active read');
  } finally {
    if (agent) agent.destroy();
    sockets.forEach(function (socket) { socket.destroy(); });
    if (local) await close(local);
    await close(upstream);
  }
}

async function testStartupRangeBudget() {
  var attempts = 0;
  var upstream = http.createServer(function (request, response) {
    attempts++;
    if (attempts <= 2) { response.statusCode = 503; response.end(); return; }
    response.statusCode = 206;
    response.setHeader('ETag', ETAG);
    response.setHeader('Content-Range', 'bytes 0-2/3');
    response.end(Buffer.from('abc'));
  });
  var port = await listen(upstream);
  var source = { url: 'http://127.0.0.1:' + port + '/media', etag: ETAG, length: 3,
    prefix: Buffer.alloc(0), samples: [], key: Buffer.alloc(16), firstMediaRead: true };
  try {
    await assert.rejects(rangeMedia._fetchMedia(source, 0, 2), /上游媒体 Range HTTP 503/);
    assert.strictEqual(attempts, 2, 'startup reads stop after one retry');
    attempts = 0;
    source.firstMediaRead = false;
    var result = await rangeMedia._fetchMedia(source, 0, 2);
    assert.deepStrictEqual(result, Buffer.from('abc'), 'normal reads retain the full retry budget');
    assert.strictEqual(attempts, 3, 'normal reads allow two retries');
  } finally { await close(upstream); }
}

async function testMissingStrongETagAndDownloadCap() {
  var fixture = makeFixture();
  var audioCancel = require('./audio-cancel');
  var declaredTotal = 20 * 1024 * 1024;
  var declaredBodyDrained = false;
  var cancelWriteTimer = null;
  var upstream = http.createServer(function (request, response) {
    if (request.url === '/weak') {
      response.statusCode = 206;
      response.setHeader('ETag', 'W/"weak-etag"');
      response.setHeader('Content-Range', 'bytes 0-63/' + declaredTotal);
      response.end(Buffer.alloc(64));
      return;
    }
    if (request.url === '/bad-range') {
      response.statusCode = 206;
      response.setHeader('Content-Range', 'bytes 1-64/' + declaredTotal);
      response.end(Buffer.alloc(64));
      return;
    }
    if (request.url === '/bad-length') {
      response.statusCode = 206;
      response.setHeader('Content-Range', 'bytes 0-63/' + declaredTotal);
      response.end(Buffer.alloc(32));
      return;
    }
    if (request.url === '/declared-large') {
      response.statusCode = 200;
      response.setHeader('Content-Length', String(2 * 1024 * 1024));
      response.flushHeaders();
      response.write(Buffer.alloc(1024));
      var timer = setTimeout(function () {
        if (!response.destroyed) {
          declaredBodyDrained = true;
          response.end(Buffer.alloc(1024));
        }
      }, 200);
      response.on('close', function () { clearTimeout(timer); });
      return;
    }
    if (request.url === '/slow-write') {
      response.statusCode = 200;
      response.write(Buffer.alloc(256));
      cancelWriteTimer = setTimeout(function () {
        if (!response.destroyed) response.end(Buffer.alloc(256));
      }, 2000);
      response.on('close', function () { clearTimeout(cancelWriteTimer); });
      return;
    }
    response.statusCode = 200;
    response.write(Buffer.alloc(600));
    response.end(Buffer.alloc(600));
  });
  var port = await listen(upstream);
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-range-cap-'));
  try {
    var err;
    try { await rangeMedia.open('http://127.0.0.1:' + port + '/weak', fixture.key, { vid: '123', quality: '720P' }); }
    catch (caught) { err = caught; }
    assert(err, 'weak ETag must fail strict Range open');
    assert.strictEqual(err.code, 'RANGE_WEAK_ETAG');
    assert.strictEqual(err.requiresFullFile, true);
    assert.strictEqual(err.mediaLength, declaredTotal);

    var badRangeErr;
    try { await rangeMedia.open('http://127.0.0.1:' + port + '/bad-range', fixture.key, { vid: '123', quality: '720P' }); }
    catch (caught) { badRangeErr = caught; }
    assert(badRangeErr && badRangeErr.code === 'RANGE_UNAVAILABLE' && !badRangeErr.requiresFullFile, 'invalid Content-Range must not be classified as RANGE_WEAK_ETAG');

    var badLenErr;
    try { await rangeMedia.open('http://127.0.0.1:' + port + '/bad-length', fixture.key, { vid: '123', quality: '720P' }); }
    catch (caught) { badLenErr = caught; }
    assert(badLenErr && badLenErr.code !== 'RANGE_WEAK_ETAG' && !badLenErr.requiresFullFile, 'truncated body must not be classified as RANGE_WEAK_ETAG');

    var declaredErr;
    var declaredFile = path.join(dir, 'declared.mp4');
    try { await rangeMedia.downloadFile('http://127.0.0.1:' + port + '/declared-large', declaredFile, {}, 1024); }
    catch (caught) { declaredErr = caught; }
    assert(declaredErr && declaredErr.code === 'MEDIA_TOO_LARGE', 'Content-Length over cap rejects before writing');
    assert.strictEqual(fs.existsSync(declaredFile), false, 'oversized Content-Length must not create a file');
    assert.strictEqual(declaredBodyDrained, false, 'oversized Content-Length must abort immediately instead of draining');

    var streamErr;
    var chunkedFile = path.join(dir, 'chunked.mp4');
    try { await rangeMedia.downloadFile('http://127.0.0.1:' + port + '/chunked-large', chunkedFile, {}, 1024); }
    catch (caught) { streamErr = caught; }
    assert(streamErr && streamErr.code === 'MEDIA_TOO_LARGE', 'streamed bytes over cap reject with MEDIA_TOO_LARGE');
    assert.strictEqual(fs.existsSync(chunkedFile), false, 'streamed overflow must remove partial file');

    var abortCancel = audioCancel.create();
    var abortFile = path.join(dir, 'aborted.mp4');
    var abortErr;
    try {
      await rangeMedia.downloadFile('http://127.0.0.1:' + port + '/slow-write', abortFile, {}, 4096, function () {
        abortCancel.abort('CANCELLED_MID_WRITE');
      }, { signal: abortCancel.signal });
    } catch (caught) { abortErr = caught; }
    assert(abortErr && abortErr.code === 'CANCELLED_MID_WRITE' && abortErr.status === 499, 'aborting mid-write rejects with cancellation error');
    assert.strictEqual(fs.existsSync(abortFile), false, 'aborting mid-write must clean up partial file');
  } finally {
    clearTimeout(cancelWriteTimer);
    fs.rmSync(dir, { recursive: true, force: true });
    await close(upstream);
  }
}

async function run() {
  assert.deepStrictEqual(rangeMedia.parseByteRange('bytes=-3', 10), { start: 7, end: 9, partial: true });
  assert.strictEqual(rangeMedia.parseByteRange('bytes=1-2,5-6', 10), null);
  assert.deepStrictEqual(rangeMedia.parseContentRange('bytes 2-5/10'), { start: 2, end: 5, total: 10 });
  assert.strictEqual(rangeMedia.strongETag('W/"weak"'), false);
  await testRangeCENCThroughRedirect();
  await testFullDownloadRedirectFallbackHelper();
  await testPersistentMediaResponses();
  await testStartupRangeBudget();
  await testMissingStrongETagAndDownloadCap();
  console.log('webOS Range/CENC decrypt, redirects, full-download fallback and persistent media responses: PASS');
}

run().catch(function (error) {
  console.error(error.stack || error);
  process.exitCode = 1;
});
