# 详情端点签名修复与真实验证（2026-12-04）

## 故障与范围

`POST /novel/player/multi_video_detail/preload/v1` 同时提供完整分集目录、
当前集点赞/评论及全剧收藏数，以及云端卡片缺失的元数据。生产 Passport
请求组合在两个域名均返回 HTTP 200、0 字节正文，注册和未注册匿名身份均可复现。
推荐自带首集 VID 时跳过详情，因此会出现首集能播、后续集/历史续播失败、统计消失。

下载正式 0.2.186 macOS 包并以独立数据目录运行其 core，得到与 0.2.187 相同的
目录/统计错误；直接用已知后续集 VID 仍能取源。两个版本间相关请求实现相同。
仅修改 User-Agent、版本字段、channel 或移除普通请求头均未恢复。

在同一身份、query 字段、普通请求头和 body 下，使用已有 V5 签名即可返回完整数据。
最早矩阵中精简 query 配旧签名也曾成功，因此不将结果泛化为所有旧签名均被禁止；
已确认的是生产请求组合失效，而此端点的 V5 候选通过对照验证。

## 实现

- Go 与 webOS 仅对此精确路径的 POST 选择 V5；其他路径、方法与国际登录分支
  继续使用原签名。登录、收藏/点赞写入、创作者专辑和播放模型路径均有隔离检查。
- 签名包含全部现有 query 字段，按键名排序，`_rticket` 放末尾并在原有界限内调优；
  body 按原始发送字节签名，保留原身份、Cookie/Token 附着与数字精度。
- Go 覆盖目录、统计、云端卡片补资料的共用读取入口；webOS 同步 provider 和
  account 读取。没有增加注册、备用服务、重试轮次或修改媒体/播放器。
- 空正文、业务错误、无效 JSON、取消和目录完整性/身份校验继续保留。
- 现有在线 JSON/JS 规则只承担播放源解析，不能替换客户端详情请求；交付需客户端升级。

## 修改后源码的本机实网结果

以下均使用修改后的生产源码直接运行，没有测试替换、代理假数据或用户账号。

| 样本 | 完整目录 | 统计检查 | 完整媒体检查 |
| --- | ---: | --- | --- |
| 二嫁有喜 | 76 集 | 第 1/2/4/76 集 | 第 1→2→3→4 集，再切回第 1 集 |
| 全球死考第六季 | 193 集 | 第 1/2/153/193 集 | 第 153 集 |
| 万妖图录传第十三季 | 209 集 | 第 1/2/209 集 | 第 209 集 |

Go 7 次媒体检查均通过目录身份与数量校验、原生取源、完整下载、CENC 解密、
FFprobe HEVC/音轨识别及 FFmpeg 整集音视频解码；11 个统计样本均有点赞、收藏和评论。
webOS 独立生产 provider 检查二嫁第 2/4 集、全球死考第 153 集、万妖第 209 集，
4 次目录/统计和完整媒体检查均通过。

隔离数据目录启动本机 HTTP 服务，三部剧详情和统计路由均成功；本轮目录读取
约 464–576 ms，仅为当前网络的样本。浏览器真实推荐剧《装穷提亲，娶到全家嫌弃的她》
显示完整 80 集目录，第 2 集播放正常，随后自然结束自动进入第 3 集，左侧统计按集更新；
视频有实际画面尺寸、时钟前进、readyState=4 且无媒体错误；本地历史页显示了观看进度，点击历史卡片可以重新进入后续集，统计仍正常。

回归检查：`go test ./...`、相关 Go race、1083 项 Node 测试、58 项 Python 测试、
webOS account/provider 和完整 staging 验证通过。官方 Node 0.12.2、8.12.0 macOS
归档经官方 SHA256 校验后，实际旧运行时的生产启动、V5 签名、端点隔离和目录检查均通过。

上述是 macOS 本机网络/媒体、浏览器播放与旧 Node 证据，不能替代 Android 电视、
Windows WebView2 或 LG 真机安装/播放验收，也不承诺所有片源永久可用。

## 重现

```sh
HONGGUO_LIVE_SERIES_DIRECTORY=1 go test ./core/cmd/hongguotv -run '^TestSeriesDirectoryLive(Playback|Engagement)$' -count=1 -v
HONGGUO_LIVE_SERIES_DIRECTORY=1 node scripts/verify_series_directory_webos.cjs
go test -race ./core/cmd/hongguotv -run 'TestSeriesDetailV5|Test(AppSeriesDirectory|SeriesDirectory|SeriesDetail)|TestEngagement|TestPassport|TestCloud'
node --test tests/webos-series-directory.test.cjs
```

实网脚本使用临时目录并清理媒体，只输出公共内容身份/计数与结果，不记录播放地址、
密钥、身份签名、Cookie、Token 或原始响应。`WEBOS_LEGACY_NODE` 可指定真实旧 Node
执行同一签名与目录检查。
