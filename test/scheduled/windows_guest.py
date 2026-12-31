"""Scheduled updates in the disposable QEMU Windows guest. Run from its test CD."""
import argparse
import configparser
from contextlib import contextmanager
import ctypes
import hashlib
import json
from pathlib import Path
import runpy
import socket
import sys
from tempfile import TemporaryDirectory
import time

HERE = Path(__file__).resolve().parent
MEDIA = HERE.parents[1]
PROXY = ('10.0.2.2', 38443)


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def guard():
    # A normal checkout, a host profile and the offline Windows workflow
    # must all fail before creating a directory or launching any process.
    require(sys.platform == 'win32' and sys.maxsize > 2**32 and MEDIA == Path(MEDIA.anchor)
            and ctypes.windll.kernel32.GetDriveTypeW(str(MEDIA)) == 5,
            'requires the read-only test CD in a disposable Windows guest')
    import winreg
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r'HARDWARE\DESCRIPTION\System\BIOS') as bios:
        maker = winreg.QueryValueEx(bios, 'SystemManufacturer')[0]
        product = winreg.QueryValueEx(bios, 'SystemProductName')[0]
    require(maker == 'QEMU' and product in ('Doctor-Update-QA-github', 'Doctor-Update-QA-cnb'),
            'unexpected virtual machine')
    with socket.create_connection(PROXY, timeout=10) as conn, conn.makefile('rb') as stream:
        conn.sendall(b'CONNECT outside.invalid:443 HTTP/1.1\r\n\r\n')
        require(stream.readline(128) == b'HTTP/1.1 403 Forbidden\r\n', 'missing channel filter')
    return product.rsplit('-', 1)[1]


def verify_client(directory, version, pin):
    exe = directory / 'thunderbird.exe'
    require(hashlib.sha256(exe.read_bytes()).hexdigest() == pin['Client'], 'unexpected Windows executable')
    config = configparser.ConfigParser(interpolation=None)
    config.read(directory / 'application.ini', encoding='utf8')
    app = config['App']
    require(app['Name'] == 'Thunderbird' and app['BuildID'] == pin['Build']
            and app['Version'] == version.removesuffix('esr'), 'unexpected Windows build')
    return exe


@contextmanager
def temporary_profile():
    tmp = TemporaryDirectory(prefix='doctor-guest-')
    try:
        yield Path(tmp.name).resolve() / 'profile'
    finally:
        # Windows may briefly keep a handle open after the browser exits.
        for attempt in range(21):
            try:
                tmp.cleanup()
                break
            except PermissionError:
                if attempt == 20:
                    raise RuntimeError('temporary profile still locked') from None
                time.sleep(.25)


def run_client(driver, api, exe, channel):
    # The first cold start from the CD may take longer than the default
    # timer. Never reset it or reuse a profile with an earlier check.
    for attempt in range(2):
        try:
            with temporary_profile() as profile:
                driver['scenario'](channel, api, exe=exe, profile=profile,
                                   previous=MEDIA / 'previous' / (channel + '.xpi'), proxy=PROXY)
            return
        except driver['SetupTimerElapsed'] as exc:
            if attempt:
                raise
            print('Discarded profile,', exc, '- retrying once in a fresh profile', flush=True)
        except api['Failure'] as exc:
            raise RuntimeError(str(exc)) from None


def main():
    channel = guard()
    windows = HERE.parent / 'windows'
    clients = json.loads((windows / 'clients.json').read_bytes())
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--client', choices=clients)
    args = parser.parse_args()
    api = runpy.run_path(str(windows / 'acceptance.py'))
    driver = runpy.run_path(str(HERE / 'driver.py'))
    versions = [args.client] if args.client else list(clients)
    print('Windows x64 guest build', sys.getwindowsversion().build, flush=True)
    for version in versions:
        exe = verify_client(MEDIA / 'clients' / version, version, clients[version])
        run_client(driver, api, exe, channel)
        print('PASS', version, channel, 'scheduled update and clean restart', flush=True)


if __name__ == '__main__':
    try:
        main()
    except RuntimeError as exc:
        sys.exit('Windows scheduled check: ' + str(exc))
    except Exception as exc:
        # No paths, command arguments, signed URLs or browser data in logs.
        sys.exit('Windows scheduled check: ' + type(exc).__name__)
