'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const vm = require('node:vm');
const cancel = require('../webos/service/audio-cancel');
const tick = () => new Promise(resolve => setImmediate(resolve));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const providerFile = process.env.HONGGUO_WEBOS_PROVIDER_UNDER_TEST || require.resolve('../webos/service/provider');

function spade() {
  const decoded = Buffer.from('0' + '29'.repeat(16)), raw = Buffer.alloc(38), previous = [250, 85];
  for (let i = 0; i < decoded.length; i++) {
    const bits = i.toString(2).replace(/0/g, '').length;
    raw[i + 1] = ((decoded[i] + 21 + bits) & 255) ^ previous[i % 2];
    previous[i % 2] = raw[i + 1];
  }
  raw[0] = 52 ^ raw[1] ^ raw[2];
  const seed = raw[32] ^ raw[33];
  Buffer.from('test').forEach((value, i) => { raw[34 + i] = value ^ seed; });
  return raw.toString('base64');
}
function observe(promise) { return promise.then(value => ({ value }), error => ({ error })); }
async function until(predicate) {
  for (let i = 0; i < 600; i++) { if (predicate()) return; await pause(5); }
  throw Error('Expected preparation event did not occur');
}
function fixture(replies, warmHead, registrationReplies = [], tabReply = { code: 100103 }, singleReplies = [], mediaHooks = {}) {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-prefetch-recovery-'));
  const before = process.env.HONGGUO_WEBOS_CACHE_DIR;
  process.env.HONGGUO_WEBOS_CACHE_DIR = cache;
  const requests = [], registrationRequests = [], tabRequests = [], singleRequests = [], fallbackRequests = [];
  let registrations = 0;
  let rangeOpens = 0, downloads = 0, headWarms = 0;
  const transport = { request(options) {
    const req = new EventEmitter();
    if (options.path.startsWith('/service/2/device_register/')) {
      registrations++;
      const index = registrations, reply = registrationReplies[index - 1] || {};
      const registration = {options,body:[],destroyed:false, respond:null}; registrationRequests.push(registration);
      req.write = data => registration.body.push(Buffer.from(data));
      req.destroy = error => { registration.destroyed = true; if (error) process.nextTick(() => req.emit('error', error)); };
      registration.respond = () => {
        if (registration.destroyed) return;
        if (reply.network) { const error = new Error('private registration endpoint'); error.code = reply.network; req.emit('error', error); return; }
        const res = new PassThrough(); res.statusCode = reply.status || 200; res.headers = {};
        req.emit('response', res);
        res.end(JSON.stringify({ device_id_str: '123456789012345678' + index, install_id_str: '223456789012345678' + index }));
      };
      req.end = () => { if (!reply.hold) process.nextTick(registration.respond); };
      return req;
    }
    if (options.path.startsWith('/reading/bookapi/video_tab/multi_video_model/v1/')) {
      tabRequests.push(options);
      req.write = () => {}; req.destroy = () => {};
      req.end = () => process.nextTick(() => {
        const res = new PassThrough(); res.statusCode = 200; res.headers = {};
        const vid = new URL('https://fixture.test' + options.path).searchParams.get('video_id');
        req.emit('response', res); res.end(JSON.stringify(typeof tabReply === 'function' ? tabReply(vid) : tabReply));
      });
      return req;
    }
    if (options.path.startsWith('/novel/player/video_model/v1/')) {
      const index = singleRequests.length, reply = singleReplies[index] || Object.assign({}, replies[Math.max(0,requests.length - 1)] || {empty:true}, {hold:false});
      const item = {options,body:[],destroyed:false,respond:null};singleRequests.push(item);
      req.write = data => item.body.push(Buffer.from(data));
      req.destroy = error => { item.destroyed = true; if(error) process.nextTick(()=>req.emit('error',error)); };
      item.respond = () => {
        if(item.destroyed)return;
        if(reply.network){const error=Error(reply.network);error.code=reply.network;req.emit('error',error);return;}
        const res = new PassThrough();res.statusCode=reply.status || 200;res.headers={};req.emit('response',res);
        res.end(reply.empty ? '' : reply.body !== undefined ? reply.body : JSON.stringify({data:{video_model:{video_list:[{
          main_url:'https://media.example.test/single.mp4',codec_type:'bytevc1',video_meta:{vheight:720},encrypt_info:{spade_a:spade()}
        }]}}}));
      };
      req.end = () => {if(!reply.hold)process.nextTick(item.respond);};return req;
    }
    if (options.path.startsWith('/playback/fallback')) {
      const reply = mediaHooks.fallback ? mediaHooks.fallback(options, fallbackRequests.length) : {};
      const item = { options, destroyed: false, respond: null }; fallbackRequests.push(item);
      req.write = () => {};
      req.destroy = error => { item.destroyed = true; if (error) process.nextTick(() => req.emit('error', error)); };
      item.respond = () => {
        if (item.destroyed) return;
        const res = new PassThrough(); res.statusCode = reply.status || 200; res.headers = {}; req.emit('response', res);
        res.end(JSON.stringify(reply.body));
      };
      req.end = () => { if (!reply.hold) process.nextTick(item.respond); };
      return req;
    }
    assert(options.path.startsWith('/novel/player/multi_video_model/v1/'));
    const index = requests.length, reply = replies[index] || {};
    const item = { options, destroyed: false, body: [], respond: null, at: Date.now(), device: new URL('https://fixture.test'+options.path).searchParams.get('device_id') };
    requests.push(item);
    req.write = data => item.body.push(Buffer.from(data));
    req.destroy = error => { item.destroyed = true; if (error) process.nextTick(() => req.emit('error', error)); };
    item.respond = () => {
      if (item.destroyed) return;
      if (reply.network) { const error = new Error(reply.network); error.code = reply.network; req.emit('error', error); return; }
      const res = new PassThrough(); res.statusCode = reply.status || 200; res.headers = {};
      req.emit('response', res);
      const vid = JSON.parse(Buffer.concat(item.body)).mixed_video_id_map['1004'][0];
      res.end(reply.empty ? '' : reply.body !== undefined ? reply.body : JSON.stringify({ data: { [vid]: { video_model: { video_list: [{
        main_url: 'https://media.example.test/recovery.mp4', video_meta: { vheight: 720, definition: '720P' }, encrypt_info: { spade_a: spade() }
      }] } } } }));
    };
    req.end = () => { if (!reply.hold) process.nextTick(item.respond); };
    return req;
  } };
  const mod = new Module(providerFile, module); mod.filename = providerFile; mod.paths = Module._nodeModulePaths(path.dirname(providerFile));
  const normal = mod.require.bind(mod);
  mod.require = id => id === 'https' ? transport : id === './range-media' ? {
    open(target,key,metadata,options) { rangeOpens++; if(mediaHooks.open)return mediaHooks.open(rangeOpens,options); return Promise.resolve({ prefix: Buffer.alloc(16), samples: [], key: Buffer.alloc(16), length: 128, etag: '"fixture"' }); },
    prefetchHead(source, signal) { headWarms++; return warmHead ? warmHead(source, signal) : Promise.resolve(0); },
    headDiagnostics() { return { media_head_cache_bytes: 128, media_head_cache_hits: 0 }; },
    downloadFile(target,destination,headers,max,beforeWrite,options) { downloads++; if(mediaHooks.download)return mediaHooks.download(target,destination,downloads,options,max); throw Error('Recovery must not download a complete video'); }
  } : normal(id);
  // These fixtures exercise the retained legacy protocol's exact retry counts.
  // The mobile-v5 protocol and its integration use their own complete transport
  // fixtures in webos-mobile-v5.test.cjs, rather than sharing legacy replies.
  const source = fs.readFileSync(providerFile, 'utf8');
  const selector = 'singleVideoOptions : mobileVideoOptions';
  assert.equal(source.split(selector).length, 2);
  const fixtureSource=source.replace(selector, 'singleVideoOptions : legacyVideoOptions');
  mod._compile(mediaHooks.prepareTimeoutMs ? fixtureSource.replace('}, 45000);','}, '+mediaHooks.prepareTimeoutMs+');') : fixtureSource, providerFile);
  const provider = mod.exports, consumers = [], prepare = provider.prepare;
  provider.prepare = function (...args) {
    consumers.push({ prefetch: args[5], signal: args[6] }); return prepare.apply(provider, args);
  };
  return { provider, requests, registrationRequests, tabRequests, singleRequests, fallbackRequests, consumers, get registrations() { return registrations; }, get rangeOpens() { return rangeOpens; }, get downloads() { return downloads; },
    get headWarms() { return headWarms; },
    prepare(prefetch, signal) { return provider.prepare('123', '456', '', true, 'range', prefetch, signal); },
    close() { provider.closeCache(); if (before === undefined) delete process.env.HONGGUO_WEBOS_CACHE_DIR; else process.env.HONGGUO_WEBOS_CACHE_DIR = before; fs.rmSync(cache, { recursive: true }); }
  };
}

test('registration transport diagnostics identify the actual phase without changing recovery budgets', async () => {
  const recovery = require('../core/cmd/hongguotv/ui/playback-recovery');
  const f = fixture([], null, [{network:'ENOTFOUND'}, {network:'ENOTFOUND'}]);
  try {
    const result = await observe(f.prepare(false));
    assert.equal(result.error.videoModel.stage, 'device_register');
    assert.equal(result.error.videoModel.network_reason, 'dns');
    const safe = recovery.preparationFailure(result.error);
    assert.equal(safe.stage, 'device_register'); assert.equal(safe.network_reason, 'dns');
    assert.equal(safe.http_status, undefined);
    assert.equal(f.registrations, 2); assert.equal(f.requests.length, 0); assert.equal(f.tabRequests.length, 0);
    assert.doesNotMatch(JSON.stringify(safe), /private|endpoint/);
  } finally { f.close(); }
});

test('a temporary video_tab registration failure advances to a fresh legacy identity', async () => {
  for (const status of [408,425,429,500,502,503,504]) {
    const f=fixture([{}],null,[{status},{}]);
    try {
      const value=await f.prepare(false);
      assert.equal(value.mode,'range');assert.equal(f.registrations,2);
      assert.equal(f.tabRequests.length,0);assert.equal(f.requests.length,1);
      assert.equal(f.requests[0].device,'1234567890123456782');
      assert.equal(f.downloads,0);
    } finally {f.close();}
  }
});

test('persistent registration failures consume existing rounds and providers once, then allow an explicit retry', async () => {
  const f=fixture([{}],null,Array.from({length:6},()=>({status:503})));
  try {
    const {error}=await observe(f.prepare(false));
    assert.equal(error.code,'ACCOUNT_DEVICE');assert.equal(error.status,503);
    assert.equal(error.stage,'device_register');assert.equal(error.recoveryComplete,true);
    assert.equal(error.videoModel.stage,'device_register');assert.equal(error.videoModel.http_status,undefined);
    assert.equal(f.registrations,6,'tab + two legacy rounds + registered single + two old single rounds');
    assert.equal(f.requests.length+f.tabRequests.length+f.singleRequests.length,0);
    assert.equal(f.rangeOpens,0);assert.equal(f.downloads,0);
    const value=await f.prepare(false);
    assert.equal(value.mode,'range');assert.equal(f.registrations,8);
    assert.equal(f.requests.length,1);
  } finally {f.close();}
});

test('registered single-profile permission failures stop while temporary failures can use the old profile',async()=>{
  for(const status of [403,503]) {
    const f=fixture(Array.from({length:4},()=>({empty:true})),null,[{},{},{},{status},{status},{}],undefined,[{}]);
    try {
      const result=await observe(f.prepare(false));
      assert.equal(f.requests.length,4,'registration recovery does not reset the legacy model budget');
      if(status===403) {
        assert.equal(result.error.code,'ACCOUNT_DEVICE');assert.equal(result.error.status,403);
        assert.equal(result.error.stage,'device_register');assert.equal(result.error.recoveryComplete,true);
        assert.equal(result.error.videoModel.http_status,undefined);
        assert.equal(f.registrations,4);assert.equal(f.singleRequests.length,0);
      } else {
        assert.equal(result.value.mode,'range');assert.equal(f.registrations,6);assert.equal(f.singleRequests.length,1);
      }
    } finally {f.close();}
  }
});

test('permanent registration failures stop without rotating identities or providers', async () => {
  for(const status of [400,401,403,404]) {
    const f=fixture([{}],null,[{status},{}]);
    try {
      const {error}=await observe(f.prepare(false));
      assert.equal(error.code,'ACCOUNT_DEVICE');assert.equal(error.status,status);
      assert.equal(f.registrations,1);assert.equal(f.requests.length,0);assert.equal(f.tabRequests.length,0);
    } finally {f.close();}
  }
});

test('speculative registration failures do not start another registration round', async () => {
  const f=fixture([{}],null,[{},{status:503},{}]);
  try {
    const {error}=await observe(f.prepare(true));
    assert.equal(error.code,'ACCOUNT_DEVICE');
    await pause(300);assert.equal(f.registrations,2);assert.equal(f.requests.length,0);
  } finally {f.close();}
});

test('foreground consumers adopting a failed registration share the remaining round', async () => {
  const f=fixture([{}],null,[{},{status:503,hold:true},{}]);
  try {
    const background=observe(f.prepare(true));await until(()=>f.registrations===2);
    const first=f.prepare(false),second=f.prepare(false);
    f.registrationRequests[1].respond();
    const [a,b,c]=await Promise.all([background,first,second]);
    assert.equal(a.value.path,b.path);assert.equal(b.path,c.path);
    assert.equal(f.registrations,3);assert.equal(f.requests.length,1);assert.equal(f.rangeOpens,1);
  } finally {f.close();}
});

test('cancelling during registration backoff prevents another round for a speculative waiter', async () => {
  const f=fixture([{}],null,[{},{status:503,hold:true},{}]),c=cancel.create();
  try {
    const background=observe(f.prepare(true));await until(()=>f.registrations===2);
    const foreground=observe(f.prepare(false,c.signal));f.registrationRequests[1].respond();
    await tick();c.abort();
    assert.equal((await foreground).error.name,'AbortError');await background;
    await pause(300);assert.equal(f.registrations,2);assert.equal(f.requests.length,0);
  } finally {f.close();}
});

test('source preparation is available to foreground while network-only head warming is still pending', async () => {
  let finish;
  const f = fixture([{}], () => new Promise(resolve => { finish = resolve; }));
  try {
    const speculative = f.prepare(true); await until(() => f.headWarms === 1);
    const current = await f.prepare(false);
    assert.equal(current.mode, 'range'); assert.equal(current.preparation_cached, true);
    assert.equal(f.requests.length, 1); assert.equal(f.registrations, 2); assert.equal(f.rangeOpens, 1);
    finish(128); assert.equal((await speculative).path, current.path);
    assert.equal(f.downloads, 0);
  } finally { f.close(); }
});

test('failed speculative head data keeps valid play info and never starts a full-file fallback', async () => {
  const f = fixture([{}], () => Promise.reject(new Error('head unavailable')));
  try {
    const speculative = await f.prepare(true), foreground = await f.prepare(false);
    assert.equal(speculative.preparation_timing.media_head_prefetch_failed, true);
    assert.equal(speculative.path, foreground.path);
    assert.equal(f.requests.length, 1); assert.equal(f.downloads, 0);
  } finally { f.close(); }
});

test('a foreground handoff recovers a failed speculative source once, without full download', async () => {
  const f = fixture([{ status: 502, hold: true }, {}]);
  try {
    const background = observe(f.prepare(true)); await tick();
    const foreground = observe(f.prepare(false)); f.requests[0].respond();
    const result = await foreground;
    assert(!result.error, 'foreground must get a new source attempt after its shared prefetch fails');
    assert.equal(result.value.mode, 'range'); assert.equal(result.value.preparation_shared, true);
    assert.equal(f.requests.length, 2); assert.equal(f.rangeOpens, 1); assert.equal(f.downloads, 0);
    assert.equal(result.value.preparation_timing.media_resolve_retries, 1);
    assert.equal((await background).value.path, result.value.path);
    assert.equal(f.provider.foregroundVideoModelDiagnostics().code, 'VIDEO_MODEL_OK');
    assert.equal(f.provider.foregroundVideoModelDiagnostics().attempt, 2, 'an adopted prefetch is the current foreground diagnostic');
  } finally { f.close(); }
});

test('successful sharing still resolves only once', async () => {
  const f = fixture([{ hold: true }]);
  try { const b = observe(f.prepare(true)); await tick(); const p = observe(f.prepare(false)); f.requests[0].respond();
    const [x, y] = await Promise.all([b, p]); assert(!x.error && !y.error); assert.equal(x.value.path, y.value.path);
    assert.equal(f.requests.length, 1); assert.equal(f.rangeOpens, 1);
  } finally { f.close(); }
});

test('speculative errors stay single-shot while direct foreground errors keep the four-request budget', async () => {
  const speculative = fixture([{ status: 502 }]);
  try {
    const result = await observe(speculative.prepare(true));
    assert.equal(result.error.code, 'VIDEO_MODEL_HTTP');
    await pause(300);
    assert.equal(speculative.requests.length, 1, 'speculative preparation must not self-retry');
  } finally { speculative.close(); }

  const recovered = fixture([{ status: 502 }, {}]);
  try {
    const result = await observe(recovered.prepare(false));
    assert(!result.error, 'a direct foreground transient error should recover once');
    assert.equal(recovered.requests.length, 2); assert.equal(recovered.registrations, 2);
    assert.equal(result.value.preparation_timing.media_resolve_retries, 1);
  } finally { recovered.close(); }

  const exhausted = fixture([{ status: 502 }, { status: 503 }, { status: 504 }, { status: 502 }, {}]);
  try {
    const result = await observe(exhausted.prepare(false));
    assert.equal(result.error.code, 'VIDEO_MODEL_HTTP');
    assert.equal(exhausted.requests.length, 4, 'foreground retry budget is bounded to two identities and two hosts');
  } finally { exhausted.close(); }
});

test('concurrent foreground consumers share the one recovery, including a late join', async () => {
  const f = fixture([{ status: 503, hold: true }, { hold: true }]);
  try {
    const b = observe(f.prepare(true)); await tick(); const p = observe(f.prepare(false)), q = observe(f.prepare(false));
    f.requests[0].respond(); await until(() => f.requests.length === 2);
    const late = observe(f.prepare(false)); f.requests[1].respond();
    const results = await Promise.all([b, p, q, late]);
    assert(results.every(x => !x.error)); assert.equal(new Set(results.map(x => x.value.path)).size, 1);
    assert.equal(f.requests.length, 2); assert.equal(f.rangeOpens, 1);
  } finally { f.close(); }
});

test('an exhausted lookup fails normally and an explicit retry gets a fresh identity', async () => {
  const f = fixture([{ status: 502, hold: true }, { status: 503 }, { status: 502 }, { status: 503 }, {}]);
  try { const b = observe(f.prepare(true)); await tick(); const p = observe(f.prepare(false)); f.requests[0].respond();
    assert.equal((await p).error.status, 503); assert((await b).error); assert.equal(f.requests.length, 4);
    assert.equal((await f.prepare(false)).mode, 'range'); assert.equal(f.requests.length, 5);
  } finally { f.close(); }
});

test('permission, missing source, malformed response and unsupported quality errors are not retried', async () => {
  for (const reply of [{ status: 401 }, { status: 403 }, { status: 404 }, { body: 'invalid JSON' }, { body: '{}' },
    { body: JSON.stringify({ data: { video_model: { video_list: [] } } }) }]) {
    const f = fixture([Object.assign({ hold: true }, reply)]);
    try { const b = observe(f.prepare(true)); await tick(); const p = observe(f.prepare(false)); f.requests[0].respond();
      assert((await p).error); assert((await b).error); assert.equal(f.requests.length, 1); assert.equal(f.downloads, 0);
    } finally { f.close(); }
  }
  const f = fixture([{ hold: true }]);
  try {
    const b = observe(f.provider.prepare('123', '456', '1080P', false, 'range', true)); await tick();
    const p = observe(f.provider.prepare('123', '456', '1080P', false, 'range', false)); f.requests[0].respond();
    assert.match((await p).error.message, /本集不提供/); assert((await b).error); assert.equal(f.requests.length, 1);
  } finally { f.close(); }
});

test('temporary transport errors and empty responses recover within the shared budget', async () => {
  for (const replies of [[{ hold: true, network: 'ECONNRESET' }, {}], [{ hold: true, empty: true }, { empty: true }, {}]]) {
    const f = fixture(replies);
    try { const b = observe(f.prepare(true)); await tick(); const p = observe(f.prepare(false)); f.requests[0].respond();
      assert(!(await p).error); await b; assert.equal(f.requests.length, replies.length); assert.equal(f.rangeOpens, 1);
    } finally { f.close(); }
  }
});

test('shared empty responses use one replacement and stop at four requests with current-job diagnostics', async () => {
  const f = fixture([{ hold: true, empty: true }, ...Array.from({ length: 3 }, () => ({ empty: true }))]);
  try {
    const b = observe(f.prepare(true)); await tick(); const p = observe(f.prepare(false)); f.requests[0].respond();
    const { error } = await p;
    assert.equal(error.code, 'VIDEO_MODEL_EMPTY'); await b; assert.equal(f.requests.length, 4); assert.equal(f.registrations,7); assert.equal(f.singleRequests.length,4); assert.equal(f.rangeOpens, 0);
    assert.equal(error.recoveryComplete, true);
    assert.equal(error.upstreamStatus, 200, 'HTTP 200 upstream is distinct from the local 502 failure response');
    assert.equal(error.videoModel.attempt, 2);
    assert.equal(error.videoModel.http_status, 200);
    assert.equal(error.videoModel.response_bytes, 0);
    assert.equal(error.videoModel.stage, 'video_model');
    assert(f.requests[1].at - f.requests[0].at >= 230);
    assert(f.requests[2].at - f.requests[1].at >= 980);
    const report = f.provider.mediaDiagnostics('');
    assert.equal(report.media_preparation_error_stage, 'video_model');
    assert.equal(report.media_preparation_error_code, 'VIDEO_MODEL_EMPTY');
    assert.equal(report.media_video_model.attempt, 2);
    assert(!/video_id|media\.example|cookie|token/i.test(JSON.stringify(error.videoModel)));
  } finally { f.close(); }
});

test('direct empty responses back off twice, while speculative empty responses stay single-shot', async () => {
  const f = fixture([{ empty: true }, { empty: true }, {}]);
  try {
    const current = await f.prepare(false);
    assert.equal(f.requests.length, 3); assert.equal(f.registrations, 3);
    assert(f.requests[1].at - f.requests[0].at >= 230);
    assert(f.requests[2].at - f.requests[1].at >= 980);
    assert.equal(current.preparation_timing.media_video_model.code, 'VIDEO_MODEL_OK');
    assert.equal(current.preparation_timing.media_video_model.attempt, 3);
    assert.equal(current.preparation_timing.media_preparation_error_code, undefined);
    assert.equal(f.downloads, 0);
  } finally { f.close(); }
  const speculative = fixture([{ empty: true }, {}]);
  try {
    const { error } = await observe(speculative.prepare(true));
    assert.equal(error.code, 'VIDEO_MODEL_EMPTY');
    assert.equal(speculative.requests.length, 1);
    assert.equal(speculative.registrations, 2);
  } finally { speculative.close(); }
});

test('mixed empty and HTTP failures share the same four-request maximum', async () => {
  const f = fixture([{ empty: true }, { status: 502 }, { empty: true }, { empty: true }, {}]);
  try {
    const { error } = await observe(f.prepare(false));
    assert.equal(error.code, 'VIDEO_MODEL_EMPTY'); assert.equal(error.recoveryComplete, true);
    assert.equal(f.requests.length, 4); assert.equal(error.videoModel.attempt, 2);
    assert.equal(f.registrations, 7, 'two legacy, two registered-profile, two old single-profile identities and the cached tab identity');
    assert.equal(f.rangeOpens, 0); assert.equal(f.downloads, 0);
  } finally { f.close(); }
});

test('cancelling direct empty-response backoff stops work; cancelling prefetch preserves its foreground waiter', async () => {
  const f = fixture([{ empty: true }, {}]), a = cancel.create();
  try {
    const pending = observe(f.prepare(false, a.signal)); await tick(); a.abort();
    assert.equal((await pending).error.name, 'AbortError'); await pause(300);
    assert.equal(f.requests.length, 1);
  } finally { f.close(); }
  const shared = fixture([{ hold: true }, {}]), b = cancel.create();
  try {
    const speculative = observe(shared.prepare(true, b.signal)); await tick();
    const current = observe(shared.prepare(false)); b.abort(); shared.requests[0].respond();
    assert.equal((await speculative).error.name, 'AbortError');
    assert(!(await current).error); assert.equal(shared.requests.length, 1);
  } finally { shared.close(); }
});

test('a speculative waiter cannot continue foreground retries after its last foreground user leaves', async () => {
  const f=fixture([{hold:true,empty:true},{}]),c=cancel.create();
  try {
    const current=observe(f.prepare(false,c.signal));await tick();
    const prefetch=observe(f.prepare(true));c.abort();f.requests[0].respond();
    assert.equal((await current).error.name,'AbortError');
    assert.equal((await prefetch).error.code,'VIDEO_MODEL_EMPTY');
    await pause(300);assert.equal(f.requests.length,1);
  } finally { f.close(); }
});

test('leaving during direct backoff does not issue a delayed request for a remaining prefetch waiter', async () => {
  const f=fixture([{hold:true,empty:true},{}]),c=cancel.create();
  try {
    const current=observe(f.prepare(false,c.signal));await tick();
    const prefetch=observe(f.prepare(true));f.requests[0].respond();await tick();c.abort();
    assert.equal((await current).error.name,'AbortError');
    assert.equal((await prefetch).error.code,'VIDEO_MODEL_EMPTY');
    assert.equal(f.requests.length,1);
  } finally { f.close(); }
});

test('a later prefetch success never overwrites the foreground empty-response diagnostic', async () => {
  const f = fixture([...Array.from({length:4},()=>({empty:true})),{}]);
  try {
    const { error } = await observe(f.prepare(false));
    await f.provider.prepare('123', '789', '', true, 'range', true);
    assert.equal(f.provider.videoModelDiagnostics().code, 'VIDEO_MODEL_OK');
    assert.equal(error.videoModel.code, 'VIDEO_MODEL_EMPTY');
    assert.equal(f.provider.mediaDiagnostics('').media_video_model.code, 'VIDEO_MODEL_EMPTY');
    assert.equal(f.provider.mediaDiagnostics('').media_preparation_error_code, 'VIDEO_MODEL_EMPTY');
    assert.equal(f.provider.foregroundVideoModelDiagnostics().code, 'VIDEO_MODEL_EMPTY');
  } finally { f.close(); }
});

test('a late older foreground result cannot overwrite the newest foreground failure', async () => {
  const f=fixture([{hold:true},...Array.from({length:4},()=>({empty:true}))]);
  try {
    const old=observe(f.prepare(false));await tick();
    const current=await observe(f.provider.prepare('123','789','',true,'range',false));
    assert.equal(current.error.code,'VIDEO_MODEL_EMPTY');
    f.requests[0].respond();assert(!(await old).error);
    assert.equal(f.provider.foregroundVideoModelDiagnostics().code,'VIDEO_MODEL_EMPTY');
    assert.equal(f.provider.foregroundVideoModelDiagnostics().attempt,2);
    assert.equal(f.provider.mediaDiagnostics('').media_preparation_error_code,'VIDEO_MODEL_EMPTY');
  } finally { f.close(); }
});

test('cancelling the only foreground waiter before failure prevents recovery', async () => {
  const f = fixture([{ status: 502, hold: true }]), c = cancel.create();
  try { const b = observe(f.prepare(true)); await tick(); const p = observe(f.prepare(false, c.signal)); c.abort();
    assert.equal((await p).error.name, 'AbortError'); f.requests[0].respond(); assert((await b).error);
    await pause(300); assert.equal(f.requests.length, 1);
  } finally { f.close(); }
});

test('cancelling during recovery backoff prevents a new upstream request', async () => {
  const f = fixture([{ status: 502, hold: true }]), c = cancel.create();
  try { const b = observe(f.prepare(true)); await tick(); const p = observe(f.prepare(false, c.signal)); f.requests[0].respond();
    await tick(); c.abort(); assert.equal((await p).error.name, 'AbortError'); await b;
    await pause(300); assert.equal(f.requests.length, 1);
  } finally { f.close(); }
});

test('cancelling one consumer keeps the shared recovery alive for the other', async () => {
  const f = fixture([{ status: 502, hold: true }, {}]), a = cancel.create(), c = cancel.create();
  try { const b = observe(f.prepare(true)); await tick(); const p = observe(f.prepare(false, a.signal)), q = observe(f.prepare(false, c.signal));
    a.abort(); f.requests[0].respond(); assert.equal((await p).error.name, 'AbortError'); assert(!(await q).error); await b;
    assert.equal(f.requests.length, 2);
  } finally { f.close(); }
});

test('cancelling the last foreground consumer aborts an in-flight recovery', async () => {
  const f = fixture([{ status: 502, hold: true }, { hold: true }]), c = cancel.create();
  try { const b = observe(f.prepare(true)); await tick(); const p = observe(f.prepare(false, c.signal)); f.requests[0].respond();
    await until(() => f.requests.length === 2); c.abort(); assert.equal((await p).error.name, 'AbortError'); await b;
    assert.equal(f.requests[1].destroyed, true); assert.equal(f.rangeOpens, 0); assert.equal(f.requests.length, 2);
  } finally { f.close(); }
});

test('a new foreground request never joins a cancelled recovery still settling', async () => {
  const f = fixture([{ status: 502, hold: true }, {}]), c = cancel.create();
  try {
    const b = observe(f.prepare(true)); await tick(); const p = observe(f.prepare(false, c.signal)); f.requests[0].respond();
    await tick(); c.abort();
    // Call synchronously before the cancelled job's rejection handlers run.
    const fresh = observe(f.prepare(false));
    assert.equal((await p).error.name, 'AbortError'); assert(!(await fresh).error); await b;
    assert.equal(f.requests.length, 2); assert.equal(f.rangeOpens, 1);
  } finally { f.close(); }
});

async function service(f) {
  const create = require(path.join(path.dirname(providerFile), 'service'));
  // Keep these fixtures scoped to the retained native retry protocol. The
  // automatic profile and its fallback have separate signed-profile tests.
  const playbackProfile={start(){},check(){},close:async()=>{},resolve:async()=>null};
  const s = create({ playbackProfile, service: { register() {} }, provider: f.provider, account: {}, numberInput: { close() {} }, updates: {}, port: 0 });
  await s.ensureReady(); return s;
}
function request(s, prefetch) {
  let req;
  const promise = new Promise((resolve, reject) => {
    req = http.get({ host: '127.0.0.1', port: s.address().port, path: '/api/v1/play/info?series_id=123&vid=456&fallback=1&mode=range' + (prefetch ? '&prefetch=1' : '') }, res => {
      let text = ''; res.on('data', x => { text += x; }); res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(text) }));
    }); req.on('error', reject);
  });
  return { promise, abort() { req.destroy(); } };
}

test('HTTP registration exhaustion retains the failure stage and prevents a new page recovery budget', async () => {
  const f=fixture([],null,Array.from({length:6},()=>({status:503}))),s=await service(f);
  try {
    const result=await request(s,false).promise;
    assert.equal(result.status,503);assert.equal(result.data.error,'ACCOUNT_DEVICE');
    assert.equal(result.data.stage,'device_register');assert.equal(result.data.recovery_complete,true);
    assert.equal(result.data.video_model.stage,'device_register');
    assert.equal(result.data.video_model.http_status,undefined);assert.equal(result.data.upstream_status,undefined);
    assert.equal(f.registrations,6);assert.equal(f.requests.length+f.tabRequests.length+f.singleRequests.length,0);
    assert.equal(f.rangeOpens,0);assert.equal(f.downloads,0);
  } finally {await s.shutdown();f.close();}
});

test('HTTP playback failures carry their own sanitized diagnostic after unrelated prefetch completes', async () => {
  const f = fixture([...Array.from({length:4},()=>({empty:true})),{}]);
  const prepare = f.provider.prepare;
  f.provider.prepare = (...args) => prepare(...args).catch(async error => {
    await prepare('123', '789', '', true, 'range', true); throw error;
  });
  const s = await service(f);
  try {
    const result = await request(s, false).promise;
    assert.equal(result.status, 502); assert.equal(result.data.upstream_status, 200);
    assert.equal(result.data.error, 'VIDEO_MODEL_EMPTY'); assert.equal(result.data.recovery_complete, true);
    assert.equal(result.data.video_model.code, 'VIDEO_MODEL_EMPTY');
    assert.equal(result.data.video_model.response_bytes, 0); assert.equal(result.data.video_model.attempt, 2);
    assert.equal(result.data.stage, 'video_model');
    assert.equal(result.data.video_model.video_id, undefined);
  } finally { await s.shutdown(); f.close(); }
});

test('a transport failure with no HTTP response does not invent an upstream HTTP 502', async () => {
  const f=fixture(Array.from({length:4},()=>({network:'ECONNRESET'}))),s=await service(f);
  try {
    const result=await request(s,false).promise;
    assert.equal(result.status,502);assert.equal(result.data.error,'ECONNRESET');
    assert.equal(result.data.upstream_status,undefined);assert.equal(result.data.video_model.http_status,undefined);
    assert.equal(result.data.video_model.stage,'video_model');
    assert.equal(result.data.video_model.attempt,2);assert.equal(result.data.recovery_complete,true);
  } finally { await s.shutdown();f.close(); }
});

test('actual HTTP handoff and the page 1200ms deadline recover without a retry-button click', async () => {
  const f = fixture([{ status: 502, hold: true }, {}]), s = await service(f);
  try {
    const b = request(s, true); await until(() => f.requests.length === 1);
    const source = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'), 'utf8');
    const begin = source.indexOf('  function waitForPlaybackPrefetch('), end = source.indexOf('\n  function recoverPlaybackAfterError(', begin);
    assert(begin >= 0 && end > begin);
    const context = { Promise, setTimeout, clearTimeout, feedGeneration: 1, playbackDebug() {} };
    vm.runInNewContext(source.slice(begin, end), context);
    const handoff = { promise: b.promise.then(x => x.data.ok ? x.data.data : null) };
    assert.equal(await context.waitForPlaybackPrefetch(handoff, 1, { aborted: false }), null);
    const p = request(s, false); await until(() => f.consumers.some(x => !x.prefetch)); f.requests[0].respond();
    const result = await p.promise;
    assert.equal(result.status, 200); assert.equal(result.data.data.mode, 'range'); await b.promise;
    assert.equal(f.requests.length, 2); assert.equal(f.downloads, 0);
  } finally { await s.shutdown(); f.close(); }
});

test('disconnecting the actual foreground HTTP client prevents a speculative failure from restarting work', async () => {
  const f = fixture([{ status: 502, hold: true }]), s = await service(f);
  try {
    const b = request(s, true); await until(() => f.requests.length === 1);
    const p = request(s, false), ended = observe(p.promise); await until(() => f.consumers.some(x => !x.prefetch));
    p.abort(); await ended; await until(() => f.consumers.some(x => !x.prefetch && x.signal && x.signal.aborted));
    f.requests[0].respond(); await b.promise; await pause(300); assert.equal(f.requests.length, 1);
  } finally { await s.shutdown(); f.close(); }
});

test('new rounds and subsequent episodes use fresh legacy identities while video_tab keeps its identity', async () => {
  const f=fixture([{empty:true},{empty:true},{empty:true},{},{}]);
  try {
    const value=await f.prepare(false);
    assert.equal(f.requests.length,4);assert.equal(f.registrations,3);assert.equal(value.mode,'range');assert.equal(f.downloads,0);
    assert.deepEqual(f.requests.map(r=>r.device),['1234567890123456782','1234567890123456782','1234567890123456783','1234567890123456783']);
    assert.deepEqual(f.requests.map(r=>r.options.hostname),['api5-normal-sinfonlineb.fqnovel.com','api5-normal-hl.fqnovel.com','api5-normal-sinfonlineb.fqnovel.com','api5-normal-hl.fqnovel.com']);
    assert(f.requests.every(r=>!r.options.headers['X-Medusa'] && r.options.headers['X-Argus']));
    assert.equal(value.preparation_timing.media_video_model.attempt,4);
    await f.provider.prepare('123','789','',true,'range',false);
    assert.equal(f.requests[4].device,'1234567890123456784');assert.equal(f.registrations,4);
    assert.equal(f.tabRequests.length,1,'same series remembers the prepared legacy route');
    await f.provider.prepare('124','790','',true,'range',false);
    assert.equal(f.tabRequests.length,2);
    assert.equal(f.tabRequests[0].path.split('device_id=')[1].split('&')[0],f.tabRequests[1].path.split('device_id=')[1].split('&')[0]);
  } finally {f.close();}
});

test('an adopted prefetch shares its host position, fresh identity and four-request limit with all consumers', async () => {
  const f=fixture([{empty:true,hold:true},{empty:true},{empty:true},{}]);
  try {
    const speculative=observe(f.prepare(true));await tick();const foreground=f.prepare(false),another=f.prepare(false);f.requests[0].respond();
    const [a,b,c]=await Promise.all([speculative,foreground,another]);
    assert.equal(a.value.path,b.path);assert.equal(b.path,c.path);
    assert.equal(f.requests.length,4);assert.equal(f.registrations,3);assert.equal(f.tabRequests.length,1);assert.equal(f.rangeOpens,1);assert.equal(f.downloads,0);
    assert.equal(b.preparation_timing.media_video_model.attempt,4);assert.equal(b.preparation_timing.media_resolve_retries,3);
  } finally {f.close();}
});

test('different episodes never share their single-use legacy registration', async () => {
  const f=fixture([{hold:true},{hold:true}]);
  try {
    const first=observe(f.prepare(false));await until(()=>f.requests.length===1);
    const second=observe(f.provider.prepare('123','789','',true,'range',false));await until(()=>f.requests.length===2);
    assert.notEqual(f.requests[0].device,f.requests[1].device);assert.equal(f.registrations,3);
    f.requests[1].respond();f.requests[0].respond();
    assert(!(await first).error);assert(!(await second).error);
  } finally {f.close();}
});

test('a late failure from an earlier episode cannot replace another episode legacy identity', async () => {
  const f=fixture([{hold:true,empty:true},{},{}]);
  try {
    const first=observe(f.prepare(false));await until(()=>f.requests.length===1);
    const second=await f.provider.prepare('123','789','',true,'range',false);
    assert.equal(second.mode,'range');f.requests[0].respond();assert(!(await first).error);
    assert.equal(f.registrations,3);assert.equal(f.requests[2].device,f.requests[0].device);
    assert.notEqual(f.requests[2].device,f.requests[1].device);
  } finally {f.close();}
});

test('legacy registration recovers within two rounds without poisoning video_tab or the next episode identity', async () => {
  const f=fixture([{}],null,[{}, {status:503}, {}]);
  try {
    const first=await f.prepare(false);assert.equal(first.mode,'range');assert.equal(f.registrations,3);assert.equal(f.requests.length,1);
    assert.equal(f.requests[0].device,'1234567890123456783');
    const next=await f.provider.prepare('123','789','',true,'range',false);
    assert.equal(next.mode,'range');assert.equal(f.registrations,4);assert.equal(f.requests.length,2);
    assert.equal(f.requests[1].device,'1234567890123456784');assert.equal(f.tabRequests.length,1);
    await f.provider.prepare('124','790','',true,'range',false);
    assert.equal(f.tabRequests.length,2,'another series still reuses the original cached video_tab identity');
    assert.equal(new URL('https://fixture.test'+f.tabRequests[0].path).searchParams.get('device_id'),
      new URL('https://fixture.test'+f.tabRequests[1].path).searchParams.get('device_id'));
  } finally {f.close();}
});

test('foreground cancellation during second-round registration aborts that job without affecting other episodes', async () => {
  const f=fixture([{empty:true},{empty:true},{}],null,[{}, {}, {hold:true}, {}]),c=cancel.create();
  try {
    const foreground=observe(f.prepare(false,c.signal));await tick();const speculative=observe(f.prepare(true));
    await until(()=>f.registrations===3);c.abort();assert.equal((await foreground).error.name,'AbortError');assert.equal((await speculative).error.name,'AbortError');
    await tick();assert.equal(f.registrationRequests[2].destroyed,true,'single-use registration must be cancelled with its job');
    const next=await f.provider.prepare('123','789','',true,'range',false);
    assert.equal(next.mode,'range');assert.equal(f.registrations,4);assert.equal(f.requests.length,3);assert.equal(f.requests[2].device,'1234567890123456784');
  } finally {f.close();}
});

test('business and non-200 empty stop; malformed and missing models advance to the separate provider', async () => {
  for(const reply of [{status:204,empty:true},{body:'invalid JSON'},{body:'{"code":101000}'},{body:'{}'}]) {
    const f=fixture([reply]);
    try {assert((await observe(f.prepare(false))).error);assert.equal(f.registrations, reply.body === 'invalid JSON' || reply.body === '{}' ? 4 : 2);assert.equal(f.requests.length,1);}
    finally {f.close();}
  }
  const whitespace=fixture([{body:' \n\t '},{body:' '},{body:'\r\n'},{}]);
  try {await whitespace.prepare(false);assert.equal(whitespace.requests.length,4);assert.equal(whitespace.registrations,3);}
  finally {whitespace.close();}
});

test('video_tab success returns immediately without legacy requests or fresh registrations', async () => {
  const model={data:{video_model_data:{'456':{video_model:{video_list:[{main_url:'https://media.example.test/tab.mp4',video_meta:{vheight:720},encrypt_info:{spade_a:spade()}}]}}}}};
  const f=fixture([],null,[],model);
  try {
    assert.equal((await f.prepare(false)).mode,'range');
    assert.equal(f.tabRequests.length,1);assert.equal(f.registrations,1);assert.equal(f.requests.length,0);
  } finally {f.close();}
});

test('an adopted prefetch does not retry a non-200 empty response in the outer recovery path', async () => {
  const f=fixture([{status:204,empty:true,hold:true},{}]);
  try {
    const speculative=observe(f.prepare(true));await until(()=>f.requests.length===1);
    const foreground=observe(f.prepare(false));f.requests[0].respond();
    assert.equal((await foreground).error.code,'VIDEO_MODEL_EMPTY');assert((await speculative).error);
    assert.equal(f.requests.length,1);assert.equal(f.registrations,2);
  } finally {f.close();}
});

test('shutdown and wake recreate the reusable video_tab identity and use a fresh legacy identity', async () => {
  const f=fixture([{}],null,[{hold:true},{},{}]),s=await service(f);
  try {
    const old=observe(f.prepare(false));await until(()=>f.registrations===1);
    await s.shutdown();assert.equal((await old).error.name,'AbortError');assert.equal(f.registrationRequests[0].destroyed,true);
    await s.ensureReady();const next=await f.prepare(false);assert.equal(next.mode,'range');assert.equal(f.registrations,3);assert.equal(f.requests.length,1);assert.equal(f.requests[0].device,'1234567890123456783');
  } finally {await s.shutdown();f.close();}
});


test('incompatible legacy model advances once to signed single-episode model', async () => {
  const incompatible = {body:JSON.stringify({data:{'456':{video_model:{video_list:[{main_url:'https://media.example.test/unsafe.mp4',codec_type:'bytevc2'}]}}}})};
  const f=fixture([incompatible],null,[],{code:100103},[{}]);
  try {
    const result=await f.prepare(false);
    assert.equal(result.mode,'range');assert.equal(f.requests.length,1);assert.equal(f.singleRequests.length,1);
    assert.equal(f.registrations,3);assert.equal(result.preparation_timing.media_video_model.stage,'video_model');
    const call=f.singleRequests[0], q=new URL('https://fixture.test'+call.options.path).searchParams;
    assert.equal(q.get('version_name'),'7.3.5.32');assert.equal(q.get('device_type'),'25053RT47C');assert.equal(q.get('openudid'),null);
    assert.deepEqual(JSON.parse(Buffer.concat(call.body)),{video_id:'456',content_type:1,biz_param:{need_all_video_definition:true,video_platform:3}});
    for(const key of ['X-Argus','X-Gorgon','X-Khronos','X-Ladon'])assert(call.options.headers[key],key);
    assert.equal(call.options.headers['Content-Encoding'],undefined);
    assert.equal(call.options.headers['X-SS-STUB'],require('crypto').createHash('md5').update(Buffer.concat(call.body)).digest('hex').toUpperCase());
  }finally{f.close();}
});

test('all incompatible models stop without rotating single-provider identity', async () => {
  const bad={body:JSON.stringify({data:{video_model:{video_list:[{main_url:'https://media.example.test/unsafe.mp4',codec_type:'bytevc2'}]}}})};
  const f=fixture([bad],null,[],{code:100103},[bad]);
  try {const {error}=await observe(f.prepare(false));assert.equal(error.code,'VIDEO_MODEL_NO_QUALITY');assert.equal(f.singleRequests.length,2);assert.equal(f.registrations,4);assert.equal(f.rangeOpens,0);}
  finally{f.close();}
});

test('candidate media failure advances providers; disk and quality errors never do', async () => {
  for(const failure of ['network','decrypt','disk','quality']){
    const clear={data:{video_model:{video_list:[{main_url:'https://media.example.test/clear.mp4',codec_type:'bytevc1',video_meta:{vheight:720}}]}}};
    const clearReply={body:JSON.stringify(clear)};
    const f=fixture(failure==='decrypt'?[{}]:[clearReply],null,[],{code:100103},[clearReply],{
      download(target,destination,count){
        if(count===1 && failure!=='decrypt'){const e=Error('media unavailable');e.code=failure==='disk'?'ENOSPC':'ECONNRESET';return Promise.reject(e);}
        fs.writeFileSync(destination,'deliberately not encrypted MP4');return Promise.resolve();
      }
    });
    try{
      const outcome=await observe(f.provider.prepare('123','456',failure==='quality'?'1080P':'',false,'full',false));
      if(failure==='disk'||failure==='quality'){assert(outcome.error);assert.equal(f.singleRequests.length,0);assert.equal(f.downloads,failure==='disk'?1:0);}
      else{assert(!outcome.error);assert.equal(outcome.value.mode,'full');assert.equal(f.singleRequests.length,1);assert.equal(f.downloads,2);assert.equal(f.requests.length,1);}
    }finally{f.close();}
  }
});

test('cancelling a single-provider request stops it without a replacement registration', async () => {
  const f=fixture([{body:'{}'}],null,[],{code:100103},[{hold:true}]), c=cancel.create();
  try{
    const pending=observe(f.prepare(false,c.signal));await until(()=>f.singleRequests.length===1);c.abort();
    assert.equal((await pending).error.name,'AbortError');await tick();assert.equal(f.singleRequests[0].destroyed,true);assert.equal(f.registrations,3);
  }finally{f.close();}
});

test('foreground consumers share source recovery after the full-file media fallback fails', async () => {
  const f=fixture([{}],null,[],{code:100103},[{}],{
    open(count){if(count===1){const e=Error('no strong ETag');e.code='RANGE_UNAVAILABLE';return Promise.reject(e);}return Promise.resolve({prefix:Buffer.alloc(16),samples:[],key:Buffer.alloc(16),length:128,etag:'"new"'});},
    download(){const e=Error('media HTTP 403');e.code='ECONNRESET';return Promise.reject(e);}
  });
  try{
    const results=await Promise.all([f.prepare(false),f.prepare(false)]);
    assert.equal(results[0].path,results[1].path);assert.equal(f.requests.length,1);assert.equal(f.singleRequests.length,1);assert.equal(f.downloads,1);
  }finally{f.close();}
});

test('leaving during source recovery from the full fallback aborts the new model request', async () => {
  const f=fixture([{}],null,[],{code:100103},[{hold:true}],{
    open(){const e=Error('no strong ETag');e.code='RANGE_UNAVAILABLE';return Promise.reject(e);},
    download(){const e=Error('media failed');e.code='ECONNRESET';return Promise.reject(e);}
  }),c=cancel.create();
  try{
    const pending=observe(f.prepare(false,c.signal));await until(()=>f.singleRequests.length===1);c.abort();
    assert.equal((await pending).error.name,'AbortError');await tick();assert.equal(f.singleRequests[0].destroyed,true);assert.equal(f.singleRequests.length,1);
  }finally{f.close();}
});

function incompatibleLegacy(vid) {
  return {body:JSON.stringify({data:{[vid]:{video_model:{video_list:[{main_url:'https://media.example.test/unsafe.mp4',codec_type:'bytevc2'}]}}}})};
}

test('same-series success prefers the single provider; other series and quality keep default order', async () => {
  const f=fixture([incompatibleLegacy('456'),{},{}],null,[],{code:100103},[{},{}]);
  try {
    await f.prepare(false);
    await f.provider.prepare('123','457','',true,'range',false);
    assert.equal(f.singleRequests.length,2);assert.equal(f.tabRequests.length,1);assert.equal(f.requests.length,1);
    await f.provider.prepare('124','458','',true,'range',false);
    assert.equal(f.tabRequests.length,2);assert.equal(f.requests.length,2);assert.equal(f.singleRequests.length,2);
    await f.provider.prepare('123','459','720P',true,'range',false);
    assert.equal(f.tabRequests.length,3);assert.equal(f.requests.length,3);assert.equal(f.singleRequests.length,2);
  } finally {f.close();}
});

test('a remembered single route retains the old profile before advancing to other providers', async () => {
  for (const kind of ['model','media']) {
    const singleReplies = kind === 'model'
      ? [{}, {empty:true}, {empty:true}, {body:JSON.stringify({data:{video_model:{video_list:[]}}})}]
      : [{}, {}, {}, {}];
    const f=fixture([incompatibleLegacy('456'),{}],null,[],{code:100103},singleReplies,{
      open(count) {
        if(kind==='media' && count===2)return Promise.reject(Object.assign(Error('Range unsupported'),{code:'RANGE_UNAVAILABLE'}));
        return Promise.resolve({prefix:Buffer.alloc(16),samples:[],key:Buffer.alloc(16),length:128,etag:'"fixture"'});
      },
      download() {return Promise.reject(Object.assign(Error('media failed'),{code:'ECONNRESET'}));}
    });
    try {
      await f.prepare(false);
      await f.provider.prepare('123','457','',true,'range',false);
      if(kind==='media') {
        assert.equal(f.tabRequests.length,1);assert.equal(f.requests.length,1);
        assert.equal(f.singleRequests.length,3,'old single profile can recover a failed media candidate');
        assert.equal(new URL('https://fixture.test'+f.singleRequests[2].options.path).searchParams.get('version_name'),'7.3.9.32');
        await f.provider.prepare('123','458','',true,'range',false);
        assert.equal(f.singleRequests.length,4);assert.equal(f.tabRequests.length,1);
        assert.equal(new URL('https://fixture.test'+f.singleRequests[3].options.path).searchParams.get('version_name'),'7.3.5.32');
      } else {
        assert.equal(f.tabRequests.length,2);assert.equal(f.requests.length,2);assert.equal(f.singleRequests.length,4);
        await f.provider.prepare('123','458','',true,'range',false);
        assert.equal(f.tabRequests.length,2,'remembered legacy must not repeat video_tab');assert.equal(f.requests.length,3);assert.equal(f.singleRequests.length,4);
      }
    } finally {f.close();}
  }
});

test('cancelling a remembered route keeps its previous success and shared foreground adoption resolves once', async () => {
  const f=fixture([incompatibleLegacy('456')],null,[],{code:100103},[{}, {hold:true},{hold:true},{}]),c=cancel.create();
  try {
    await f.prepare(false);
    const abandoned=observe(f.provider.prepare('123','457','',true,'range',false,c.signal));
    await until(()=>f.singleRequests.length===2);c.abort();assert.equal((await abandoned).error.name,'AbortError');
    const background=observe(f.provider.prepare('123','458','',true,'range',true));
    await until(()=>f.singleRequests.length===3);
    const foreground=observe(f.provider.prepare('123','458','',true,'range',false));
    f.singleRequests[2].respond();
    assert.equal((await foreground).value.mode,'range');assert.equal((await background).value.mode,'range');
    assert.equal(f.singleRequests.length,3);assert.equal(f.tabRequests.length,1);assert.equal(f.requests.length,1);
    await f.provider.prepare('123','459','',true,'range',false);
    assert.equal(f.singleRequests.length,4);assert.equal(f.tabRequests.length,1);
  } finally {f.close();}
});

test('an unprepared model must not become a same-series preference after disk failure', async () => {
  const f=fixture([incompatibleLegacy('456'),{}],null,[],{code:100103},[{}],{
    open() {return Promise.reject(Error('Range unavailable'));},
    download() {return Promise.reject(Object.assign(Error('disk full'),{code:'ENOSPC'}));}
  });
  try {
    assert((await observe(f.prepare(false))).error);
    assert((await observe(f.provider.prepare('123','457','',true,'range',false))).error);
    assert.equal(f.tabRequests.length,2);assert.equal(f.requests.length,2);assert.equal(f.singleRequests.length,1);
  } finally {f.close();}
});


test('ByteVC2 compatible fallback stops outstanding request and later codecs after cancel or service close', async () => {
  const model = { video_id: 'same-video', video_duration: 90, fallback_api: 'https://api.fqnovel.com/playback/fallback?codec_type=4&sig=keep', video_list: [{codec_type: 'bytevc2'}] };
  for (const phase of ['original', 'codec', 'codec3', 'close', 'close-codec3']) {
    const heldIndex = phase === 'original' ? 0 : phase.includes('codec3') ? 3 : 1;
    const f = fixture([{body: JSON.stringify({data:{456:{video_model:model}}})}], null, [], {code:100103}, [], {fallback(options, index) {
      return {hold: index === heldIndex, body:{code:0,video_info:{code:0,data:model}}};
    }});
    const controller = new AbortController();
    try {
      const pending = observe(f.prepare(false, controller.signal));
      await until(() => f.fallbackRequests.length === heldIndex + 1);
      if (phase.startsWith('close')) f.provider.closeCache(); else controller.abort();
      const {error} = await pending;
      assert(error && error.name === 'AbortError', phase);
      assert(f.fallbackRequests.at(-1).destroyed, phase + ' request cancelled');
      await tick();
      assert.equal(f.fallbackRequests.length, heldIndex + 1, phase + ' no later codec request');
      assert.equal(f.rangeOpens, 0);
    } finally { f.close(); }
  }
});

test('final codec fallback prepares compatible media or preserves remaining providers and business rejection', async () => {
  const model = { video_id: 'same-video', video_duration: 90, fallback_api: 'https://api.fqnovel.com/playback/fallback?codec_type=4&sig=keep', video_list: [{codec_type: 'bytevc2'}] };
  for (const outcome of ['compatible', 'http-error', 'mismatch', 'business-rejection']) {
    const f = fixture([{body: JSON.stringify({data:{456:{video_model:model}}})}], null, [], {code:100103}, [{}], {fallback(options, index) {
      if (index < 3) return {body:{code:0,video_info:{code:0,data:model}}};
      const candidate = {
        video_id: outcome === 'mismatch' ? 'other-video' : 'same-video',
        video_duration: 90,
        video_list: [{codec_type:'bytevc1', main_url:'https://media.example.test/codec3.mp4', vheight:1080, encrypt_info:{spade_a:spade()}}]
      };
      return {status:outcome === 'http-error' ? 503 : 200,body:{code:0,video_info:{code:outcome === 'business-rejection' ? 110001 : 0,data:candidate}}};
    }});
    try {
      const result = await observe(f.prepare(false));
      assert.equal(f.fallbackRequests.length, 4, outcome + ' bounded requests');
      assert.equal(f.fallbackRequests[3].options.path, '/playback/fallback?sig=keep&codec_type=3');
      if (outcome === 'business-rejection') {
        assert.equal(result.error.code, 'FALLBACK_API_REJECTED');
        assert.equal(f.singleRequests.length, 0);
        assert.equal(f.rangeOpens, 0);
      } else {
        assert.equal(result.error, undefined, outcome);
        assert.equal(result.value.mode, 'range');
        assert.equal(f.singleRequests.length, outcome === 'compatible' ? 0 : 1);
        assert.equal(f.rangeOpens, 1);
      }
    } finally { f.close(); }
  }
});

test('registered single identity is shared across episodes with a JSON bootstrap', async () => {
  const f=fixture([incompatibleLegacy('456')],null,[],{code:100103},[{},{}]);
  try {
    await f.prepare(false);
    await f.provider.prepare('123','457','',true,'range',false);
    assert.equal(f.registrations,3);assert.equal(f.singleRequests.length,2);
    const ids=f.singleRequests.map(call=>new URL('https://fixture.test'+call.options.path).searchParams.get('device_id'));
    assert.equal(ids[0],ids[1]);
    const registration=f.registrationRequests[2];
    assert.equal(registration.options.headers['Content-Type'],'application/json; charset=utf-8');
    const payload=JSON.parse(Buffer.concat(registration.body));
    assert.equal(payload.header.app_version,'7.3.5.32');assert.equal(payload.header.device_model,'25053RT47C');
    for(const call of f.singleRequests)for(const name of ['Cookie','X-Medusa','X-Helios'])assert.equal(call.options.headers[name],undefined);
  } finally {f.close();}
});

test('registered profile empty body refreshes once, then old single protocol remains available', async () => {
  const f=fixture([incompatibleLegacy('456')],null,[],{code:100103},[{empty:true},{empty:true},{}]);
  try {
    await f.prepare(false);assert.equal(f.singleRequests.length,3);assert.equal(f.registrations,5);
    const versions=f.singleRequests.map(call=>new URL('https://fixture.test'+call.options.path).searchParams.get('version_name'));
    assert.deepEqual(versions,['7.3.5.32','7.3.5.32','7.3.9.32']);
  } finally {f.close();}
});

test('invalid registered single responses fall back without refreshing its identity', async () => {
  for (const body of ['null', '[]', 'invalid']) {
    const f=fixture([incompatibleLegacy('456')],null,[],{code:100103},[{body},{}]);
    try {
      assert.equal((await f.prepare(false)).mode,'range');
      assert.equal(f.singleRequests.length,2);assert.equal(f.registrations,4);
      const versions=f.singleRequests.map(call=>new URL('https://fixture.test'+call.options.path).searchParams.get('version_name'));
      assert.deepEqual(versions,['7.3.5.32','7.3.9.32']);
    } finally {f.close();}
  }
});

test('registered profile bootstrap failure retains the original single registration protocol', async () => {
  const f=fixture([incompatibleLegacy('456')],null,[{},{},{network:'ENOTFOUND'},{}],{code:100103},[{}]);
  try {
    assert.equal((await f.prepare(false)).mode,'range');
    assert.equal(f.singleRequests.length,1);assert.equal(f.registrations,4);
    assert.equal(new URL('https://fixture.test'+f.singleRequests[0].options.path).searchParams.get('version_name'),'7.3.9.32');
  } finally {f.close();}
});

test('Range initialization is cancelled with its last foreground consumer and does not publish a late source',async()=>{
  let active;
  const f=fixture([{}],null,[],{code:100103},[],{open(n,options){active=options.signal;return new Promise((resolve,reject)=>{active.addEventListener('abort',()=>reject(cancel.error(active)));});}}), c=cancel.create();
  try{
    const result=observe(f.prepare(false,c.signal));await until(()=>active);c.abort();
    assert.equal((await result).error.name,'AbortError');await tick();assert(active.aborted);assert.equal(f.downloads,0);
  }finally{f.close();}
});

test('one preparation deadline bounds source, Range and download recovery together',async()=>{
  let active;
  const f=fixture([{}],null,[],{code:100103},[],{prepareTimeoutMs:100,open(n,options){active=options.signal;return new Promise((resolve,reject)=>{active.addEventListener('abort',()=>reject(cancel.error(active)));});}});
  try{
    const result=await observe(f.prepare(false));assert.equal(result.error.code,'MEDIA_PREPARATION_TIMEOUT');assert.equal(result.error.status,504);assert(active.aborted);assert.equal(f.downloads,0);
  }finally{f.close();}
});

const clearMediaReply={body:JSON.stringify({data:{video_model:{video_list:[{main_url:'https://media.example.test/clear.mp4',codec_type:'bytevc1',video_meta:{vheight:720}}]}}})};
test('full and Range-fallback consumers share one download; cancelling one does not abort the other',async()=>{
  let download;
  const f=fixture([clearMediaReply,clearMediaReply],null,[],{code:100103},[],{download(target,destination,n,options){return new Promise((resolve,reject)=>{
    download={signal:options.signal,complete(){fs.writeFileSync(destination,'clear fixture media');resolve();}};
    options.signal.addEventListener('abort',()=>reject(cancel.error(options.signal)));
  });}}), a=cancel.create(),b=cancel.create();
  try{
    const full=f.provider.prepare('123','456','',true,'full',false,a.signal);await until(()=>download);
    const range=observe(f.prepare(false,b.signal));await until(()=>f.requests.length===2);await tick();await tick();
    b.abort();assert.equal((await range).error.name,'AbortError');assert.equal(download.signal.aborted,false);assert.equal(f.downloads,1);
    download.complete();assert.equal((await full).mode,'full');
  }finally{f.close();}
});

test('cancelling the only download permits an immediate clean retry instead of joining the abandoned write',async()=>{
  const seen=[];
  const f=fixture([clearMediaReply,clearMediaReply],null,[],{code:100103},[],{download(target,destination,n,options){
    seen.push(options.signal);
    if(n===1)return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>setImmediate(()=>reject(cancel.error(options.signal)))));
    fs.writeFileSync(destination,'clear retry fixture');return Promise.resolve();
  }}), c=cancel.create();
  try{
    const first=observe(f.provider.prepare('123','456','',true,'full',false,c.signal));await until(()=>seen.length);c.abort();
    const retry=f.provider.prepare('123','456','',true,'full',false);
    assert.equal((await first).error.name,'AbortError');assert(seen[0].aborted);
    assert.equal((await retry).mode,'full');assert.equal(f.downloads,2);assert.equal(seen[1].aborted,false);
  }finally{f.close();}
});

test('AUTO selects highest compatible tier up to 1080P and keeps explicit choices', async () => {
  const crypto = require('node:crypto');
  const tiers = [480, 720, 1080, 2160];
  const model = heights => ({data:{video_model_data:{'456':{video_model:{video_list:heights.map(height => ({
    main_url:'https://media.example.test/' + height + '.mp4', codec_type:'h264',
    video_meta:{vheight:height, definition:height + 'P'}, encrypt_info:{spade_a:spade()}
  }))}}}}});
  for (const scenario of [
    {heights:tiers, requested:'', fallback:true, want:'1080P'},
    {heights:[480,720,2160], requested:'', fallback:true, want:'720P'},
    {heights:[480], requested:'', fallback:true, want:'480P'},
    {heights:tiers, requested:'720P', fallback:false, want:'720P'},
    {heights:tiers, requested:'2160P', fallback:false, want:'2160P'},
    {heights:[480,720], requested:'1080P', fallback:true, want:'720P'},
    {heights:[480,720], requested:'1080P', fallback:false, want:null},
  ]) {
    const f=fixture([],null,[],model(scenario.heights));
    try {
      const actual=await observe(f.provider.prepare('123','456',scenario.requested,scenario.fallback,'range',false));
      if (!scenario.want) {assert(actual.error);assert.equal(f.rangeOpens,0);continue;}
      assert.equal(actual.value.quality,scenario.want);
      assert.equal(f.rangeOpens,1);
      const suffix=scenario.requested ? ':'+scenario.requested+':'+String(scenario.fallback) : '';
      const oldFull=crypto.createHash('sha256').update('123:456'+suffix).digest('hex').slice(0,24);
      const oldRange=crypto.createHash('sha256').update(oldFull+':range').digest('hex').slice(0,24);
      if (!scenario.requested || scenario.fallback) assert.notEqual(actual.value.path,'/minireel-proxy/media/'+oldRange+'.mp4');
      else assert.equal(actual.value.path,'/minireel-proxy/media/'+oldRange+'.mp4');
    } finally {f.close();}
  }
});

function makeEncryptedMp4Fixture() {
  const crypto = require('node:crypto');
  const box = (type, payload) => {
    const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '');
    const out = Buffer.alloc(8 + body.length);
    out.writeUInt32BE(out.length, 0);
    out.write(type, 4, 4, 'ascii');
    body.copy(out, 8);
    return out;
  };
  const u32 = value => { const b = Buffer.alloc(4); b.writeUInt32BE(value, 0); return b; };
  const key = Buffer.from('29'.repeat(16), 'hex');
  const iv = Buffer.from('0807060504030201', 'hex');
  const counter = Buffer.alloc(16); iv.copy(counter);
  const cipher = crypto.createCipheriv('aes-128-ctr', key, counter);
  const encrypted = Buffer.concat([cipher.update(Buffer.from('prefetched cenc fixture')), cipher.final()]);
  const ftyp = box('ftyp', Buffer.from([105, 115, 111, 109, 0, 0, 2, 0, 105, 115, 111, 109, 105, 115, 111, 50]));
  const makeMoov = dataOffset => {
    const full = Buffer.from([0, 0, 0, 0]);
    const stsdEntry = box('encv', Buffer.concat([Buffer.alloc(78), box('sinf', box('frma', Buffer.from('hvc1')))]));
    const stsd = box('stsd', Buffer.concat([full, u32(1), stsdEntry]));
    const stsc = box('stsc', Buffer.concat([full, u32(1), u32(1), u32(1), u32(1)]));
    const stsz = box('stsz', Buffer.concat([full, u32(0), u32(1), u32(encrypted.length)]));
    const stco = box('stco', Buffer.concat([full, u32(1), u32(dataOffset)]));
    const senc = box('senc', Buffer.concat([full, u32(1), iv]));
    return box('moov', box('trak', box('mdia', box('minf', box('stbl', Buffer.concat([stsd, stsc, stsz, stco, senc]))))));
  };
  const moov = makeMoov(ftyp.length + makeMoov(0).length + 8);
  return Buffer.concat([ftyp, moov, box('mdat', encrypted)]);
}

test('server enforces 4 prior RANGE_WEAK_ETAG failures before allowing 16 MiB speculative full prefetch, and reuses/expires completed result', async () => {
  const seenMax = [];
  const mp4 = makeEncryptedMp4Fixture();
  const f = fixture(Array.from({ length: 8 }, () => ({})), null, [], { code: 100103 }, [], {
    open() {
      const e = Error('上游没有稳定的强 ETag');
      e.code = 'RANGE_WEAK_ETAG';
      e.requiresFullFile = true;
      e.mediaLength = 6 * 1024 * 1024;
      return Promise.reject(e);
    },
    download(target, destination, n, options, max) {
      seenMax.push(max);
      fs.writeFileSync(destination, mp4);
      return Promise.resolve();
    }
  });
  try {
    // Direct bypass attempt with full_on_missing_etag=1 before 4 failures must be rejected
    const bypass = await observe(f.provider.prepare('123', '456', '', true, 'range', true, null, '1004', { allowUnversionedFullPrefetch: true }));
    assert.equal(bypass.error.code, 'RANGE_WEAK_ETAG');
    assert.equal(f.downloads, 0, 'server must reject forged full_on_missing_etag without 4 prior weak-ETag failures');

    // 4 consecutive Range-only RANGE_WEAK_ETAG failures
    for (let i = 0; i < 4; i++) {
      const attempt = await observe(f.provider.prepare('123', '456', '', true, 'range', true));
      assert.equal(attempt.error.code, 'RANGE_WEAK_ETAG');
      assert.equal(f.downloads, 0);
    }

    // 5th call with allowUnversionedFullPrefetch succeeds with 16 MiB cap
    const allowed = await f.provider.prepare('123', '456', '', true, 'range', true, null, '1004', { allowUnversionedFullPrefetch: true });
    assert.equal(allowed.mode, 'full');
    assert.equal(f.downloads, 1);
    assert.deepEqual(seenMax, [16 * 1024 * 1024], 'background full prefetch must be capped at 16 MiB');

    // Foreground entering same episode immediately reuses completed speculative result without re-resolving or downloading
    const reqsBefore = f.requests.length;
    const opensBefore = f.rangeOpens;
    const reused = await f.provider.prepare('123', '456', '', true, 'range', false);
    assert.equal(reused.mode, 'full');
    assert.equal(reused.path, allowed.path);
    assert.equal(reused.preparation_cached, true);
    assert.equal(f.requests.length, reqsBefore);
    assert.equal(f.rangeOpens, opensBefore);
    assert.equal(f.downloads, 1);

    // After RANGE_PREPARATION_TTL expires, foreground re-prepares instead of returning stale entry
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 125000;
      const refreshed = await f.provider.prepare('123', '456', '', true, 'range', false);
      assert.equal(refreshed.mode, 'full');
      assert.equal(refreshed.preparation_cached, false);
      assert.equal(f.rangeOpens, opensBefore + 1);
    } finally { Date.now = realNow; }
  } finally { f.close(); }
});

test('mixed network error resets server weak-ETag counter; oversized (>16 MiB) and cancelled speculative full downloads are bounded', async () => {
  let openCount = 0;
  const f1 = fixture(Array.from({ length: 6 }, () => ({})), null, [], { code: 100103 }, [], {
    open() {
      openCount++;
      if (openCount === 3) {
        const e = Error('媒体 Range 请求超时');
        e.code = 'RANGE_TIMEOUT';
        return Promise.reject(e);
      }
      const e = Error('上游没有稳定的强 ETag');
      e.code = 'RANGE_WEAK_ETAG';
      e.requiresFullFile = true;
      return Promise.reject(e);
    },
    download() { throw Error('mixed timeout must reset counter and never download'); }
  });
  try {
    for (let i = 0; i < 4; i++) await observe(f1.provider.prepare('123', '456', '', true, 'range', true));
    const res = await observe(f1.provider.prepare('123', '456', '', true, 'range', true, null, '1004', { allowUnversionedFullPrefetch: true }));
    assert.equal(res.error.code, 'RANGE_WEAK_ETAG');
    assert.equal(f1.downloads, 0);
  } finally { f1.close(); }

  const f2 = fixture(Array.from({ length: 6 }, () => ({})), null, [], { code: 100103 }, [], {
    open() {
      const e = Error('上游没有稳定的强 ETag');
      e.code = 'RANGE_WEAK_ETAG';
      e.requiresFullFile = true;
      e.mediaLength = 16 * 1024 * 1024 + 1;
      return Promise.reject(e);
    },
    download() { throw Error('files over 16 MiB must be rejected before download'); }
  });
  try {
    for (let i = 0; i < 4; i++) await observe(f2.provider.prepare('123', '456', '', true, 'range', true));
    const res = await observe(f2.provider.prepare('123', '456', '', true, 'range', true, null, '1004', { allowUnversionedFullPrefetch: true }));
    assert.equal(res.error.code, 'MEDIA_TOO_LARGE');
    assert.equal(f2.downloads, 0);
  } finally { f2.close(); }

  let downloadSignal = null;
  const f3 = fixture(Array.from({ length: 6 }, () => ({})), null, [], { code: 100103 }, [], {
    open() {
      const e = Error('上游没有稳定的强 ETag');
      e.code = 'RANGE_WEAK_ETAG';
      e.requiresFullFile = true;
      return Promise.reject(e);
    },
    download(target, destination, n, options) {
      downloadSignal = options.signal;
      return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => setImmediate(() => reject(cancel.error(options.signal)))));
    }
  });
  const c = cancel.create();
  try {
    for (let i = 0; i < 4; i++) await observe(f3.provider.prepare('123', '456', '', true, 'range', true));
    const pending = observe(f3.provider.prepare('123', '456', '', true, 'range', true, c.signal, '1004', { allowUnversionedFullPrefetch: true }));
    await until(() => downloadSignal !== null);
    c.abort();
    assert.equal((await pending).error.name, 'AbortError');
    assert.equal(downloadSignal.aborted, true, 'cancelling speculative full prefetch must abort the download');
  } finally { f3.close(); }
});

test('service enforces a single active speculative full task, prioritizes other foreground playback, and supports same-episode foreground handoff and budget upgrade', async () => {
  const mp4 = makeEncryptedMp4Fixture();

  // 1) Two tokens racing speculative full with delayed close/cleanup on old task:
  //    - new background task MUST NOT start until old write finishes closing, .part is removed, and lease is freed
  //    - peak concurrent active background downloads/writes MUST stay <= 1
  //    - unrelated foreground playback MUST NOT wait for the delayed background cleanup
  const signals = [];
  let activeDownloads = 0, peakActiveDownloads = 0;
  let releaseOldClose = null, oldPartFile = '';
  const fDual = fixture(Array.from({ length: 14 }, () => ({})), null, [], { code: 100103 }, [], {
    open(count) {
      if (count === 11) {
        return Promise.resolve({ prefix: Buffer.alloc(16), samples: [], key: Buffer.alloc(16), length: 128, etag: '"fg-fast"' });
      }
      const e = Error('上游没有稳定的强 ETag');
      e.code = 'RANGE_WEAK_ETAG';
      e.requiresFullFile = true;
      return Promise.reject(e);
    },
    download(target, destination, n, options) {
      signals.push(options.signal);
      activeDownloads++;
      if (activeDownloads > peakActiveDownloads) peakActiveDownloads = activeDownloads;
      if (n === 1) {
        oldPartFile = destination;
        fs.writeFileSync(destination, 'partial-bytes');
        return new Promise((resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            releaseOldClose = () => {
              activeDownloads--;
              reject(cancel.error(options.signal));
            };
          });
        });
      }
      fs.writeFileSync(destination, mp4);
      activeDownloads--;
      return Promise.resolve();
    }
  });
  try {
    for (let i = 0; i < 4; i++) await observe(fDual.provider.prepare('123', '456', '', true, 'range', true));
    for (let i = 0; i < 4; i++) await observe(fDual.provider.prepare('123', '789', '', true, 'range', true));
    const first = observe(fDual.provider.prepare('123', '456', '', true, 'range', true, null, '1004', { allowUnversionedFullPrefetch: true }));
    await until(() => signals.length === 1);
    const secondPromise = fDual.provider.prepare('123', '789', '', true, 'range', true, null, '1004', { allowUnversionedFullPrefetch: true });
    await until(() => releaseOldClose !== null);
    assert.equal((await first).error.name, 'AbortError');
    assert.equal(signals[0].aborted, true, 'first speculative full must receive abort');
    await pause(30);
    assert.equal(fDual.downloads, 1, 'second background download MUST NOT start while first is still closing/cleaning up');
    assert.equal(peakActiveDownloads, 1, 'peak concurrent background writes must never exceed 1');
    // Unrelated foreground playback must NOT block on delayed background cleanup
    const fgFast = await fDual.provider.prepare('123', '888', '', true, 'range', false);
    assert.equal(fgFast.mode, 'range', 'different-token foreground must not wait for background cleanup');
    assert.equal(fDual.downloads, 1, 'second background download still waits until first closes');
    // Now finish closing/cleanup of first task
    releaseOldClose();
    const second = await secondPromise;
    assert.equal(second.mode, 'full');
    assert.equal(fDual.downloads, 2);
    assert.equal(peakActiveDownloads, 1, 'peak concurrent background downloads/writes stayed strictly 1');
    assert.equal(fs.existsSync(oldPartFile), false, 'aborted .part file must be cleaned up');
  } finally { fDual.close(); }

  // 2) Different foreground episode aborts active speculative full
  let bgSignal = null;
  const fPrio = fixture(Array.from({ length: 8 }, () => ({})), null, [], { code: 100103 }, [], {
    open(count) {
      if (count <= 5) {
        const e = Error('上游没有稳定的强 ETag');
        e.code = 'RANGE_WEAK_ETAG';
        e.requiresFullFile = true;
        return Promise.reject(e);
      }
      return Promise.resolve({ prefix: Buffer.alloc(16), samples: [], key: Buffer.alloc(16), length: 128, etag: '"ok"' });
    },
    download(target, destination, n, options) {
      bgSignal = options.signal;
      return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => setImmediate(() => reject(cancel.error(options.signal)))));
    }
  });
  try {
    for (let i = 0; i < 4; i++) await observe(fPrio.provider.prepare('123', '456', '', true, 'range', true));
    const bg = observe(fPrio.provider.prepare('123', '456', '', true, 'range', true, null, '1004', { allowUnversionedFullPrefetch: true }));
    await until(() => bgSignal !== null);
    const fg = await fPrio.provider.prepare('123', '999', '', true, 'range', false);
    assert.equal(fg.mode, 'range');
    assert.equal((await bg).error.name, 'AbortError');
    assert.equal(bgSignal.aborted, true, 'foreground playback for another episode must abort background full download');
  } finally { fPrio.close(); }

  // 3) Same-episode foreground handoff adopts in-flight speculative download (no duplicate resolve/open/download)
  let releaseDownload = null;
  const fAdopt = fixture(Array.from({ length: 6 }, () => ({})), null, [], { code: 100103 }, [], {
    open() {
      const e = Error('上游没有稳定的强 ETag');
      e.code = 'RANGE_WEAK_ETAG';
      e.requiresFullFile = true;
      return Promise.reject(e);
    },
    download(target, destination) {
      return new Promise(resolve => {
        releaseDownload = () => { fs.writeFileSync(destination, mp4); resolve(); };
      });
    }
  });
  try {
    for (let i = 0; i < 4; i++) await observe(fAdopt.provider.prepare('123', '456', '', true, 'range', true));
    const bg = fAdopt.provider.prepare('123', '456', '', true, 'range', true, null, '1004', { allowUnversionedFullPrefetch: true });
    await until(() => releaseDownload !== null);
    const reqsBefore = fAdopt.requests.length;
    const opensBefore = fAdopt.rangeOpens;
    const fg = fAdopt.provider.prepare('123', '456', '', true, 'range', false);
    releaseDownload();
    const [bgRes, fgRes] = await Promise.all([bg, fg]);
    assert.equal(fgRes.mode, 'full');
    assert.equal(fgRes.path, bgRes.path);
    assert.equal(fAdopt.requests.length, reqsBefore, 'foreground handoff must not re-resolve');
    assert.equal(fAdopt.rangeOpens, opensBefore, 'foreground handoff must not re-open Range');
    assert.equal(fAdopt.downloads, 1, 'foreground handoff must reuse the single download');
  } finally { fAdopt.close(); }

  // 4) Foreground handoff upgrades from 16 MiB cap to 512 MiB cap if file exceeds 16 MiB
  const seenCaps = [];
  let failCap = null;
  const fUpgrade = fixture(Array.from({ length: 6 }, () => ({})), null, [], { code: 100103 }, [], {
    open() {
      const e = Error('上游没有稳定的强 ETag');
      e.code = 'RANGE_WEAK_ETAG';
      e.requiresFullFile = true;
      return Promise.reject(e);
    },
    download(target, destination, n, options, max) {
      seenCaps.push(max);
      if (n === 1) {
        return new Promise((resolve, reject) => {
          failCap = () => reject(Object.assign(Error('媒体超过大小限制'), { code: 'MEDIA_TOO_LARGE' }));
        });
      }
      fs.writeFileSync(destination, mp4);
      return Promise.resolve();
    }
  });
  try {
    for (let i = 0; i < 4; i++) await observe(fUpgrade.provider.prepare('123', '456', '', true, 'range', true));
    const bg = observe(fUpgrade.provider.prepare('123', '456', '', true, 'range', true, null, '1004', { allowUnversionedFullPrefetch: true }));
    await until(() => failCap !== null);
    const fg = fUpgrade.provider.prepare('123', '456', '', true, 'range', false);
    failCap();
    const fgRes = await fg;
    await bg;
    assert.equal(fgRes.mode, 'full');
    assert.deepEqual(seenCaps, [16 * 1024 * 1024, 512 * 1024 * 1024], 'foreground handoff upgrades from 16 MiB background cap to 512 MiB foreground cap');
  } finally { fUpgrade.close(); }
});
