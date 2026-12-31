"""Run this checkout against a private Thunderbird and Dovecot 2.3 on Linux."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def stage(directory):
    # Only runtime files go in the temporary XPI. Exclude the checkout,
    # system account databases, and all profile directories from the mount.
    manifest = json.loads((ROOT / 'manifest.json').read_bytes())
    files = ['manifest.json', 'popup.html', 'popup.js', 'background.js',
             'api/SyncProbe/schema.json', 'api/SyncProbe/implementation.js',
             *manifest['icons'].values()]
    with ZipFile(directory / 'doctor.xpi', 'w') as archive:
        for name in files:
            path = (ROOT / name).resolve(strict=True)
            if not path.is_relative_to(ROOT) or path != ROOT / name:
                raise ValueError('unexpected XPI member')
            archive.write(path, name)
    for name in ('driver.py', 'client.js', 'dovecot.conf'):
        shutil.copyfile(HERE / name, directory / name)
    for name in ('acceptance.py', 'addons.json'):
        shutil.copyfile(HERE.parent / 'windows' / name, directory / name)
    etc = directory / 'etc'
    (etc / 'fonts').mkdir(parents=True)
    (etc / 'passwd').write_text('root:x:0:0:root:/root:/bin/false\n'
                                'doctor:x:1000:1000:QA:/tmp/qa:/bin/false\n')
    (etc / 'group').write_text('root:x:0:\ndoctor:x:1000:\n')
    (etc / 'hosts').write_text('127.0.0.1 localhost\n::1 localhost\n')
    (etc / 'nsswitch.conf').write_text('passwd: files\ngroup: files\nhosts: files\n')


def command(directory, client, deps):
    # No host home, D-Bus, display, DNS configuration, or network interface.
    cmd = ['/usr/bin/bwrap', '--unshare-all', '--uid', '1000', '--gid', '1000',
           '--cap-drop', 'ALL', '--new-session', '--die-with-parent', '--clearenv',
           '--hostname', 'doctor', '--proc', '/proc', '--dev', '/dev',
           '--tmpfs', '/dev/shm', '--tmpfs', '/tmp', '--tmpfs', '/run', '--tmpfs', '/var',
           '--ro-bind', '/usr/bin', '/bin', '--ro-bind', '/usr/lib', '/lib',
           '--ro-bind', '/usr/lib64', '/lib64', '--ro-bind', '/usr/share', '/usr/share',
           '--ro-bind', directory / 'etc', '/etc', '--ro-bind', '/etc/fonts', '/etc/fonts',
           '--ro-bind', directory, '/suite', '--ro-bind', client, '/tb']
    for folder in ['locale', 'x86_64-linux-gnu', 'python%d.%d' % sys.version_info[:2]]:
        cmd.extend(['--symlink', '/lib/' + folder, '/usr/lib/' + folder])
    for name in ('usr/sbin/dovecot', 'usr/bin/doveconf', 'usr/lib/dovecot'):
        cmd.extend(['--ro-bind', deps / name, '/' + name])
    libraries = ['/usr/lib/dovecot']
    if deps != Path('/'):
        for name in ('lib/x86_64-linux-gnu', 'usr/lib/x86_64-linux-gnu'):
            if (deps / name).is_dir():
                cmd.extend(['--ro-bind', deps / name, '/extra/' + name])
                libraries.append('/extra/' + name)
    return cmd + ['--setenv', 'LD_LIBRARY_PATH', ':'.join(libraries),
                  '--setenv', 'PATH', '/usr/sbin:/usr/bin:/bin', '--setenv', 'HOME', '/tmp/qa',
                  '--setenv', 'USER', 'doctor', '--setenv', 'LANG', 'C.UTF-8',
                  '--chdir', '/tmp', '--', '/bin/python3', '-I', '-B', '/suite/driver.py']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('client', type=Path, help='extracted Linux Thunderbird directory')
    parser.add_argument('--deps', type=Path, default=Path('/'), help='root of extracted Debian packages')
    args = parser.parse_args()
    client = args.client.resolve(strict=True)
    if sys.platform != 'linux' or not all((client / name).is_file() for name in
                                           ('thunderbird', 'application.ini', 'omni.ja')):
        parser.error('use an extracted Thunderbird build on Linux')
    with tempfile.TemporaryDirectory(prefix='doctor-protocol-') as tmp:
        directory = Path(tmp)
        stage(directory)
        subprocess.run(command(directory, client, args.deps.resolve(strict=True)),
                       env={'PATH': '/usr/bin:/bin'}, stdin=subprocess.DEVNULL,
                       timeout=210, check=True)


if __name__ == '__main__':
    try:
        main()
    except (OSError, subprocess.SubprocessError) as exc:
        sys.exit('Isolated protocol test failed: ' + type(exc).__name__)
