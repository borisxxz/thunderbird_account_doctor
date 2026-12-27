"""Exercise the local release command with file-only Git and synthetic release responses."""
import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
sync = runpy.run_path(str(HERE / 'sync-cnb.py'))['sync']
tool = runpy.run_path(str(HERE / 'release-check.py'))
tag = tool['TAG']
branch = 'refs/heads/main'
ref = 'refs/tags/' + tag


def test(base):
    def git(repo, *args):
        return subprocess.check_output(['git', *args], cwd=repo, text=True, timeout=15).strip()

    origin, cnb, seed = [base / n for n in ('origin', 'cnb', 'seed')]
    for target in (origin, cnb):
        git(base, 'init', '-q', '--bare', '--initial-branch=main', target)
    git(base, 'init', '-q', '--initial-branch=main', seed)
    old = tool['update']('cnb')
    old['addons'][tool['GECKO']['id']]['updates'][0]['version'] = '0.0.0'
    (seed / 'updates-cnb.json').write_bytes(json.dumps(old).encode())
    git(seed, 'add', '.')
    git(seed, 'commit', '-qm', 'previous')
    git(seed, 'push', '-q', cnb, 'main')

    manifest = tool['MANIFEST']
    paths = {'popup.html', 'background.js', 'popup.js', *manifest['icons'].values()}
    for api in manifest['experiment_apis'].values():
        paths.update([api['parent']['script'], api['schema']])
    for path in paths:
        target = seed / path
        target.parent.mkdir(exist_ok=True, parents=True)
        target.write_bytes(b'fixture')
    (seed / 'manifest.json').write_bytes(json.dumps(manifest).encode())
    (seed / 'test').mkdir()
    (seed / 'test/release-check.py').write_bytes(b'raise RuntimeError("never run code from a fetched tag")')
    git(seed, 'add', '.')
    git(seed, 'commit', '-qm', 'release')
    tip = git(seed, 'rev-parse', 'HEAD')
    git(seed, 'tag', '-a', tag, '-m', 'release')
    obj = git(seed, 'rev-parse', ref)
    git(seed, 'push', '-q', origin, 'main', ref)

    def xpi(channel, content=b'fixture'):
        item = json.loads((seed / 'manifest.json').read_bytes())
        if channel == 'cnb':
            item['browser_specific_settings']['gecko']['update_url'] = tool['CNB']
        data = io.BytesIO()
        with ZipFile(data, 'w') as archive:
            archive.writestr('manifest.json', json.dumps(item))
            for path in paths:
                archive.writestr(path, content)
        return data.getvalue()

    def responses(content=b'fixture'):
        github = xpi('github', content)
        native = xpi('cnb', content)
        files = {tool['STEM'] + '.zip': github, tool['asset']('github'): github,
                 tool['asset']('cnb'): native, 'updates.json': json.dumps(tool['update']('github')).encode()}
        assets = [dict(name=k, size=len(v), digest='sha256:' + hashlib.sha256(v).hexdigest()) for k, v in files.items()]
        record = dict(tag_name=tag, draft=False, prerelease=False, assets=assets)
        urls = {tool['GITHUB'] + '/releases/download/' + tag + '/' + k: v for k, v in files.items()}
        urls[metadata] = json.dumps(record).encode()
        urls[latest] = files['updates.json']
        urls[tool['CNB']] = json.dumps(tool['update']('cnb')).encode()
        urls[native_url] = native
        urls[native_url[:-4] + '.zip'] = native
        return urls

    metadata = 'https://api.github.com/repos/borisxxz/thunderbird_account_doctor/releases/tags/' + tag
    latest = tool['GECKO']['update_url']
    native_url = tool['update']('cnb')['addons'][tool['GECKO']['id']]['updates'][0]['update_link']
    urls = responses()
    (base / 'served.xpi').write_bytes(urls[native_url])
    (base / 'sitecustomize.py').write_text("""
import io, urllib.request, sys
from pathlib import Path
def download(url, timeout):
    assert url == %r
    reply = io.BytesIO(Path(__file__).with_name('served.xpi').read_bytes())
    reply.url, reply.status = url, 200
    return reply
def offline(event, args):
    if event in ('socket.connect', 'socket.getaddrinfo'):
        raise AssertionError('network disabled')
sys.addaudithook(offline)
urllib.request.urlopen = download
""" % native_url)

    def refs():
        return tuple(git(r, 'show-ref') for r in (origin, cnb))

    def reject(data, reason):
        before = refs()
        with patch.dict(sync.__globals__, download=data.__getitem__):
            try:
                sync(tag, True)
            except ValueError as exc:
                assert reason in str(exc), exc
            else:
                raise AssertionError(reason)
        assert refs() == before
        print('Rejected:', reason)

    # Isolate the operator's Git configuration as well as the two file remotes.
    project = base / 'operator'
    git(base, 'init', '-q', '--initial-branch=main', project)
    helpers = project / 'test'
    helpers.mkdir()
    for name in ('mirror-tag.sh', 'release-check.py'):
        shutil.copyfile(HERE / name, helpers / name)
    for key in ('GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'):
        del os.environ[key]

    def identity():
        return git(origin, 'show', '-s', '--format=%an <%ae>|%cn <%ce>', branch)

    with patch.dict(sync.__globals__, HERE=helpers, GITHUB=origin.as_uri(), CNB=cnb.as_uri(), download=urls.__getitem__):
        before = refs()
        sync(tag, False)
        assert refs() == before
        reject(dict(urls, **{latest: b'{}'}), 'GitHub latest')
        reject(dict(urls, **{native_url.replace(tool['BASE'], tool['GITHUB'] + '/'): b'damaged'}), 'SHA-256')
        meta = json.loads(urls[metadata])
        meta['assets'].pop()
        reject(dict(urls, **{metadata: json.dumps(meta).encode()}), 'unexpected release assets')
        reject(responses(b'changed'), 'file differs from tag')

        previous = git(cnb, 'rev-parse', branch)
        hook = cnb / 'hooks/pre-receive'
        hook.write_bytes(f'#!/bin/sh\nread old new ref\nif [ "$old" = "{tip}" ]; then exit 1; fi\n'.encode())
        hook.chmod(0o755)
        try:
            sync(tag, True)
        except subprocess.CalledProcessError:
            pass
        else:
            raise AssertionError('CNB should have rejected the feed push')
        hook.unlink()
        commit = git(origin, 'rev-parse', branch)
        assert git(origin, 'rev-parse', commit + '^') == tip
        robot = 'Account Doctor Mirror <account-doctor-mirror@localhost>'
        assert identity() == robot + '|' + robot
        # An incomplete identity must not block reusing the original commit.
        git(project, 'config', '--local', 'user.name', 'Local fixture')
        assert git(cnb, 'rev-parse', branch) == tip and git(cnb, 'rev-parse', ref) == obj
        sync(tag, True)
        assert refs() == (f'{commit} {branch}\n{obj} {ref}',) * 2
        sync(tag, True)
        assert refs() == (f'{commit} {branch}\n{obj} {ref}',) * 2
        reject(dict(urls, **{tool['CNB']: b'{}'}), 'CNB feed')
        reject(dict(urls, **{native_url[:-4] + '.zip': b'wrong'}), 'CNB ZIP')
        print('Verified fallback identity, interruption and retry without a complete identity.')

        # Reset only the disposable fixture refs to simulate another fresh publication.
        git(origin, 'update-ref', branch, tip)
        git(cnb, 'update-ref', '-d', ref)
        git(cnb, 'update-ref', branch, previous)
        before = refs()
        try:
            sync(tag, True)
        except subprocess.CalledProcessError:
            pass
        else:
            raise AssertionError('incomplete identity accepted')
        assert refs() == before
        git(project, 'config', '--local', 'user.email', 'fixture@localhost')
        sync(tag, True)
        local = 'Local fixture <fixture@localhost>'
        assert identity() == local + '|' + local
        assert git(origin, 'rev-parse', branch) == git(cnb, 'rev-parse', branch)
        print('Verified local preflight, project identity and normal publication.')


if __name__ == '__main__':
    with TemporaryDirectory() as tmp:
        env = {k: os.environ[k] for k in ('PATH', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP') if k in os.environ}
        env.update(HOME=tmp, USERPROFILE=tmp, GIT_ALLOW_PROTOCOL='file', GIT_CONFIG_NOSYSTEM='1',
                   GIT_CONFIG_GLOBAL=os.devnull, GIT_AUTHOR_NAME='Fixture', GIT_AUTHOR_EMAIL='test@localhost',
                   GIT_COMMITTER_NAME='Fixture', GIT_COMMITTER_EMAIL='test@localhost',
                   GIT_TERMINAL_PROMPT='0', PYTHONPATH=tmp, PYTHONDONTWRITEBYTECODE='1')
        with patch.dict(os.environ, env, clear=True):
            test(Path(tmp))
