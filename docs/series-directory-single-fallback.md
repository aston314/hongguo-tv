# 单剧详情目录回退（2026-12-16）

## 2026-12-18：旧目录接口同时失败时的 player 批量回退

后续复现中，preload 和单剧详情路径都可能失败，继续只增加单剧详情回退仍无法恢复选集。
Go 与 webOS 现在仅在这两条旧目录路径都返回错误或无效目录后，才尝试
`POST /novel/player/multi_video_detail/player/v1`。该请求使用独立注册的匿名设备身份、
`dr_scene=player` 和与参考 SDK 一致的请求签名，不读取用户账号 Cookie。
播放器、媒体流、在线 JS/JSON 规则及正常的目录快路径均未改变。

本机使用《大乾烽商录》（系列 ID `7712778124802411582`）真实上游验证：
将 preload 与单剧详情两条旧路由强制模拟为 HTTP 502 后，webOS 生产 provider
从 player 批量接口恢复 419 集完整有序目录；Go 同样恢复 419 集，并进一步用
现有播放解析器确认第 2 集返回了可播放源。player 接口响应及真实请求链路均为
HTTP 200。此验证覆盖的是目录回退和后续集取源，不是 Android 电视或 webOS 电视的
真机画面播放验收，也不代表所有上游时段和剧集永久可用。

隔离回归覆盖注册和 player 请求顺序、匿名身份隔离、完整目录/系列身份/顺序校验、
两条旧路由失败后的兜底，以及 player 失败时拒绝不完整结果。重现命令：

```sh
HONGGUO_LIVE_SERIES_DIRECTORY=1 go test ./core/cmd/hongguotv -run '^TestSeriesDirectoryLivePlayerBatchAfter502$' -count=1 -v
HONGGUO_LIVE_SERIES_DIRECTORY=1 node scripts/verify_series_directory_webos_player.cjs
go test -race ./core/cmd/hongguotv -run 'SeriesDirectory' -count=1
node --test tests/webos-series-directory.test.cjs
```

## 故障与接口证据

标准正式版 0.2.188 的本地详情 API 对多部剧返回 HTTP 502；直接检查上游，
`/novel/player/multi_video_detail/preload/v1` 实际返回 HTTP 200、0 字节正文。
因此“详情 HTTP 502”是应用转换后的错误，并非上游发回的 HTTP 状态。
推荐卡片自带首集 VID，后续选集依赖目录，所以两者可能表现不同。

参考 MyDouyin `6ff210c112a6850ce1596547161bee71aea7e8fb` 及其
v0.3.18 发布源码：红果模块通过 `internal/hg/client.go` 的 SDK 读取详情。
其 openhongguo 替换依赖固定在
`37a904767800271ee433e4d7bc8438d719671462`，使用
`POST /novel/player/video_detail/v1/`。m-station 属于该项目的人人视频模块，
不是红果的目录接口；不能把两者混称。

单剧详情请求：

```json
{
  "biz_param": {
    "caller_scene": "single_col",
    "detail_page_version": 0,
    "from_video_id": "",
    "need_all_video_definition": false,
    "need_mp4_align": false,
    "source": 4,
    "video_id_type": 1
  },
  "series_id": "目标数字系列 ID"
}
```

返回目录位于 `data.video_data`，不同于 preload 的
`data[seriesID].video_data`。现有 query、匿名身份和 V5 签名即可请求，
不需要引入 MyDouyin 程序、远程解析服务、新签名算法或账号 Cookie。
独立探测的 sinfonlinea 与生产使用的 sinfonlineb 均返回完整目录。

## 实现范围

- Android、桌面共用的 Go core 和 webOS provider 同步增加回退。
- 保留“官网完整目录直接返回”和原 preload 路径。preload 空正文、业务错误、
  无效 JSON、不完整目录或超时后，只尝试一次单剧详情；单剧详情也失败或无效时，
  再尝试注册匿名身份的 player 批量接口。
- 官网最多 6 秒，preload 增加 5 秒独立截止时间，整个详情仍最多 20 秒。
  父请求取消或总超时后不启动后续请求；webOS 清理定时器及取消监听。
- 两种响应显式适配不同 envelope，复用相同的严格目录校验：
  明确总集数、目标系列身份、连续顺序、唯一数字 VID、无 `has_more`；
  大整数精度、显式禁播、未上线零集及创作者专辑原行为均保留。
- 仅允许两个精确详情 POST 路径使用既有 V5；账号读写、国际签名、
  专辑和播放模型的原签名合同不变。
- 目录补全保留官网片名、简介、评分、演员、剧评和相关推荐。
  本次未将互动统计或云端补资料迁移到新接口，不声称它们一并恢复。
- 在线 JS/JSON 规则管理的是播放源解析，不能代替本次详情接口修复；
  用户取得此改动仍需更新客户端。

## 本机实测

先以匿名身份测试单剧详情：四部剧各三轮，12/12 次取得完整、有序、
唯一数字 VID 的目录，纯接口耗时 176–512 ms，不含初始注册。
随后以修改后的 webOS 生产 provider 独立验证：

| 系列 ID | 目录集数 | 生产详情整体耗时 |
| --- | ---: | ---: |
| 7712778124802411582（大乾烽商录） | 419 | 2185 ms |
| 7687919221593885758 | 76 | 1752 ms |
| 7704857878514895896 | 193 | 1814 ms |
| 7690163276214176792 | 209 | 2252 ms |

该整体耗时包含官网及失败接口，不等同于单剧详情接口耗时或设备首帧。
已知第 153 集 VID `7704857946630409240` 仍精确匹配。

通过相同生产 provider 的 `prepare` 完整下载、按需解密，并由 FFprobe
检查 HEVC 与音轨、FFmpeg 完整解码音视频：

| 剧集 | 集数 | 实际尺寸 | 媒体字节数 | 时长 |
| --- | ---: | --- | ---: | ---: |
| 大乾烽商录 | 1 | 1080×1920 | 9706396 | 177.749 s |
| 大乾烽商录 | 2 | 1080×1920 | 8018042 | 154.598 s |
| 大乾烽商录 | 4 | 1080×1924 | 8072413 | 146.541 s |
| 全球死考第六季 | 153 | 1920×1080 | 2287642 | 40.519 s |

本轮实测边界：这是本机生产 Node provider 的真实网络及完整媒体证据，
不能代替 Android/LG 电视或 Windows 真机验收；上游后续稳定性不能由本轮推断。
MyDouyin 发布归档已校验 SHA256，但未运行其 GUI，不把源码/API 测试
宣称为该 GUI 的播放验收。

## 回归检查

脱敏测试覆盖旧路径健康时不增加请求、空体/业务错误/无效 JSON/部分目录回退、
独立超时推进、父取消停止、两条路径均失败、单剧详情错剧/漏集/重复/乱序拒绝、
元数据保留及精确签名端点隔离。旧 Node 0.12.2/8.12.0 检查沿用 CI。

Go 测试和编译在 GitHub 执行，本机仅运行 Node/Python 检查和已编译产物，
遵守本任务不在本机编译的要求。
