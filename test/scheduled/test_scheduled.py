"""Offline checks of scheduled-update evidence and channel isolation."""
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest

HERE = Path(__file__).resolve().parent
HOST = runpy.run_path(str(HERE / 'run.py'))
CLIENT = runpy.run_path(str(HERE / 'driver.py'))
VERIFY = CLIENT['verify_schedule']
STAMP = 1798728154


def trace():
    # The manager can finish the check before the XPI finishes installing.
    base = STAMP * 1000
    return [
        ['ready', base - 25000, 0],
        ['timer', base, STAMP],
        [CLIENT['START'], base + 2, STAMP],
        ['feed', base + 122, 0],
        ['feed-response', base + 2049, 200],
        ['xpi', base + 3813, 0],
        [CLIENT['COMPLETE'], base + 3814, STAMP],
        ['xpi-response', base + 4970, 200],
        ['installed', base + 5601, 0],
    ]


class ScheduledTests(unittest.TestCase):
    def test_timer_and_install_are_both_required(self):
        VERIFY(trace(), STAMP)
        for index in range(len(trace())):
            events = trace()
            removed = events.pop(index)
            with self.subTest(event=removed[0]), self.assertRaises(RuntimeError):
                VERIFY(events, STAMP)

    def test_rejects_mismatched_timestamps(self):
        for index in (0, 1, 2, 6):
            events = trace()
            events[index][-1] += 1
            with self.subTest(index=index), self.assertRaises(RuntimeError):
                VERIFY(events, STAMP)
        with self.assertRaises(RuntimeError):
            VERIFY(trace(), STAMP + 1)

    def test_manual_check_or_failed_download_cannot_pass(self):
        before_timer = trace()
        before_timer.insert(1, before_timer.pop(3))
        duplicate = trace() + [trace()[3]]
        failed = trace()
        failed[7][2] = 403
        redirect = trace()
        redirect[4][2] = 302
        for events in (before_timer, duplicate, failed, redirect):
            with self.assertRaises(RuntimeError):
                VERIFY(events, STAMP)

    def test_allow_only_selected_channel_and_tls_port(self):
        for channel in ('github', 'cnb'):
            destination = HOST['destination']
            for host in HOST['HOSTS'][channel]:
                request = f'CONNECT {host}:443 HTTP/1.1\r\n'.encode()
                self.assertEqual(destination(request, channel), host)
                other = 'cnb' if channel == 'github' else 'github'
                self.assertIsNone(destination(request, other))
                for bad in (request.replace(b'443', b'80'), request.replace(b':443', b'.invalid:443'),
                            request.replace(b'CONNECT', b'GET'), b'CONNECT localhost:443 HTTP/1.1\r\n'):
                    self.assertIsNone(destination(bad, channel))

    def test_proxy_cannot_supply_credentials_or_a_remote_host(self):
        proxy = HOST['proxy_address']
        self.assertIsNone(proxy(''))
        self.assertEqual(proxy('http://127.0.0.1:3128'), ('127.0.0.1', 3128))
        for url in ('https://127.0.0.1:3128', 'http://user@127.0.0.1:3128',
                    'http://example.invalid:3128', 'http://127.0.0.1:3128/path'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                proxy(url)

    def test_unreviewed_package_and_direct_launch_are_rejected(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            with self.assertRaisesRegex(ValueError, 'unreviewed'):
                HOST['stage'](folder, 'github', HERE / 'client.js')
            self.assertFalse((folder / 'previous.xpi').exists())
        with self.assertRaisesRegex(RuntimeError, 'fresh namespace'):
            CLIENT['main']()


if __name__ == '__main__':
    unittest.main()
