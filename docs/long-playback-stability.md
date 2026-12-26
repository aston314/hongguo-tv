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
