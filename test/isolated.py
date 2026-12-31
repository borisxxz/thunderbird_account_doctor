"""Shared Linux launcher for disposable Thunderbird acceptance profiles."""
from pathlib import Path
import shutil
import sys

HERE = Path(__file__).resolve().parent


def stage(directory, source, scripts):
    for name in scripts:
        shutil.copyfile(source / name, directory / name)
    for name in ('acceptance.py', 'addons.json'):
        shutil.copyfile(HERE / 'windows' / name, directory / name)
    etc = directory / 'etc'
    (etc / 'fonts').mkdir(parents=True)
    (etc / 'passwd').write_text('root:x:0:0:root:/root:/bin/false\n'
                                'doctor:x:1000:1000:QA:/tmp/qa:/bin/false\n')
    (etc / 'group').write_text('root:x:0:\ndoctor:x:1000:\n')
    (etc / 'hosts').write_text('127.0.0.1 localhost\n::1 localhost\n')
    (etc / 'nsswitch.conf').write_text('passwd: files\ngroup: files\nhosts: files\n')


def sandbox():
    # No host home, D-Bus, display, DNS configuration, or network interface.
    cmd = ['/usr/bin/bwrap', '--unshare-all', '--uid', '1000', '--gid', '1000',
           '--cap-drop', 'ALL', '--new-session', '--die-with-parent', '--clearenv',
           '--hostname', 'doctor', '--proc', '/proc', '--dev', '/dev',
           '--tmpfs', '/dev/shm', '--tmpfs', '/tmp', '--tmpfs', '/run', '--tmpfs', '/var',
           '--ro-bind', '/usr/bin', '/bin', '--ro-bind', '/usr/lib', '/lib',
           '--ro-bind', '/usr/lib64', '/lib64']
    for folder in ['locale', 'x86_64-linux-gnu', 'python%d.%d' % sys.version_info[:2]]:
        cmd.extend(['--symlink', '/lib/' + folder, '/usr/lib/' + folder])
    return cmd


def command(directory, client, deps, *, dovecot=False):
    cmd = sandbox() + ['--ro-bind', '/usr/share', '/usr/share',
                       '--ro-bind', directory / 'etc', '/etc', '--ro-bind', '/etc/fonts', '/etc/fonts',
                       '--ro-bind', directory, '/suite', '--ro-bind', client, '/tb']
    libraries = []
    if dovecot:
        for name in ('usr/sbin/dovecot', 'usr/bin/doveconf', 'usr/lib/dovecot'):
            cmd.extend(['--ro-bind', deps / name, '/' + name])
        libraries.append('/usr/lib/dovecot')
    if deps != Path('/'):
        for name in ('lib/x86_64-linux-gnu', 'usr/lib/x86_64-linux-gnu'):
            if (deps / name).is_dir():
                cmd.extend(['--ro-bind', deps / name, '/extra/' + name])
                libraries.append('/extra/' + name)
    if libraries:
        cmd.extend(['--setenv', 'LD_LIBRARY_PATH', ':'.join(libraries)])
    return cmd + ['--setenv', 'PATH', '/usr/sbin:/usr/bin:/bin', '--setenv', 'HOME', '/tmp/qa',
                  '--setenv', 'USER', 'doctor', '--setenv', 'LANG', 'C.UTF-8',
                  '--chdir', '/tmp', '--', '/bin/python3', '-I', '-B', '/suite/driver.py']
