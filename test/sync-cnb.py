"""Verify an official release locally and optionally mirror it with the operator's Git identity."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
REPO = 'borisxxz/thunderbird_account_doctor'
GITHUB = 'https://github.com/' + REPO + '.git'
CNB = 'https://cnb@cnb.cool/boris007/thunderbird_account_doctor.git'


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def download(url):
    request = Request(url, headers={'Cache-Control': 'no-cache', 'User-Agent': 'Account-Doctor-release-check'})
    with urlopen(request, timeout=30) as response:
        require(response.status == 200 and response.url.startswith('https://'), 'unexpected response')
        data = response.read(8 * 1024 * 1024 + 1)
        require(len(data) <= 8 * 1024 * 1024, 'unexpected download size')
        return data


def verify_release(tool, assets, git, tip):
    tag = tool['TAG']
    release = json.loads(download('https://api.github.com/repos/' + REPO + '/releases/tags/' + tag))
    require(release['tag_name'] == tag and not release['draft'] and not release['prerelease'],
            'expected a published stable GitHub release')
    names = {tool['STEM'] + '.zip', tool['asset']('github'), tool['asset']('cnb'), 'updates.json'}
    entries = release['assets']
    require(len(entries) == 4 and {item['name'] for item in entries} == names, 'unexpected release assets')
    for item in entries:
        data = download(tool['GITHUB'] + '/releases/download/' + tag + '/' + item['name'])
        require(len(data) == item['size'] and item.get('digest') == 'sha256:' + hashlib.sha256(data).hexdigest(),
                'release size or SHA-256 mismatch: ' + item['name'])
        (assets / item['name']).write_bytes(data)
    tool['inspect'](assets)
    require(json.loads(download(tool['GECKO']['update_url'])) == tool['update']('github'),
            'GitHub latest does not point at this tag')
    # Verify runtime bytes against Git, not just the other build of the same release.
    paths = git('ls-tree', '-r', '--name-only', tip, '--', 'manifest.json', 'background.js',
                'popup.js', 'popup.html', 'icons', 'api').splitlines()
    with ZipFile(assets / tool['asset']('github')) as package:
        require({i.filename for i in package.infolist() if not i.is_dir()} == set(paths),
                'unexpected package files')
        for name in paths:
            require(package.read(name) == git('show', tip + ':' + name, raw=True), 'file differs from tag: ' + name)


def sync(tag, apply):
    require(re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+', tag), 'expected vX.Y.Z')
    for key in ('GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY'):
        require(key not in os.environ, 'run outside a Git hook or redirected worktree')
    with TemporaryDirectory(prefix='doctor-sync-') as tmp:
        root = Path(tmp)
        assets = root / 'assets'
        assets.mkdir()

        def git(*args, raw=False):
            data = subprocess.check_output(['git', *args], cwd=root)
            return data if raw else data.decode('utf8').strip()

        git('init', '-q')
        git('config', '--local', 'core.autocrlf', 'false')
        for remote, url in [('origin', GITHUB), ('cnb', CNB)]:
            git('remote', 'add', remote, url)
            require(git('remote', 'get-url', '--all', remote) == url and
                    git('remote', 'get-url', '--push', '--all', remote) == url, 'unexpected Git URL rewrite')
        git('fetch', '--no-tags', 'origin', 'refs/tags/' + tag)
        obj = git('rev-parse', 'FETCH_HEAD')
        require(git('cat-file', '-t', obj) == 'tag', 'expected an annotated release tag')
        tip = git('rev-parse', obj + '^{commit}')
        # Materialize only data. Run the reviewed local helpers, never code from the fetched tag.
        git('update-ref', 'HEAD', tip)
        git('read-tree', tip)
        for name in ('manifest.json', 'updates-cnb.json'):
            (root / name).write_bytes(git('show', tip + ':' + name, raw=True))
        (root / 'test').mkdir()
        checker = root / 'test/release-check.py'
        shutil.copyfile(HERE / 'release-check.py', checker)
        tool = runpy.run_path(str(checker))
        require(tool['TAG'] == tag and tool['GECKO']['update_url'] == tool['GITHUB'] + '/releases/latest/download/updates.json',
                'tag or update channel differs from the manifest')
        verify_release(tool, assets, git, tip)
        print('Verified GitHub tag, four assets and latest update feed.')
        if not apply:
            print('No pushes requested. Use --apply to synchronize CNB.')
            return

        git('config', '--local', 'http.https://cnb.cool/.proactiveAuth', 'basic')
        bash = 'bash'
        if os.name == 'nt':
            # PATH can resolve bash.exe to the WSL launcher. Stay in Git for Windows.
            install = Path(shutil.which('git')).resolve().parents[1]
            if install.name.lower() in ('ucrt64', 'mingw64', 'mingw32', 'clang64', 'clangarm64', 'usr'):
                install = install.parent
            bash = install / 'bin/bash.exe'
            require(bash.is_file(), 'Git for Windows bin/bash.exe was not found')
        reference = assets / tool['asset']('cnb')
        subprocess.run([bash, (HERE / 'mirror-tag.sh').as_posix(), tag, reference.as_posix()],
                       cwd=root, check=True, env=dict(os.environ, EXPECTED_TAG_OBJECT=obj, PYTHON=Path(sys.executable).as_posix()))

        def remote_ref(remote, ref):
            sha, name = git('ls-remote', '--refs', remote, ref).split()
            require(name == ref, 'unexpected remote ref')
            return sha

        for remote in ('origin', 'cnb'):
            require(remote_ref(remote, 'refs/tags/' + tag) == obj, 'tag changed')
        require(remote_ref('origin', 'refs/heads/main') == remote_ref('cnb', 'refs/heads/main'),
                'main branches differ')
        feed = json.loads(download(tool['CNB']))
        require(feed == tool['update']('cnb'), 'CNB feed is not live yet. Check again before publishing another version.')
        url = feed['addons'][tool['GECKO']['id']]['updates'][0]['update_link']
        native = download(url)
        verify = tool['verify']
        require(verify(native, 'cnb') == verify(reference.read_bytes(), 'cnb'), 'CNB XPI differs')
        require(native == download(url[:-4] + '.zip'), 'CNB ZIP differs')
        print('Verified both branches, tags, feeds and packages.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('tag')
    parser.add_argument('--apply', action='store_true', help='push the verified release and feed')
    args = parser.parse_args()
    sync(args.tag, args.apply)
