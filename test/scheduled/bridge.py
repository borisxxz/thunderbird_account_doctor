"""Transport across the private network namespace. TLS stays with Thunderbird."""
from contextlib import contextmanager
import select
import socket
import socketserver
import threading


def forward(left, right):
    while True:
        ready, _, _ = select.select([left, right], [], [], 75)
        if not ready:
            return
        for src in ready:
            data = src.recv(65536)
            if not data:
                return
            (right if src is left else left).sendall(data)


@contextmanager
def serve(server):
    with server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield server
        finally:
            server.shutdown()
            worker.join(timeout=5)


def loopback(port=0):
    # A namespace-local port. The host independently validates CONNECT.
    class Adapter(socketserver.BaseRequestHandler):
        def handle(self):
            try:
                with socket.socket(socket.AF_UNIX) as upstream:
                    upstream.connect('/suite/https.sock')
                    forward(self.request, upstream)
            except OSError:
                pass

    return serve(socketserver.ThreadingTCPServer(('127.0.0.1', port), Adapter))
