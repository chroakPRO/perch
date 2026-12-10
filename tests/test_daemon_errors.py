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
