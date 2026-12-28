# Desktop video cache management (#391)

The default desktop media directory is the OS user cache directory below
`HongguoDesktop/media` (Windows: usually LocalAppData). The video cache is
separate from the user configuration directory and WebView2 profile.

Each Go core owns a unique `minireel-go-*` directory and acquires an exclusive
native file lease on Windows as well as Unix. A later core reclaims exited
processes' known media-only directories; the Windows lock is released before
removing its own marker because Windows does not allow unlinking an open
handle. Old Windows builds left empty markers without locking. Those legacy
directories must pass the original two-hour inactivity threshold and strict
media-only structure check. Unknown content, symlinks, and held leases are not
removed. The normal 512 MiB completed-media budget remains a soft budget:
active jobs and live readers cannot be evicted; abandoned process caches are
reclaimed on startup and subsequent cleanup.

In desktop Settings → System & Diagnostics → Video cache, the user can see
disk use (including recognized older cache roots), refresh, clear idle media,
choose a folder using the platform directory picker, and restore the default.
A selected folder gets a dedicated `HongguoDesktop-media` child, marked as
owned by this product. The new location applies at the next app restart; the
UI shows the actual current directory separately from the configured one.
A disconnected/unwritable drive gracefully falls back to the default cache;
the setting remains intact. Earlier configured paths are visited for safe
cleanup, not migrated wholesale. Clearing only retires completed idle jobs
and exited media-only directories; live readers and preparations, account
sessions, favorites, histories, WebView profile, and preferences are not
deleted. This is video-cache management, not a WebView browser data wipe.

Verification: Go fixtures cover lease protection across process lifetimes,
legacy expiration, unknown files, busy preparations/readers, invalid/private
requests, and desktop path selection/reset. JS fixtures exercise directory
choice, deferred application, reset and clear. Windows and macOS runner tests
are required before calling the native lease and folder-picker path verified.
