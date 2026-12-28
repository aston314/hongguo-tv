'use strict';

var assert = require('assert');
var crypto = require('crypto');
var zlib = require('zlib');
var EventEmitter = require('events');
var PassThrough = require('stream').PassThrough;
var http = require('http');
var https = require('https');
var fs = require('fs');
var os = require('os');
var path = require('path');
var rangeMedia = require('./range-media');
var originalDownloadFile = rangeMedia.downloadFile;
var originalRequest = https.request;
var dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-webos-provider-'));
process.env.HONGGUO_WEBOS_DATA_DIR = dataRoot;
process.env.HONGGUO_WEBOS_CACHE_DIR = dataRoot;
var seriesID = '1234567890123456789';
var heicCover = 'https://p3-reading-sign.fqnovelpic.com/novel-pic/abc~tplv-superreso:400:0.heic?x-signature=secret';
var jpegCover = 'https://p3-novel.byteimg.com/novel-pic/abc~tplv-shrink:640:0.image';
var categoryCoverRows = null;
var categoryRequest = null;
var calendarRequest = null;
var playerEngagementRequests = [];
var engagementPreloadRequests = 0;
var videoModelRequests = 0;
var playbackRequests = [];
var mobileV5Requests = [];
var videoTabRequests = [];
var videoTabEnabled = false;
var videoTabRecoveryEnabled = false;
var mobileV5RetryAfter = false;
var mobileV5EmptyBody = false;
var deviceRegisterRequests = 0;
var deviceRegisterFailures = 0;
var deviceRegistration = null;
var videoModelEmptyResponses = 0;
var videoModelFallback = '';
var videoModelInline = null;
var fallbackResponseForPath = null;
var fallbackRequests = [];
var fallbackStatus = 200;
var fallbackLocation = '';
var fallbackResponseBody = '';
var mediaDownloadRequests = 0;
var videoSpade = '';
var videoModelStatus = 200;
var albumFixture = require('../../core/cmd/hongguotv/testdata/creator-album.json');
var albumRequests = [];
var html = '<script>window._ROUTER_DATA=' + JSON.stringify({ loaderData: { detail_page: {
  seriesDetail: {
    series_id: seriesID,
    series_name: '接口回归短剧',
    series_cover: heicCover,
    episode_cnt: 2,
    accessible_episode_cnt: 1,
    vid_list: ['2234567890123456789', '3234567890123456789'],
    celebrities: [
      { celebrity_id: '7377326001203713305', nickname: '测试演员', avatar: 'https://example.test/actor.jpg' },
      { celebrity_id: '7377326001203713305', nickname: '重复演员' },
      { user_info: { base_info: { actor_id_str: '7400000000000000001', user_name: '嵌套演员' } } }
    ]
  },
  social: {
    related_list: [
      { series_id: '4234567890123456789', series_title: '相关推荐', episode_cnt: 4 },
      { series_id: seriesID, series_title: '当前短剧' }
    ],
    reviews: [
      { review_id: '7', user_name: '观众', content: '真实剧评', rating: 9, digg_count: 5 }
    ]
  }
} } }) + ';</script>';

https.request = function (options) {
  var req = new EventEmitter();
  var requestChunks = [];
  req.write = function (chunk) { requestChunks.push(Buffer.from(chunk)); };
  req.destroy = function (error) { if (error) process.nextTick(function () { req.emit('error', error); }); };
  req.end = function () {
    var body = html;
    var responseStatus = 200;
    var responseHeaders = {};
    if (options.path.indexOf('/novel/player/album_detail/v1/') >= 0) {
      albumRequests.push({ options: options, body: JSON.parse(Buffer.concat(requestChunks).toString('utf8')) });
      body = JSON.stringify(albumFixture);
    }
    if (options.path.indexOf('/service/2/device_register/') >= 0) {
      deviceRegisterRequests++;
      deviceRegistration = { options: options, query: Object.fromEntries(new URL('https://fixture.test' + options.path).searchParams), body: Buffer.concat(requestChunks) };
      body = JSON.stringify({ device_id_str: '1234567890123456789', install_id_str: '2234567890123456789' });
      responseHeaders['set-cookie'] = ['ttreq=fixture-ttreq; Path=/', 'store-region=cn-tj; Path=/', 'sessionid=private-account-cookie; Path=/'];
      if (deviceRegisterFailures > 0) { deviceRegisterFailures--; responseStatus = 403; }
    }
    if (options.path.indexOf('/rank/subscribe-drama') === 0) {
      var nextPage = options.path.indexOf('page=2') >= 0;
      body = '<script>window._ROUTER_DATA={"loaderData":{"rank":{"content":{"isSuccess":true,"rankList":[{"title":"待上线剧","seriesId":1234567890123456789,"reservationOnly":true,"expectedPublishText":"预计上线","subscribeText":"100人预约","vid":"123"},{"title":"已上线","seriesId":"2222222222222222222","reservationOnly":false}],"pagination":{"pageNum":'+(nextPage?2:1)+',"totalPages":2}}}}}</script>';
      assert.strictEqual(options.headers['User-Agent'],'Googlebot');
      assert.strictEqual(options.headers.Cookie,undefined);
    }
    if (options.path.indexOf('/reading/bookapi/video_tab/multi_video_model/v1/') >= 0) {
      var tabQuery = Object.fromEntries(new URL('https://fixture.test' + options.path).searchParams);
      videoTabRequests.push({ options: options, query: tabQuery });
      if (videoTabEnabled || videoTabRecoveryEnabled && options.headers['X-Medusa']) {
        var tabVideoID = tabQuery.video_id;
        var tabEntry = {};
        tabEntry[tabVideoID] = { video_model: { video_list: [{ main_url: 'https://media.example.test/video-tab.mp4', video_meta: { vwidth: 1280, vheight: 720, definition: '720P', codec_type: 'h264' }, encrypt_info: {} }], video_duration: 73 } };
        body = JSON.stringify({ code: 0, data: { video_model_data: tabEntry } });
      } else {
        body = '';
        responseStatus = 404;
      }
    }
    if (options.path.indexOf('/novel/player/multi_video_model/player/v1') >= 0) {
      mobileV5Requests.push({ options: options, query: Object.fromEntries(new URL('https://fixture.test' + options.path).searchParams), body: Buffer.concat(requestChunks) });
      if (mobileV5RetryAfter) responseHeaders['retry-after'] = '1';
      body = mobileV5EmptyBody ? '' : '{"code":0,"data":{}}';
    }
    if (options.path.indexOf('/novel/player/multi_video_detail/player/v1') >= 0) {
      var playerStatsQuery = Object.fromEntries(new URL('https://fixture.test' + options.path).searchParams);
      playerEngagementRequests.push({ options: options, query: playerStatsQuery, body: Buffer.concat(requestChunks).toString('utf8') });
      var playerStatsData = {};
      playerStatsData[seriesID] = { video_data: { series_id_str: seriesID, series_id: seriesID, series_title: '统计回归短剧', episode_cnt: 2,
        followed_cnt: 19, content_type:'1004', video_category_type:'ai_video', category_schema:'[{"name":"都市"}]',
        rec_tags:[{rec_type:9,content:'收藏月榜 No.2'}],
        video_list: [
          { series_id: seriesID, vid: '2234567890123456789', vid_index: 1, digged_count: 7, comment_count: 4, episode_cover: 'https://example.test/episode.jpg' },
          { series_id: seriesID, vid: '3234567890123456789', vid_index: 2, digged_count: 12, comment_count: 8, episode_cover: 'https://example.test/episode-2.jpg' }
        ] } };
      body = JSON.stringify({ code: 0, data: playerStatsData });
    }
    if (options.path.indexOf('/novel/player/multi_video_detail/preload/v1') >= 0) {
      engagementPreloadRequests++;
      body = '';
    }
    if (options.path.indexOf('/novel/player/multi_video_model/v1/') >= 0) {
      videoModelRequests++;
      var playbackQuery = Object.fromEntries(new URL('https://fixture.test' + options.path).searchParams);
      var playbackBody = JSON.parse(Buffer.concat(requestChunks).toString('utf8'));
      playbackRequests.push({ options: options, query: playbackQuery, body: playbackBody });
      var playbackType = Object.keys(playbackBody.mixed_video_id_map)[0];
      var videoID = playbackBody.mixed_video_id_map[playbackType][0], entry = {};
      if (videoModelFallback) entry[videoID] = { video_model: Object.assign({}, videoModelInline || {}, { fallback_api: videoModelFallback }) };
      else entry[videoID] = { video_model: { video_list: [{ main_url: 'https://media.example.test/episode.mp4', video_meta: { vheight: 720, definition: '720P' }, encrypt_info: videoSpade ? { spade_a: videoSpade } : {} }] } };
      if (videoModelEmptyResponses > 0) { videoModelEmptyResponses--; body = ''; }
      else body = JSON.stringify({ code: 0, data: entry });
    }
    if (options.path.indexOf('/novel/player/video_model/v1/') >= 0) {
      responseStatus = videoModelStatus;
      body = '{"code":0,"data":{}}';
    }
    if (options.path.indexOf('/playback/fallback') >= 0) {
      fallbackRequests.push({ options: options, headers: options.headers, path: options.path });
      responseStatus = fallbackStatus;
      body = fallbackResponseForPath ? fallbackResponseForPath(options.path) : fallbackResponseBody;
    }
    if (options.path.indexOf('/reading/bookapi/plan/v') >= 0) body = '{"code":0,"data":[]}';
    if (options.path.indexOf('/reading/bookapi/bookmall/cell/change/v') >= 0) {
      body = JSON.stringify({code:0,data:{has_more:false,next_offset:1,cell_view:{cell_data:[{video_data:[{
        rec_tags:[{rec_type:9,content:'9625万热度'},{rec_type:9,content:'男频榜 No.1',schema:'sslocal://rank',rec_icon_url:'https://example.test/rank.png'}],video_detail:{series_id:seriesID,series_title:'推荐首集',episode_cnt:80,first_vid:'2234567890123456789',
        content_type:'1004',video_category_type:'ai_video',category_schema:JSON.stringify([{category_id:5463,name:'爱情',schema:'dragon8662://categorySearch?categoryId=5463'},{name:'都市爱情'},{name:'爱情'}])}
      }]}]}}});
    }
    if (options.path.indexOf('/reading/distribution/category/landpage/v/') >= 0) {
      categoryRequest = { options: options, query: Object.fromEntries(new URL('https://fixture.test' + options.path).searchParams), body: Buffer.concat(requestChunks).toString('utf8') };
      body = JSON.stringify({ code: 0, data: { has_more: true, next_offset: 15, session_id: 'category-session', video_data: categoryCoverRows || [{ series_id: seriesID, series_title: '真实分类剧', series_cover: heicCover, episode_cnt: 12, vid: '2234567890123456789', tags: ['悬疑'] }], selector_rows: [] } });
    }
    if (options.path.indexOf('/reading/user/subscribe/list/v1/') >= 0) {
      calendarRequest = { options: options, query: Object.fromEntries(new URL('https://fixture.test' + options.path).searchParams) };
      body = JSON.stringify({ code: 0, data: { has_more: false, next_offset: 0, subscribe_items: [{ item_id: '4234567890123456789', name: '待上线剧', cover: 'https://example.test/cover.jpg', item_desc: '简介', categories: ['都市'] }] } });
    }
    process.nextTick(function () {
      var response = new PassThrough();
      response.statusCode = options.path.indexOf('/novel/player/multi_video_model/v1/') >= 0 ? videoModelStatus : responseStatus;
      response.headers = responseHeaders;
      if (fallbackLocation && options.path.indexOf('/playback/fallback') >= 0) response.headers = { location: fallbackLocation };
      req.emit('response', response);
      response.end(body);
    });
  };
  return req;
};

var provider = require('./provider');
rangeMedia.downloadFile = function (_, destination) {
  mediaDownloadRequests++;
  fs.writeFileSync(destination, Buffer.from('full-media-fixture'));
  return Promise.resolve();
};

function requestMedia(server, method, range, ifRange) {
  return new Promise(function (resolve, reject) {
    var headers = {};
    if (range) headers.Range = range;
    if (ifRange) headers['If-Range'] = ifRange;
    var request = http.request({ host: '127.0.0.1', port: server.address().port, method: method, path: '/media', headers: headers }, function (response) {
      var chunks = [];
      response.on('data', function (chunk) { chunks.push(chunk); });
      response.on('end', function () { resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }); });
    });
    request.on('error', reject);
    request.end();
  });
}

async function testMediaRangeProxy() {
  var token = '0123456789abcdef01234567';
  var mediaDir = path.join(dataRoot, token);
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.writeFileSync(path.join(mediaDir, token + '.mp4'), Buffer.from('abcdefghij'));
  var server = http.createServer(function (request, response) {
    provider.serveMedia(request, response, token);
  });
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  try {
    var bounded = await requestMedia(server, 'GET', 'bytes=2-5');
    assert.strictEqual(bounded.status, 206);
    assert.strictEqual(bounded.headers['content-range'], 'bytes 2-5/10');
    assert.strictEqual(bounded.headers['content-length'], '4');
    assert.strictEqual(bounded.body.toString(), 'cdef');
    assert(bounded.headers.etag, 'the cached media has a validator for If-Range');

    var suffix = await requestMedia(server, 'GET', 'bytes=-3');
    assert.strictEqual(suffix.status, 206);
    assert.strictEqual(suffix.headers['content-range'], 'bytes 7-9/10');
    assert.strictEqual(suffix.body.toString(), 'hij');

    var matchingIfRange = await requestMedia(server, 'GET', 'bytes=0-1', bounded.headers.etag);
    assert.strictEqual(matchingIfRange.status, 206);
    assert.strictEqual(matchingIfRange.body.toString(), 'ab');

    var staleIfRange = await requestMedia(server, 'GET', 'bytes=0-1', '"stale"');
    assert.strictEqual(staleIfRange.status, 200);
    assert.strictEqual(staleIfRange.headers['content-range'], undefined);
    assert.strictEqual(staleIfRange.body.toString(), 'abcdefghij');

    var head = await requestMedia(server, 'HEAD', 'bytes=1-3');
    assert.strictEqual(head.status, 206);
    assert.strictEqual(head.headers['content-length'], '3');
    assert.strictEqual(head.body.length, 0);

    var invalid = await requestMedia(server, 'GET', 'bytes=0-1,4-5');
    assert.strictEqual(invalid.status, 416);
    assert.strictEqual(invalid.headers['content-range'], 'bytes */10');

    // No HTTP stream remains open while paused. Explicit playback still pins
    // this file when a later cleanup evicts other legacy media by size.
    var session = provider.cacheSession({ action: 'open' }).session;
    provider.cacheSession({ action: 'update', session: session, revision: 1, token: token });
    var old = 'bbbbbbbbbbbbbbbbbbbbbbbb';
    fs.mkdirSync(path.join(dataRoot, old));
    fs.writeFileSync(path.join(dataRoot, old, old + '.mp4'), '');
    fs.truncateSync(path.join(dataRoot, old, old + '.mp4'), 512 * 1024 * 1024);
    provider.cacheSession({ action: 'update', session: session, revision: 2, token: token });
    assert(!fs.existsSync(path.join(dataRoot, old, old + '.mp4')), 'capacity cleanup removes the unoccupied legacy file');
    var resumed = await requestMedia(server, 'GET', 'bytes=4-7', bounded.headers.etag);
    assert.strictEqual(resumed.status, 206);
    assert.strictEqual(resumed.body.toString(), 'efgh', 'pause and seek retain the original cached bytes');
    assert.strictEqual(resumed.headers.etag, bounded.headers.etag, 'last-use updates never invalidate If-Range');
    provider.cacheSession({ action: 'close', session: session });
  } finally {
    await new Promise(function (resolve) { server.close(resolve); });
  }
}

async function run() {
  try {
    assert.deepStrictEqual(provider.parseMediaByteRange('bytes=-2', 10), { start: 8, end: 9, partial: true });
    assert.strictEqual(provider.parseMediaByteRange('bytes=0-1,4-5', 10), null);
    await testMediaRangeProxy();

    var detail = await provider.detail(seriesID);
    assert.strictEqual(detail.cover, heicCover, 'detail preserves the signed HEIC original');
    assert.strictEqual(detail.cover_fallback, jpegCover, 'detail carries the same JPEG alternative as the Go core');
    assert.strictEqual(detail.episodes.length, 2);
    assert.strictEqual(detail.episodes[1].locked, true);
    assert.strictEqual(detail.episodes[1].locked_inferred, true, 'the UI lock is marked as inferred from the aggregate access count');
    assert.deepStrictEqual(detail.actors.map(function (actor) { return actor.id; }), ['7377326001203713305', '7400000000000000001']);
    assert.strictEqual(detail.actors[0].name, '测试演员');
    assert.strictEqual(detail.actors[0].avatar, 'https://example.test/actor.jpg');
    assert.strictEqual(detail.related.length, 1);
    assert.strictEqual(detail.related[0].series_id, '4234567890123456789');
    assert.strictEqual(detail.reviews[0].content, '真实剧评');
    assert.strictEqual(detail.reviews[0].rating, 9);
    var albumDetail = await provider.detail(albumFixture.data.album_data.album_id_str, '1003');
    assert.strictEqual(albumDetail.episodes.length, 15);
    assert.strictEqual(albumDetail.vid_list[14], '7704677415305350168');
    assert.strictEqual(albumDetail.content_type, '1003');
    assert.deepStrictEqual(albumRequests[0].body, { album_id: albumDetail.series_id, series_ids: [], need_video_detail_info: true, biz_param: { video_platform: 3 } });
    assert(albumRequests[0].options.headers['X-Gorgon'], 'album directory is signed');

    var recommendation = await provider.recommend({channel:'16'});
    assert.strictEqual(recommendation.items[0].vid, '2234567890123456789', 'first episode retains its direct playback path');
    assert.strictEqual(recommendation.items[0].rank_badge, '男频榜 No.1');
    assert(!JSON.stringify(recommendation.items[0]).includes('sslocal://'), 'ranking schemas are not exposed');
    assert.deepStrictEqual(recommendation.items[0].tags, ['爱情','都市爱情'], 'recommendation genre names survive normalization without ranking badges or schemas');
    assert.strictEqual(recommendation.items[0].video_category_type, 'ai_video', 'statistics reuse recommendation content type');

    var reserveRank = await provider.reservationRank({offset:0});
    assert.strictEqual(reserveRank.items.length,1);
    assert.strictEqual(reserveRank.items[0].reservation_id,seriesID);
    assert.strictEqual(reserveRank.items[0].upcoming,true);
    assert.strictEqual(reserveRank.items[0].vid,'');
    assert.strictEqual(reserveRank.has_more,true);
    assert.strictEqual(reserveRank.next_offset,20);
    assert.strictEqual((await provider.reservationRank({offset:20})).has_more,false);
    var category = await provider.category('/category/real-drama', 0, {}, false);
    assert.strictEqual(category.items.length, 1);
    assert.strictEqual(category.items[0].title, '真实分类剧');
    assert.strictEqual(category.items[0].cover, heicCover, 'category preserves the signed HEIC original');
    assert.strictEqual(category.items[0].cover_fallback, jpegCover, 'category supplies the existing UI cover_fallback contract');
    assert.strictEqual(category.has_more, true);
    assert(categoryRequest, 'category endpoint was requested');
    assert.strictEqual(categoryRequest.options.method, 'POST');
    assert(categoryRequest.options.headers['X-Gorgon'], 'category request is signed');
    assert(categoryRequest.options.headers['X-Medusa'], 'category request includes Passport signature');
    assert(categoryRequest.query.device_id && categoryRequest.query.iid, 'category uses a fresh device identity');
    var categoryBody = JSON.parse(categoryRequest.body);
    assert.strictEqual(categoryBody.req_scene, 'default');
    assert.strictEqual(categoryBody.req_type, 'only_content');

    var calendar = await provider.calendar({ offset: 0 });
    assert.strictEqual(calendar.items.length, 1);
    assert.strictEqual(calendar.items[0].title, '待上线剧');
    assert.deepStrictEqual(calendar.items[0].tags, ['都市']);
    assert(calendarRequest, 'calendar endpoint was requested');
    assert(calendarRequest.options.headers['X-Gorgon'], 'calendar request is signed');
    assert(calendarRequest.query.device_id && calendarRequest.query.iid, 'calendar uses a fresh device identity');
    assert.notStrictEqual(categoryRequest.query.device_id, calendarRequest.query.device_id, 'each API request gets a one-shot device identity');

    var coverCases = [
      { cover: heicCover, fallback: jpegCover },
      { cover: 'https://p9-reading.byteimg.com/novel-pic/a%20b~tplv-test.HEIC?signature=keep', fallback: 'https://p3-novel.byteimg.com/novel-pic/a%20b~tplv-shrink:640:0.image' },
      { cover: 'https://p3-reading-sign.fqnovelpic.com/novel-pic/a.jpg?signature=keep' },
      { cover: jpegCover },
      { cover: 'https://example.com/novel-pic/a~b.heic' },
      { cover: 'https://p3-reading-sign.fqnovelpic.com.example.com/novel-pic/a~b.heic' },
      { cover: 'https://p3-reading-sign.fqnovelpic.com/other/a~b.heic' },
      { cover: 'https://p3-reading-sign.fqnovelpic.com/novel-pic/a.heic' },
      { cover: 'https://[' },
      { cover: '' }
    ];
    categoryCoverRows = coverCases.map(function (fixture, index) {
      return { video_data: { series_id: String(1000 + index), cover_url: fixture.cover } };
    });
    var coverResult = await provider.category('/category/real-drama', 0, {}, false);
    assert.strictEqual(coverResult.items.length, coverCases.length);
    coverCases.forEach(function (fixture, index) {
      assert.strictEqual(coverResult.items[index].cover, fixture.cover, 'cover remains unchanged for case ' + index);
      assert.strictEqual(coverResult.items[index].cover_fallback, fixture.fallback, 'only known HEIC objects get a JPEG alternative for case ' + index);
    });
    categoryCoverRows = null;

    var stats = await provider.engagement(seriesID, '2234567890123456789');
    assert.strictEqual(stats.likes, 7);
    assert.strictEqual(stats.favorites, 19);
    assert.strictEqual(stats.comments, 4);
    assert.strictEqual(stats.episode_cover, 'https://example.test/episode.jpg');
    assert.strictEqual(stats.rank_badge, '收藏月榜 No.2');
    assert.deepStrictEqual(stats.metadata, {content_type:'1004',video_category_type:'ai_video',tags:['都市']}, 'player batch carries public classification for every playback entry');
    assert.strictEqual(playerEngagementRequests.length, 1, 'player batch is the primary statistics request');
    assert.strictEqual(engagementPreloadRequests, 0, 'the known-empty preload statistics route is not called');
    assert.strictEqual(playerEngagementRequests[0].options.method, 'POST');
    assert.strictEqual(new URL('https://fixture.test' + playerEngagementRequests[0].options.path).pathname, '/novel/player/multi_video_detail/player/v1');
    assert(playerEngagementRequests[0].options.headers['X-Helios'] && playerEngagementRequests[0].options.headers['X-Medusa'], 'player batch is signed with the registered identity');
    assert.strictEqual(playerEngagementRequests[0].options.headers['X-Gorgon'], undefined);
    var secondEpisodeStats = await provider.engagement(seriesID, '3234567890123456789');
    assert.strictEqual(secondEpisodeStats.likes, 12, 'likes are selected by the requested VID');
    assert.strictEqual(secondEpisodeStats.comments, 8, 'comments are selected by the requested VID');
    assert.strictEqual(secondEpisodeStats.favorites, 19, 'series favorites are shared by episodes');

    var fullToken = crypto.createHash('sha256').update(seriesID + ':4234567890123456789:auto1080').digest('hex').slice(0, 24);
    var rangeToken = crypto.createHash('sha256').update(fullToken + ':range').digest('hex').slice(0, 24);
    assert.notStrictEqual(rangeToken, fullToken, 'Range and full playback use independent local media tokens');
    assert.notStrictEqual(fullToken, crypto.createHash('sha256').update(seriesID + ':4234567890123456789').digest('hex').slice(0,24), '1080P auto must not reuse the previous 720P auto cache');
    var registrationsBeforeFailure = deviceRegisterRequests;
    deviceRegisterFailures = 1;
    var registrationFailure = await provider.inspectVideoModel('1234567890123456788');
    assert.strictEqual(registrationFailure.ok, false, 'permanent device registration failure is reported without recovery');
    assert.strictEqual(registrationFailure.error.code, 'ACCOUNT_DEVICE');
    assert.strictEqual(registrationFailure.error.status, 403);
    assert.strictEqual(deviceRegisterRequests, registrationsBeforeFailure + 1);

    var downloadsBeforePrefetch = mediaDownloadRequests;
    var prefetchError = await provider.prepare(seriesID, '4234567890123456789', '', false, 'range', true).then(function () { return null; }, function (error) { return error; });
    assert(prefetchError && /CENC key/.test(prefetchError.message), 'Range prefetch without a key fails quietly');
    assert.strictEqual(mediaDownloadRequests, downloadsBeforePrefetch, 'failed Range prefetch never downloads the full episode');
    assert.strictEqual(videoModelRequests, 1, 'prefetch resolves the episode source before rejecting unsupported Range');
    var rangeFallback = await provider.prepare(seriesID, '5234567890123456789', '', false, 'range', false);
    assert.strictEqual(rangeFallback.mode, 'full');
    assert(rangeFallback.range_fallback, 'foreground Range preparation reports its full-file fallback');
    assert.strictEqual(mediaDownloadRequests, downloadsBeforePrefetch + 1, 'foreground Range failure falls back to one full download');
    var fallbackToken = crypto.createHash('sha256').update(seriesID + ':5234567890123456789:auto1080').digest('hex').slice(0, 24);
    assert.strictEqual(rangeFallback.path, '/minireel-proxy/media/' + fallbackToken + '.mp4', 'foreground fallback uses the standard full-file URL');
    assert.strictEqual(videoModelRequests, 2, 'foreground preparation performs a fresh source resolution');
    assert.strictEqual(rangeFallback.preparation_timing.media_mode, 'full');
    ['media_resolve_ms', 'media_range_init_ms', 'media_download_ms', 'media_decrypt_ms'].forEach(function (name) {
      assert(Number.isFinite(rangeFallback.preparation_timing[name]), 'fallback measures ' + name);
    });

    // A foreground request joining a failed speculative Range task may fall
    // back, while the speculative caller must still fail without downloading.
    var modelsBeforeJoin = videoModelRequests, downloadsBeforeJoin = mediaDownloadRequests;
    var speculative = provider.prepare(seriesID, '7234567890123456789', '', false, 'range', true).then(function () { throw Error('prefetch should fail'); }, function (error) { return error; });
    var foreground = provider.prepare(seriesID, '7234567890123456789', '', false, 'range', false);
    var joined = await Promise.all([speculative, foreground]);
    assert(/CENC key/.test(joined[0].message));
    assert.strictEqual(joined[1].mode, 'full');
    assert.strictEqual(joined[1].preparation_shared, true);
    assert.strictEqual(videoModelRequests - modelsBeforeJoin, 1, 'foreground and prefetch share the source resolution');
    assert.strictEqual(mediaDownloadRequests - downloadsBeforeJoin, 1, 'only foreground fallback downloads the full episode');

    // Construct a non-secret test key in the supported spade envelope.
    var decodedKey = Buffer.from('0' + '29'.repeat(16)), rawKey = Buffer.alloc(38), previous = [250, 85];
    for (var keyIndex = 0; keyIndex < decodedKey.length; keyIndex++) {
      var bitCount = keyIndex.toString(2).replace(/0/g, '').length;
      rawKey[keyIndex + 1] = ((decodedKey[keyIndex] + 21 + bitCount) & 255) ^ previous[keyIndex % 2];
      previous[keyIndex % 2] = rawKey[keyIndex + 1];
    }
    rawKey[0] = 52 ^ rawKey[1] ^ rawKey[2];
    var tagSeed = rawKey[32] ^ rawKey[33];
    Buffer.from('test').forEach(function (value, index) { rawKey[34 + index] = value ^ tagSeed; });
    videoSpade = rawKey.toString('base64');
    var originalOpen = rangeMedia.open, realNow = Date.now, rangeOpens = 0, resolveRange;
    rangeMedia.open = function () {
      rangeOpens++;
      var source = { prefix: Buffer.alloc(16), samples: [], key: Buffer.alloc(16), length: 128, etag: '"fixture"' };
      return rangeOpens === 1 ? new Promise(function (resolve) { resolveRange = function () { resolve(source); }; }) : Promise.resolve(source);
    };
    try {
      var beforeRangeModels = videoModelRequests;
      var rangePrefetch = provider.prepare(seriesID, '8234567890123456789', '', false, 'range', true);
      await new Promise(function (resolve) { setImmediate(resolve); });
      var rangeForeground = provider.prepare(seriesID, '8234567890123456789', '', false, 'range', false);
      assert.strictEqual(provider.mediaDiagnostics('').media_preparation_stage, 'range_init', 'pending preparation is diagnosable before a media path exists');
      assert.strictEqual(videoModelRequests - beforeRangeModels, 1);
      videoModelStatus = 502;
      await assert.rejects(provider.prepare(seriesID, '1134567890123456789', '', false, 'range', false));
      videoModelStatus = 200;
      resolveRange();
      var preparedRange = await Promise.all([rangePrefetch, rangeForeground]);
      assert.strictEqual(rangeOpens, 1, 'handoff shares the pending Range initialization');
      assert.strictEqual(provider.mediaDiagnostics('').media_preparation_error_stage, 'video_model', 'a late previous source cannot overwrite the latest foreground failure');
      assert.strictEqual(preparedRange[0].mode, 'range');
      assert.strictEqual(preparedRange[1].path, preparedRange[0].path);
      assert.strictEqual(preparedRange[1].preparation_shared, true);
      var cachedRange = await provider.prepare(seriesID, '8234567890123456789', '', false, 'range', false);
      assert.strictEqual(cachedRange.preparation_cached, true);
      assert.strictEqual(rangeOpens, 1);
      var diag = provider.mediaDiagnostics(preparedRange[0].path);
      assert.strictEqual(diag.media_mode, 'range');
      assert.strictEqual(diag.media_prepared, true);
      assert(Number.isFinite(diag.media_resolve_ms) && Number.isFinite(diag.media_range_init_ms));
      assert(!/media\.example|spade|292929|823456789/.test(JSON.stringify(preparedRange[0].preparation_timing)), 'timings contain no media URL, key or ID');
      var otherRange = await provider.prepare(seriesID, '1034567890123456789', '', false, 'range', true);
      var activeSession = provider.cacheSession({ action: 'open' }).session;
      provider.cacheSession({ action: 'update', session: activeSession, revision: 1, token: otherRange.path.split('/').pop().replace('.mp4', '') });
      var expiredAt = Date.now() + 120001;
      Date.now = function () { return expiredAt; };
      await provider.prepare(seriesID, '8234567890123456789', '', false, 'range', false);
      assert.strictEqual(rangeOpens, 3, 'an expired source is replaced within the two-source limit without evicting the active source');
      assert.strictEqual(mediaDownloadRequests - downloadsBeforeJoin, 1, 'Range preparation and refresh never download an entire episode');
    } finally {
      rangeMedia.open = originalOpen; Date.now = realNow; videoSpade = ''; videoModelStatus = 200;
      if (activeSession) provider.cacheSession({ action: 'close', session: activeSession });
    }
    videoModelStatus = 502;
    var beforeFailedDownload = mediaDownloadRequests;
    try {
      await assert.rejects(provider.prepare(seriesID, '9234567890123456789', '', false, 'range', false));
      var failedReport = provider.mediaDiagnostics('');
      assert.strictEqual(failedReport.media_preparation_error_stage, 'video_model');
      assert(Number.isFinite(failedReport.media_resolve_ms));
      assert.strictEqual(failedReport.media_range_init_ms, undefined);
      assert.strictEqual(mediaDownloadRequests, beforeFailedDownload, 'a video-model failure cannot start a full-file fallback');
    } finally { videoModelStatus = 200; }
    var diskDownload = rangeMedia.downloadFile;
    rangeMedia.downloadFile = function (_, destination) {
      fs.writeFileSync(destination, 'partial');
      var error = new Error('disk full'); error.code = 'ENOSPC'; return Promise.reject(error);
    };
    try {
      await assert.rejects(provider.prepare(seriesID, '6234567890123456789', '', true, 'full', false), function (error) { return error.status === 507 && error.code === 'MEDIA_CACHE_FULL'; });
      var failedToken = crypto.createHash('sha256').update(seriesID + ':6234567890123456789:auto1080').digest('hex').slice(0, 24);
      assert(!fs.existsSync(path.join(dataRoot, failedToken)), 'disk-full cleanup removes only the failed download');
      assert(fs.existsSync(path.join(dataRoot, fallbackToken, fallbackToken + '.mp4')), 'disk-full failure preserves ready media');
    } finally { rangeMedia.downloadFile = diskDownload; }

    var seasons = await provider.seasons(seriesID);
    assert.strictEqual(seasons.source, 'related-no-seasons');
    assert.strictEqual(seasons.items.length, 0, 'valid empty related metadata must not invent season one');

    var drama = { series_id: seriesID, title: '接口回归短剧' };
    var liked = provider.changeLibrary({ action: 'like', drama: drama, video_id: '2234567890123456789', episode: 1, value: true });
    assert.strictEqual(liked.entries[0].liked_videos[0].video_id, '2234567890123456789');
    assert.strictEqual(liked.entries[0].liked_at, liked.entries[0].liked_videos[0].liked_at);
    var unliked = provider.changeLibrary({ action: 'like', drama: drama, video_id: '2234567890123456789', episode: 1, value: false });
    assert.strictEqual(unliked.entries.length, 0);
    var dramaLike = provider.changeLibrary({ action: 'like', drama: drama, value: true });
    assert(dramaLike.entries[0].liked_at > 0, 'guest series-like behavior is retained');

    // The official route is the primary source. It uses a registered
    // anonymous identity, forwards only the allowed registration cookies, and
    // does not send the legacy POST signature or body.
    videoTabEnabled = true;
    var beforeVideoTab = videoTabRequests.length;
    var videoTabProbe = await provider.inspectVideoModel('1234567890123456787');
    assert.strictEqual(videoTabProbe.ok, true, 'official video_tab source resolves');
    assert.strictEqual(videoTabRequests.length - beforeVideoTab, 1);
    var videoTabCall = videoTabRequests[videoTabRequests.length - 1];
    assert.strictEqual(videoTabCall.options.method, 'GET');
    assert.strictEqual(videoTabCall.options.path.split('?')[0], '/reading/bookapi/video_tab/multi_video_model/v1/');
    assert.strictEqual(videoTabCall.query.video_id, '1234567890123456787');
    assert.strictEqual(videoTabCall.query.video_id_type, '0');
    assert.strictEqual(videoTabCall.query.device_level, '1');
    assert.strictEqual(videoTabCall.query.need_all_video_definition, '1');
    assert(videoTabCall.query.device_id && videoTabCall.query.iid && videoTabCall.query.cdid, 'video_tab uses the registered identity');
    assert.strictEqual(videoTabCall.options.headers['X-Medusa'], undefined, 'video_tab does not use the legacy POST signature');
    assert.strictEqual(videoTabCall.options.headers['X-Gorgon'], undefined, 'video_tab does not use the legacy Gorgon header');
    assert.strictEqual(videoTabCall.options.headers.Cookie, 'install_id=2234567890123456789; store-region=cn-tj; ttreq=fixture-ttreq', 'video_tab forwards only anonymous registration cookies');
    videoTabEnabled = false;

    // A v5 HTTP 200 empty response is recovered by one signed, bodyless
    // video_tab GET after both V5 hosts with the same identity and 7.4.3.32 query.
    videoTabRecoveryEnabled = true;
    mobileV5EmptyBody = true;
    var beforeRecoveryTab = videoTabRequests.length, beforeMobileV5 = mobileV5Requests.length, beforeRecoveryRegistration = deviceRegisterRequests;
    var recoveryProbe = await provider.inspectVideoModel('1334567890123456788');
    assert.strictEqual(recoveryProbe.ok, true, 'empty v5 response recovers through video_tab');
    assert.strictEqual(mobileV5Requests.length - beforeMobileV5, 2, 'both V5 hosts precede same-identity recovery');
    var recoveryPosts = mobileV5Requests.slice(beforeMobileV5);
    assert.deepStrictEqual(recoveryPosts.map(function (call) { return call.options.hostname; }), ['api5-normal-sinfonlineb.fqnovel.com', 'api5-normal-sinfonlinea.fqnovel.com']);
    assert.strictEqual(recoveryPosts[0].query.device_id, recoveryPosts[1].query.device_id);
    assert.strictEqual(recoveryPosts[0].query.iid, recoveryPosts[1].query.iid);
    assert.strictEqual(recoveryPosts[0].query.cdid, recoveryPosts[1].query.cdid);
    var recoveryTabCalls = videoTabRequests.slice(beforeRecoveryTab).filter(function (call) { return !!call.options.headers['X-Medusa']; });
    assert.strictEqual(recoveryTabCalls.length, 1, 'one signed recovery GET');
    assert(deviceRegisterRequests - beforeRecoveryRegistration <= 1, 'recovery does not register a second identity');
    var recoveryPost = mobileV5Requests[mobileV5Requests.length - 1];
    var recoveryGet = recoveryTabCalls[0];
    assert.strictEqual(recoveryPost.query.device_id, recoveryGet.query.device_id);
    assert.strictEqual(recoveryPost.query.iid, recoveryGet.query.iid);
    assert.strictEqual(recoveryPost.query.cdid, recoveryGet.query.cdid);
    var recoveryBody = JSON.parse(zlib.gunzipSync(recoveryPost.body).toString('utf8'));
    assert.strictEqual(recoveryBody.biz_param.device_level, 1);
    assert.strictEqual(recoveryGet.options.method, 'GET');
    assert.strictEqual(recoveryGet.query.version_code, '74332');
    assert.strictEqual(recoveryGet.query.version_name, '7.4.3.32');
    assert.strictEqual(recoveryGet.query.device_type, 'PGT-AN10');
    assert.strictEqual(recoveryGet.query.os_version, '12');
    assert.strictEqual(recoveryGet.query.channel, 'vivo_8662_64');
    assert.strictEqual(recoveryGet.query.video_id, '1334567890123456788');
    assert.strictEqual(recoveryGet.options.headers['X-SS-STUB'], undefined);
    assert.strictEqual(recoveryGet.options.headers['Content-Type'], undefined);
    assert(recoveryGet.options.headers['X-Khronos'] && recoveryGet.options.headers['X-Helios'] && recoveryGet.options.headers['X-Medusa']);
    videoTabRecoveryEnabled = false;
    mobileV5EmptyBody = false;

    var beforeRetryAfterTab = videoTabRequests.length, beforeRetryAfterMobile = mobileV5Requests.length;
    mobileV5RetryAfter = true;
    mobileV5EmptyBody = true;
    var retryAfterProbe = await provider.inspectVideoModel('1334567890123456786');
    assert.strictEqual(retryAfterProbe.ok, true, 'Retry-After falls through to the existing legacy provider');
    assert.strictEqual(mobileV5Requests.length - beforeRetryAfterMobile, 1);
    assert.strictEqual(videoTabRequests.slice(beforeRetryAfterTab).filter(function (call) { return !!call.options.headers['X-Medusa']; }).length, 0, 'Retry-After skips video_tab recovery');
    mobileV5RetryAfter = false;
    mobileV5EmptyBody = false;

    var beforeRetry = videoModelRequests, beforePlaybackRequests = playbackRequests.length, beforeRegistration = deviceRegisterRequests;
    videoModelEmptyResponses = 2;
    var playbackProbe = await provider.inspectVideoModel('1334567890123456789');
    assert.strictEqual(playbackProbe.ok, true, 'registered playback request resolves after bounded empty-response retries');
    assert.strictEqual(videoModelRequests - beforeRetry, 3, 'legacy fallback uses two hosts before registering a second identity');
    assert.strictEqual(deviceRegisterRequests - beforeRegistration, 2, 'two rounds use two fresh registrations');
    assert(deviceRegistration, 'anonymous playback identity was registered before the playback request');
    assert.strictEqual(deviceRegistration.options.headers.Cookie || '', '', 'anonymous playback registration has no account cookies');
    assert.strictEqual(deviceRegistration.options.headers['X-Tt-Token'] || '', '', 'anonymous playback registration has no account token');
    assert.strictEqual(deviceRegistration.query.device_id || '', '', 'registration does not send a fabricated device id');
    assert.strictEqual(deviceRegistration.query.iid || '', '', 'registration does not send a fabricated install id');
    var playbackIdentity = playbackRequests[beforePlaybackRequests].query;
    assert(playbackIdentity.device_id && playbackIdentity.iid && playbackIdentity.cdid, 'playback uses the registered identity');
    playbackRequests.slice(beforePlaybackRequests).forEach(function (call, index) {
      assert.strictEqual(call.options.path.split('?')[0], '/novel/player/multi_video_model/v1/');
      if (index < 2) {
        assert.strictEqual(call.query.device_id, playbackIdentity.device_id, 'the two hosts share this round identity');
        assert.strictEqual(call.query.iid, playbackIdentity.iid);
      } else {
        assert.notStrictEqual(call.query.cdid, playbackIdentity.cdid, 'the second round registers a new identity');
      }
      {
        assert(call.options.headers['X-Argus'], 'playback request includes its own signature');
        assert.strictEqual(call.options.headers['X-Medusa'], undefined, 'account profile is absent');
        assert.strictEqual(call.query.ts, call.options.headers['X-Khronos']);
        assert.strictEqual(call.query._rticket, call.options.headers['X-SS-Req-Ticket']);
        var stamp = Number(call.query.ts), gorgon = Buffer.from(call.options.headers['X-Gorgon'], 'hex');
        var rawBody = Buffer.from(JSON.stringify(call.body));
        // Parse the transmitted bytes rather than rebuilding its signed query.
        var rawQuery = call.options.path.split('?')[1];
        assert.strictEqual(call.options.headers['X-Gorgon'], require('./passport-sign').gorgon(rawQuery, rawBody, stamp, gorgon.readUInt16LE(2)));
        assert.strictEqual(call.options.hostname, index % 2 === 1 ? 'api5-normal-hl.fqnovel.com' : 'api5-normal-sinfonlineb.fqnovel.com');
      }
      if (index % 2 === 1) {
        assert.strictEqual(call.options.headers.Connection, 'close');
        assert.strictEqual(call.options.agent, false, 'empty-response retry does not reuse the failed connection');
      }
      assert.strictEqual(call.options.headers.Cookie || '', '', 'playback signing does not use account cookies');
      assert.strictEqual(call.options.headers['X-Tt-Token'] || '', '', 'playback signing does not use an account token');
      assert.strictEqual(call.body.mixed_video_id_map['1004'].length, 1);
      assert(/^\d+$/.test(call.body.mixed_video_id_map['1004'][0]), 'playback request targets an exact video ID');
    });
    assert.notStrictEqual(playbackRequests[beforePlaybackRequests].options.headers['X-Argus'], playbackRequests[beforePlaybackRequests + 1].options.headers['X-Argus'], 'retry signs again');

    videoModelFallback = 'https://api5-normal-sinfonlineb.fqnovel.com/playback/fallback';
    fallbackResponseBody = JSON.stringify({ code: 0, video_info: { code: 0, data: { video_list: { '720': { backup_url_list: ['https://media.example.test/fallback.mp4'], codec_type: 'h264', vheight: 720, quality_desc: '720P' } }, video_duration: 91 } } });
    var fallbackProbe = await provider.inspectVideoModel('1434567890123456789');
    assert.strictEqual(fallbackProbe.ok, true, 'legacy model fallback_api returns a playable source');
    assert.strictEqual(fallbackProbe.diagnostic.quality_count, 1);
    assert.deepStrictEqual(fallbackProbe.diagnostic.qualities, ['720P']);
    assert.strictEqual(fallbackRequests.length, 1);
    assert.strictEqual(fallbackRequests[0].options.method, 'GET');
    assert.strictEqual(fallbackRequests[0].options.headers.Cookie || '', '', 'fallback request sends no account cookies');

    var beforeCodecFallback = fallbackRequests.length;
    function codecModel(codec, id, duration) {
      return { video_id: id || 'same-video', video_duration: duration || 90, video_list: [{ codec_type: codec, main_url: 'https://media.example.test/compatible.mp4', vheight: 1080 }] };
    }
    for (var scenario of ['inline', 'mixed', 'original', 'hevc', 'h264', 'bytevc1', 'mismatch-id', 'mismatch-duration', 'unusable', 'all-bytevc2']) {
      videoModelFallback = 'https://api.fqnovel.com/playback/fallback?sig=a%2fb%2BC&same=1&same=2&codec_type=4&force_codec=old&token=x%3D';
      videoModelInline = codecModel(scenario === 'inline' ? 'h265' : 'bytevc2');
      if (scenario === 'mixed') videoModelInline.video_list.push(codecModel('h264').video_list[0]);
      var calls = [];
      var successAt = { original: 1, hevc: 2, h264: 3, bytevc1: 4, 'mismatch-id': 2, 'mismatch-duration': 2, unusable: 2 }[scenario];
      fallbackResponseForPath = function (target) {
        calls.push(target);
        var candidate = codecModel('bvc2');
        if (calls.length === successAt) candidate = codecModel(scenario === 'bytevc1' ? 'bytevc1' : 'h265');
        if (calls.length >= 2 && scenario === 'mismatch-id') candidate.video_id = 'other-video';
        if (calls.length >= 2 && scenario === 'mismatch-duration') candidate.video_duration = 91;
        if (calls.length >= 2 && scenario === 'unusable') candidate.video_list[0].main_url = 'invalid';
        return JSON.stringify({ code: 0, video_info: { code: 0, data: candidate } });
      };
      var probe = await provider.inspectVideoModel('1434567890123456789');
      var expected = { inline: 0, mixed: 0, original: 1, hevc: 2, h264: 3 }[scenario];
      assert.strictEqual(calls.length, expected == null ? 4 : expected, scenario + ' bounded request count');
      assert.strictEqual(probe.ok, ['mismatch-id', 'mismatch-duration', 'unusable', 'all-bytevc2'].indexOf(scenario) < 0, scenario + ' result');
      if (calls.length >= 2) assert.strictEqual(calls[1], '/playback/fallback?sig=a%2fb%2BC&same=1&same=2&token=x%3D&codec_type=1', 'raw query is preserved');
      if (calls.length >= 3) assert.strictEqual(calls[2], '/playback/fallback?sig=a%2fb%2BC&same=1&same=2&token=x%3D&codec_type=0&force_codec=h264');
      if (calls.length >= 4) assert.strictEqual(calls[3], '/playback/fallback?sig=a%2fb%2BC&same=1&same=2&token=x%3D&codec_type=3');
    }
    videoModelInline = codecModel('bytevc2');
    fallbackResponseForPath = function () { return JSON.stringify({code:0,video_info:{code:0,data:codecModel('h265','wrong-video')}}); };
    assert.strictEqual((await provider.inspectVideoModel('1434567890123456789')).error.code, 'VIDEO_MODEL_MISSING', 'mismatched extra fallback reaches the remaining single-model provider');
    fallbackResponseForPath = null; fallbackStatus = 503;
    assert.strictEqual((await provider.inspectVideoModel('1434567890123456789')).error.code, 'VIDEO_MODEL_MISSING', 'failed extra fallback reaches the remaining single-model provider');
    fallbackStatus = 200;
    var businessCalls = 0;
    fallbackResponseForPath = function () {
      businessCalls++;
      return JSON.stringify({code:0,video_info:{code:businessCalls === 1 ? 0 : 110001,data:codecModel('bytevc2')}});
    };
    assert.strictEqual((await provider.inspectVideoModel('1434567890123456789')).error.code, 'FALLBACK_API_REJECTED', 'business rejection stops compatible codec probes');
    assert.strictEqual(businessCalls, 2);
    fallbackResponseForPath = null;
    var urlVector = require('../../core/cmd/hongguotv/testdata/playback-url-vector.json');
    videoModelInline = codecModel('h265'); videoModelInline.key_seed = urlVector.seed;
    videoModelInline.video_list[0].main_url = urlVector.encoded;
    var beforeEncryptedURL = fallbackRequests.length;
    assert.strictEqual((await provider.inspectVideoModel('1434567890123456789')).ok, true, 'key_seed URL is decoded without a fallback request');
    assert.strictEqual(fallbackRequests.length, beforeEncryptedURL);
    videoModelInline.video_list[0].encrypt = true;
    assert.strictEqual((await provider.inspectVideoModel('1434567890123456789')).ok, false, 'encrypted media with no content key cannot be accepted');
    delete videoModelInline.video_list[0].encrypt;
    for (var malformed of ['', '!bad', urlVector.encoded.slice(0, -8)]) {
      videoModelInline.video_list[0].main_url = malformed;
      assert.strictEqual((await provider.inspectVideoModel('1434567890123456789')).ok, false, 'malformed encrypted URL rejected');
    }
    fallbackRequests.splice(beforeCodecFallback);
    videoModelInline = null; fallbackResponseForPath = null;

    videoModelFallback = 'https://api.fqnovel.com/playback/fallback';
    fallbackStatus = 302;
    fallbackLocation = 'https://attacker.test/collect';
    var blockedFallback = await provider.inspectVideoModel('1534567890123456789');
    assert.strictEqual(blockedFallback.ok, false, 'fallback redirect outside the trusted domains is rejected');
    assert.strictEqual(blockedFallback.error.code, 'FALLBACK_API_BLOCKED');
    assert.strictEqual(fallbackRequests.length, 2, 'blocked fallback redirect is not followed');

    videoModelFallback = 'https://attacker.test/playback/fallback';
    fallbackStatus = 200;
    fallbackLocation = '';
    var blockedHost = await provider.inspectVideoModel('1634567890123456789');
    assert.strictEqual(blockedHost.ok, false, 'untrusted fallback host is rejected before a request');
    assert.strictEqual(blockedHost.error.code, 'FALLBACK_API_BLOCKED');
    assert.strictEqual(fallbackRequests.length, 2, 'untrusted fallback URL is never requested');
    videoModelFallback = '';
    videoModelInline = null; videoSpade = ''; videoModelStatus = 200; videoModelEmptyResponses = 0; videoTabEnabled = false;
    var albumStart = playbackRequests.length;
    var albumFirst = await provider.prepare(albumDetail.series_id, albumDetail.vid, '', true, 'full', false, null, '1001');
    var albumCached = await provider.prepare(albumDetail.series_id, albumDetail.vid, '', true, 'full', false, null, '1001');
    assert.strictEqual(albumFirst.path, albumCached.path, 'creator prefetch/foreground share their own cache');
    assert.deepStrictEqual(playbackRequests[albumStart].body.mixed_video_id_map, { '1001': [albumDetail.vid] });
    var defaultSource = await provider.prepare(albumDetail.series_id, albumDetail.vid, '', true, 'full', false);
    assert.notStrictEqual(defaultSource.path, albumFirst.path, 'different content types never share cache entries');
    assert.deepStrictEqual(playbackRequests[playbackRequests.length - 1].body.mixed_video_id_map, { '1004': [albumDetail.vid] });
    console.log('webOS provider registered playback, map-shaped video lists, safe fallback_api and registration retry: PASS');
  } finally {
    provider.closeCache();
    https.request = originalRequest;
    rangeMedia.downloadFile = originalDownloadFile;
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
}

run().catch(function (error) {
  https.request = originalRequest;
  rangeMedia.downloadFile = originalDownloadFile;
  console.error(error.stack || error);
  process.exitCode = 1;
});
