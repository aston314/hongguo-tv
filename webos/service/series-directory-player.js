'use strict';

var crypto = require('crypto');
var signer = require('./playback-v5-sign');
var profile = require('./single-playback-profile');

var PATH = '/novel/player/multi_video_detail/player/v1';
var QUERY_KEYS = [
  'iid', 'device_id', 'ac', 'channel', 'aid', 'app_name', 'cdid',
  'version_code', 'version_name', 'device_platform', 'os', 'ssmix',
  'device_type', 'device_brand', 'language', 'os_api', 'os_version',
  'manifest_version_code', 'resolution', 'dpi', 'update_version_code',
  'host_abi', 'dragon_device_type', 'pv_player', 'compliance_status',
  'need_personal_recommend', 'player_so_load', 'is_android_pad_screen',
  'openudid', 'ts', '_rticket'
];

function build(identity, seriesID, stamp) {
  if (!identity || !/^[0-9]{1,32}$/.test(String(seriesID)) || String(seriesID) === '0') {
    throw new Error('invalid series directory request');
  }
  stamp = Number(stamp) || Date.now();
  stamp = Math.floor(stamp / 1000) * 1000;
  var values = profile.query(identity);
  var body = Buffer.from(JSON.stringify({
    biz_param: {
      detail_page_version: 0,
      need_all_video_definition: false,
      need_mp4_align: false,
      source: 7,
      use_os_player: false,
      use_server_dns: false
    },
    dr_scene: 'player',
    series_id: String(seriesID)
  }), 'utf8');
  var signed, ticket;
  for (var attempt = 0; attempt < 4; attempt++) {
    values.ts = String(Math.floor(stamp / 1000));
    signed = signer.signKeysMyDouyin(values, body, stamp, QUERY_KEYS);
    var ticketMatch = /(?:^|&)_rticket=([0-9]+)$/.exec(signed.query);
    if (!ticketMatch) throw new Error('series directory signature omitted its request ticket');
    ticket = Number(ticketMatch[1]);
    if (Math.floor(ticket / 1000) === Math.floor(stamp / 1000)) break;
    stamp = Math.floor(ticket / 1000) * 1000;
  }
  if (!signed || Math.floor(ticket / 1000) !== Math.floor(stamp / 1000)) {
    throw new Error('series directory signature ticket crossed its timestamp window');
  }
  var headers = Object.assign({}, signed.headers, {
    'User-Agent': profile.ua,
    Accept: 'application/json; charset=utf-8,application/x-protobuf',
    'Content-Type': 'application/json; charset=UTF-8',
    'X-SS-DP': '8662',
    'X-XS-From-Web': '0',
    'X-Tt-Request-Tag': 't=0;n=0',
    Lc: '101',
    'X-Reading-Request': String(ticket) + '-' + String(crypto.randomBytes(4).readUInt32LE(0) & 0x7fffffff)
  });
  var cookies = identity.cookies || {};
  if (cookies.ttreq) {
    headers.Cookie = 'passport_csrf_token=; passport_csrf_token_default=; store-region=' +
      String(cookies['store-region'] || '') + '; store-region-src=' +
      String(cookies['store-region-src'] || '') + '; install_id=' +
      String(cookies.install_id || identity.installID || '') + '; ttreq=' + String(cookies.ttreq);
  }
  return {
    url: 'https://api5-normal-sinfonlineb.fqnovel.com' + PATH + '?' + signed.query,
    path: PATH,
    method: 'POST',
    body: body,
    headers: headers
  };
}

module.exports = { build: build, path: PATH };
