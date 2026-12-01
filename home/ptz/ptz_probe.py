"""Find out whether the Xiaomi C301 can be turned over MIoT, and with which ids.

    python ptz_probe.py spec [model]     # read the public MIoT spec, list PTZ-like services
    python ptz_probe.py info             # talk to the camera locally (needs MIIO_IP/MIIO_TOKEN in home/.env)
    python ptz_probe.py try <kind> <siid> <id> <value>   # send one command and watch the camera

To get MIIO_IP / MIIO_TOKEN run `miiocli cloud` (part of python-miio, asks for your Xiaomi login
in the terminal and does not save it) or use Xiaomi-cloud-tokens-extractor.
"""

import json
import sys
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ptz_api import ENV_FILE, load_env  # noqa: E402

SPEC = "https://miot-spec.org/miot-spec-v2"
KEYWORDS = ("ptz", "motor", "pan", "tilt", "rotat", "turn", "direction", "cruise", "position", "move")


def get_json(url):
    with urllib.request.urlopen(url, timeout=30) as r:
        return json.load(r)


def spec(model="mxiang.camera.c301"):
    instances = get_json(SPEC + "/instances?status=all")["instances"]
    found = sorted((i for i in instances if i["model"] == model), key=lambda i: i.get("version", 0))
    if not found:
        print("ไม่พบ spec ของ", model, "ใน miot-spec.org")
        return
    urn = found[-1]["type"]
    print("spec:", urn)
    doc = get_json(SPEC + "/instance?type=" + urllib.parse.quote(urn))
    hits = 0
    for s in doc.get("services", []):
        print(f"\nsiid {s['iid']}: {s['type'].split(':')[3]} - {s.get('description', '')}")
        for p in s.get("properties", []):
            name = p["type"].split(":")[3]
            mark = "  <== PTZ?" if any(k in name for k in KEYWORDS) and "write" in p.get("access", []) else ""
            hits += bool(mark)
            vals = p.get("value-list") or p.get("value-range") or ""
            print(f"  piid {p['iid']}: {name} {p.get('access')} {vals}{mark}")
        for a in s.get("actions", []):
            name = a["type"].split(":")[3]
            mark = "  <== PTZ?" if any(k in name for k in KEYWORDS) else ""
            hits += bool(mark)
            print(f"  aiid {a['iid']}: {name} in={a.get('in')}{mark}")
    print("\nผล:", f"พบ {hits} รายการที่น่าจะเป็นการหมุนกล้อง" if hits else
          "ไม่พบคำสั่งหมุนกล้องใน MIoT spec ของรุ่นนี้ -> สั่งหมุนผ่าน MIoT ไม่ได้")


def device():
    cfg = load_env(ENV_FILE)
    from miio import MiotDevice
    return MiotDevice(ip=cfg["MIIO_IP"], token=cfg["MIIO_TOKEN"], timeout=5)


def info():
    print(device().info())


def try_cmd(kind, siid, xid, value):
    dev = device()
    value = int(value) if value.lstrip("-").isdigit() else value
    if kind == "action":
        print(dev.call_action_by(int(siid), int(xid), [value]))
    else:
        print(dev.set_property_by(int(siid), int(xid), value))


if __name__ == "__main__":
    cmd, args = (sys.argv[1] if len(sys.argv) > 1 else ""), sys.argv[2:]
    if cmd == "spec":
        spec(*args[:1])
    elif cmd == "info":
        info()
    elif cmd == "try" and len(args) == 4:
        try_cmd(*args)
    else:
        print(__doc__)
