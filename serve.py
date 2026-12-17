"""Open the site on this computer: python serve.py [port]. It answers many requests at once, which the engine asks for when it starts."""
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class Server(ThreadingHTTPServer):
    request_queue_size = 128


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8090
print(f"http://127.0.0.1:{port}/", flush=True)
Server(("127.0.0.1", port), partial(SimpleHTTPRequestHandler, directory=Path(__file__).resolve().parent / "docs")).serve_forever()
