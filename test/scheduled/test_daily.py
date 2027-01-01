"""Offline checks for the Linux follow-up launcher and passive event traces."""
import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
DRIVER = runpy.run_path(str(HERE / 'driver.py'))
DAILY = runpy.run_path(str(HERE / 'daily.py'))
HOST = runpy.run_path(str(HERE / 'run.py'))
VERIFY = DRIVER['verify_followup']
FIRST = 1798761326
NEXT = FIRST + 86400
TOKEN = '1234567890abcdef12345678'


def trace():
    base = NEXT * 1000
    return [
        ['ready', base - 125000, FIRST],
        ['timer', base, NEXT],
        [DRIVER['START'], base + 10, NEXT],
        ['feed', base + 125, 0],
        ['feed-response', base + 1470, 200],
        [DRIVER['COMPLETE'], base + 1585, NEXT],
        ['settled', base + 6700, NEXT],
    ]


class EvidenceTests(unittest.TestCase):
    def test_no_update_requires_the_entire_trace(self):
        VERIFY(trace(), FIRST, NEXT, 0)
        for i in range(len(trace())):
            events = trace()
            events.pop(i)
            with self.subTest(missing=i), self.assertRaises(RuntimeError):
                VERIFY(events, FIRST, NEXT, 0)
            events = trace()
            events.insert(i, events[i])
            with self.subTest(duplicate=i), self.assertRaises(RuntimeError):
                VERIFY(events, FIRST, NEXT, 0)

    def test_no_package_activity_even_after_check_completion(self):
        for name in ('xpi', 'xpi-response', 'download', 'installed'):
            for index in (4, 6):
                events = trace()
                events.insert(index, [name, events[index][1], 0])
                with self.subTest(name=name, index=index), self.assertRaises(RuntimeError):
                    VERIFY(events, FIRST, NEXT, 0)

    def test_wrong_order_status_time_or_short_settle_window(self):
        for index, field, value in ((0, 2, 0), (1, 1, NEXT * 1000 - 501), (2, 2, FIRST),
                                    (3, 1, NEXT * 1000 - 1), (4, 2, 304), (4, 2, 404),
                                    (5, 2, FIRST), (6, 1, NEXT * 1000 + 1600), (6, 2, FIRST)):
            events = trace()
            events[index][field] = value
            with self.subTest(index=index, value=value), self.assertRaises(RuntimeError):
                VERIFY(events, FIRST, NEXT, 0)
        events = trace()
        events[3], events[4] = events[4], events[3]
        with self.assertRaises(RuntimeError):
            VERIFY(events, FIRST, NEXT, 0)

    def test_correct_relative_timestamp_still_cannot_fire_early(self):
        events = trace()
        events[0][-1] = FIRST + 1
        with self.assertRaises(RuntimeError):
            VERIFY(events, FIRST + 1, NEXT, 0)
        with self.assertRaises(RuntimeError):
            VERIFY(trace(), FIRST, NEXT + 1, 0)

    def test_quiet_does_not_count_as_a_daily_pass(self):
        start = (FIRST + 45) * 1000
        quiet = [['ready', start, FIRST], ['quiet', start + 70100, FIRST]]
        VERIFY(quiet, FIRST, FIRST, 70)
        for trace_data, timer, seconds in ((quiet, FIRST, 0), (quiet, NEXT, 70), (quiet, FIRST, 71),
                                          (quiet[:1] + [['feed', start, 0]] + quiet[1:], FIRST, 70),
                                          (quiet[:1] + [['quiet', NEXT * 1000, FIRST]], FIRST, 70)):
            with self.subTest(timer=timer, seconds=seconds), self.assertRaises(RuntimeError):
                VERIFY(trace_data, FIRST, timer, seconds)

    def test_deadlines_do_not_change_client_intervals(self):
        wait = DAILY['watch_seconds']
        self.assertEqual(DAILY['DAY'], 86400)
        self.assertEqual(wait(FIRST, None, FIRST), 86400)
        self.assertEqual(wait(FIRST, None, NEXT - 1), 1)
        self.assertEqual(wait(FIRST, None, NEXT + 500), 0)
        self.assertEqual(wait(FIRST, 70, FIRST + 1), 70)
        for bad, window, now in [(0, None, NEXT), (FIRST, None, FIRST - 1), (FIRST, -1, FIRST),
                                 (FIRST, 70, NEXT - 80), (FIRST, 0, FIRST), (FIRST, 86400, FIRST)]:
            with self.assertRaises(RuntimeError):
                wait(bad, window, now)


class StateTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        override = patch.dict(DAILY['state_path'].__globals__, BASE=self.root)
        override.start()
        self.addCleanup(override.stop)
        self.state = DAILY['state_path'](TOKEN)
        self.profile = self.state / 'home' / 'profile'
        for p in (self.state, self.profile.parent, self.profile, self.profile / 'extensions'):
            p.mkdir(mode=0o700)
        self.client = self.root / 'tb'
        self.client.mkdir()
        (self.client / 'application.ini').write_text('[App]\nName=Thunderbird\nVersion=1.0\nBuildID=12\n')
        (self.client / 'thunderbird').write_bytes(b'test')
        self.addon = dict(id='test', current=dict(version='1', github=hashlib.sha256(b'xpi').hexdigest()))
        (self.profile / 'extensions' / 'test.xpi').write_bytes(b'xpi')
        (self.profile / 'extensions.json').write_text('[]')
        (self.profile / 'user.js').write_text('// test')
        self.prefs = self.profile / 'prefs.js'
        self.prefs.write_text(f'user_pref("{DAILY["PREF"]}", {FIRST});\n')
        self.original = self.record()
        DAILY['save'](self.state, self.original)
        (self.state / 'checkpoint.json').chmod(0o600)
        self.args = SimpleNamespace(id=TOKEN, client=self.client, action='watch', early=70)

    def record(self):
        return DAILY['fingerprint'](self.client, self.profile, self.addon, 'github')

    def test_fixed_ids_never_take_profile_paths(self):
        for value in ('', '.', '..', TOKEN + '/home', 'F' * 24, 'a' * 23, str(self.profile)):
            with self.assertRaises(RuntimeError):
                DAILY['state_path'](value)

    def test_only_one_persisted_timestamp(self):
        valid = self.prefs.read_text()
        for text in ('', valid + valid, valid.replace(str(FIRST), '0'), valid.replace('timer', 'unrelated')):
            self.prefs.write_text(text)
            with self.assertRaises(RuntimeError):
                DAILY['stored_timer'](self.profile)

    def test_altered_files_are_detected(self):
        for path in (self.client / 'thunderbird', self.profile / 'extensions.json',
                     self.profile / 'user.js', self.prefs):
            original = path.read_bytes()
            path.write_bytes(original + b'\n')
            self.assertNotEqual(self.original, self.record())
            path.write_bytes(original)
        (self.profile / 'extensions' / 'test.xpi').write_bytes(b'other')
        with self.assertRaises(RuntimeError):
            self.record()

    def test_failed_start_never_keeps_a_checkpoint_or_launches_the_client(self):
        args = SimpleNamespace(client=self.client, deps=Path('/'), channel='github',
                               action='start', previous=self.prefs)
        with patch('subprocess.run') as run, patch.dict(os.environ, https_proxy='', HTTPS_PROXY=''):
            with self.assertRaisesRegex(ValueError, 'wrong channel'):
                DAILY['start'](HOST, args, self.addon)
            run.assert_not_called()
        self.assertEqual(set(self.root.iterdir()), {self.state, self.client})

    def test_only_private_home_is_writable_for_followup(self):
        args = SimpleNamespace(client=self.client, deps=Path('/'), action='watch', early=70)
        with patch('subprocess.run') as execute, patch.dict(os.environ, https_proxy='', HTTPS_PROXY=''), \
                patch.dict(HOST, gateway=lambda *args: TemporaryDirectory()):
            DAILY['launch'](HOST, args, 'github', self.profile.parent, 70)
        cmd = execute.call_args.args[0]
        self.assertIn('--unshare-all', cmd)
        self.assertNotIn('--share-net', cmd)
        self.assertEqual(cmd.count('--bind'), 1)
        pos = cmd.index('--bind')
        self.assertEqual(cmd[pos + 1:pos + 3], [self.profile.parent, DAILY['HOME']])
        self.assertEqual(cmd[-4:], ['/suite/daily.py', 'watch', 'github', '70'])
        self.assertEqual(execute.call_args.kwargs['env'], {'PATH': '/usr/bin:/bin'})

    @unittest.skipUnless(sys.platform == 'linux', 'Linux namespace state')
    def test_locked_foreign_or_symlinked_state_is_rejected(self):
        with DAILY['locked_state'](TOKEN):
            with self.assertRaises(RuntimeError):
                with DAILY['locked_state'](TOKEN):
                    self.fail('concurrent profile use')
        self.state.chmod(0o755)
        with self.assertRaises(RuntimeError):
            with DAILY['locked_state'](TOKEN):
                self.fail('unprotected profile')
        self.state.chmod(0o700)
        moved = self.root / 'other'
        self.profile.rename(moved)
        self.profile.symlink_to(moved)
        with self.assertRaises(RuntimeError):
            with DAILY['locked_state'](TOKEN):
                self.fail('unexpected profile link')

    @unittest.skipUnless(sys.platform == 'linux', 'Linux namespace state')
    def test_reinstall_with_identical_bytes_does_not_pass(self):
        fn = DAILY['resume']
        xpi = self.profile / 'extensions' / 'test.xpi'

        def reinstall(*args):
            replacement = xpi.with_suffix('.new')
            replacement.write_bytes(xpi.read_bytes())
            replacement.replace(xpi)

        with patch.dict(fn.__globals__, launch=reinstall), patch('time.time', return_value=FIRST + 3), \
                patch('sys.stdout', new_callable=io.StringIO) as output:
            with self.assertRaisesRegex(RuntimeError, 'did not preserve'):
                fn(HOST, self.args, self.addon)
            self.assertNotIn('PASS', output.getvalue())
            self.assertTrue(self.state.exists())

    @unittest.skipUnless(sys.platform == 'linux', 'Linux namespace state')
    def test_status_and_discard_do_not_start_a_client_or_consume_unknown_files(self):
        self.args.action = 'status'
        with patch('sys.stdout', new_callable=io.StringIO) as output, patch('subprocess.run') as run:
            DAILY['resume'](HOST, self.args, self.addon)
            self.assertIn('PENDING', output.getvalue())
            self.args.action = 'discard'
            (self.state / 'unrelated').touch()
            with self.assertRaisesRegex(RuntimeError, 'unexpected content'):
                DAILY['resume'](HOST, self.args, self.addon)
            self.assertTrue((self.state / 'unrelated').is_file())
            run.assert_not_called()

    @unittest.skipUnless(sys.platform == 'linux', 'Linux namespace state')
    def test_quiet_checkpoint_can_be_resumed_but_not_replaced(self):
        fn = DAILY['resume']
        with patch.dict(fn.__globals__, launch=lambda *args: None), patch('time.time', return_value=FIRST + 3), \
                patch('sys.stdout', new_callable=io.StringIO) as output:
            fn(HOST, self.args, self.addon)
            self.assertIn('PENDING', output.getvalue())
            self.assertNotIn('PASS', output.getvalue())
            self.assertTrue(self.state.exists())
            self.prefs.write_text(self.prefs.read_text().replace(str(FIRST), str(NEXT)))
            with self.assertRaises(RuntimeError):
                fn(HOST, self.args, self.addon)
            self.assertEqual(json.loads((self.state / 'checkpoint.json').read_bytes()), self.original)

    @unittest.skipUnless(sys.platform == 'linux', 'Linux namespace state')
    def test_only_a_confirmed_next_timer_finishes_a_run(self):
        fn = DAILY['resume']
        self.args.early = None
        with patch('time.time', return_value=NEXT), patch('sys.stdout', new_callable=io.StringIO) as output:
            with patch.dict(fn.__globals__, launch=lambda *args: None), self.assertRaises(RuntimeError):
                fn(HOST, self.args, self.addon)
            self.assertNotIn('PASS', output.getvalue())
            self.assertTrue(self.state.exists())

            def observed(*args):
                self.prefs.write_text(self.prefs.read_text().replace(str(FIRST), str(NEXT)))

            with patch.dict(fn.__globals__, launch=observed):
                fn(HOST, self.args, self.addon)
            self.assertIn('PASS', output.getvalue())
            self.assertFalse(self.state.exists())


if __name__ == '__main__':
    unittest.main()
