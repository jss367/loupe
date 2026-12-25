"""The base of Loupe's request handler: how a response is encoded and sent, the check that a request is local, and
the request log. The route groups build on it, and app.make_handler joins them into one handler class."""
import contextlib
import json
import math
import re
import time
import traceback
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, unquote, urlparse

from loupe_core.server.state import ServerState

LONE_SURROGATE = re.compile("[\ud800-\udfff]")


def finite(value):
    """The value with null in place of each NaN and Infinity."""
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {key: finite(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [finite(item) for item in value]
    return value


def json_bytes(body):
    """A response body as UTF-8 JSON that JSON.parse accepts, whatever the data holds. Text cut in the middle of an
    emoji ends in half of a surrogate pair, which UTF-8 cannot encode. It is written as its \\uXXXX escape, and
    JSON.parse reads that back as the same half. NaN and Infinity are not JSON. Files that hold them are refused
    when they open, and a body that still holds one is sent with null in its place."""
    try:
        text = json.dumps(body, ensure_ascii=False, allow_nan=False)
    except ValueError:
        text = json.dumps(finite(body), ensure_ascii=False, allow_nan=False)
    return text.encode("utf-8", "backslashreplace")


def page_bytes(page):
    """An HTML page as UTF-8. Half of a surrogate pair in text from the data becomes U+FFFD, as a browser draws it."""
    return LONE_SURROGATE.sub("�", page).encode()


class BaseHandler(BaseHTTPRequestHandler):
    server: HTTPServer  # Loupe always serves its handler from an HTTPServer, which has a port.
    started: float  # Set by parse_request before any response is sent.
    detail: dict = {}
    responded = False  # Set by send, so an error after the response started is not answered twice.
    state: ServerState  # Set by make_handler on the handler class it returns, so every request shares it.

    def parse_request(self):
        self.started = time.monotonic()
        return super().parse_request()

    def handle_one_request(self):
        self.responded = False
        try:
            super().handle_one_request()
        except ConnectionError:  # The browser gave up on the request, as when a tab closes.
            raise
        except Exception as exc:
            # The traceback still reaches the terminal; the log keeps it next to the requests around it.
            if self.state.log:
                self.state.log("exception", method=getattr(self, "command", None), path=getattr(self, "path", None),
                               traceback=traceback.format_exc())
            if not getattr(self, "command", None) or self.responded:
                raise
            # Input a route knows to be bad gets a 400 there. Anything else still gets an answer, so the page
            # can show an error instead of a dropped connection. The traceback is printed first, as the server
            # would print it for an error it was left to handle.
            traceback.print_exc()
            self.close_connection = True
            with contextlib.suppress(OSError):
                self.send({"error": f"Loupe hit an unexpected error ({type(exc).__name__}: {exc}). "
                                    "The terminal running Loupe shows the details."}, 500, quiet=True)

    def send(self, body, status=200, mime="application/json; charset=utf-8", quiet=False, *, allow_embedding=False):
        encoded = body if isinstance(body, bytes) else json_bytes(body)
        self.responded = True
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        ancestors = "'self'" if allow_embedding else "'none'"
        self.send_header("Content-Security-Policy", f"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https: http:; frame-ancestors {ancestors}")
        self.end_headers()
        self.wfile.write(encoded)
        if self.state.log and not quiet:
            parsed = urlparse(self.path)
            query = {key: values[0] if len(values) == 1 else values for key, values in parse_qs(parsed.query).items()}
            error = body.get("error") if isinstance(body, dict) else None
            self.state.log("request", method=self.command, path=unquote(parsed.path), **({"query": query} if query else {}),
                           **self.detail, status=status, ms=round((time.monotonic() - self.started) * 1000),
                           **({"error": error} if error else {}))

    def local_request(self):
        """Reject cross-origin requests, including browser DNS rebinding; sends the error."""
        if self.headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none"):
            self.send({"error": "Local same-origin requests only"}, 403)
            return False
        allowed_hosts = {
                f"127.0.0.1:{self.server.server_port}",
                f"localhost:{self.server.server_port}"}
        if self.server.server_port == 80:
            allowed_hosts.update({"127.0.0.1", "localhost"})
        if self.headers.get("Host") not in allowed_hosts:
            self.send({"error": "Invalid local host"}, 403)
            return False
        return True

    def log_message(self, format, *args):
        pass
