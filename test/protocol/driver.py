"""Private half of run.py. No external address, profile or credential inputs."""
from contextlib import contextmanager
import configparser
import imaplib
import os
from pathlib import Path
import re
import runpy
import secrets
import socket
import subprocess
import sys
import time

SUITE = Path('/suite')
HOME = Path('/tmp/qa')
DOVE = Path('/tmp/dove')
LOOPBACK = '127.0.0.1'
HISTORY = '.doctor-probe-keep'
USERS = ('qa-imap', 'qa-pop')
PORTS = {'imap': 11143, 'pop3': 11110}


def check(condition, reason):
    if not condition:
        raise RuntimeError(reason)


@contextmanager
def process(args, **opts):
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, **opts) as proc:
        try:
            yield proc
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()


@contextmanager
def service():
    with process(['dovecot', '-F', '-c', '/suite/dovecot.conf']) as server:
        for protocol, port in PORTS.items():
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                check(server.poll() is None, 'Dovecot exited early')
                try:
                    with socket.create_connection((LOOPBACK, port), timeout=10) as conn, \
                            conn.makefile('rb') as stream:
                        greeting = b'* OK' if protocol == 'imap' else b'+OK'
                        check(stream.readline(1024).startswith(greeting), 'bad ' + protocol + ' greeting')
                    break
                except (ConnectionRefusedError, TimeoutError):
                    time.sleep(.05)
            else:
                raise RuntimeError('Dovecot did not start ' + protocol)
        print('Dovecot ready on both loopback ports', flush=True)
        yield


@contextmanager
def mailbox(user, password):
    with imaplib.IMAP4(LOOPBACK, PORTS['imap'], timeout=15) as box:
        box.login(user, password)
        yield box


def insert(box, folder, number):
    # IMAP APPEND into a disposable Maildir. No SMTP or external recipients.
    message = (f'Message-ID: <qa-{number}@example.invalid>\r\nSubject: Sample {number}\r\n'
               'From: sender@example.invalid\r\nTo: qa@example.invalid\r\n'
               'Date: Wed, 1 Jan 2025 00:00:00 +0000\r\nContent-Type: text/plain\r\n\r\n'
               f'Local-only test message {number}\r\n').encode('ascii')
    check(box.append(folder, None, None, message)[0] == 'OK', 'fixture insertion failed')


def remote(password):
    result = {}
    for user in USERS:
        with mailbox(user, password) as box:
            status, entries = box.list()
            check(status == 'OK', 'server folder list failed')
            folders = {}
            for entry in entries:
                folder = entry.rsplit(b' ', 1)[-1].strip(b'"').decode('ascii')
                check(folder in ('INBOX', HISTORY, 'Trash'), 'unexpected remote folder')
                check(box.select(folder, readonly=True)[0] == 'OK', 'server folder unavailable')
                # A recreated folder may reuse the same sequence of UIDs.
                validity = box.response('UIDVALIDITY')[1][0]
                check(validity and validity.isdigit(), 'missing UIDVALIDITY')
                status, uids = box.uid('SEARCH', None, 'ALL')
                check(status == 'OK', 'server UID lookup failed')
                folders[folder] = [(validity, uid) for uid in uids[0].split()]
            check(len(folders.get(HISTORY, [])) == 1, 'remote history missing')
            check(folders.get('Trash') == [], 'missing or nonempty remote trash')
            result[user] = folders
    return result


def verify_pop3(expected):
    log = (DOVE / 'server.log').read_text()
    logins = log.count('pop3-login: Info: Login:')
    exits = [line for line in log.splitlines() if 'pop3(' in line and 'Disconnected:' in line]
    check(logins == len(exits) == expected, 'unexpected number of POP3 sessions')
    check(log.count('pop3-login: Info: Login: user=<qa-pop>') == expected and
          all('pop3(qa-pop)' in line for line in exits), 'unexpected POP3 user')
    check(all('top=0/0, retr=0/0, del=0/2,' in line for line in exits), 'POP3 read or deleted mail')
    check('Fatal:' not in log and 'Error:' not in log, 'Dovecot reported an error')


@contextmanager
def thunderbird():
    profile = HOME / 'profile'
    profile.mkdir(parents=True)
    (profile / 'user.js').write_text('user_pref("marionette.port", 0);\n'
                                     'user_pref("mailnews.start_page.enabled", false);\n'
                                     'user_pref("mail.shell.checkDefaultClient", false);\n')
    env = dict(os.environ, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS='1', MOZ_HEADLESS='1', MOZ_NO_REMOTE='1',
               MOZ_DISABLE_AUTO_SAFE_MODE='1', MOZ_CRASHREPORTER_DISABLE='1')
    args = ['/tb/thunderbird', '-headless', '-no-remote', '-profile', profile, '-marionette']
    port = profile / 'MarionetteActivePort'
    marionette = runpy.run_path(str(SUITE / 'acceptance.py'))['Marionette']
    script = (SUITE / 'client.js').read_text()
    with process(args, env=env) as proc:
        for _ in range(300):
            check(proc.poll() is None, 'Thunderbird exited early')
            if port.exists() and port.read_text().strip().isdigit():
                break
            time.sleep(.2)
        else:
            raise RuntimeError('Thunderbird startup timeout')
        with socket.create_connection((LOOPBACK, int(port.read_text())), timeout=60) as conn, \
                conn.makefile('rb') as stream:
            command = marionette(conn, stream).command
            command('WebDriver:NewSession', {'capabilities': {'alwaysMatch': {}}})
            command('Marionette:SetContext', {'value': 'chrome'})

            def execute(action, allow_refusal=False, **data):
                answer = command('WebDriver:ExecuteAsyncScript', {
                    'script': script, 'args': [dict(action=action, **data)],
                    'newSandbox': True, 'sandbox': 'default', 'scriptTimeout': 40000,
                    'line': 1, 'filename': 'isolated-doctor-test.js',
                })
                value = answer.get('value', answer)
                # ESR may show a native connection-refused alert. Only acknowledge
                # this exact fixture dialog, then inspect the result without retrying.
                if value is None and allow_refusal:
                    alert = command('WebDriver:GetAlertText')['value']
                    check(alert == 'Could not connect to server 127.0.0.1; the connection was refused.',
                          'unexpected Thunderbird prompt')
                    command('WebDriver:AcceptAlert')
                    print('Acknowledged Thunderbird connection-refused alert', flush=True)
                    time.sleep(.6)
                    return execute('panel', target=None)
                check(isinstance(value, dict) and not value.get('failed'), 'host check failed at ' + action)
                return value

            info = execute('guard')
            app = configparser.ConfigParser(interpolation=None)
            app.read('/tb/application.ini')
            check(app['App']['Name'] == 'Thunderbird' and info['build'] == app['App']['BuildID']
                  and info['version'] == app['App']['Version'] and info['build'].isdigit()
                  and re.fullmatch(r'[\d.]+', info['version']), 'unexpected Thunderbird build')
            print('Thunderbird', info['version'], 'build', info['build'], flush=True)
            result = command('Addon:Install', {'path': '/suite/doctor.xpi', 'temporary': True})
            addon = 'account-doctor@borisxxz.github.io'
            check(result in (addon, {'value': addon}), 'wrong add-on')
            yield execute
            command('Marionette:Quit', {'flags': ['eAttemptQuit']})
        check(proc.wait(timeout=30) == 0, 'unclean Thunderbird exit')


def scenario(execute, password):
    def local(action='folders'):
        rows = execute(action)['folders']
        check(sorted(row['type'] for row in rows) == ['imap', 'none', 'pop3'], 'unexpected accounts')
        return {row['type']: row for row in rows}

    def verify_local(inbox):
        current = local('disconnect')
        for protocol in PORTS:
            row = current[protocol]
            name = baseline[protocol]['inbox']
            expected = {name: inbox if protocol == 'imap' else 0, HISTORY: 1, 'Trash': 0}
            check(name == row['inbox'] and row['counts'] == expected,
                  'unexpected ' + protocol + ' folders or message counts')
            print('Local', protocol, 'folders/counts', row['counts'], flush=True)

    def panel(target, expected, previous=None, refused=False, offline=False):
        button = baseline[target]['key'] if target in PORTS else target
        page = execute('panel', target=button, allow_refusal=refused)
        check(page['offline'] == offline, 'unexpected Thunderbird offline status')
        states = dict(zip(('imap', 'pop3', 'none'), expected))
        totals = [str(expected.count(s)) for s in ('ok', 'bad', 'skip')]
        check(page['counts'] == totals and len(page['results']) == 3, 'incorrect panel totals')
        rows = {kind: page['results'][baseline[kind]['key']] for kind in states}
        for kind, row in rows.items():
            check(row['state'] == states[kind], 'unexpected ' + kind + ' result')
            if previous and kind != target:
                check(row == previous[kind], 'unrequested check or stale callback')
            if row['state'] == 'ok':
                check(isinstance(row['ms'], int) and row['ms'] >= 0, 'missing probe time')
        return rows

    with service():
        for user in USERS:
            with mailbox(user, password) as box:
                for folder in (HISTORY, 'Trash'):
                    check(box.create(folder)[0] == 'OK', 'create fixture folder')
                    box.subscribe(folder)
                box.subscribe('INBOX')
                insert(box, HISTORY, 10)
        execute('setup', password=password)
        baseline = local('disconnect')
        for user in USERS:
            with mailbox(user, password) as box:
                for number in (1, 2):
                    insert(box, 'INBOX', number)
        before = remote(password)
        for user, folders in before.items():
            check(set(folders) == {'INBOX', HISTORY, 'Trash'} and len(folders['INBOX']) == 2,
                  'wrong server fixture')
            print('Server', user, 'folders/counts', {k: len(v) for k, v in folders.items()}, flush=True)
        verify_local(0)
        verify_pop3(0)
        good = ('ok', 'ok', 'skip')
        results = panel('all', good)
        layout = execute('panel', target='layout')
        check(layout['fits'] and layout['width'] > 0, 'long diagnostic clipped or overflowed')
        print('Toolbar popup wraps a 140-character diagnostic at', layout['width'], 'px', flush=True)
        panel(None, good, results)
        verify_local(2)
        verify_pop3(1)
        check(remote(password) == before, 'full check changed server messages or folders')
        print('Full check and panel reopen passed', flush=True)

    # First refuse connections. Then accept TCP but withhold the greeting
    # through the real 20 s native deadline. Closing the socket delivers a
    # late transport error, which must not replace the recorded timeout.
    bad = ('bad', 'bad', 'skip')
    for protocol in PORTS:
        states = ('bad', 'ok', 'skip') if protocol == 'imap' else bad
        results = panel(protocol, states, results, refused=True)
        check(results[protocol]['error'].endswith('failed (0x804b000d)'), 'missing refusal detail')
        print(protocol, 'connection refused, 0x804b000d', flush=True)
    for protocol, port in PORTS.items():
        with socket.create_server((LOOPBACK, port)) as stalled:
            stalled.settimeout(2)
            start = time.monotonic()
            results = panel(protocol, bad, results)
            elapsed = time.monotonic() - start
            with stalled.accept()[0]:
                check(results[protocol]['error'].endswith('timed out (20s)') and elapsed >= 19,
                      'missing native timeout')
        time.sleep(.5)
        panel(None, bad, results)
        print(protocol, 'native timeout, late close ignored', round(elapsed, 2), 's including UI', flush=True)
    verify_local(2)
    with service():
        check(remote(password) == before, 'outage changed server messages or folders')
        with mailbox('qa-imap', password) as box:
            insert(box, 'INBOX', 3)
        restored = remote(password)
        inbox = restored['qa-imap']['INBOX']
        check(len(inbox) == 3 and restored['qa-pop'] == before['qa-pop'] and
              dict(restored['qa-imap'], INBOX=inbox[:-1]) == before['qa-imap'],
              'expected exactly one new IMAP message')
        panel(None, bad, results)
        verify_local(2)
        results = panel('imap', ('ok', 'bad', 'skip'), results)
        verify_local(3)
        verify_pop3(1)
        stale = execute('panel', target=baseline['pop3']['key'], changeEmail=True)
        retained = {baseline[kind]['key']: results[kind] for kind in ('imap', 'none')}
        check(not stale['offline'] and stale['counts'] == ['1', '0', '1'] and stale['results'] == retained,
              'stale button checked a replacement or lost unrelated results')
        verify_pop3(1)
        print('Stale POP3 button rejected after email change, no new login', flush=True)
        results = panel('pop3', good, results)
        panel(None, good, results)
        verify_local(3)
        verify_pop3(2)
        check(remote(password) == restored, 'retry changed server messages or folders')
        print('Manual recovery from server outage passed', flush=True)

        # Loopback remains reachable in Work Offline. Keep the real server up
        # so an accidental login is observable independently of the UI.
        execute('offline', value=True)
        log = DOVE / 'server.log'
        logins = log.read_text().count('-login: Info: Login:')
        results = panel('all', bad, offline=True)
        for protocol in PORTS:
            check(results[protocol]['error'] == 'Thunderbird is offline. Go online and retry.',
                  'missing offline detail for ' + protocol)
        panel(None, bad, results, offline=True)
        check(log.read_text().count('-login: Info: Login:') == logins, 'login while offline')
        execute('offline', value=False)
        panel(None, bad, results)
        verify_pop3(2)
        verify_local(3)
        results = panel('all', good)
        panel(None, good, results)
        verify_local(3)
        verify_pop3(3)
        check(remote(password) == restored, 'offline test changed server messages or folders')
        print('Work Offline and manual retry passed. Three POP3 logins, zero TOP, RETR or DELE.', flush=True)

        queued = execute('panel', target='queue')
        remaining = {baseline[kind]['key']: status for kind, status in [('imap', 'ok'), ('none', 'skip')]}
        check(not queued['offline'] and queued['counts'] == ['1', '0', '1'] and
              {key: row['state'] for key, row in queued['results'].items()} == remaining,
              'queued replacement checked or incorrect totals')
        verify_pop3(3)
        verify_local(3)
        check(remote(password) == restored, 'queued change affected server folders or messages')
        print('Queued POP3 account changed during full check, no additional login', flush=True)

        # A fresh full check must not connect the queued POP3 account after
        # Stop. Count the logins before reopening can trigger a roster read.
        stopped = execute('panel', target='stopAll')
        partial = {k: r['state'] for k, r in stopped['results'].items()}
        check(stopped['stoppedAt'] == [len(partial), 3] and
              partial.get(baseline['imap']['key']) == 'ok' and partial.items() <= remaining.items(),
              'full stop did not retain only completed rows')
        verify_pop3(3)
        check(execute('panel', target=None) == stopped, 'stopped batch changed on reopen')
        print('Full stop retained progress across reopen, no POP3 login', flush=True)

        # Create two real failures and stop their retry after IMAP. The
        # remaining POP3 failure must still be selectable in a new panel.
        execute('offline', value=True)
        failed = panel('all', bad, offline=True)
        execute('offline', value=False)
        stopped = execute('panel', target='stopRetry')
        check(stopped['stoppedAt'] == [1, 2] and stopped['counts'] == ['1', '1', '1'],
              'retry progress counted unrelated results')
        verify_pop3(3)
        partial = panel(None, ('ok', 'bad', 'skip'))
        check(all(partial[kind] == failed[kind] for kind in ('pop3', 'none')),
              'stopped retry replaced untouched results')
        recovered = panel('retry', good)
        check(all(recovered[kind] == partial[kind] for kind in ('imap', 'none')),
              'retry changed a successful or skipped result')
        panel(None, good, recovered)
        verify_pop3(4)
        verify_local(3)
        check(remote(password) == restored, 'batch controls affected server folders or messages')
        print('Retry stopped at 1 / 2, then retried POP3 only. Four logins, zero TOP, RETR or DELE.', flush=True)

        execute('offline', value=True)
        observed = panel('observe', ('ok', 'bad', 'skip'), offline=True)
        check(all(observed[k] == recovered[k] for k in ('imap', 'none')),
              'other panel changed unrelated results')
        check(observed['pop3']['error'] == 'Thunderbird is offline. Go online and retry.',
              'other panel did not record the offline attempt')
        execute('offline', value=False)
        panel(None, ('ok', 'bad', 'skip'), observed)
        verify_pop3(4)
        verify_local(3)
        check(remote(password) == restored, 'other panel changed server folders or messages')
        print('Two panel documents agreed after an offline check, no new POP3 login', flush=True)


def main():
    check(Path(__file__).resolve() == SUITE / 'driver.py' and os.getuid() == 1000 and
          socket.if_nameindex() == [(1, 'lo')] and not HOME.exists() and not DOVE.exists(),
          'use run.py in a fresh namespace')
    os.umask(0o077)
    DOVE.mkdir()
    password = secrets.token_hex(24)
    (DOVE / 'auth').write_text(''.join(f'{user}:{{PLAIN}}{password}\n' for user in USERS))
    with thunderbird() as execute:
        scenario(execute, password)
    print('PASS: isolated protocol checks and clean shutdown')


if __name__ == '__main__':
    try:
        main()
    except RuntimeError as exc:
        sys.exit('Protocol fixture: ' + str(exc))
    except Exception as exc:
        # No raw server replies, mail or credentials in a test log.
        import traceback
        stack = traceback.extract_tb(exc.__traceback__)
        location = next(frame for frame in reversed(stack) if frame.filename == __file__)
        sys.exit(f'Protocol fixture: {type(exc).__name__} in {location.name} at line {location.lineno}')
