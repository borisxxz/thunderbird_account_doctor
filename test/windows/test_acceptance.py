"""Offline tests for the Windows job. No installed mail client or remote access required."""
from contextlib import contextmanager, redirect_stdout
import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import Mock, patch
from zipfile import ZipFile

MODULE = runpy.run_path(str(Path(__file__).with_name('acceptance.py')))
SCOPE = MODULE['scenario'].__globals__
Failure = MODULE['Failure']


class HarnessTests(unittest.TestCase):
    def setUp(self):
        quiet = redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_windows_only_and_no_ambient_secrets(self):
        with patch.dict(os.environ, {'SYSTEMROOT': r'C:\Windows', 'GITHUB_TOKEN': 'fake',
                                     'USERPROFILE': 'real', 'CNB_TOKEN': 'fake',
                                     'ACTIONS_RUNTIME_TOKEN': 'fake', 'GIT_ASKPASS': 'fake',
                                     'ACTIONS_ID_TOKEN_REQUEST_TOKEN': 'fake'}, clear=True):
            env = MODULE['client_env'](self.root)
            self.assertEqual(env['USERPROFILE'], str(self.root))
            self.assertEqual(set(env).intersection(os.environ), {'SYSTEMROOT', 'USERPROFILE'})
            self.assertNotIn('fake', env.values())
            with patch('sys.argv', ['test', '--work', str(self.root), '--build', 'fixture']):
                with self.assertRaisesRegex(Failure, 'hosted Windows'):
                    MODULE['main']()

    def test_marionette_authorization_is_only_for_the_offline_child(self):
        with patch.dict(os.environ, {'SYSTEMROOT': r'C:\Windows'}, clear=True), \
                patch('subprocess.CREATE_NO_WINDOW', 0, create=True), \
                patch('subprocess.Popen', side_effect=OSError('simulated start')) as launch:
            with self.assertRaisesRegex(OSError, 'simulated start'):
                with MODULE['thunderbird']('thunderbird.exe', self.root / 'profile'):
                    self.fail('a real process must never launch in this test')
            args = launch.call_args.args[0]
            self.assertIn('-offline', args)
            self.assertIn('-no-remote', args)
            self.assertNotIn('--remote-allow-system-access', args)
            self.assertEqual(launch.call_args.kwargs['env']['MOZ_REMOTE_ALLOW_SYSTEM_ACCESS'], '1')
            self.assertNotIn('MOZ_REMOTE_ALLOW_SYSTEM_ACCESS', os.environ)

    def test_marionette_diagnostics_never_echo_client_data(self):
        def frame(obj):
            data = json.dumps(obj).encode()
            return str(len(data)).encode() + b':' + data

        for code, message, expected in [
            ('unsupported operation', 'System access is required. private fixture', 'automation system access required'),
            ('script timeout', 'private fixture', 'script timeout'),
            ('unknown private fixture', 'raw private fixture', 'unclassified'),
        ]:
            error = {'error': code, 'message': message, 'stacktrace': 'private fixture'}
            data = frame({'marionetteProtocol': 3}) + frame([1, 1, error, None])
            client = MODULE['Marionette'](Mock(), io.BytesIO(data))
            with self.assertRaises(Failure) as failure:
                client.command('Marionette:SetContext', {'value': 'chrome'})
            self.assertEqual(str(failure.exception), f'Marionette command failed: Marionette:SetContext ({expected})')

    def test_reviewed_matrix(self):
        self.assertEqual(set(MODULE['ADDONS']), {'doctor', 'renamer', 'assistant'})
        seen = set()
        for addon in MODULE['ADDONS'].values():
            self.assertNotIn(addon['id'], seen)
            seen.add(addon['id'])
            previous, current = addon['previous'], addon['current']
            self.assertLess(tuple(map(int, previous['version'].split('.'))),
                            tuple(map(int, current['version'].split('.'))))
            for release in (previous, current):
                for site in ('github', 'cnb'):
                    self.assertRegex(release[site], '^[0-9a-f]{64}$')
                    feed, link = MODULE['urls'](addon, site, release['version'])
                    self.assertTrue(link.endswith('-' + site + '.xpi'))
                    self.assertTrue(feed.startswith('https://github.com/borisxxz/' if site == 'github'
                                                    else 'https://cnb.cool/boris007/'))

    def test_windows_client_pins(self):
        clients = json.loads(Path(__file__).with_name('clients.json').read_bytes())
        self.assertTrue(clients)
        for version, pin in clients.items():
            with self.subTest(version=version):
                self.assertRegex(version, r'^\d+(?:\.\d+)+(?:esr)?$')
                self.assertRegex(pin['Archive'], r'^[0-9a-f]{128}$')
                self.assertRegex(pin['Client'], r'^[0-9a-f]{64}$')
                self.assertRegex(pin['Build'], r'^[0-9]{14}$')

    def test_package_rejects_wrong_feed_bytes_identity_and_permissions(self):
        addon = MODULE['ADDONS']['doctor']
        version = addon['current']['version']
        feed, url = MODULE['urls'](addon, 'github', version)
        document = {'addons': {addon['id']: {'updates': [{'version': version, 'update_link': url}]}}}
        gecko = {'id': addon['id'], 'update_url': feed}
        for fault in ('feed', 'hash', 'id', 'version', 'channel', 'permissions', None):
            data = io.BytesIO()
            with ZipFile(data, 'w') as z:
                settings = dict(gecko)
                if fault == 'id':
                    settings['id'] = 'wrong'
                if fault == 'channel':
                    settings['update_url'] = 'https://example.invalid/'
                z.writestr('manifest.json', json.dumps({
                    'browser_specific_settings': {'gecko': settings},
                    'version': '0' if fault == 'version' else version,
                    'permissions': ['extra'] if fault == 'permissions' else addon['permissions'],
                }))
            payload = data.getvalue()
            expected = '0' * 64 if fault == 'hash' else hashlib.sha256(payload).hexdigest()
            responses = {feed: b'{}' if fault == 'feed' else json.dumps(document).encode(), url: payload}
            with self.subTest(fault=fault), patch.dict(SCOPE, download=responses.__getitem__), \
                    patch.dict(addon['current'], github=expected):
                if fault:
                    with self.assertRaises(Failure):
                        MODULE['package'](self.root, 'doctor', 'github', 'current')
                    self.assertEqual(list(self.root.iterdir()), [])
                else:
                    pkg = MODULE['package'](self.root, 'doctor', 'github', 'current')
                    self.assertEqual(pkg['path'].read_bytes(), payload)

    def test_assistant_permissions_are_checked_by_version(self):
        addon = MODULE['ADDONS']['assistant']
        web = ['http://*/*', 'https://*/*']
        optional = web + ['compose']
        forbidden = set(optional + ['compose.send', 'compose.save'])
        for phase in ('previous', 'current'):
            release = addon[phase]
            self.assertTrue(forbidden.isdisjoint(release.get('permissions', addon['permissions'])))
            self.assertEqual(release['optional_permissions'], optional)
            other = addon['current' if phase == 'previous' else 'previous']
            version = release['version']
            feed, url = MODULE['urls'](addon, 'cnb', version)
            document = {'addons': {addon['id']: {'updates': [{'version': version, 'update_link': url}]}}}
            for fault in ('required', 'missing', 'optional', 'extra', 'compose', 'compose.send', 'compose.save', None):
                with self.subTest(phase=phase, fault=fault):
                    root = self.root / f'{phase}-{fault}'
                    root.mkdir()
                    manifest = {
                        'browser_specific_settings': {'gecko': {'id': addon['id'], 'update_url': feed}},
                        'version': version,
                        'permissions': addon['permissions'],
                        'optional_permissions': optional,
                    }
                    if fault == 'required':
                        manifest['permissions'] = addon['permissions'] + ['compose']
                    elif fault == 'missing':
                        del manifest['permissions']
                    elif fault == 'optional':
                        del manifest['optional_permissions']
                    elif fault == 'extra':
                        manifest['optional_permissions'] = optional + ['tabs']
                    elif fault == 'compose':
                        manifest['optional_permissions'] = web
                    elif fault in ('compose.send', 'compose.save'):
                        manifest['optional_permissions'] = optional + [fault]
                    data = io.BytesIO()
                    with ZipFile(data, 'w') as z:
                        z.writestr('manifest.json', json.dumps(manifest))
                    payload = data.getvalue()
                    responses = {feed: json.dumps(document).encode(), url: payload}
                    # Both releases now agree. Make the other pin distinct to catch a wrong-phase lookup.
                    with patch.dict(other, optional_permissions=web), \
                            patch.dict(SCOPE, download=responses.__getitem__), \
                            patch.dict(release, cnb=hashlib.sha256(payload).hexdigest()):
                        if fault:
                            with self.assertRaisesRegex(Failure, 'permissions'):
                                MODULE['package'](root, 'assistant', 'cnb', phase)
                            self.assertEqual(list(root.iterdir()), [])
                        else:
                            result = MODULE['package'](root, 'assistant', 'cnb', phase)
                            self.assertEqual(result['path'].read_bytes(), payload)

    def test_permanent_install_then_real_restart_without_reinstall(self):
        calls = []
        pkg = self.root / 'fixture.xpi'
        pkg.write_bytes(b'fixture')
        package = dict(path=pkg, id='fixture', sha256=hashlib.sha256(b'fixture').hexdigest())
        packages = {key: {'doctor': package} for key in ('previous', 'current')}

        class Client:
            def command(self, name, data):
                calls.append((name, data['temporary']))
                return 'fixture'

            def inspect(self, data):
                if not data.get('guard'):
                    calls.append(('inspect', data['phase']))
                return {'checks': ['doctor']}

        @contextmanager
        def launch(exe, profile):
            calls.append(('start', profile.name))
            yield Client()

        @contextmanager
        def model():
            yield 0, []

        with patch.dict(SCOPE, thunderbird=launch, registry=lambda *a: None, local_model=model):
            MODULE['scenario'](self.root, 'github', 'upgrade', packages, 'fixture')
            self.assertEqual(calls, [
                ('start', 'profile'), ('Addon:Install', False), ('inspect', 'previous'),
                ('start', 'profile'), ('Addon:Install', False), ('inspect', 'new'),
                ('start', 'profile'), ('inspect', 'restarted'),
            ])
            with self.assertRaises(FileExistsError):
                MODULE['scenario'](self.root, 'github', 'upgrade', packages, 'fixture')
            pkg.write_bytes(b'changed')
            with self.assertRaisesRegex(Failure, 'stage 1/2: new .*changed before install'):
                MODULE['scenario'](self.root, 'github', 'clean', packages, 'fixture')

    def test_unexpected_stage_failures_redact_diagnostics(self):
        with self.assertRaises(Failure) as failure:
            with MODULE['stage']('stage 2/3'):
                raise OSError('private path and synthetic secrets')
        self.assertEqual(str(failure.exception), 'stage 2/3 — OSError')

    def test_disk_evidence(self):
        data = b'reviewed'
        path = self.root / 'extensions/fixture.xpi'
        path.parent.mkdir()
        path.write_bytes(data)
        package = dict(id='fixture', version='1', sha256=hashlib.sha256(data).hexdigest())
        record = dict(id='fixture', version='1', active=True, userDisabled=False, appDisabled=False)
        for change in ({'active': False}, {'userDisabled': True}, {'appDisabled': True},
                       {'foreignInstall': True}, {'version': '0'}, {}, {'corrupt': True}):
            (self.root / 'extensions.json').write_text(json.dumps({'addons': [{**record, **change}]}))
            if change.get('corrupt'):
                path.write_bytes(b'wrong')
            with self.subTest(change=change), patch('time.monotonic', side_effect=[0, 1, 21]), patch('time.sleep'):
                if change:
                    with self.assertRaises(Failure):
                        MODULE['registry'](self.root, {'doctor': package})
                else:
                    MODULE['registry'](self.root, {'doctor': package})


if __name__ == '__main__':
    unittest.main()
