# 双版本播放与更新

一套业务代码，通过 Gradle 的 `standard` / `mpv` flavor 生成两种 APK，最低均为 Android 6，包含 arm64-v8a、armeabi-v7a、x86_64。

| | 标准版 | MPV 版 |
|---|---|---|
| 名称 | 红果短剧 | 红果短剧 |
| 包名 | rocks.aston.hongguotv | rocks.aston.hongguotv.mpv |
| 播放 | Media3 优先（默认）↔ HTML5 单次回退，保留手动选择 | libmpv，默认自动解码，可选择软件解码 |
| 更新 | update.json | update-mpv.json |
| 安装包 | hongguo-tv-VERSION.apk | hongguo-tv-mpv-VERSION.apk |

标准版不包含 libmpv 或 JNI 桥。MPV 版固定使用 MPV，不自动回退到标准版播放路径。
两版可以同时安装，本地账号、历史、设置独立；不是原地切换播放器。
标准版沿用原包名和签名，可覆盖升级旧正式版。云端数据依原有登录同步规则处理。

每个渠道分别递增 versionCode。更新校验版本类型、包名、APK 文件名、版本、大小、SHA256 与签名。
更新失败保留原应用；渠道不存在时不尝试安装另一版。公开同步拒绝同 versionCode 更换 APK 字节，
旧版补同步不会降低任一渠道的最新版本。

MPV 使用 media-kit default LGPL 库，不使用 full/GPL 包。正式发布时自动提供对应库源码、依赖、
上游补丁、构建/替换工具与许可声明；附件仅包含明确允许的文件，不打包私有业务源码。
“设置 → 开源许可”可离线查看许可。附件用于满足许可及研究，不承诺源码答疑。

## 构建与验证

Android Go、JNI、APK 只在 GitHub Actions 构建。本机可运行 Go/JS/Python 测试、预览 UI、
下载及校验依赖，但不进行 Android 编译。

- CI：显式运行两版 debug 单元测试、构建和 lint，校验三 ABI、包名、签名及库隔离。
- Release workflow_dispatch：构建两版正式签名包，核验签名和发布文件，不创建 Release/tag、不更新下载渠道。
- 版本 tag：私有 Release 发布两版 APK、两个更新清单、LGPL 库源码 ZIP 与校验和；公开下载仓库只同步两版 APK、两个更新清单和 APK 校验和，不提供库源码 ZIP 下载。
- 不上传临时 Actions APK artifact，避免配额再次耗尽。

MPV 渲染重启事件与有效视频尺寸、有效 Surface 共同释放加载层。
该信号仍不能证明实体屏幕真的有画面，诊断注明 `playback-restart`；
自动/软件 HEVC 的流畅度、音画同步、连续切集和前后台需要设备验收。

## 标准版 HEVC 解码

Android 10+ 标准版普通模式先尝试设备硬解，不把轨道能力等级告警直接视为解码失败。
没有硬解器时可使用软解；未选中 HEVC 视频轨道、HEVC 解码报错或硬解已获得数据却未输出首帧时，
最多尝试一次系统 HEVC 软解，然后仍走原有 HTML5 回退。Android 7–9 和兼容模式保留原策略。
只有真实失败后软解首帧成功才学习，且必须匹配完整 HEVC profile 和实际编码宽高，
10 分钟过期、最多 16 项。bytevc1 等通用标签不再影响其他集。
此为候选策略，仍需 117 同源实测以及低端设备兼容性验收。

## MPV 解码选择（v0.2.50 起）

“设置 → 播放解码”可选择自动或软件解码，持久保存，下次播放/切集生效。默认采用与 MiniReel 锁定依赖相同的 `hwdec=auto-safe`，允许 MediaCodec 回读后交由 MPV 渲染；失败时 MPV 可回到软件。软件模式保留 `hwdec=no`，便于绕过厂商硬解输出异常。当前播放使用启动时的模式快照，切换设置不打断播放。

Android 10+ 非低内存机型采用 Lanczos 放大、Hermite 缩小和正确降采样；旧系统及低内存机型保留 Bilinear，参数被拒绝时退回原配置。保留原 dither、线性/ sigmoid 和 HDR 策略，不强制改变饱和度或色彩范围。诊断读取实际缩放和色彩属性。诊断区分设置与 `hwdec-current` 实际路径，并显示解码/渲染掉帧及可用的音画差值；未取得指标不伪造零。自动模式不能保证所有设备黑帧自动回退，出现异常仍可选择软件模式。
