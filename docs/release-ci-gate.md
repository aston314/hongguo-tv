# Release CI gate

For a new Redfruit version, commit its version metadata first and verify **that exact full source SHA** on main or a trusted `codex/*` branch. Wait for CI and Android 5 compatibility to pass before pushing the immutable `vX.Y.Z` tag. Ordinary testing workflows run on branches, not again on tag pushes.

The gate reads GitHub Actions evidence directly from the private source repository. It accepts only fresh (within seven days), completed successful runs of the named workflow with successful required jobs and steps, matching the source SHA, repository, workflow ID/path and run attempt. An old SHA, a fork, a PR merge result, a tag-only run, a skipped matrix job, cancelled run or stale result is not reusable. A source change after verification requires another CI run.

Android also checks changes since the previous stable version. If update-export or MPV HEVC source paths changed, run the corresponding existing diagnostic workflow on the **final version commit**, even if the last metadata-only push did not trigger its path filter:

```sh
gh workflow run update-export-checks.yml --ref main
gh workflow run mpv-software-check.yml --ref main
```

Only run the relevant diagnostic(s), verify their actual head SHA, and wait for success. The gate fails closed instead of starting redundant release builds. Release runs publish evidence links in the job summary.

Shared Go, JS, Python and Android unit tests now run in candidate CI (including both Android release variants). Release packaging retains Android signing, edition isolation, APK version/ABIs and hashes, LGPL checks, Android 5 signed APK and emulator verification, native macOS/Windows core and shell tests, ZIP verification, Linux production compatibility and actual playback checks on all target runtime images, webOS staged IPK packaging and channel metadata. Existing legacy webOS Node runtime tests run during CI before the tag. The Linux diagnostic override can no longer authorize public publishing.

No application updater logic changes and no public proxy throughput checks are part of the publishing gate. Runtime updater route selection remains independent and deterministic proxy fixture tests stay in CI. A signed existing private release's public mirror is an artifact-recovery path, not an alternative source build.
