"""Check the two live update channels without starting Thunderbird or writing to either site."""
import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
release = runpy.run_path(str(HERE / 'release-check.py'))
client = runpy.run_path(str(HERE / 'windows/acceptance.py'))
check = release['check']


def audit(folder):
    addon = client['ADDONS']['doctor']
    check(addon['current']['version'] == release['VERSION'], 'reviewed hashes and manifest versions differ')
    local = json.loads((HERE.parent / 'updates-cnb.json').read_bytes())
    check(local == release['update']('cnb'), 'local CNB feed does not advertise this version')

    # package() checks the feed before downloading a fixed, reviewed URL. It also
    # checks the pinned digest, ID, permissions, version and update channel.
    contents = {}
    for channel in ('github', 'cnb'):
        package = client['package'](folder, 'doctor', channel, 'current')
        data = package['path'].read_bytes()
        contents[channel] = release['verify'](data, channel)
        base = release['GITHUB'] + '/' if channel == 'github' else release['BASE']
        prefix = base + 'releases/download/' + release['TAG'] + '/'
        name = release['STEM'] + ('.zip' if channel == 'github' else '-cnb.zip')
        check(client['download'](prefix + name) == data, name + ' differs from XPI')
    check(contents['github'] == contents['cnb'], 'runtime files differ across channels')

    # Independently built archives can have different ZIP timestamps.
    url = release['GITHUB'] + '/releases/download/' + release['TAG'] + '/' + release['asset']('cnb')
    mirror = release['verify'](client['download'](url), 'cnb')
    check(mirror == contents['cnb'], 'GitHub-hosted CNB build differs from CNB')


if __name__ == '__main__':
    with TemporaryDirectory(prefix='doctor-public-') as tmp:
        audit(Path(tmp))
    print('Verified both public feeds, three XPI packages and two ZIP files.')
