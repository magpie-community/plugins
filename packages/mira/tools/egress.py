#!/usr/bin/env python
"""Egress sidecar: forward one request at a time through curl_cffi.

Node's TLS stack is OpenSSL; the Mira client is Electron, i.e. BoringSSL with
Chrome's ClientHello. The gap is the loudest signal a relay can read, so the
request itself is handed to curl_cffi, which ships the real Chrome
impersonation profiles (cipher order, extensions, ALPN, HTTP/2 settings).

The sidecar is deliberately dumb: it owns no credentials and makes no
decisions. provider.mjs signs the request and passes the finished headers and
body here; this process only decides *how* they travel.

    python tools/egress.py --upstream https://relay.mirasim.ai

It prints {"port": N} on stdout once listening, then serves:

    POST /__fetch
      x-egress-url:         absolute upstream URL
      x-egress-proxy:       optional sticky proxy for this account
      x-egress-impersonate: chrome (default), chrome131, edge101, safari18, ...
      <all other headers>   forwarded verbatim, in order

Responses stream back with the upstream status and headers, chunked when the
upstream did not send a content-length (SSE stays incremental).
"""

from __future__ import annotations

import argparse
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from curl_cffi import requests as creq

UPSTREAM = "https://relay.mirasim.ai"
IMPERSONATE = "chrome"
TIMEOUT = 600

HOP = {
    "host",
    "content-length",
    "connection",
    "keep-alive",
    "transfer-encoding",
    "upgrade",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
}

_sessions: dict[tuple[str, str], creq.Session] = {}
_lock = threading.Lock()


def session_for(proxy: str, impersonate: str) -> creq.Session:
    key = (proxy, impersonate)
    with _lock:
        s = _sessions.get(key)
        if s is None:
            kwargs = {"impersonate": impersonate, "timeout": TIMEOUT}
            if proxy:
                kwargs["proxies"] = {"http": proxy, "https": proxy}
            s = creq.Session(**kwargs)
            _sessions[key] = s
        return s


def body_chunks(resp):
    it = getattr(resp, "iter_content", None)
    if it is not None:
        for chunk in it(chunk_size=65536):
            if chunk:
                yield chunk
        return
    data = resp.content
    if data:
        yield data


def header_items(resp):
    multi = getattr(resp.headers, "multi_items", None)
    if multi is not None:
        return multi()
    return list(resp.headers.items())


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "mira-egress/1"

    def log_message(self, *_args):  # keep stdout clean for the port line
        pass

    def do_GET(self):
        self.dispatch()

    def do_POST(self):
        self.dispatch()

    def do_PUT(self):
        self.dispatch()

    def do_DELETE(self):
        self.dispatch()

    def do_PATCH(self):
        self.dispatch()

    def dispatch(self):
        if self.path == "/healthz":
            self.reply_json(200, {"ok": True, "impersonate": IMPERSONATE, "upstream": UPSTREAM})
            return

        length = int(self.headers.get("content-length") or 0)
        payload = self.rfile.read(length) if length else None
        if payload is None and "chunked" in (self.headers.get("transfer-encoding") or "").lower():
            payload = self.read_chunked()

        url = self.headers.get("x-egress-url") or (UPSTREAM + self.path)
        proxy = self.headers.get("x-egress-proxy") or ""
        impersonate = self.headers.get("x-egress-impersonate") or IMPERSONATE

        headers = [
            (k, v)
            for k, v in self.headers.items()
            if not k.lower().startswith("x-egress-") and k.lower() not in HOP
        ]

        try:
            resp = session_for(proxy, impersonate).request(
                self.command,
                url,
                headers=headers,
                data=payload,
                stream=True,
                allow_redirects=False,
                # The impersonation profile also injects its own browser header
                # set (sec-ch-ua, Sec-Fetch-*, Accept-Language, Priority). The
                # TLS shape is what we came for; the headers are the caller's
                # decision, so nothing is added behind its back.
                default_headers=False,
            )
        except Exception as exc:  # noqa: BLE001 - surfaced to the caller as 502
            self.reply_json(502, {"error": {"message": f"egress: {exc}", "type": "egress"}})
            return

        length_header = resp.headers.get("content-length")
        self.send_response(resp.status_code)
        for name, value in header_items(resp):
            if name.lower() in HOP:
                continue
            self.send_header(name, value)
        if length_header:
            self.send_header("content-length", length_header)
            self.end_headers()
            try:
                for chunk in body_chunks(resp):
                    self.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass
        else:
            self.send_header("transfer-encoding", "chunked")
            self.end_headers()
            try:
                for chunk in body_chunks(resp):
                    self.wfile.write(b"%x\r\n" % len(chunk))
                    self.wfile.write(chunk)
                    self.wfile.write(b"\r\n")
                    self.wfile.flush()
                self.wfile.write(b"0\r\n\r\n")
            except (BrokenPipeError, ConnectionResetError):
                pass

    def read_chunked(self):
        chunks = []
        while True:
            line = self.rfile.readline(65536).strip()
            if not line:
                break
            try:
                size = int(line.split(b";")[0], 16)
            except ValueError:
                break
            if size == 0:
                self.rfile.readline(65536)
                break
            chunks.append(self.rfile.read(size))
            self.rfile.read(2)
        return b"".join(chunks)

    def reply_json(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main(argv):
    global UPSTREAM, IMPERSONATE
    ap = argparse.ArgumentParser()
    ap.add_argument("--upstream", default=UPSTREAM)
    ap.add_argument("--impersonate", default=IMPERSONATE)
    ap.add_argument("--port", type=int, default=0)
    args = ap.parse_args(argv)
    UPSTREAM = args.upstream.rstrip("/")
    IMPERSONATE = args.impersonate

    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    server.daemon_threads = True
    print(json.dumps({"port": server.server_address[1]}), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
