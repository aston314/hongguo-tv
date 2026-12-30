#!/usr/bin/env python3
"""Fail closed unless GitHub records fresh trusted checks for the exact release SHA.

This reads Actions evidence using the release job's read-only Actions permission.
No release metadata, artifact, caller-provided status, or network/relay benchmark
is interpreted as proof. Repository-specific trusted workflow paths are fixed here.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
import re
import subprocess
import sys
from urllib.parse import urlencode

REPOSITORY = 'aston314/hongguo-tv'
MAX_AGE = timedelta(days=7)
SHA_RE = re.compile(r'[0-9a-f]{40}')
VERSION_RE = re.compile(r'v(\d+)\.(\d+)\.(\d+)')

# A job being successful is not enough if a release-critical step is skipped.
# Workflow/path/ID are also checked against GitHub's own workflow endpoint.
LEGACY_012 = 'webos-legacy-runtime (0.12.2, 4e1578efc2a2cc67651413a05ccc4c5d43f6b4329c599901c556f24d93cd0508)'
LEGACY_812 = 'webos-legacy-runtime (8.12.0, 3df19b748ee2b6dfe3a03448ebc6186a3a86aeab557018d77a0f7f3314594ef6)'
WORKFLOWS = {
    'ci.yml': {
        'build': ('Test Go core', 'Check TV JavaScript and pagination',
                  'Verify webOS service bootstrap, media routing and staged app',
                  'Build and lint standard debug APK', 'Build and lint MPV debug APK',
                  'Test Android release variants', 'Verify debug edition isolation'),
        'release-source-windows': ('Test release source guards on Windows',),
        LEGACY_012: ('Verify official legacy Node runtime', 'Test production bootstrap, signature vectors and TLS verification'),
        LEGACY_812: ('Verify official legacy Node runtime', 'Test production bootstrap, signature vectors and TLS verification'),
    },
    'android5-compat.yml': {'api21': ('Run ./.github/actions/android5-build',)},
    'update-export-checks.yml': {
        'public-downloads (23)': ('Build update tests in GitHub Actions', 'Verify permissions, checked bytes, name collisions and failure cleanup'),
        'public-downloads (29)': ('Build update tests in GitHub Actions', 'Verify permissions, checked bytes, name collisions and failure cleanup'),
    },
    'mpv-software-check.yml': {'hevc': ('Fetch exactly the MPV library packaged by the app', 'Decode with bundled libmpv and hardware disabled on Android 6')},
}


def command(*args: str) -> str:
    return subprocess.check_output(args, text=True, timeout=90).strip()


def api(endpoint: str):
    return json.loads(command('gh', 'api', endpoint))


def fresh(value, now: datetime) -> bool:
    if not isinstance(value, str):
        return False
    try:
        stamp = datetime.fromisoformat(value.replace('Z', '+00:00'))
        return stamp.tzinfo is not None and timedelta(0) <= now - stamp <= MAX_AGE
    except (TypeError, ValueError):
        return False


def is_branch(value) -> bool:
    # Both trusted candidate pushes and merged main can prove identical bytes.
    # The release tag is never evidence: branch-only CI triggers are configured.
    return isinstance(value, str) and (value == 'main' or value.startswith('codex/'))


def trusted_run(run, sha: str, workflow: dict, now: datetime) -> bool:
    return (isinstance(run, dict)
            and run.get('workflow_id') == workflow['id']
            and run.get('path') == workflow['path']
            and run.get('head_sha') == sha
            and (run.get('repository') or {}).get('full_name') == REPOSITORY
            and (run.get('head_repository') or {}).get('full_name') == REPOSITORY
            and run.get('event') in ('push', 'workflow_dispatch')
            and is_branch(run.get('head_branch'))
            and run.get('status') == 'completed'
            and run.get('conclusion') == 'success'
            and type(run.get('id')) is int and run['id'] > 0
            and type(run.get('run_attempt')) is int and run['run_attempt'] > 0
            and fresh(run.get('updated_at'), now))


def trusted_jobs(jobs, run, requirements, sha: str, now: datetime) -> bool:
    if not isinstance(jobs, list):
        return False
    for name, steps in requirements.items():
        matching = [job for job in jobs if job.get('name') == name]
        if len(matching) != 1:
            return False
        job = matching[0]
        # A failed-job-only retry may legitimately reuse successful jobs of
        # previous attempts from this same run/SHA. Check their own freshness.
        if (job.get('head_sha') != sha or job.get('run_id') != run['id']
                or type(job.get('run_attempt')) is not int
                or not 1 <= job['run_attempt'] <= run['run_attempt']
                or job.get('status') != 'completed' or job.get('conclusion') != 'success'
                or not fresh(job.get('completed_at'), now)):
            return False
        for step in steps:
            matching_steps = [s for s in (job.get('steps') or []) if s.get('name') == step]
            if (len(matching_steps) != 1 or matching_steps[0].get('status') != 'completed'
                    or matching_steps[0].get('conclusion') != 'success'):
                return False
    return True


def find_evidence(workflow_name: str, sha: str, fetch=api, now=None):
    """Return verified run, or raise. Injected API/clock are used only by tests."""
    if workflow_name not in WORKFLOWS or not SHA_RE.fullmatch(sha):
        raise ValueError('Invalid workflow or full source SHA')
    now = now or datetime.now(timezone.utc)
    base = f'repos/{REPOSITORY}/actions/workflows/{workflow_name}'
    workflow = fetch(base)
    if (workflow.get('path') != '.github/workflows/' + workflow_name
            or type(workflow.get('id')) is not int or workflow['id'] <= 0
            or workflow.get('state') != 'active'):
        raise ValueError(f'Wrong or inactive trusted workflow: {workflow_name}')
    # The endpoint is scoped to the exact trusted workflow. Filtering by SHA
    # limits requests; independently validate every returned source field.
    query = urlencode({'head_sha': sha, 'per_page': 100})
    runs = fetch(f'{base}/runs?{query}').get('workflow_runs', [])
    for run in runs:
        if not trusted_run(run, sha, workflow, now):
            continue
        jobs = fetch(f"repos/{REPOSITORY}/actions/runs/{run['id']}/jobs?filter=latest&per_page=100").get('jobs', [])
        if trusted_jobs(jobs, run, WORKFLOWS[workflow_name], sha, now):
            return run
    raise ValueError(f'No fresh successful trusted {workflow_name} evidence for {sha}. '
                     'Verify the exact commit on main/codex candidate (or dispatch that workflow on that exact branch); no release bytes may be published.')


def special_workflows(paths) -> list[str]:
    """Required Android runtime validations for changes in the whole release range."""
    export_exact = {
        'android/app/src/main/java/rocks/aston/hongguotv/AppUpdater.java',
        'android/app/src/main/java/rocks/aston/hongguotv/MainActivity.java',
        'android/app/src/main/AndroidManifest.xml', 'scripts/check_android_update_export.sh',
        '.github/workflows/update-export-checks.yml',
    }
    export_prefix = ('android/app/src/main/java/rocks/aston/hongguotv/Update', 'android/app/src/androidTest/')
    mpv_exact = {'core/cmd/hongguotv/minireel.go', 'scripts/prepare_mpv.py',
                 'scripts/check_mpv_software.c', '.github/workflows/mpv-software-check.yml'}
    result = []
    if paths is None or any(p in export_exact or p.startswith(export_prefix) for p in paths):
        result.append('update-export-checks.yml')
    if paths is None or any(p in mpv_exact for p in paths):
        result.append('mpv-software-check.yml')
    return result


def release_changes(sha: str, version: str):
    # The version-bump commit may contain no applicable paths while a previous
    # commit in this release does. Compare the previous stable ancestor tag.
    match = VERSION_RE.fullmatch('v' + version)
    if not match:
        raise ValueError('Invalid release version')
    current = tuple(map(int, match.groups()))
    candidates = []
    for line in command('git', 'ls-remote', '--tags', '--refs', 'origin', 'refs/tags/v*').splitlines():
        _, ref = line.split('\t', 1)
        m = VERSION_RE.fullmatch(ref.removeprefix('refs/tags/'))
        if m and tuple(map(int, m.groups())) < current:
            candidates.append((tuple(map(int, m.groups())), ref))
    if not candidates:
        return None  # first release conservatively requires both checks
    if command('git', 'rev-parse', '--is-shallow-repository') == 'true':
        command('git', 'fetch', '--no-tags', '--unshallow', 'origin', 'main')
    ref = max(candidates)[1]
    command('git', 'fetch', '--no-tags', 'origin', ref)
    baseline = command('git', 'rev-parse', 'FETCH_HEAD^{commit}')
    if not SHA_RE.fullmatch(baseline):
        raise ValueError('Invalid previous release commit')
    command('git', 'merge-base', '--is-ancestor', baseline, sha)
    # Include deletions and renames (without rename pairing) for path guards.
    paths = command('git', 'diff', '--name-only', '--no-renames', baseline, sha).splitlines()
    print(f'Android compatibility range: {ref} ({baseline})..{sha}')
    return paths


def verify(sha, platform, version=None):
    if os.environ.get('GITHUB_REPOSITORY') != REPOSITORY or not SHA_RE.fullmatch(sha):
        raise ValueError('Expected trusted source repository and full exact release SHA')
    required = ['ci.yml']
    if platform == 'android':
        required.append('android5-compat.yml')
        required += special_workflows(release_changes(sha, version or ''))
    records = []
    for workflow in required:
        run = find_evidence(workflow, sha)
        url = f'https://github.com/{REPOSITORY}/actions/runs/{run["id"]}/attempts/{run["run_attempt"]}'
        record = f'{workflow}: {url} ({run["head_branch"]}, {sha})'
        print(record)
        records.append(record)
    # Record exact checked evidence on the release job, not a reusable artifact.
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as out:
            out.write('\n### Trusted exact-source CI gate\n' + '\n'.join('- ' + record for record in records) + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sha', required=True)
    parser.add_argument('--platform', choices=('android', 'desktop', 'webos', 'linux'), required=True)
    parser.add_argument('--version')
    args = parser.parse_args()
    try:
        verify(args.sha, args.platform, args.version)
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as exc:
        print(f'Release CI gate rejected: {exc}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
