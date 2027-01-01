"""Observe a second scheduled check using a retained, account-free Linux test profile."""
import argparse
import configparser
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import shutil
import signal
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

HERE = Path(__file__).resolve().parent
BASE = Path('/var/tmp')
HOME = Path('/tmp/qa')
PROFILE = HOME / 'profile'
PORT = 38443
DAY = 86400
PREF = 'app.update.lastUpdateTime.addon-background-update-timer'


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def stamp(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat(timespec='seconds')


def stored_timer(profile):
    prefs = (profile / 'prefs.js').read_text(encoding='utf8')
    match = re.findall(r'^user_pref\("' + re.escape(PREF) + r'", ([0-9]+)\);$', prefs, re.M)
    require(len(match) == 1 and int(match[0]) > 0, 'missing or ambiguous persisted timer')
    return int(match[0])


def fingerprint(client, profile, addon, channel):
    require(not (profile / 'extensions').is_symlink(), 'unexpected extension directory')
    config = configparser.ConfigParser(interpolation=None)
    config.read(client / 'application.ini', encoding='utf8')
    app = config['App']
    require(app['Name'] == 'Thunderbird' and app['BuildID'].isdigit(), 'invalid client build')
    files = {'client': client / 'thunderbird', 'prefs': profile / 'prefs.js',
             'user': profile / 'user.js', 'registry': profile / 'extensions.json',
             'xpi': profile / 'extensions' / (addon['id'] + '.xpi')}
    require(all(p.is_file() and not p.is_symlink() for p in files.values()), 'missing test file')
    hashes = {key: hashlib.sha256(path.read_bytes()).hexdigest() for key, path in files.items()}
    require(hashes['xpi'] == addon['current'][channel], 'unexpected installed XPI')
    return dict(channel=channel, build=app['BuildID'], version=app['Version'],
                release=addon['current']['version'], timer=stored_timer(profile), hashes=hashes)


def state_path(token):
    require(re.fullmatch('[0-9a-f]{24}', token), 'invalid daily run ID')
    return BASE / ('doctor-daily-' + token)


def installation(profile, addon):
    directory = profile.stat()
    xpi = (profile / 'extensions' / (addon['id'] + '.xpi')).stat()
    return directory.st_ino, xpi.st_ino, xpi.st_mtime_ns, xpi.st_ctime_ns


@contextmanager
def locked_state(token):
    import fcntl

    state = state_path(token)
    for path in (state, state / 'home', state / 'home' / 'profile'):
        require(path.resolve(strict=True) == path and path.is_dir() and not path.is_mount()
                and path.stat().st_uid == os.getuid() and path.stat().st_mode & 0o077 == 0,
                'expected a private test directory')
    file = state / 'checkpoint.json'
    require(file.is_file() and not file.is_symlink() and file.stat().st_uid == os.getuid()
            and file.stat().st_mode & 0o077 == 0, 'missing private checkpoint')
    fd = os.open(state, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('daily run already in use') from None
        record = json.loads(file.read_bytes())
        require(isinstance(record, dict) and set(record) ==
                {'channel', 'build', 'version', 'release', 'timer', 'hashes'}
                and isinstance(record['channel'], str) and type(record['timer']) is int,
                'invalid daily checkpoint')
        yield state, record
    finally:
        os.close(fd)


def save(state, record):
    tmp = state / 'next.json'
    with tmp.open('x', encoding='ascii') as stream:
        json.dump(record, stream)
        stream.write('\n')
    tmp.replace(state / 'checkpoint.json')


def remove_state(state):
    require({item.name for item in state.iterdir()} == {'home', 'checkpoint.json'},
            'unexpected content in the daily test directory')
    shutil.rmtree(state)


def describe(token, record):
    print('PENDING', token, record['version'], record['channel'], 'first', stamp(record['timer']),
          'due no earlier than', stamp(record['timer'] + DAY), flush=True)


def watch_seconds(first, early, now):
    require(type(first) is int and 0 < first <= now, 'invalid stored timer')
    if early is not None:
        require(60 <= early and now + early + 90 < first + DAY,
                'pre-due window must fit before the next check, with a startup margin')
        return early
    return max(0, first + DAY - now)


def inside():
    require(os.getuid() == 1000 and socket.if_nameindex() == [(1, 'lo')] and HOME.is_mount(),
            'use the daily launcher in a private namespace')
    os.umask(0o077)
    action, channel, early = sys.argv[1:]
    require(channel in ('github', 'cnb') and action in ('start', 'watch'), 'invalid daily action')
    first = None
    if action == 'watch':
        first = stored_timer(PROFILE)
        watch_seconds(first, int(early) if early else None, int(time.time()))
    else:
        require(not PROFILE.exists() and not early, 'expected a fresh daily test')
    api = runpy.run_path('/suite/acceptance.py')
    driver = runpy.run_path('/suite/driver.py')
    with runpy.run_path('/suite/bridge.py')['loopback'](PORT) as server:
        try:
            timer = driver['scenario'](channel, api, exe=Path('/tb/thunderbird'), profile=PROFILE,
                                       previous=HERE / 'previous.xpi' if first is None else None,
                                       proxy=server.server_address, first_timer=first,
                                       early_seconds=int(early or 0))
        except api['Failure'] as exc:
            raise RuntimeError(str(exc)) from None
    require(stored_timer(PROFILE) == timer, 'timer did not persist after exit')


def launch(host, args, channel, home, wait=0):
    proxy = host['proxy_address'](os.getenv('https_proxy') or os.getenv('HTTPS_PROXY'))
    with TemporaryDirectory(prefix='doctor-daily-suite-') as tmp:
        suite = Path(tmp)
        if args.action == 'start':
            host['stage'](suite, channel, args.previous)
            early = ''
        else:
            host['isolated']['stage'](suite, HERE, ('driver.py', 'client.js', 'bridge.py'))
            early = str(args.early) if args.early is not None else ''
        shutil.copyfile(HERE / 'daily.py', suite / 'daily.py')
        cmd = host['isolated']['command'](suite, args.client, args.deps)
        boundary = cmd.index('--')
        cmd[boundary:boundary] = ['--bind', home, HOME]
        cmd[-1:] = ['/suite/daily.py', args.action, channel, early]
        with host['gateway'](suite, channel, proxy):
            subprocess.run(cmd, env={'PATH': '/usr/bin:/bin'}, stdin=subprocess.DEVNULL,
                           timeout=wait + 720, check=True)


def start(host, args, addon):
    token = secrets.token_hex(12)
    state = state_path(token)
    state.mkdir(mode=0o700)
    try:
        home = state / 'home'
        home.mkdir(mode=0o700)
        launch(host, args, args.channel, home)
        record = fingerprint(args.client, home / 'profile', addon, args.channel)
        save(state, record)
    except BaseException:
        shutil.rmtree(state)
        raise
    describe(token, record)


def resume(host, args, addon):
    with locked_state(args.id) as (state, record):
        channel = record['channel']
        require(channel in host['HOSTS'], 'unrecognized checkpoint channel')
        if args.action == 'discard':
            remove_state(state)
            print('Discarded', args.id)
            return
        profile = state / 'home' / 'profile'
        require(record == fingerprint(args.client, profile, addon, channel),
                'profile, client or release changed since the checkpoint')
        describe(args.id, record)
        if args.action == 'status':
            return
        first = record['timer']
        wait = watch_seconds(first, args.early, int(time.time()))
        original = installation(profile, addon)
        launch(host, args, channel, profile.parent, wait)
        after = fingerprint(args.client, profile, addon, channel)
        require(installation(profile, addon) == original and
                all(after[k] == record[k] for k in ('channel', 'version', 'build', 'release')) and
                all(after['hashes'][k] == record['hashes'][k] for k in ('client', 'xpi', 'user')),
                'follow-up did not preserve the client, profile settings and release')
        if args.early is not None:
            require(after['timer'] == first, 'early check changed the persisted timer')
            save(state, after)
            print('Quiet for', args.early, 'seconds, daily check still pending')
            describe(args.id, after)
            return
        require(after['timer'] >= first + DAY, 'daily timer did not persist after restart')
        remove_state(state)
        print('PASS', args.id, after['version'], channel, 'daily check', stamp(after['timer']),
              'without a new XPI, confirmed after restart')


def main():
    require(sys.platform == 'linux', 'daily observation requires Linux')
    os.umask(0o077)
    host = runpy.run_path(str(HERE / 'run.py'))
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest='action', required=True)
    prepare = actions.add_parser('start')
    watch = actions.add_parser('watch')
    watch.add_argument('--early', type=int, metavar='SECONDS',
                       help='check only for premature activity, keep the run pending')
    status = actions.add_parser('status')
    discard = actions.add_parser('discard')
    for sub in (prepare, watch, status):
        sub.add_argument('client', type=Path)
    prepare.add_argument('channel', choices=host['HOSTS'])
    prepare.add_argument('previous', type=Path)
    for sub in (prepare, watch):
        sub.add_argument('--deps', type=Path, default=Path('/'))
    for sub in (watch, status, discard):
        sub.add_argument('id', help='private run ID printed by start')
    args = parser.parse_args()
    if args.action != 'discard':
        args.client = args.client.resolve(strict=True)
        require(all((args.client / name).is_file() for name in ('thunderbird', 'omni.ja', 'application.ini')),
                'use a reviewed Linux Thunderbird directory')
    if args.action in ('start', 'watch'):
        args.deps = args.deps.resolve(strict=True)
    addon = json.loads((HERE.parent / 'windows' / 'addons.json').read_bytes())['doctor']
    try:
        if args.action == 'start':
            start(host, args, addon)
        else:
            resume(host, args, addon)
    except host['InputError'] as exc:
        raise RuntimeError(str(exc)) from None


if __name__ == '__main__':
    try:
        if HERE == Path('/suite'):
            inside()
        else:
            signal.signal(signal.SIGTERM, signal.default_int_handler)
            main()
    except KeyboardInterrupt:
        sys.exit('Daily check interrupted')
    except RuntimeError as exc:
        sys.exit('Daily check: ' + str(exc))
    except (OSError, ValueError, KeyError, subprocess.SubprocessError, configparser.Error) as exc:
        sys.exit('Daily check: ' + type(exc).__name__)
