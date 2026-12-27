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
from unittest.mock import patch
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
                                     'USERPROFILE': 'real', 'CNB_TOKEN': 'fake'}, clear=True):
            env = MODULE['client_env'](self.root)
            self.assertEqual(env['USERPROFILE'], str(self.root))
            self.assertNotIn('GITHUB_TOKEN', env)
            self.assertNotIn('CNB_TOKEN', env)
            with patch('sys.argv', ['test', '--work', str(self.root), '--build', 'fixture']):
                with self.assertRaisesRegex(Failure, 'hosted Windows'):
                    MODULE['main']()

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
            with self.assertRaisesRegex(Failure, 'changed before install'):
                MODULE['scenario'](self.root, 'github', 'clean', packages, 'fixture')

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
