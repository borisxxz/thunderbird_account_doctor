"""Offline checks of scheduled-update evidence and channel isolation."""
import hashlib
import io
import os
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import MagicMock, patch

HERE = Path(__file__).resolve().parent
HOST = runpy.run_path(str(HERE / 'run.py'))
CLIENT = runpy.run_path(str(HERE / 'driver.py'))
GUEST = runpy.run_path(str(HERE / 'windows_guest.py'))
VM = runpy.run_path(str(HERE / 'windows_vm.py'))
VERIFY = CLIENT['verify_schedule']
STAMP = 1798728154


def trace():
    # The manager can finish the check before the XPI finishes installing.
    base = STAMP * 1000
    return [
        ['ready', base - 25000, 0],
        ['timer', base, STAMP],
        [CLIENT['START'], base + 2, STAMP],
        ['feed', base + 122, 0],
        ['feed-response', base + 2049, 200],
        ['xpi', base + 3813, 0],
        [CLIENT['COMPLETE'], base + 3814, STAMP],
        ['xpi-response', base + 4970, 200],
        ['installed', base + 5601, 0],
    ]


class ScheduledTests(unittest.TestCase):
    def test_timer_and_install_are_both_required(self):
        VERIFY(trace(), STAMP)
        for index in range(len(trace())):
            events = trace()
            removed = events.pop(index)
            with self.subTest(event=removed[0]), self.assertRaises(RuntimeError):
                VERIFY(events, STAMP)

    def test_rejects_mismatched_timestamps(self):
        for index in (0, 1, 2, 6):
            events = trace()
            events[index][-1] += 1
            with self.subTest(index=index), self.assertRaises(RuntimeError):
                VERIFY(events, STAMP)
        with self.assertRaises(RuntimeError):
            VERIFY(trace(), STAMP + 1)

    def test_manual_check_or_failed_download_cannot_pass(self):
        before_timer = trace()
        before_timer.insert(1, before_timer.pop(3))
        duplicate = trace() + [trace()[3]]
        failed = trace()
        failed[7][2] = 403
        redirect = trace()
        redirect[4][2] = 302
        for events in (before_timer, duplicate, failed, redirect):
            with self.assertRaises(RuntimeError):
                VERIFY(events, STAMP)

    def test_allow_only_selected_channel_and_tls_port(self):
        for channel in ('github', 'cnb'):
            destination = HOST['destination']
            for host in HOST['HOSTS'][channel]:
                request = f'CONNECT {host}:443 HTTP/1.1\r\n'.encode()
                self.assertEqual(destination(request, channel), host)
                other = 'cnb' if channel == 'github' else 'github'
                self.assertIsNone(destination(request, other))
                for bad in (request.replace(b'443', b'80'), request.replace(b':443', b'.invalid:443'),
                            request.replace(b'CONNECT', b'GET'), b'CONNECT localhost:443 HTTP/1.1\r\n'):
                    self.assertIsNone(destination(bad, channel))

    def test_proxy_cannot_supply_credentials_or_a_remote_host(self):
        proxy = HOST['proxy_address']
        self.assertIsNone(proxy(''))
        self.assertEqual(proxy('http://127.0.0.1:3128'), ('127.0.0.1', 3128))
        for url in ('https://127.0.0.1:3128', 'http://user@127.0.0.1:3128',
                    'http://example.invalid:3128', 'http://127.0.0.1:3128/path'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                proxy(url)

    def test_unreviewed_package_and_direct_launch_are_rejected(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            with self.assertRaisesRegex(ValueError, 'unreviewed'):
                HOST['stage'](folder, 'github', HERE / 'client.js')
            self.assertFalse((folder / 'previous.xpi').exists())
        with self.assertRaisesRegex(RuntimeError, 'fresh namespace'):
            CLIENT['main']()


class WindowsScheduledTests(unittest.TestCase):
    def test_checkout_cannot_launch_guest_or_open_a_socket(self):
        with patch('socket.create_connection') as connect, patch('subprocess.Popen') as launch:
            with self.assertRaisesRegex(RuntimeError, 'test CD'):
                GUEST['main']()
            connect.assert_not_called()
            launch.assert_not_called()

    def test_guest_checks_the_machine_and_proxy_before_launch(self):
        scope = GUEST['guard'].__globals__
        registry = MagicMock()
        with patch.dict(scope, MEDIA=Path(HERE.anchor)), patch('sys.platform', 'win32'), \
                patch('ctypes.windll', create=True) as dll, patch.dict(sys.modules, winreg=registry), \
                patch('socket.create_connection') as connect:
            dll.kernel32.GetDriveTypeW.return_value = 5
            registry.QueryValueEx.side_effect = [('QEMU', 1), ('other', 1)]
            with self.assertRaisesRegex(RuntimeError, 'virtual machine'):
                GUEST['guard']()
            connect.assert_not_called()
            conn = connect.return_value.__enter__.return_value
            for status in (b'200 OK', b'403 Forbidden'):
                registry.QueryValueEx.side_effect = [('QEMU', 1), ('Doctor-Update-QA-cnb', 1)]
                conn.makefile.return_value = io.BytesIO(b'HTTP/1.1 ' + status + b'\r\n')
                if status.startswith(b'200'):
                    with self.assertRaisesRegex(RuntimeError, 'channel filter'):
                        GUEST['guard']()
                else:
                    self.assertEqual(GUEST['guard'](), 'cnb')
            connect.assert_called_with(('10.0.2.2', 38443), timeout=10)

    def test_client_digest_build_and_version_are_independent(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            exe = folder / 'thunderbird.exe'
            exe.write_bytes(b'test only')
            pin = {'Client': hashlib.sha256(exe.read_bytes()).hexdigest(), 'Build': '123'}
            ini = folder / 'application.ini'
            ini.write_text('[App]\nName=Thunderbird\nVersion=1.0\nBuildID=123\n')
            verify = GUEST['verify_client']
            self.assertEqual(verify(folder, '1.0esr', pin), exe)
            for version, override in [('1.1', {}), ('1.0', {'Build': '456'}), ('1.0', {'Client': '0' * 64})]:
                with self.subTest(version=version, override=override), self.assertRaises(RuntimeError):
                    verify(folder, version, {**pin, **override})

    def test_disposable_child_gets_only_test_settings_and_default_timers(self):
        api = runpy.run_path(str(HERE.parent / 'windows' / 'acceptance.py'))
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            profile = home / 'profile'
            CLIENT['create_profile'](profile, *GUEST['PROXY'])
            prefs = (profile / 'user.js').read_text()
            self.assertIn('user_pref("network.proxy.ssl", "10.0.2.2")', prefs)
            self.assertIn('user_pref("network.proxy.failover_direct", false)', prefs)
            self.assertNotRegex(prefs, r'extensions\.update|app\.update|xpinstall\.signatures')
            with patch('sys.platform', 'win32'), patch.dict(os.environ, SYSTEMROOT=tmp, TOKEN='private'), \
                    patch('subprocess.CREATE_NO_WINDOW', 0, create=True), \
                    patch('subprocess.Popen', side_effect=OSError('mock')) as launch:
                with self.assertRaisesRegex(OSError, 'mock'):
                    with CLIENT['session'](api, home / 'thunderbird.exe', profile):
                        self.fail('unexpected client launch')
            args = launch.call_args.args[0]
            self.assertNotIn('-offline', args)
            self.assertEqual(args[args.index('-profile') + 1], profile)
            env = launch.call_args.kwargs['env']
            self.assertEqual(env['USERPROFILE'], tmp)
            self.assertNotIn('TOKEN', env)

    def test_cold_start_retries_only_once_in_a_new_profile(self):
        elapsed = CLIENT['SetupTimerElapsed']
        api = {'Failure': ValueError}
        run = GUEST['run_client']
        for outcomes, error in [([elapsed(), None], None), ([elapsed(), elapsed()], elapsed),
                                ([RuntimeError('observation failed')], RuntimeError),
                                ([ValueError('wrong digest')], RuntimeError)]:
            scenario = MagicMock(side_effect=outcomes)
            driver = dict(CLIENT, scenario=scenario)
            with self.subTest(outcomes=outcomes), patch('sys.stdout', new_callable=io.StringIO) as log:
                if error:
                    with self.assertRaises(error):
                        run(driver, api, 'test.exe', 'github')
                else:
                    run(driver, api, 'test.exe', 'github')
                profiles = [call.kwargs['profile'] for call in scenario.call_args_list]
                self.assertEqual(len(profiles), len(outcomes))
                self.assertEqual(len(set(profiles)), len(profiles))
                self.assertTrue(all(not p.parent.exists() for p in profiles))
                self.assertEqual(log.getvalue().count('Discarded profile'), len(outcomes) - 1)

    def test_discarded_setup_quits_before_retry(self):
        api = {'Marionette': MagicMock(), 'client_env': MagicMock(return_value={})}
        with TemporaryDirectory() as tmp, patch('subprocess.Popen') as launch, \
                patch('socket.create_connection'):
            profile = Path(tmp)
            proc = launch.return_value.__enter__.return_value
            proc.poll.side_effect = [None, 0]
            proc.wait.return_value = 0

            def start(*args, **kwargs):
                (profile / 'MarionetteActivePort').write_text('1234')
                return launch.return_value

            launch.side_effect = start
            with self.assertRaises(CLIENT['SetupTimerElapsed']):
                with CLIENT['session'](api, 'test.exe', profile):
                    raise CLIENT['SetupTimerElapsed']()
            command = api['Marionette'].return_value.command
            command.assert_called_with('Marionette:Quit', {'flags': ['eAttemptQuit']})
            proc.wait.assert_called_once()
            proc.kill.assert_not_called()

    def test_profile_cleanup_waits_for_windows_handles_and_propagates_errors(self):
        profile = GUEST['temporary_profile']
        temp = MagicMock()
        temp.name = 'synthetic'
        with patch.dict(profile.__wrapped__.__globals__, TemporaryDirectory=MagicMock(return_value=temp)), \
                patch('time.sleep') as sleep:
            temp.cleanup.side_effect = [PermissionError(), None]
            with self.assertRaisesRegex(RuntimeError, 'original error'):
                with profile():
                    raise RuntimeError('original error')
            sleep.assert_called_once()
            temp.cleanup.side_effect = PermissionError()
            with self.assertRaisesRegex(RuntimeError, 'still locked'):
                with profile():
                    pass

    def test_previous_timer_during_observation_or_restart_must_fail(self):
        api = runpy.run_path(str(HERE.parent / 'windows' / 'acceptance.py'))
        api['registry'] = MagicMock()
        addon = api['ADDONS']['doctor']
        addon['previous']['github'] = hashlib.sha256(b'old').hexdigest()
        session = MagicMock()
        scenario = CLIENT['scenario']
        with TemporaryDirectory() as tmp, patch.dict(scenario.__globals__, session=session), \
                patch('sys.stdout', new_callable=io.StringIO):
            folder = Path(tmp)
            (folder / 'old.xpi').write_bytes(b'old')
            (folder / 'application.ini').write_text('[App]\nName=Thunderbird\nVersion=1.0\nBuildID=123\n')
            ok = dict(ok=True, timer=0, events=[])
            elapsed = dict(ok=False, stage='previous timer', timer=STAMP, events=[])
            installed = dict(ok=True, timer=STAMP, events=trace())
            setup = [ok, addon['id'], ok]
            for i, (responses, expected) in enumerate([
                ([elapsed], CLIENT['SetupTimerElapsed']),
                ([ok, addon['id'], elapsed], CLIENT['SetupTimerElapsed']),
                ([dict(elapsed, timer=0)], RuntimeError),
                (setup + [elapsed], RuntimeError),
                (setup + [installed, elapsed], RuntimeError),
            ]):
                session.return_value.__enter__.return_value.side_effect = responses
                with self.subTest(case=i), self.assertRaises(RuntimeError) as error:
                    scenario('github', api, exe=folder / 'test.exe', profile=folder / str(i),
                             previous=folder / 'old.xpi', proxy=GUEST['PROXY'])
                self.assertIs(type(error.exception), expected)

    def test_only_standalone_disk_and_labelled_cd(self):
        with TemporaryDirectory() as tmp:
            disk, cd = Path(tmp) / 'base', Path(tmp) / 'cd'
            disk.write_bytes(b'QFI\xfb' + bytes(16))
            cd.write_bytes(bytes(16 * 2048) + b'\x01CD001\x01' + bytes(33) + b'DOCTORQA'.ljust(32))
            self.assertTrue(VM['valid_images'](disk, cd))
            self.assertFalse(VM['valid_images'](disk, disk))
            self.assertFalse(VM['valid_images'](disk, HERE / 'client.js'))
            disk.write_bytes(b'QFI\xfb' + bytes(15) + b'\x01')
            self.assertFalse(VM['valid_images'](disk, cd))

    def test_only_kvm_and_temporary_state_can_be_written(self):
        cmd = VM['command'](HOST['isolated']['sandbox'], 'suite', 'state', HERE, 'disk', 'cd', 'github')
        self.assertIn('--unshare-all', cmd)
        self.assertNotIn('--share-net', cmd)
        self.assertEqual([cmd[i + 1] for i, item in enumerate(cmd) if item == '--dev-bind'], ['/dev/kvm'])
        self.assertEqual([cmd[i + 1] for i, item in enumerate(cmd) if item == '--bind'], ['state'])
        for target in ('disk', 'cd', 'suite'):
            self.assertEqual(cmd[cmd.index(target) - 1], '--ro-bind')
        args = VM['qemu']('github')
        self.assertIn('snapshot=on', args[args.index('-drive') + 1])
        self.assertIn('product=Doctor-Update-QA-github', args[args.index('-smbios') + 1])
        self.assertEqual(args[args.index('-vnc') + 1], 'unix:/state/console')
        with self.assertRaises(ValueError):
            VM['qemu']('other')

    def test_shutdown_requires_exactly_one_pass_per_build_and_channel(self):
        versions = ['1.0', '2.0']
        header = 'Windows x64 guest build 20348'
        lines = [header] + [f'PASS {v} github scheduled update and clean restart' for v in versions]
        passed = VM['passed']
        self.assertTrue(passed(lines, versions, 'github'))
        self.assertFalse(passed(lines, versions, 'cnb'))
        for result in ([], lines[1:], lines[:2], lines + lines[1:2], lines[:2] + ['PASS 2.0'],
                       lines[:2] + [header, lines[2]], lines + ['Windows scheduled check: client assertion']):
            self.assertFalse(passed(result, versions, 'github'))


if __name__ == '__main__':
    unittest.main()
