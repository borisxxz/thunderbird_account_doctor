"""Run only inside the disposable profile created by run.py."""
import configparser
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import runpy
import socket
import subprocess
import sys
import time

SUITE = Path('/suite')
PROFILE = Path('/tmp/qa/profile')
TIMER = 'addon-background-update-timer'
START = 'addons-background-update-start'
COMPLETE = 'addons-background-update-complete'


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def stamp(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat(timespec='milliseconds')


def verify_schedule(events, timer):
    names = [row[0] for row in events]
    order = ['ready', 'timer', START, 'feed', 'feed-response', 'xpi', 'xpi-response', 'installed']
    check(all(names.count(name) == 1 for name in order + [COMPLETE]), 'missing or repeated update event')
    indices = [names.index(name) for name in order]
    check(indices == sorted(indices) and names.index(COMPLETE) > names.index('feed-response'),
          'update did not follow the application timer')
    records = {event: (ts, value) for event, ts, value in events}
    check(records['ready'][1] == 0 and records['timer'][1] == records[START][1] == records[COMPLETE][1] == timer
          and abs(records['timer'][0] - timer * 1000) < 2000, 'timer timestamp mismatch')
    for kind in ('feed-response', 'xpi-response'):
        check(records[kind][1] == 200, 'missing final HTTP 200 response')


@contextmanager
def session(api):
    port = PROFILE / 'MarionetteActivePort'
    port.unlink(missing_ok=True)
    env = dict(os.environ, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS='1', MOZ_HEADLESS='1', MOZ_NO_REMOTE='1',
               MOZ_DISABLE_AUTO_SAFE_MODE='1', MOZ_CRASHREPORTER_DISABLE='1')
    args = ['/tb/thunderbird', '-headless', '-no-remote', '-profile', PROFILE, '-marionette']
    with subprocess.Popen(args, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL) as proc:
        try:
            for _ in range(300):
                check(proc.poll() is None, 'Thunderbird exited early')
                if port.exists() and port.read_text().strip().isdigit():
                    break
                time.sleep(.2)
            else:
                raise RuntimeError('Thunderbird startup timeout')
            with socket.create_connection(('127.0.0.1', int(port.read_text())), timeout=200) as conn, \
                    conn.makefile('rb') as stream:
                command = api['Marionette'](conn, stream).command
                command('WebDriver:NewSession', {'capabilities': {'alwaysMatch': {}}})
                command('WebDriver:SetTimeouts', {'script': 180000})
                command('Marionette:SetContext', {'value': 'chrome'})
                yield command
                command('Marionette:Quit', {'flags': ['eAttemptQuit']})
            check(proc.wait(timeout=30) == 0, 'unclean Thunderbird exit')
        finally:
            if proc.poll() is None:
                proc.kill()


def profile(port):
    PROFILE.mkdir(parents=True)
    # Marionette's recommended preferences would disable add-on updates.
    # Leave the client's update policies, timers and history untouched.
    prefs = {'remote.prefs.recommended': False, 'marionette.port': 0,
             'mailnews.start_page.enabled': False, 'mail.shell.checkDefaultClient': False,
             'network.proxy.type': 1, 'network.proxy.failover_direct': False}
    for scheme in ('http', 'ssl'):
        prefs['network.proxy.' + scheme] = '127.0.0.1'
        prefs['network.proxy.' + scheme + '_port'] = port
    (PROFILE / 'user.js').write_text(''.join(f'user_pref("{k}", {json.dumps(v)});\n' for k, v in prefs.items()))


def scenario(channel, api):
    addon = api['ADDONS']['doctor']
    old, new = addon['previous'], addon['current']
    feed, asset = api['urls'](addon, channel, new['version'])
    cfg = configparser.ConfigParser(interpolation=None)
    cfg.read('/tb/application.ini')
    app = cfg['App']
    check(app['Name'] == 'Thunderbird' and app['BuildID'].isdigit(), 'unexpected client')
    print('Thunderbird', app['Version'], app['BuildID'], channel, flush=True)
    print('Expected feed', feed, '\nExpected XPI', asset, flush=True)
    script = (SUITE / 'client.js').read_text()
    params = dict(id=addon['id'], previous=old['version'], current=new['version'], feed=feed,
                  asset=asset, version=app['Version'], build=app['BuildID'])

    def inspect(command, phase, timer=0):
        answer = command('WebDriver:ExecuteAsyncScript', {
            'script': script, 'args': [dict(params, phase=phase, timer=timer)],
            'newSandbox': True, 'sandbox': 'default', 'scriptTimeout': 180000,
            'line': 1, 'filename': 'scheduled-update-observer.js',
        })
        data = answer.get('value', answer)
        check(isinstance(data, dict), 'no client observation')
        for name, ms, value in data['events']:
            check(name in ('ready', 'timer', START, COMPLETE, 'feed', 'feed-response',
                           'xpi', 'xpi-response', 'installed') and type(value) is int, 'unknown event')
            print(stamp(ms), name, value, flush=True)
        if not data['ok']:
            stage = data.get('stage')
            check(stage in ('guard', 'preferences', 'previous timer', 'active', 'manifest', 'observe'),
                  'unexpected client error')
            raise RuntimeError('client assertion at ' + phase + '/' + stage)
        if phase == 'scheduled':
            verify_schedule(data['events'], data['timer'])
        return data['timer']

    def confirm(release):
        expected = dict(id=addon['id'], version=release['version'], sha256=release[channel])
        api['registry'](PROFILE, {'doctor': expected})

    previous = SUITE / 'previous.xpi'
    check(hashlib.sha256(previous.read_bytes()).hexdigest() == old[channel], 'previous XPI changed')
    with session(api) as command:
        inspect(command, 'empty')
        result = command('Addon:Install', {'path': str(previous), 'temporary': False})
        check(result in (addon['id'], {'value': addon['id']}), 'wrong add-on')
        inspect(command, 'previous')
        confirm(old)
    confirm(old)
    print('Permanent install verified', old['version'], old[channel], flush=True)
    with session(api) as command:
        confirm(old)
        print('Waiting for default timer', TIMER, flush=True)
        timer = inspect(command, 'scheduled')
        confirm(new)
    confirm(new)
    with session(api) as command:
        inspect(command, 'restarted', timer)
        confirm(new)
        print(stamp(time.time() * 1000), 'active after restart', new['version'], new[channel], flush=True)
    confirm(new)


def main():
    check(Path(__file__).resolve() == SUITE / 'driver.py' and os.getuid() == 1000 and
          socket.if_nameindex() == [(1, 'lo')] and not PROFILE.parent.exists() and
          sys.argv[1:] in (['github'], ['cnb']), 'use run.py in a fresh namespace')
    os.umask(0o077)
    api = runpy.run_path(str(SUITE / 'acceptance.py'))
    with runpy.run_path(str(SUITE / 'bridge.py'))['loopback']() as server:
        profile(server.server_address[1])
        try:
            scenario(sys.argv[1], api)
        except api['Failure'] as exc:
            raise RuntimeError(str(exc)) from None
    print('PASS: scheduled update, profile digest and clean restart')


if __name__ == '__main__':
    try:
        main()
    except RuntimeError as exc:
        sys.exit('Scheduled update: ' + str(exc))
    except Exception as exc:
        # Never print remote URLs, headers, proxy responses or profile data.
        import traceback
        stack = traceback.extract_tb(exc.__traceback__)
        location = next(frame for frame in reversed(stack) if frame.filename == __file__)
        sys.exit(f'Scheduled update: {type(exc).__name__} in {location.name} at line {location.lineno}')
