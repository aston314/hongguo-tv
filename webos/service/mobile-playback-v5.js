'use strict';
var zlib = require('zlib');
var signer = require('./playback-v5-sign');
var crypto = require('crypto');
var ENDPOINT =
  'https://api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_model/player/v1';
var ALTERNATE_ENDPOINT =
  'https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model/player/v1';
var VIDEO_TAB_ENDPOINT = 'https://api5-normal-sinfonlineb.fqnovel.com';
var VIDEO_TAB_PATH = '/reading/bookapi/video_tab/multi_video_model/v1/';
var VIDEO_TAB_UA =
  'com.phoenix.read/73932 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)';
var UA =
  'com.phoenix.read/73932 (Linux; U; Android 12; zh_CN_#Hans; PGT-AN10; Build/V417IR;tt-ok/3.12.13.20)';
var GO_PROFILE_UA =
  'com.phoenix.read/74332 (Linux; U; Android 14; zh_CN; 23127PN0CC; Build/UKQ1.230804.001; Cronet/TTNetVersion:8d40f833 2026-03-03 QuicVersion:21ac1950 2025-11-18)';
var GO_PROFILE_KEYS = [
  'device_platform', 'os', 'ssmix', '_rticket', 'cdid', 'channel', 'aid',
  'app_name', 'version_code', 'version_name', 'manifest_version_code',
  'update_version_code', 'resolution', 'dpi', 'device_type', 'device_brand',
  'language', 'os_api', 'os_version', 'ac', 'host_abi', 'dragon_device_type',
  'pv_player', 'compliance_status', 'need_personal_recommend',
  'player_so_load', 'is_android_pad_screen', 'iid', 'device_id'
];
function query(d) {
  return {
    aid: '8662',
    app_name: 'novelread',
    version_code: '74332',
    version_name: '7.4.3.32',
    manifest_version_code: '74332',
    channel: 'vivo_8662_64',
    device_platform: 'android',
    device_type: 'PGT-AN10',
    os_version: '12',
    update_version_code: '74332',
    iid: d.installID,
    cdid: d.cdid,
    device_id: d.deviceID
  };
}
function build(vid, contentType, device, stamp, alternate) {
  if (!/^[0-9]{1,32}$/.test(vid) || !/^[0-9]{1,16}$/.test(contentType))
    throw new Error('invalid playback episode');
  var ids = {};
  ids[contentType] = [vid];
  var body = zlib.gzipSync(
    Buffer.from(
      JSON.stringify({
        biz_param: {
          detail_page_version: 0,
          device_level: 1,
          disable_digg_stat: false,
          disable_video_relate_book: false,
          need_all_video_definition: true,
          need_mp4_align: false,
          use_os_player: false,
          use_server_dns: false,
          video_platform: 1024
        },
        mixed_video_id_map: ids,
        dr_scene: 'player'
      })
    )
  );
  var signed = signer.sign(query(device), body, stamp);
  return {
    url: (alternate ? ALTERNATE_ENDPOINT : ENDPOINT) + '?' + signed.query,
    body: body,
    headers: Object.assign({}, signed.headers, {
      'User-Agent': UA,
      Accept: 'application/json',
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Encoding': 'gzip'
    })
  };
}
function buildGoProfile(vid, contentType, device, stamp, alternate) {
  if (!/^[0-9]{1,32}$/.test(vid) || !/^[0-9]{1,16}$/.test(contentType))
    throw new Error('invalid playback episode');
  var ids = {};
  ids[contentType] = [vid];
  var body = zlib.gzipSync(
    Buffer.from(
      JSON.stringify({
        biz_param: {
          detail_page_version: 0,
          device_level: 1,
          disable_digg_stat: false,
          disable_video_relate_book: false,
          need_all_video_definition: true,
          need_mp4_align: false,
          use_os_player: false,
          use_server_dns: false,
          video_platform: 1024
        },
        mixed_video_id_map: ids,
        dr_scene: 'player'
      })
    )
  );
  var values = {
    device_platform: 'android',
    os: 'android',
    ssmix: 'a',
    cdid: device.cdid,
    channel: 'xiaomi_8662_64',
    aid: '8662',
    app_name: 'novelread',
    version_code: '74332',
    version_name: '7.4.3.32',
    manifest_version_code: '74332',
    update_version_code: '74332',
    resolution: '1200*2670',
    dpi: '460',
    device_type: '23127PN0CC',
    device_brand: 'Xiaomi',
    language: 'zh',
    os_api: '34',
    os_version: '14',
    ac: 'wifi',
    host_abi: 'arm64-v8a',
    dragon_device_type: 'phone',
    pv_player: '74332',
    compliance_status: '0',
    need_personal_recommend: '1',
    player_so_load: '1',
    is_android_pad_screen: '0',
    iid: device.installID,
    device_id: device.deviceID
  };
  var signed = signer.signKeysMyDouyin(values, body, stamp, GO_PROFILE_KEYS);
  return {
    url: (alternate ? ALTERNATE_ENDPOINT : ENDPOINT) + '?' + signed.query,
    body: body,
    headers: Object.assign({}, signed.headers, {
      'User-Agent': GO_PROFILE_UA,
      Accept: 'application/json; charset=utf-8,application/x-protobuf',
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Encoding': 'gzip',
      'X-SS-DP': '8662',
      Lc: '101',
      'X-XS-From-Web': '0',
      'X-Reading-Request': String(stamp) + '-' + crypto.randomBytes(4).readInt32LE(0)
    })
  };
}
function videoTabRecovery(vid, device, stamp) {
  if (!/^[0-9]{1,32}$/.test(String(vid))) throw new Error('invalid playback episode');
  stamp = Number(stamp) || Date.now();
  var values = Object.assign({}, query(device), {
    video_id: String(vid), video_id_type: '0',
    device_level: '1', need_all_video_definition: '1', need_mp4_align: '0', use_os_player: '0',
    video_platform: '1024', source: '0', from_video_id: ''
  });
  var keys = [
    'aid', 'app_name', 'version_code', 'version_name', 'manifest_version_code', 'channel', 'device_platform',
    'device_type', 'os_version', 'update_version_code', 'iid', 'cdid', 'device_id',
    'video_id', 'video_id_type', 'device_level', 'need_all_video_definition', 'need_mp4_align', 'use_os_player',
    'video_platform', 'source', 'from_video_id', '_rticket'
  ];
  var signed = signer.signKeys(values, Buffer.alloc(0), stamp, keys);
  var headers = Object.assign({}, signed.headers, {
    'User-Agent': VIDEO_TAB_UA,
    Accept: 'application/json; charset=utf-8',
    'Accept-Language': 'zh-CN,zh;q=0.9'
  });
  delete headers['X-SS-STUB'];
  return { url: VIDEO_TAB_ENDPOINT + VIDEO_TAB_PATH + '?' + signed.query, headers: headers };
}
// Select only the exact requested episode, never the first entry or a direct
// legacy model. The provider checks business status before using this result.
function normalize(envelope, vid, contentType) {
  var data = envelope && envelope.data,
    entries = (data && data[contentType]) || data;
  var entry = entries && entries[vid];
  var result = {};
  if (entry && entry.video_model != null) result[vid] = entry;
  return Object.assign({}, envelope, { data: result });
}
module.exports = {
  query: query,
  build: build,
  buildGoProfile: buildGoProfile,
  videoTabRecovery: videoTabRecovery,
  normalize: normalize,
  maxJSON: 2 * 1024 * 1024
};
