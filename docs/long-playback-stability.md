# Long playback stability (#388)

The Android 9 report describes freezing after about 100 episodes, with no
diagnostic snapshot or precise player, prefetch mode, or device memory.
A reboot restoring playback alone does not identify a disk-cache fault.

## Resource boundaries

- Completed full files: 512 MiB on disk, at most 24 idle entries, two hours of
  inactivity. Range metadata: 32 MiB estimated retained RAM, at most 12 idle
  entries, 15 minutes of inactivity. A single Range index estimated above
  16 MiB is rejected by Range preparation and follows the existing fallback
  rather than being retained. Failed jobs have a separate one-minute/eight
  entry budget.
- These are cache eviction targets, not whole-process memory caps. Active
  preparation waiters and actual HTTP response readers cannot be evicted.
  If live work alone exceeds a budget, the newest completed source remains
  available for handoff and the transient excess is reclaimed on subsequent
  cleanup. The shared single-next-episode prefetch behavior is unchanged.
- Completed encrypted files are processed in file order using one 512 KiB
  reusable byte window and bounded MP4 metadata (32 MiB maximum). The existing
  sample indexes and codec metadata patches are validated first. Cancellation
  is checked between windows. A failed or cancelled private preparation is
  discarded by the existing caller; none of its partial bytes are served.
- User-opened playback diagnostics report disk/cache estimated range bytes and
  entry counts, Go heap allocation/in-use and goroutines, app main-process
  PSS/Java heap, and optional Chromium JS heap. These readings are deliberately
  separate; JS heap is not renderer PSS, and the cache estimate is not RSS.
  No background memory polling, cache deletion button, or account-data deletion.

## Verification

The deterministic Go workload creates 200 successive synthetic full-file and
Range preparations, with sparse disk files, live reader leases, and failed
jobs. It verifies both byte budgets, count limits and current/next ownership.
The file tests exercise 8/16-byte IVs, headers before/after media, cancellation
and bounded I/O with synthetic bytes. The JS native queue fixture exercises
200 consecutive handoffs, one resolver/HEAD per next episode, previous-source
retirement and separate first-frame ownership.

These do not substitute for an Android box endurance test. Use a separately
installed CI debug APK, deterministic locally generated short video, and
distinct episode identifiers. Run HTML5 automatic and manually selected Media3
separately, with the same prefetch mode and quality. Record successful first
frame and progression, native queue length, process PID changes, Go heap,
cache bytes/counts, Java PSS, isolated WebView renderer PSS and system memory
at startup and every 10–20 episodes through 200 natural transitions. Collect
adb meminfo for the actual corresponding PIDs, not just the APK process.
If possible repeat on the reported Android 9/memory class. Compare after
warm-up, and look for persistent growth, process restarts, media HTTP
errors or stalls, not just absolute snapshots. Avoid clearing user data,
force-restarting during the run, or claiming that a short fixture proves
the reporter's fault is resolved.

## Android 播放层内存策略（待真机耐久验证）

- Media3 VOD 的样本缓冲目标按设备能力分档：系统低内存设备或应用堆级别不超过 128 MiB 时为 12 MiB，否则 16 MiB。保留关键帧回看分别 15 / 60 秒；前向缓冲时间目标 30 秒，最大时间 300 秒，字节目标优先，起播 / 再缓冲门槛 1 / 2 秒。这是 LoadControl 目标而非整个进程 PSS 硬上限，解码器、WebView、Go、网络和在用文件仍有额外开销。直播继续用原短缓冲策略。
- 系统持续低内存或背景内存回收信号才取消未被前台接管的下一集投机任务，30 秒内不重新发起。Media3 只丢弃未请求手动切换的投机队列项和无主播放器；MPV 只释放无主、已静止且没有 stop fence 的 client。当前媒体与已移交的下载、播放租约不参与该清理。
- Activity 真正进入 onStop 后保留 15 秒快速返回窗口。Media3 已出首帧、非结束的稳定 VOD 在仍处于同一后台会话时保存准确播放位置并释放播放器，回前台以同一会话标识和位置恢复，绝不因为重建把暂停变成播放。MPV 已有 Surface 销毁时的会话/位置恢复；若 Surface 在后台仍有效，15 秒后复用相同释放路径。准备中、直播、切集交接及已结束状态不强行拆除。
- HTML5 不直接卸载当前视频元素，只响应共享的待用预取取消；MPV 32/8 MiB 缓冲设置、Android 5 的兼容播放选择、Go/webOS 磁盘缓存和活跃媒体租约不变。无账号/观看记录/推荐数据清除，也无跨平台缓存策略变化。

测试候选需要在 CI 编译标准版及 MPV、Android 5 兼容版，然后真机分别验证 720P/1080P、慢网、5 秒返回与 20 秒以上返回、暂停中的恢复、手动与自动切集，以及 100–200 集连续播放时的 PSS（应用、Go、WebView renderer 分开）与掉帧；本地只运行代码契约及 JavaScript 回归，不能据此宣称实际内存稳定性已提升。
