"""BlackTech-CCTV PTZ API: a tiny HTTP server on 127.0.0.1 that turns the Xiaomi camera over MIoT.

Reached only through Cloudflare Tunnel (cloudflared checks the Access token) and the BlackTech-CCTV
Worker, which also sends X-CCTV-Token. Settings come from home/.env (see .env.example).

    GET  /ptz/status  -> {"available": bool, "reason": str}
    POST /ptz/move    {"direction": "left"|"right"|"up"|"down"|"stop"}
"""

import hmac
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOST, PORT = "127.0.0.1", 8788
ENV_FILE = Path(__file__).resolve().parent.parent / ".env"


def load_env(path):
    env = {}
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return {**env, **{k: v for k, v in os.environ.items() if k in env}}


def parse_values(raw):
    out = {}
    for pair in raw.split(","):
        if ":" in pair:
            k, v = pair.split(":", 1)
            v = v.strip()
            out[k.strip()] = int(v) if v.lstrip("-").isdigit() else v
    return out


class Camera:
    def __init__(self, cfg):
        self.cfg = cfg
        self.values = parse_values(cfg.get("PTZ_VALUES", ""))
        self.lock = threading.Lock()
        self.device = None
        self.reason = self._check()

    def _check(self):
        c = self.cfg
        if not c.get("MIIO_IP") or not c.get("MIIO_TOKEN"):
            return "ยังไม่ได้ใส่ MIIO_IP / MIIO_TOKEN ใน home/.env"
        if c.get("PTZ_KIND") not in ("action", "property") or not c.get("PTZ_SIID") or not c.get("PTZ_ID"):
            return "ยังไม่ได้ตั้ง PTZ_KIND / PTZ_SIID / PTZ_ID (รัน ptz_probe.py spec ก่อน)"
        try:
            from miio import MiotDevice  # noqa: F401
        except ImportError:
            return "ยังไม่ได้ติดตั้ง python-miio (pip install -r requirements.txt)"
        return ""

    @property
    def available(self):
        return not self.reason

    def move(self, direction):
        if direction not in self.values:
            raise ValueError("direction not configured: " + direction)
        from miio import MiotDevice

        c = self.cfg
        siid, xid, value = int(c["PTZ_SIID"]), int(c["PTZ_ID"]), self.values[direction]
        with self.lock:
            if self.device is None:
                self.device = MiotDevice(ip=c["MIIO_IP"], token=c["MIIO_TOKEN"], timeout=5)
            if c["PTZ_KIND"] == "action":
                return self.device.call_action_by(siid, xid, [value])
            return self.device.set_property_by(siid, xid, value)


def make_handler(cam, token):
    class Handler(BaseHTTPRequestHandler):
        server_version = "BlackTechCCTV-PTZ"

        def _send(self, status, data):
            body = json.dumps(data, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _authorized(self):
            given = self.headers.get("X-CCTV-Token", "")
            return bool(token) and hmac.compare_digest(given.encode(), token.encode())

        def do_GET(self):
            if not self._authorized():
                return self._send(403, {"error": "forbidden"})
            if self.path != "/ptz/status":
                return self._send(404, {"error": "not found"})
            self._send(200, {"available": cam.available, "reason": cam.reason,
                             "directions": sorted(cam.values) if cam.available else []})

        def do_POST(self):
            if not self._authorized():
                return self._send(403, {"error": "forbidden"})
            if self.path != "/ptz/move":
                return self._send(404, {"error": "not found"})
            if not cam.available:
                return self._send(501, {"error": cam.reason})
            try:
                length = min(int(self.headers.get("Content-Length", "0")), 1024)
                direction = json.loads(self.rfile.read(length) or b"{}").get("direction")
            except (ValueError, AttributeError):
                return self._send(400, {"error": "bad json"})
            if direction not in ("left", "right", "up", "down", "stop"):
                return self._send(400, {"error": "bad direction"})
            try:
                result = cam.move(direction)
            except ValueError as err:
                return self._send(400, {"error": str(err)})
            except Exception as err:  # camera unreachable, wrong token, unsupported siid...
                return self._send(502, {"error": type(err).__name__ + ": " + str(err)})
            self._send(200, {"ok": True, "result": result if isinstance(result, (dict, list)) else str(result)})

        def log_message(self, fmt, *args):
            sys.stderr.write("[ptz] " + (fmt % args) + "\n")

    return Handler


def main():
    cfg = load_env(ENV_FILE)
    token = cfg.get("PTZ_TOKEN", "")
    if len(token) < 24:
        sys.exit("ต้องตั้ง PTZ_TOKEN (อย่างน้อย 24 ตัวอักษร) ใน " + str(ENV_FILE))
    cam = Camera(cfg)
    print(f"BlackTech-CCTV PTZ API on http://{HOST}:{PORT} - " + ("พร้อมใช้งาน" if cam.available else cam.reason), flush=True)
    ThreadingHTTPServer((HOST, PORT), make_handler(cam, token)).serve_forever()


if __name__ == "__main__":
    main()
