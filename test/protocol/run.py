"""Run this checkout against a private Thunderbird and Dovecot 2.3 on Linux."""
import argparse
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
isolated = runpy.run_path(str(HERE.parent / 'isolated.py'))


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
    isolated['stage'](directory, HERE, ('driver.py', 'client.js', 'dovecot.conf'))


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
        subprocess.run(isolated['command'](directory, client, args.deps.resolve(strict=True), dovecot=True),
                       env={'PATH': '/usr/bin:/bin'}, stdin=subprocess.DEVNULL,
                       timeout=210, check=True)


if __name__ == '__main__':
    try:
        main()
    except (OSError, subprocess.SubprocessError) as exc:
        sys.exit('Isolated protocol test failed: ' + type(exc).__name__)
