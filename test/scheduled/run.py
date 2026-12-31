"""Observe a scheduled update of a reviewed Account Doctor XPI on Linux."""
import argparse
import hashlib
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import runpy
import socket
import socketserver
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
isolated = runpy.run_path(str(HERE.parent / 'isolated.py'))
bridge = runpy.run_path(str(HERE / 'bridge.py'))
HOSTS = {'github': ('github.com', 'release-assets.githubusercontent.com'),
         'cnb': ('cnb.cool', 'asset.cnb.cool')}


class InputError(ValueError):
    """A fixed setup diagnostic without filesystem paths or proxy credentials."""


def proxy_address(url):
    if not url:
        return None
    proxy = urlsplit(url)
    if (proxy.scheme != 'http' or proxy.hostname != '127.0.0.1' or not proxy.port
            or proxy.username is not None or proxy.password is not None
            or proxy.path not in ('', '/') or proxy.query or proxy.fragment):
        raise InputError('expected an unauthenticated loopback HTTP proxy or no proxy')
    return proxy.hostname, proxy.port


def destination(line, channel):
    for host in HOSTS[channel]:
        for version in ('1.0', '1.1'):
            if line == f'CONNECT {host}:443 HTTP/{version}\r\n'.encode('ascii'):
                return host
    return None


def gateway(directory, channel, proxy):
    class Tunnel(socketserver.StreamRequestHandler):
        def handle(self):
            self.connection.settimeout(25)
            try:
                host = destination(self.rfile.readline(4096), channel)
                # Discard the client's proxy headers. Only the fixed hostname
                # and port are passed upstream. Never decrypt or replay TLS.
                for _ in range(64):
                    if self.rfile.readline(4096) == b'\r\n':
                        break
                else:
                    return
                if not host:
                    self.wfile.write(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
                    return
                if proxy:
                    upstream = HTTPConnection(*proxy, timeout=25)
                    upstream.set_tunnel(host, 443)
                    upstream.connect()
                    conn = upstream.sock
                else:
                    conn = socket.create_connection((host, 443), timeout=25)
                with conn:
                    self.wfile.write(b'HTTP/1.1 200 Connection Established\r\n\r\n')
                    bridge['forward'](self.connection, conn)
            except (OSError, HTTPException):
                pass

    return bridge['serve'](socketserver.ThreadingUnixStreamServer(str(directory / 'https.sock'), Tunnel))


def stage(directory, channel, previous):
    isolated['stage'](directory, HERE, ('driver.py', 'client.js', 'bridge.py'))
    reviewed = json.loads((directory / 'addons.json').read_bytes())['doctor']['previous']
    data = previous.read_bytes()
    if hashlib.sha256(data).hexdigest() != reviewed[channel]:
        raise InputError('wrong channel or unreviewed previous XPI')
    (directory / 'previous.xpi').write_bytes(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('client', type=Path, help='extracted Linux Thunderbird directory')
    parser.add_argument('channel', choices=HOSTS)
    parser.add_argument('previous', type=Path, help='the pinned previous XPI for this channel')
    parser.add_argument('--deps', type=Path, default=Path('/'), help='root of extracted runtime libraries')
    args = parser.parse_args()
    client = args.client.resolve(strict=True)
    if sys.platform != 'linux' or not all((client / name).is_file() for name in
                                           ('thunderbird', 'application.ini', 'omni.ja')):
        parser.error('use an extracted Thunderbird build on Linux')
    proxy = proxy_address(os.environ.get('https_proxy') or os.environ.get('HTTPS_PROXY'))
    with TemporaryDirectory(prefix='doctor-scheduled-') as tmp:
        directory = Path(tmp)
        stage(directory, args.channel, args.previous)
        cmd = isolated['command'](directory, client, args.deps.resolve(strict=True))
        with gateway(directory, args.channel, proxy):
            subprocess.run([*cmd, args.channel], env={'PATH': '/usr/bin:/bin'},
                           stdin=subprocess.DEVNULL, timeout=330, check=True)


if __name__ == '__main__':
    try:
        main()
    except InputError as exc:
        sys.exit('Scheduled update test failed: ' + str(exc))
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        sys.exit('Scheduled update test failed: ' + type(exc).__name__)
