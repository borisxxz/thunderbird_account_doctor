"""Boot an already prepared, disposable Windows QA image with one update channel."""
import argparse
import json
import os
from pathlib import Path
import runpy
import shutil
import signal
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent


def valid_images(disk, cd):
    if not disk.is_file() or not cd.is_file() or disk.samefile(cd):
        return False
    with disk.open('rb') as image:
        # An overlay could refer to files outside the supplied test disk.
        header = image.read(20)
        if header[:4] != b'QFI\xfb' or header[8:20] != bytes(12):
            return False
    with cd.open('rb') as image:
        image.seek(16 * 2048)
        descriptor = image.read(72)
    return descriptor[:7] == b'\x01CD001\x01' and descriptor[40:72].rstrip() == b'DOCTORQA'


def passed(lines, versions, channel):
    expected = [f'PASS {v} {channel} scheduled update and clean restart' for v in versions]
    return (bool(expected) and sum(line.startswith('Windows x64 guest build ') for line in lines) == 1
            and not any(line.startswith('Windows scheduled check:') for line in lines)
            and [line for line in lines if line.startswith('PASS ')] == expected)


def qemu(channel):
    if channel not in ('github', 'cnb'):
        raise ValueError('unknown channel')
    return [
        '/tools/usr/bin/qemu-system-x86_64', '-nodefaults', '-no-user-config',
        '-machine', 'pc,accel=kvm', '-cpu', 'host', '-m', '3072', '-smp', '2',
        '-L', '/tools/usr/share/seabios', '-L', '/tools/usr/share/qemu',
        '-smbios', 'type=1,manufacturer=QEMU,product=Doctor-Update-QA-' + channel,
        '-rtc', 'base=utc', '-boot', 'order=c,strict=on', '-no-reboot',
        '-drive', 'if=ide,index=0,format=qcow2,file=/input/system.qcow2,snapshot=on',
        '-drive', 'if=ide,index=2,media=cdrom,format=raw,file=/input/suite.iso,readonly=on',
        '-netdev', 'user,id=nat,ipv6=off', '-device', 'e1000,netdev=nat,romfile=',
        '-device', 'VGA', '-display', 'none', '-vnc', 'unix:/state/console',
        '-serial', 'file:/state/guest.log', '-parallel', 'none',
        '-sandbox', 'on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny',
    ]


def command(sandbox, suite, state, deps, disk, cd, channel):
    cmd = sandbox() + [
        '--dev-bind', '/dev/kvm', '/dev/kvm', '--ro-bind', suite, '/suite',
        '--ro-bind', disk, '/input/system.qcow2', '--ro-bind', cd, '/input/suite.iso',
        '--bind', state, '/state', '--setenv', 'TMPDIR', '/state',
        '--setenv', 'PATH', '/bin', '--setenv', 'HOME', '/tmp',
    ]
    for name in ('usr/bin/qemu-system-x86_64', 'usr/share/seabios', 'usr/share/qemu'):
        cmd.extend(['--ro-bind', deps / name, '/tools/' + name])
    libraries = []
    for name in ('usr/lib/x86_64-linux-gnu', 'lib/x86_64-linux-gnu'):
        if (deps / name).is_dir():
            cmd.extend(['--ro-bind', deps / name, '/tools/' + name])
            libraries.append('/tools/' + name)
    return cmd + ['--setenv', 'LD_LIBRARY_PATH', ':'.join(libraries),
                  '--setenv', 'QEMU_MODULE_DIR', '/tools/usr/lib/x86_64-linux-gnu/qemu',
                  '--chdir', '/tmp', '--', '/bin/python3', '-I', '-B', '/suite/windows_vm.py', channel]


def inside():
    # QEMU user networking can only reach this namespace's loopback adapter.
    if os.getuid() != 1000 or socket.if_nameindex() != [(1, 'lo')]:
        sys.exit('missing private network namespace')
    bridge = runpy.run_path('/suite/bridge.py')
    with bridge['loopback'](38443):
        subprocess.run(qemu(sys.argv[1]), stdin=subprocess.DEVNULL, check=True)


def main():
    host = runpy.run_path(str(HERE / 'run.py'))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('disk', type=Path, help='standalone disposable Windows qcow2, no personal data')
    parser.add_argument('cd', type=Path, help='read-only test suite ISO')
    parser.add_argument('channel', choices=host['HOSTS'])
    parser.add_argument('--deps', type=Path, default=Path('/'), help='root of unpacked QEMU packages')
    args = parser.parse_args()
    if sys.platform != 'linux' or not Path('/dev/kvm').is_char_device():
        parser.error('requires Linux with KVM')
    disk, cd = args.disk.resolve(strict=True), args.cd.resolve(strict=True)
    if not valid_images(disk, cd):
        parser.error('expected a standalone qcow2 disk and a DOCTORQA test CD')
    proxy = host['proxy_address'](os.getenv('https_proxy') or os.getenv('HTTPS_PROXY'))
    with TemporaryDirectory(prefix='doctor-vm-', dir='/tmp') as tmp:
        suite, state = Path(tmp) / 'suite', Path(tmp) / 'state'
        suite.mkdir()
        state.mkdir()
        for name in ('windows_vm.py', 'bridge.py'):
            shutil.copyfile(HERE / name, suite / name)
        cmd = command(host['isolated']['sandbox'], suite, state, args.deps.resolve(strict=True),
                      disk, cd, args.channel)
        print('Private VNC socket and guest.log in', state, flush=True)
        with host['gateway'](suite, args.channel, proxy):
            subprocess.run(cmd, env={'PATH': '/usr/bin:/bin'}, stdin=subprocess.DEVNULL,
                           timeout=1200, check=True)
        # Never accept a truncated log or splice together partial attempts.
        with (state / 'guest.log').open('rb') as stream:
            lines = stream.read(65536).decode('ascii').splitlines()
            if stream.read(1):
                sys.exit('Windows guest log too long')
        for line in lines:
            if line.isprintable():
                print(line)
        versions = json.loads((HERE.parent / 'windows' / 'clients.json').read_bytes())
        if not passed(lines, versions, args.channel):
            sys.exit('Windows scheduled check incomplete')


if __name__ == '__main__':
    try:
        if HERE == Path('/suite'):
            inside()
        else:
            # Unwind the gateway and the disposable layer on external termination.
            signal.signal(signal.SIGTERM, signal.default_int_handler)
            main()
    except KeyboardInterrupt:
        sys.exit('Windows VM interrupted')
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        sys.exit('Windows VM: ' + type(exc).__name__)
