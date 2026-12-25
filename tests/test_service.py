"""The launchd job that service.py writes, without starting or stopping anything."""
import plistlib
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from loupe_core.server import service
from loupe_core.server.service import LABEL, agent


class AgentTest(unittest.TestCase):
    def job(self, environ=None):
        return agent("/venv/bin/python", "/checkout", 8788, "/logs/Loupe.log", environ or {})

    def test_runs_the_checkout_server_with_the_installing_python_and_port(self):
        job = self.job()
        self.assertEqual(job["ProgramArguments"], ["/venv/bin/python", "/checkout/server.py", "--port", "8788"])
        self.assertEqual(job["WorkingDirectory"], "/checkout")
        self.assertEqual(job["Label"], LABEL)

    def test_starts_at_login_and_restarts_after_a_crash(self):
        job = self.job()
        self.assertIs(job["RunAtLoad"], True)
        self.assertIs(job["KeepAlive"], True)

    def test_copies_loupe_settings_but_not_the_hugging_face_token(self):
        job = self.job({"LOUPE_DATA_DIR": "/data", "LOUPE_CATALOG": "", "HF_TOKEN": "secret", "HOME": "/home/me"})
        self.assertEqual(job["EnvironmentVariables"], {"PYTHONUNBUFFERED": "1", "LOUPE_DATA_DIR": "/data"})

    def test_copies_the_path_and_aws_profile_that_s3_locations_need_but_not_the_access_keys(self):
        job = self.job({"PATH": "/opt/homebrew/bin:/usr/bin", "AWS_PROFILE": "work", "AWS_DEFAULT_REGION": "us-east-1",
                        "AWS_ACCESS_KEY_ID": "id", "AWS_SECRET_ACCESS_KEY": "secret", "AWS_SESSION_TOKEN": "token"})
        self.assertEqual(job["EnvironmentVariables"], {"PYTHONUNBUFFERED": "1", "PATH": "/opt/homebrew/bin:/usr/bin",
                                                       "AWS_PROFILE": "work", "AWS_DEFAULT_REGION": "us-east-1"})

    def test_is_a_valid_property_list(self):
        self.assertEqual(plistlib.loads(plistlib.dumps(self.job())), self.job())


class InstallTest(unittest.TestCase):
    def setUp(self):
        # Every service, socket, HTTP, and subprocess effect is mocked.
        self.stop = self.mock("stop")
        self.listening = self.mock("listening", return_value=False)
        self.launchctl = self.mock("launchctl", return_value=SimpleNamespace(returncode=0, stderr=""))
        self.answering = self.mock("answering", return_value=True)
        self.mock("subprocess.run", side_effect=AssertionError("No real subprocesses"))
        self.mock("socket.socket", side_effect=AssertionError("No real sockets"))
        self.mock("time.sleep", side_effect=AssertionError("No waits"))
        self.plist, self.log = Mock(), Mock()
        self.plist.read_bytes.return_value = plistlib.dumps(agent("/python", "/checkout", 8787, "/log", {}))

    def mock(self, name, **kwargs):
        patcher = patch("loupe_core.server.service." + name, **kwargs)
        self.addCleanup(patcher.stop)
        return patcher.start()

    def assert_untouched(self):
        self.stop.assert_not_called()
        self.launchctl.assert_not_called()
        self.answering.assert_not_called()
        self.plist.write_bytes.assert_not_called()
        self.plist.parent.mkdir.assert_not_called()
        self.log.parent.mkdir.assert_not_called()

    def test_an_occupied_alternate_port_preserves_the_existing_service(self):
        self.listening.return_value = True
        with self.assertRaisesRegex(SystemExit, "Port 8788 is already in use"):
            service.install(8788, self.plist, self.log)
        self.assert_untouched()

    def test_invalid_ports_preserve_the_existing_service(self):
        for port in [0, -1, 65536, 10**20]:
            with self.subTest(port=port), self.assertRaisesRegex(SystemExit, "between 1 and 65535"):
                service.install(port, self.plist, self.log)
        self.listening.assert_not_called()
        self.assert_untouched()

    def test_missing_or_unreadable_job_configuration_still_checks_the_port_first(self):
        self.listening.return_value = True
        for error in [FileNotFoundError(), OSError("synthetic unreadable file")]:
            self.plist.read_bytes.side_effect = error
            with self.subTest(error=type(error).__name__), self.assertRaisesRegex(SystemExit, "already in use"):
                service.install(8788, self.plist, self.log)
        self.assert_untouched()

    def test_same_port_reinstall_checks_availability_after_stopping(self):
        calls = Mock()
        calls.attach_mock(self.stop, "stop")
        calls.attach_mock(self.listening, "listening")
        service.install(8787, self.plist, self.log)
        self.assertEqual([call[0] for call in calls.mock_calls], ["stop", "listening"])
        self.launchctl.assert_called_once()
        self.plist.write_bytes.assert_called_once()

    def test_invalid_job_options_do_not_stop_the_existing_service(self):
        with patch("loupe_core.server.service.agent", return_value={"invalid": object()}), self.assertRaises(TypeError):
            service.install(8788, self.plist, self.log)
        self.assert_untouched()

    def test_available_alternate_port_is_checked_before_and_after_stopping(self):
        calls = Mock()
        calls.attach_mock(self.stop, "stop")
        calls.attach_mock(self.listening, "listening")
        service.install(8788, self.plist, self.log)
        self.assertEqual([call[0] for call in calls.mock_calls], ["listening", "stop", "listening"])
        self.launchctl.assert_called_once()
        self.assertEqual(plistlib.loads(self.plist.write_bytes.call_args.args[0])["ProgramArguments"][-1], "8788")


class AnsweringTest(unittest.TestCase):
    def test_the_local_probe_skips_the_proxy_that_http_proxy_names(self):
        import os
        import socket
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        class Meta(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200 if self.path == "/api/meta" else 404)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")

            def log_message(self, format, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Meta)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        # A port nothing listens on stands in for a proxy that cannot reach this computer's loopback address.
        with socket.socket() as closed:
            closed.bind(("127.0.0.1", 0))
            proxy = f"http://127.0.0.1:{closed.getsockname()[1]}"
        environ = {"http_proxy": proxy, "HTTP_PROXY": proxy, "no_proxy": "", "NO_PROXY": ""}
        with patch.dict(os.environ, environ):
            self.assertTrue(service.answering(f"http://127.0.0.1:{server.server_port}"))


if __name__ == "__main__":
    unittest.main()
