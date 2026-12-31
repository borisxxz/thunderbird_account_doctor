"""Portable fixture checks. No Thunderbird, Dovecot or network required."""
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
DRIVER = runpy.run_path(str(HERE / 'driver.py'))
RUNNER = runpy.run_path(str(HERE / 'run.py'))
LOGIN = 'pop3-login: Info: Login: user=<qa-pop>, method=PLAIN\n'
EXIT = 'pop3(qa-pop)<1>: Info: Disconnected: Logged out top=0/0, retr=0/0, del=0/2, size=400\n'


class ProtocolChecks(unittest.TestCase):
    def test_xpi_matches_release_files(self):
        verify = runpy.run_path(str(HERE.parent / 'release-check.py'))['verify']
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            RUNNER['stage'](folder)
            verify((folder / 'doctor.xpi').read_bytes(), 'github')

    def test_driver_refuses_the_checkout(self):
        with self.assertRaisesRegex(RuntimeError, 'fresh namespace'):
            DRIVER['main']()

    def test_login_only(self):
        for sessions in range(4):
            with patch.object(Path, 'read_text', return_value=(LOGIN + EXIT) * sessions):
                DRIVER['verify_pop3'](sessions)

    def test_rejects_missing_extra_or_wrong_sessions(self):
        good = LOGIN + EXIT
        other = good.replace('qa-pop', 'qa-imap')
        for log in ('', LOGIN, EXIT, good * 2, other, good + other, good + 'Error:', good + 'Fatal:'):
            with self.subTest(log=log), patch.object(Path, 'read_text', return_value=log):
                with self.assertRaises(RuntimeError):
                    DRIVER['verify_pop3'](1)

    def test_rejects_mail_access_and_missing_messages(self):
        for old, new in [('top=0/0', 'top=1/32'), ('retr=0/0', 'retr=1/200'),
                         ('del=0/2', 'del=1/2'), ('del=0/2', 'del=0/1')]:
            with self.subTest(new=new), patch.object(Path, 'read_text', return_value=LOGIN + EXIT.replace(old, new)):
                with self.assertRaisesRegex(RuntimeError, 'POP3 read or deleted mail'):
                    DRIVER['verify_pop3'](1)


if __name__ == '__main__':
    unittest.main()
