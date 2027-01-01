"""Permanent installation and local-file upgrade checks for the disposable Windows job."""
import argparse
from contextlib import contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import io
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import threading
import time
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
ADDONS = json.loads((HERE / 'addons.json').read_bytes())


class Failure(Exception):
    """A fixed diagnostic safe for a public workflow log."""


def check(ok, message):
    if not ok:
        raise Failure(message)


class SecureRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check(newurl.startswith('https://'), 'insecure download redirect')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download(url):
    opener = build_opener(ProxyHandler({}), SecureRedirect())
    for attempt in range(3):
        try:
            req = Request(url, headers={'User-Agent': 'Thunderbird-XPI-test', 'Cache-Control': 'no-cache'})
            with opener.open(req, timeout=30) as response:
                check(response.status == 200 and response.url.startswith('https://'), 'unexpected HTTP response')
                data = response.read(1048577)
                check(0 < len(data) <= 1048576, 'unexpected download size')
                return data
        except OSError:
            if attempt == 2:
                raise Failure('public download unavailable after three attempts') from None
            time.sleep(3)


def urls(addon, channel, version):
    repo = addon['repository']
    if channel == 'github':
        base = f'https://github.com/borisxxz/{repo}/'
        feed = base + 'releases/latest/download/updates.json'
    else:
        base = f'https://cnb.cool/boris007/{repo}/-/'
        feed = base + 'git/raw/main/updates-cnb.json'
    return feed, base + f"releases/download/v{version}/{addon['filename']}-{version}-{channel}.xpi"


def package(root, key, channel, phase):
    addon = ADDONS[key]
    release = addon[phase]
    version, digest = release['version'], release[channel]
    print(f'Checking {key} {channel} {version}', flush=True)
    feed, link = urls(addon, channel, version)
    if phase == 'current':
        expected = {'addons': {addon['id']: {'updates': [{'version': version, 'update_link': link}]}}}
        check(json.loads(download(feed)) == expected, 'live feed differs from reviewed version')
    data = download(link)
    check(hashlib.sha256(data).hexdigest() == digest, 'XPI SHA-256 mismatch')
    with ZipFile(io.BytesIO(data)) as archive:
        names = archive.namelist()
        check(len(names) == len(set(names)) and archive.testzip() is None, 'duplicate or damaged XPI entries')
        manifest = json.loads(archive.read('manifest.json'))
    gecko = manifest['browser_specific_settings']['gecko']
    check(gecko['id'] == addon['id'] and gecko['update_url'] == feed and
          manifest['version'] == version, 'wrong XPI identity or channel')
    required = release.get('permissions', addon['permissions'])
    check(manifest.get('permissions') == required, 'unreviewed XPI permissions')
    check(manifest.get('optional_permissions', []) == release.get('optional_permissions', []),
          'unreviewed XPI optional permissions')
    path = root / link.rsplit('/', 1)[1]
    path.write_bytes(data)
    print(f'Verified {path.name} SHA-256 {digest}', flush=True)
    return dict(path=path, version=version, id=addon['id'], sha256=digest)


def registry(profile, packages):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        try:
            rows = json.loads((profile / 'extensions.json').read_bytes())['addons']
            for expected in packages.values():
                matches = [row for row in rows if row['id'] == expected['id']]
                if len(matches) != 1:
                    break
                item = matches[0]
                installed = profile / 'extensions' / (expected['id'] + '.xpi')
                if (item['version'] != expected['version'] or not item['active'] or item['appDisabled']
                        or item['userDisabled'] or item.get('foreignInstall') or installed.is_symlink()
                        or hashlib.sha256(installed.read_bytes()).hexdigest() != expected['sha256']):
                    break
            else:
                return
        except (FileNotFoundError, PermissionError, json.JSONDecodeError):
            pass  # Thunderbird replaces its registry asynchronously.
        time.sleep(0.4)
    raise Failure('installed XPI bytes, version or active state not confirmed')


@contextmanager
def local_model():
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            size = int(self.headers.get('Content-Length', '0'))
            if (self.client_address[0] != '127.0.0.1' or self.path != '/api/generate'
                    or self.headers.get('Authorization') or not 0 < size < 100000):
                self.send_error(403)
                return
            obj = json.loads(self.rfile.read(size))
            valid = (obj.get('model') == 'qa-only' and obj.get('stream') is False
                     and obj.get('format') == 'json' and 'qa_follow' in obj.get('prompt', '')
                     and 'QA-LOCAL-ONLY-SYNTHETIC-BODY-1' in obj.get('prompt', ''))
            requests.append(valid)
            if not valid:
                self.send_error(400)
                return
            body = json.dumps({'response': json.dumps({'qa_follow': True}), 'done': True}).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    with HTTPServer(('127.0.0.1', 0), Handler) as server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield server.server_port, requests
        finally:
            server.shutdown()
            worker.join(timeout=5)


class Marionette:
    def __init__(self, connection, stream):
        self.connection = connection
        self.stream = stream
        self.serial = 0
        check(self.read()['marionetteProtocol'] == 3, 'unexpected Marionette protocol')

    def read(self):
        digits = bytearray()
        while True:
            char = self.stream.read(1)
            if char == b':':
                break
            check(char.isdigit() and len(digits) < 8, 'invalid Marionette frame')
            digits.extend(char)
        size = int(digits)
        check(0 < size <= 1048576, 'unexpected Marionette frame size')
        return json.loads(self.stream.read(size))

    def command(self, name, params=None):
        self.serial += 1
        body = json.dumps([0, self.serial, name, params or {}]).encode()
        self.connection.sendall(str(len(body)).encode() + b':' + body)
        kind, serial, error, result = self.read()
        check(kind == 1 and serial == self.serial, 'unexpected Marionette response')
        if error is not None:
            # Never copy a remote message or stack into a public Actions log.
            allowed = ('unsupported operation', 'invalid argument', 'unknown command',
                       'invalid session id', 'no such window', 'session not created',
                       'javascript error', 'timeout', 'script timeout')
            category = error.get('error') if isinstance(error, dict) else None
            if category not in allowed:
                category = 'unclassified'
            elif category == 'unsupported operation' and str(error.get('message', '')).startswith(
                    'System access is required'):
                category = 'automation system access required'
            raise Failure(f'Marionette command failed: {name} ({category})')
        return result

    def inspect(self, args):
        answer = self.command('WebDriver:ExecuteAsyncScript', {
            'script': (HERE / 'scenario.js').read_text(encoding='utf8'),
            'args': [args], 'newSandbox': True, 'sandbox': 'default',
            'scriptTimeout': 60000, 'line': 1, 'filename': 'synthetic-acceptance.js',
        })
        result = answer.get('value', answer)
        # Do not echo browser responses, file paths, mail contents or account data.
        if not result.get('ok'):
            stage = result.get('stage')
            check(stage in ('profile', 'account', 'extensions', 'doctor', 'renamer', 'assistant'),
                  'unknown fixture stage')
            raise Failure('synthetic profile assertion failed at ' + stage)
        return result


def client_env(home):
    # In particular, no Actions variables or authentication helpers are inherited.
    # Gecko 159 removed the command-line flag (Mozilla bug 2054896).
    # Only the disposable client child needs this for Marionette's chrome context.
    win = os.environ['SYSTEMROOT']
    env = dict(SYSTEMROOT=win, WINDIR=win, PATH=win + r'\System32;' + win,
               HOME=str(home), USERPROFILE=str(home), MOZ_HEADLESS='1', MOZ_NO_REMOTE='1',
               MOZ_CRASHREPORTER_DISABLE='1', MOZ_DISABLE_AUTO_SAFE_MODE='1',
               MOZ_REMOTE_ALLOW_SYSTEM_ACCESS='1')
    for key, relative in [('APPDATA', 'roaming'), ('LOCALAPPDATA', 'local'), ('TEMP', 'tmp'), ('TMP', 'tmp')]:
        path = home / relative
        path.mkdir(exist_ok=True)
        env[key] = str(path)
    return env


@contextmanager
def thunderbird(exe, profile):
    port_file = profile / 'MarionetteActivePort'
    port_file.unlink(missing_ok=True)
    args = [exe, '-headless', '-no-remote', '-offline', '-profile', profile, '-marionette']
    proc = subprocess.Popen(args, cwd=profile.parent, env=client_env(profile.parent),
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        deadline = time.monotonic() + 60
        while proc.poll() is None and time.monotonic() < deadline:
            if port_file.is_file() and port_file.read_text().strip().isdigit():
                break
            time.sleep(0.3)
        check(proc.poll() is None and port_file.exists(), 'headless Thunderbird did not start Marionette')
        with socket.create_connection(('127.0.0.1', int(port_file.read_text().strip())), timeout=80) as conn:
            with conn.makefile('rb') as stream:
                client = Marionette(conn, stream)
                client.command('WebDriver:NewSession', {'capabilities': {'alwaysMatch': {}}})
                client.command('Marionette:SetContext', {'value': 'chrome'})
                yield client
                client.command('Marionette:Quit', {'flags': ['eAttemptQuit']})
        check(proc.wait(timeout=30) == 0, 'Thunderbird did not quit normally')
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=20)


@contextmanager
def stage(label):
    print(label, flush=True)
    try:
        yield
    except Failure as error:
        raise Failure(f'{label} — {error}') from None
    except Exception as error:
        raise Failure(f'{label} — {type(error).__name__}') from None


def scenario(root, channel, mode, packages, build):
    home = root / f'{channel}-{mode}'
    profile = home / 'profile'
    profile.mkdir(parents=True)
    (profile / 'user.js').write_text('user_pref("marionette.port", 0);\n', encoding='ascii')
    phases = (['previous'] if mode == 'upgrade' else []) + ['new', 'restarted']
    with local_model() as (port, requests):
        for index, phase in enumerate(phases, 1):
            label = f'Thunderbird {channel} {mode} stage {index}/{len(phases)}: {phase}'
            selected = packages['previous' if phase == 'previous' else 'current']
            opts = dict(phase=phase, mode=mode, port=port, profile=str(profile), build=build,
                        ids={key: pkg['id'] for key, pkg in selected.items()})
            with stage(label), thunderbird(root / 'core' / 'thunderbird.exe', profile) as client:
                client.inspect(dict(opts, guard=True))
                if mode == 'upgrade' and phase == 'new':
                    registry(profile, packages['previous'])
                if phase != 'restarted':
                    for pkg in selected.values():
                        check(hashlib.sha256(pkg['path'].read_bytes()).hexdigest() == pkg['sha256'],
                              'downloaded XPI changed before install')
                        reply = client.command('Addon:Install', {'path': str(pkg['path']), 'temporary': False})
                        check(reply in (pkg['id'], {'value': pkg['id']}), 'unexpected installed ID')
                registry(profile, selected)
                result = client.inspect(opts)
                check(result['checks'] == sorted(selected), 'missing add-on assertions')
                expected = [True] if 'assistant' in selected and phase != 'previous' else []
                check(requests == expected, 'unexpected synthetic model requests')
            with stage(label + ' after exit'):
                registry(profile, selected)
            print(f'Confirmed {phase}: package digests, active state, synthetic checks and clean exit', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work', type=Path, required=True)
    parser.add_argument('--build', required=True)
    args = parser.parse_args()
    root = args.work.resolve(strict=True)
    check(sys.platform == 'win32' and os.getenv('HOST_TYPE') == 'github-hosted'
          and os.getenv('GITHUB_ACTIONS') == 'true' and os.getenv('GITHUB_EVENT_NAME') == 'workflow_dispatch'
          and os.getenv('GITHUB_REPOSITORY') == 'borisxxz/thunderbird_account_doctor'
          and os.getenv('GITHUB_REF') == 'refs/heads/main'
          and re.fullmatch('thunderbird-[0-9a-f]{32}', root.name)
          and root.parent.samefile(os.environ['RUNNER_TEMP']), 'requires a fresh hosted Windows job')
    target, channel, mode = (os.environ[k] for k in ('ADDON_TARGET', 'ADDON_CHANNEL', 'TEST_SCENARIO'))
    check(target in ('all', *ADDONS) and channel in ('both', 'github', 'cnb')
          and mode in ('both', 'clean', 'upgrade'), 'invalid workflow selection')
    targets = list(ADDONS) if target == 'all' else [target]
    channels = ['github', 'cnb'] if channel == 'both' else [channel]
    modes = ['clean', 'upgrade'] if mode == 'both' else [mode]
    # Complete all public downloads before executing any add-on.
    downloads = {}
    for site in channels:
        downloads[site] = {
            phase: {key: package(root, key, site, phase) for key in targets}
            for phase in (['previous', 'current'] if 'upgrade' in modes else ['current'])
        }
    print(f'Prepared {len(targets)} add-ons, {len(channels)} channels and {len(modes)} scenarios.')
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf8') as summary:
        summary.write('\nThis job checks permanent local XPI installation with synthetic mail. Scheduled Internet polling is outside its scope.\n')
        for key in targets:
            versions = [ADDONS[key]['current']['version']]
            if 'upgrade' in modes:
                versions.insert(0, ADDONS[key]['previous']['version'])
            summary.write(f'\n- {key} {" → ".join(versions)}')
        summary.write('\n')
    for site in channels:
        for scenario_name in modes:
            scenario(root, site, scenario_name, downloads[site], args.build)
            with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf8') as summary:
                summary.write(f'\n- PASS — {site}, {scenario_name}, {", ".join(targets)}. '
                              'Permanent local XPI installation, identity, digest, functional checks and restart.\n')


if __name__ == '__main__':
    try:
        main()
    except Failure as error:
        sys.exit(f'Acceptance stopped: {error}')
    except Exception as error:
        sys.exit(f'Acceptance stopped: {type(error).__name__}')
