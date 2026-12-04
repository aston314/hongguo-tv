# Windows window and core lifetime (#113)

## Scope

The issue reports clipped playback controls and sidebar settings after
maximise → fullscreen → leave fullscreen. It also reports a core process left
behind after terminating the desktop host. The intermittent comment-input
hang and subsequent startup failure have no captured root cause yet; this
change does not claim to fix those symptoms. Minimise/pause policy is unchanged.

## Implementation

- Real Wails integration exposed an existing window lookup mismatch: the
  application class is `wailsWindow`, whereas mini-window helpers searched for
  `winc_Form`. Use the actual pinned Wails window class and align the native
  test fixtures, so content resizing and mini-window helpers find the host.
- Both desktop fullscreen entry points now request a Windows-only content
  resize after Wails changes mode, then once after 150 ms. Each resize uses
  the current client rectangle and delivers `WM_SIZE` to the owning UI thread
  with a bounded `SendMessageTimeoutW`. Wails' existing size handler calls
  `Chromium.Resize()` to update the WebView2 controller bounds. No window
  placement, media URL, playback position or document reload is requested.
  Rapid transitions retire the previous delayed request. macOS/Linux use a
  no-op for this additional resize.
- `os.Getppid()` on Windows returns the creation-time parent PID even when
  the host is dead. The core now acquires a non-inheritable process handle
  before publishing readiness, checks that the parent predates the core,
  and polls the handle once per second. An exited host cancels the server,
  closes media requests/listeners and lets the core return normally. The
  handle refers to the original process even if its PID is later reused.
  Android, Linux and macOS keep the parent-PID orphan guard.

## Automated evidence

- Shared core tests/race checks, desktop controller tests, shared desktop UI
  tests and release/package contract tests run before merge.
- GitHub Windows runs `TestWindowsCoreParentLifecycle` with a real host/core
  process hierarchy, covering a live host, forced termination, ordinary
  shutdown, and a standalone core without `-parent-pid`. It verifies process
  termination and that the HTTP listener can be bound again.
- `TestWindowsWebViewWindowTransitions` launches actual Wails/WebView2 in a
  separate test process. A local fixture has bottom/sidebar controls and a
  muted canvas-stream video. Three rounds cover maximise/fullscreen/restore,
  a rapid fullscreen toggle, landscape/portrait mini mode and return. It
  compares WebView dimensions × devicePixelRatio to the Win32 client area,
  checks visible controls, one retained document and continuing playback.
  Enable explicitly with `HONGGUO_WINDOWS_WEBVIEW_TEST=1`; the dedicated
  Windows workflow requires this check rather than silently skipping it.

## Remaining device boundary

Windows CI validates native window integration with a local media fixture.
It does not reproduce the reporter's exact Windows build, monitor scaling,
GPU/HEVC playback or intermittent input hang. The released application still
needs confirmation on that machine; no physical Windows playback claim is
made from a browser-only test or build success.
