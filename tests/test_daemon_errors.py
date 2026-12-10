import json
import os
import socket
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from test_rate_limit import load_client_module


class FakeClient:
    def __init__(self, _cdp_url):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def send_prompt(self, *_args, **_kwargs):
        raise ValueError("unexpected page data")


def ask(path, request):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        connection.connect(str(path))
        connection.sendall(json.dumps(request).encode())
        connection.shutdown(socket.SHUT_WR)
        data = b""
        while chunk := connection.recv(65536):
            data += chunk
    return [json.loads(line) for line in data.decode().splitlines() if line.strip()]


class DaemonErrorTests(unittest.TestCase):
    def test_an_unexpected_error_is_reported_and_the_daemon_keeps_serving(self):
        app = load_client_module()
        with tempfile.TemporaryDirectory(dir="/tmp") as directory:
            path = Path(directory) / "daemon.sock"
            with patch.dict(os.environ, {"XDG_DATA_HOME": str(Path(directory) / "data")}), \
                 patch.object(app, "ChatGPTWebClient", FakeClient), \
                 patch.object(app, "handle_daemon_command", return_value=({"pong": True}, False)), \
                 patch.object(app.signal, "signal"):  # only allowed on the main thread
                thread = threading.Thread(target=app.run_daemon, args=(path, "http://127.0.0.1:1"), daemon=True)
                thread.start()
                for _ in range(100):
                    if path.exists():
                        break
                    time.sleep(0.02)
                reply = ask(path, {"command": "send_stream", "conversation_id": None, "prompt": "hi"})
                self.assertEqual(reply[-1]["ok"], False)
                self.assertIn("unexpected page data", reply[-1]["error"])
                self.assertTrue(thread.is_alive(), "daemon exited after one failed request")
                self.assertEqual(ask(path, {"command": "ping"})[-1], {"ok": True, "result": {"pong": True}})
                # The failure is recorded for later diagnosis, without the prompt.
                log = (Path(directory) / "data" / "chatgpt-web" / "daemon.log").read_text()
                self.assertIn("send_stream", log)
                self.assertIn("unexpected ValueError: unexpected page data", log)
                self.assertNotIn("hi", log.split("send_stream", 1)[1].split("unexpected", 1)[0])


if __name__ == "__main__":
    unittest.main()


class BusyDaemonTests(unittest.TestCase):
    def test_a_busy_daemon_is_waited_for_not_reported_as_failed_to_start(self):
        # A daemon holds the lock but is still finishing a long request, so the
        # first ping gets no answer. A second daemon then exits at once (lock
        # taken); that must not read as "daemon failed to start".
        app = load_client_module()
        with tempfile.TemporaryDirectory(dir="/tmp") as directory:
            path = Path(directory) / "daemon.sock"
            lock = open(path.with_suffix(".lock"), "a+")
            app.fcntl.flock(lock, app.fcntl.LOCK_EX | app.fcntl.LOCK_NB)

            def serve_when_free():
                time.sleep(0.5)  # the long request finishes
                with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
                    server.bind(str(path))
                    server.listen(8)
                    connection, _ = server.accept()
                    with connection:
                        app.receive_json(connection)
                        app.send_json(connection, {"ok": True, "result": {"ready": True}})

            threading.Thread(target=serve_when_free, daemon=True).start()
            exited = type("Exited", (), {"poll": lambda self: 0, "terminate": lambda self: None})()
            try:
                with patch.object(app.subprocess, "Popen", return_value=exited):
                    app.ensure_daemon(path, "http://127.0.0.1:1")
            finally:
                lock.close()
