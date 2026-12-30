import copy
from datetime import datetime, timezone
from pathlib import Path
import unittest

from scripts import verify_release_ci as gate

SHA = 'a' * 40
NOW = datetime(2026, 12, 30, tzinfo=timezone.utc)
STAMP = '2026-12-29T12:00:00Z'
ROOT = Path(__file__).resolve().parents[1]


class ReleaseGateTests(unittest.TestCase):
    def create(self, name='ci.yml'):
        workflow = {'id': 123, 'path': '.github/workflows/' + name, 'state': 'active'}
        run = {'id': 99, 'workflow_id': 123, 'path': workflow['path'],
               'head_sha': SHA, 'head_branch': 'main', 'event': 'push',
               'repository': {'full_name': gate.REPOSITORY},
               'head_repository': {'full_name': gate.REPOSITORY},
               'status': 'completed', 'conclusion': 'success',
               'updated_at': STAMP, 'run_attempt': 2}
        jobs = [{'name': job, 'head_sha': SHA, 'run_id': 99, 'run_attempt': 1,
                 'conclusion': 'success', 'status': 'completed', 'completed_at': STAMP,
                 'steps': [{'name': step, 'status': 'completed', 'conclusion': 'success'}
                           for step in steps]} for job, steps in gate.WORKFLOWS[name].items()]
        return workflow, run, jobs

    def evidence(self, workflow, run, jobs, name='ci.yml'):
        def fetch(endpoint):
            if endpoint.endswith('/workflows/' + name):
                return workflow
            if '/runs?' in endpoint:
                self.assertIn('head_sha=' + SHA, endpoint)
                return {'workflow_runs': [run]}
            if '/runs/99/jobs?' in endpoint:
                return {'jobs': jobs}
            self.fail('Unexpected endpoint: ' + endpoint)
        return gate.find_evidence(name, SHA, fetch, NOW)

    def test_success_all_required_workflows_including_rerun(self):
        for name in gate.WORKFLOWS:
            self.assertEqual(self.evidence(*self.create(name), name=name)['id'], 99)
        workflow, run, jobs = self.create()
        run.update(event='workflow_dispatch', head_branch='codex/release-candidate')
        self.assertEqual(self.evidence(workflow, run, jobs)['id'], 99)

    def test_reject_wrong_sha_repo_workflow_branch_stale_or_cancelled(self):
        bad = [
            ('head_sha', 'b' * 40), ('head_branch', 'v0.2.213'),
            ('head_repository', {'full_name': 'other/fork'}),
            ('repository', {'full_name': 'other/fork'}), ('workflow_id', 124),
            ('path', '.github/workflows/fake.yml'), ('event', 'pull_request'),
            ('conclusion', 'cancelled'), ('status', 'in_progress'),
            ('updated_at', '2026-12-01T00:00:00Z'),
        ]
        for key, value in bad:
            with self.subTest(key=key):
                workflow, run, jobs = self.create()
                run[key] = value
                with self.assertRaises(ValueError):
                    self.evidence(workflow, run, jobs)

    def test_reject_wrong_workflow_identity_and_missing_or_skipped_jobs_steps(self):
        workflow, run, jobs = self.create()
        for change in ({'path': 'ci.yml'}, {'id': 0}, {'state': 'disabled_manually'}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.evidence({**workflow, **change}, run, jobs)
        for key, value in [('head_sha', 'b' * 40), ('run_id', 100),
                           ('run_attempt', 3), ('conclusion', 'skipped'),
                           ('completed_at', '2026-12-01T00:00:00Z')]:
            changed = copy.deepcopy(jobs)
            changed[0][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.evidence(workflow, run, changed)
        with self.assertRaises(ValueError):
            self.evidence(workflow, run, jobs[1:])
        jobs[0]['steps'][0]['conclusion'] = 'skipped'
        with self.assertRaises(ValueError):
            self.evidence(workflow, run, jobs)

    def test_conditional_android_verification(self):
        self.assertEqual(gate.special_workflows([]), [])
        self.assertEqual(gate.special_workflows(None),
                         ['update-export-checks.yml', 'mpv-software-check.yml'])
        self.assertEqual(gate.special_workflows(['android/app/src/main/java/rocks/aston/hongguotv/UpdateStore.java']),
                         ['update-export-checks.yml'])
        self.assertEqual(gate.special_workflows(['scripts/prepare_mpv.py']), ['mpv-software-check.yml'])

    def test_workflow_wiring_and_no_public_playback_bypass(self):
        def workflow(name):
            return (ROOT / '.github' / 'workflows' / name).read_text()
        for name in gate.WORKFLOWS:
            push = workflow(name).split('  push:', 1)[1].split('  pull_request:', 1)[0]
            self.assertIn('branches: ["**"]', push)
            self.assertNotIn('tags:', push)
        for name in ['release.yml', 'desktop.yml', 'webos-experimental.yml', 'linux-appimage.yml']:
            yaml = workflow(name)
            self.assertIn('actions: read', yaml)
            self.assertIn('scripts/verify_release_ci.py', yaml)
        linux = workflow('linux-appimage.yml').split('  publish-linux:', 1)[1]
        self.assertIn("needs.release-gate.result == 'success'", linux)
        self.assertIn("needs.playback.result == 'success'", linux)
        self.assertNotIn('allow_debian_playback_failure', linux)
        self.assertLess(workflow('desktop.yml').index('scripts/verify_release_ci.py'),
                        workflow('desktop.yml').index('gh release create'))
        self.assertIn('Test Android release variants', workflow('ci.yml'))
        self.assertNotIn('testStandardReleaseUnitTest', workflow('release.yml'))


if __name__ == '__main__':
    unittest.main()
