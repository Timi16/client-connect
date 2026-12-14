#!/usr/bin/env python3
"""Per-tenant installer builder.

A tiny HTTP service on the internal network. The dashboard asks it to build the
Windows installer for one user's device group; the result is cached per tenant
and served by MeshCentral at /get/<token>/ClientConnect.msi. Builds are
serialised (wixl works in a fixed directory) and rebuilt when the server address,
the group, or the dashboard URL changes.
"""
import json
import os
import re
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

OUT = "/out"
SRC = "/src"
PORT = 8099
TOKEN_RE = re.compile(r"^[a-f0-9]{16,64}$")
MESHID_RE = re.compile(r"^mesh//[A-Za-z0-9@$]+$")
APP_RE = re.compile(r"^https?://[A-Za-z0-9.\-]+(:[0-9]+)?/?$")
_lock = threading.Lock()


def _read(path):
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return None


def _msi(token):
    return os.path.join(OUT, token, "ClientConnect.msi")


def _stamp(token):
    return os.path.join(OUT, token, ".stamp")


def build(meshid, token, app_url):
    """Returns (ready: bool, detail: str). Cached when the stamp still matches."""
    host = os.environ.get("MESH_HOST", "")
    want = f"{meshid}|{host}|{app_url}"
    if os.path.exists(_msi(token)) and _read(_stamp(token)) == want:
        return True, "cached"
    with _lock:
        if os.path.exists(_msi(token)) and _read(_stamp(token)) == want:
            return True, "cached"
        env = dict(os.environ, MESH_GROUP_ID=meshid, INSTALL_TOKEN=token, MESH_HOST=host, CC_APP_URL=app_url)
        proc = subprocess.run(["sh", "build.sh"], cwd=SRC, env=env,
                              capture_output=True, text=True)
        if proc.returncode != 0 or not os.path.exists(_msi(token)):
            return False, (proc.stderr or proc.stdout or "build failed").strip()[-400:]
        with open(_stamp(token), "w") as f:
            f.write(want)
        return True, "built"


class Handler(BaseHTTPRequestHandler):
    def _json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            return self._json(200, {"ok": True})
        self._json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/build":
            return self._json(404, {"error": "not found"})
        try:
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length) or b"{}")
        except (ValueError, TypeError):
            return self._json(400, {"error": "bad request"})
        meshid, token = str(data.get("meshid", "")), str(data.get("token", ""))
        app_url = str(data.get("appUrl", "")).rstrip("/")
        if not MESHID_RE.match(meshid) or not TOKEN_RE.match(token):
            return self._json(400, {"error": "invalid meshid or token"})
        if not APP_RE.match(app_url):
            return self._json(400, {"error": "invalid appUrl"})
        try:
            ready, detail = build(meshid, token, app_url)
        except Exception as exc:  # noqa: BLE001 - report, don't crash the server
            return self._json(500, {"ready": False, "error": str(exc)[:400]})
        return self._json(200 if ready else 500, {"ready": ready, "detail": detail})

    def log_message(self, *args):
        pass  # quiet


if __name__ == "__main__":
    print(f"Installer builder listening on :{PORT}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
