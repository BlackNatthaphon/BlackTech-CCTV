# BlackTech-CCTV

เว็บ PWA ดูกล้องวงจรปิดในบ้าน (Xiaomi C301) จากที่ไหนก็ได้ โดยไม่เปิดพอร์ตเราเตอร์

```
มือถือ/คอม ──► cctv.blacktech.digital ─(Access: อีเมลเจ้าของ + OTP)─► Worker (src/worker.js + public/)
                                                                            │ service token
                                                                            ▼
                      cam-home.blacktech.digital ─(Access)─► Cloudflare Tunnel "blackcam-home"
                                                                            │ (cloudflared ตรวจ Access token ซ้ำ)
                                                        คอมในบ้าน ──────────┤
                                                          go2rtc 127.0.0.1:1984 ──► กล้อง C301 (xiaomi://, วง LAN)
                                                          PTZ API 127.0.0.1:8788 ──► กล้อง (MIoT)
```

- **คอมในบ้านต้องต่อ Wi-Fi เดียวกับกล้อง และเปิดไว้ตลอด** (ปิด Sleep) — go2rtc ต่อกล้อง Xiaomi ได้แบบ local เท่านั้น
- ทุกโปรแกรมบนคอม listen แค่ `127.0.0.1` ไม่มีอะไรเปิดออก LAN/เราเตอร์
- ผ่าน Tunnel ได้เฉพาะ path สำหรับ "ดูภาพ" ของ go2rtc — หน้าแก้ config ของ go2rtc สั่งรันโปรแกรมบนเครื่องได้ จึงไม่เปิดออกเน็ตเด็ดขาด
- Worker ตรวจ Access token เองอีกชั้น ถ้ายังไม่ได้ตั้ง Access จะตอบ 503 และไม่แสดงอะไรเลย
- ไม่มีรหัสผ่าน/token/key ในโค้ด: ใช้ `wrangler secret`, `home/.env`, `home/go2rtc.yaml` (ทั้งหมดอยู่ใน `.gitignore`)

## ไฟล์

| ไฟล์ | ใช้ทำอะไร |
|---|---|
| `src/worker.js`, `public/` | Worker + หน้าเว็บ PWA (deploy ด้วย wrangler) |
| `home/go2rtc.example.yaml` | ต้นแบบ config ของ go2rtc → คัดลอกเป็น `home/go2rtc.yaml` |
| `home/cloudflared.example.yml` | ต้นแบบ config ของ Tunnel |
| `home/ptz/` | API หมุนกล้อง (Python) และ `ptz_probe.py` สำหรับตรวจว่ากล้องสั่งหมุนได้ไหม |
| `home/autostart/` | ตั้งให้รันเองตอนเปิดเครื่อง (Windows / macOS / Linux) |
| `test/` | เทสต์ของ Worker (`npm test`) |

ฐานข้อมูล D1 `cctv-db` มีตาราง `cameras` และกล้อง `c301-1` (`stream_name = c301`) อยู่แล้ว · schema อยู่ใน `migrations/0001_cameras.sql`

---

## 1. ติดตั้งโปรแกรมบนคอมในบ้าน

| โปรแกรม | Windows | macOS | Linux |
|---|---|---|---|
| go2rtc **v1.9.13 ขึ้นไป** (ต้องมี source `xiaomi`) | `go2rtc_win64.zip` จาก github.com/AlexxIT/go2rtc/releases แตกไฟล์ไว้ในโฟลเดอร์ BlackTech-CCTV | `go2rtc_mac_arm64.zip` (ชิป M) หรือ `go2rtc_mac_amd64.zip` | `go2rtc_linux_amd64` / `go2rtc_linux_arm64` → `/usr/local/bin/go2rtc` |
| cloudflared | `winget install --id Cloudflare.cloudflared` | `brew install cloudflared` | ตาม pkg.cloudflare.com |
| Node.js LTS (ใช้ wrangler) | `winget install OpenJS.NodeJS.LTS` | `brew install node` | ตาม nodejs.org |
| Python 3.10+ (API หมุนกล้อง) | `winget install Python.Python.3.12` | `brew install python` | มีอยู่แล้ว |

จากนั้นในโฟลเดอร์ BlackTech-CCTV:

```bash
npm install
```

## 2. go2rtc + ล็อกอิน Xiaomi

```bash
cp home/go2rtc.example.yaml home/go2rtc.yaml      # Windows: copy home\go2rtc.example.yaml home\go2rtc.yaml
go2rtc -config home/go2rtc.yaml                     # Windows: .\go2rtc.exe -config home\go2rtc.yaml
```

1. เปิด http://localhost:1984 → **Add** → **Xiaomi** → ล็อกอินบัญชี Mi Home (อาจมีรหัสยืนยันทางอีเมล/SMS)
2. go2rtc จะแสดงรายการกล้อง คัดลอก URL `xiaomi://...model=mxiang.camera.c301` มาใส่ใน `home/go2rtc.yaml`:
   ```yaml
   streams:
     c301: xiaomi://...
   ```
3. รีสตาร์ต go2rtc แล้วเปิด http://localhost:1984/stream.html?src=c301 ต้องเห็นภาพ
   - ภาพไม่ขึ้น: ลอง `&subtype=sd` ต่อท้าย URL / ถ้า Windows ถาม Firewall ให้อนุญาตเฉพาะ **Private network**

## 3. Cloudflare Tunnel `blackcam-home`

```bash
cloudflared tunnel login                                  # เปิดเบราว์เซอร์ เลือกโดเมน blacktech.digital
cloudflared tunnel create blackcam-home                   # ได้ TUNNEL_ID และไฟล์ <TUNNEL_ID>.json
cloudflared tunnel route dns blackcam-home cam-home.blacktech.digital
```

คัดลอก `home/cloudflared.example.yml` เป็น `~/.cloudflared/config.yml` (Windows: `%USERPROFILE%\.cloudflared\config.yml`)
ใส่ `TUNNEL_ID`, path ของไฟล์ `.json`, `teamName` และ `audTag` (ได้จากขั้นที่ 5 — **ตั้ง Access ก่อนเปิด Tunnel จริง**)

```bash
cloudflared tunnel ingress validate
cloudflared tunnel run blackcam-home          # ทดสอบ แล้ว Ctrl+C
```

ให้รันเองตอนเปิดเครื่อง:

- **cloudflared**: `cloudflared service install` (Windows: PowerShell แบบ Administrator และคัดลอก `config.yml` + `.json` ไปที่
  `C:\Windows\System32\config\systemprofile\.cloudflared\` แล้วแก้ path ใน config ให้ตรง · Linux: `sudo cloudflared service install`)
- **go2rtc + PTZ API**:
  - Windows: `powershell -ExecutionPolicy Bypass -File home\autostart\windows-autostart.ps1 -Go2rtc C:\path\to\go2rtc.exe` (แบบ Administrator)
  - macOS: แก้ path ใน `home/autostart/macos/*.plist` → คัดลอกไป `~/Library/LaunchAgents/` → `launchctl load -w ...`
  - Linux: แก้ path ใน `home/autostart/linux/*.service` → `/etc/systemd/system/` → `sudo systemctl enable --now ...`

## 4. Deploy Worker

```bash
npx wrangler login
npx wrangler secret put CAM_ACCESS_CLIENT_ID       # จาก service token ในขั้นที่ 5
npx wrangler secret put CAM_ACCESS_CLIENT_SECRET
npx wrangler secret put PTZ_TOKEN                  # สุ่มยาวๆ ค่าเดียวกับใน home/.env
npx wrangler secret put ALLOWED_EMAILS             # อีเมลเจ้าของ (ตรวจซ้ำอีกชั้นนอกจาก Access)
npm test
npx wrangler deploy
```

เว็บอยู่ที่ **https://cctv.blacktech.digital** (ปิด workers.dev และ preview URL ไว้ เพื่อไม่ให้มีทางเข้าที่ Access ไม่ครอบ)

## 5. Cloudflare Access (Zero Trust) — ห้ามข้าม

ใน one.dash.cloudflare.com:

1. **Settings → Authentication → Login methods**: เปิด **One-time PIN**
2. **Access → Service auth → Service tokens → Create**: ชื่อ `blacktech-cctv-worker` → เก็บ Client ID / Secret ไปใส่ `wrangler secret put` (ขั้นที่ 4)
3. **Access → Applications → Add → Self-hosted** ชื่อ `BlackTech-CCTV cam-home`, domain `cam-home.blacktech.digital`
   - Policy 1: **Allow** · Include → Emails → อีเมลเจ้าของ
   - Policy 2: **Service Auth** · Include → Service Token → `blacktech-cctv-worker`
   - คัดลอก **Application Audience (AUD) Tag** → `audTag` ใน `config.yml` ของ cloudflared
4. **Add → Self-hosted** ชื่อ `BlackTech-CCTV web`, domain `cctv.blacktech.digital`
   - Policy: **Allow** · Include → Emails → อีเมลเจ้าของ
   - คัดลอก AUD Tag → `ACCESS_AUD` ใน `wrangler.jsonc`, team domain (`<team>.cloudflareaccess.com`) → `ACCESS_TEAM_DOMAIN` แล้ว `npx wrangler deploy` อีกครั้ง
5. ทดสอบในหน้าต่างไม่ระบุตัวตน: เปิดทั้งสองโดเมน ต้องเจอหน้าขอ PIN และอีเมลอื่นต้องเข้าไม่ได้

## 6. ปุ่มหมุนกล้อง (PTZ)

```bash
cd home/ptz
python -m venv .venv
.venv/bin/pip install -r requirements.txt          # Windows: .venv\Scripts\pip install -r requirements.txt
cp ../.env.example ../.env                          # ใส่ PTZ_TOKEN (ค่าเดียวกับ wrangler secret)
.venv/bin/python ptz_probe.py spec                  # ดูว่า spec ของ mxiang.camera.c301 มีคำสั่งหมุนไหม
.venv/bin/miiocli cloud                             # ล็อกอิน Xiaomi ใน terminal เพื่อดู IP และ token ของกล้อง
```

- ใส่ `MIIO_IP` / `MIIO_TOKEN` ใน `home/.env` (ถ้า `miiocli cloud` ล็อกอินไม่ผ่านเพราะยืนยันตัวตน 2 ชั้น ใช้ Xiaomi-cloud-tokens-extractor แทน)
- ถ้า `ptz_probe.py spec` เจอรายการที่มี `<== PTZ?` ลองสั่งทีละค่า: `.venv/bin/python ptz_probe.py try action <siid> <aiid> <value>` แล้วดูว่ากล้องหมุนไหม
  ได้ค่าที่ใช้ได้แล้วใส่ `PTZ_KIND`, `PTZ_SIID`, `PTZ_ID`, `PTZ_VALUES` ใน `home/.env` แล้วรีสตาร์ต PTZ API
- **ถ้า spec ไม่มีคำสั่งหมุน หรือสั่งแล้วกล้องไม่ขยับ = C301 สั่งหมุนผ่าน MIoT ไม่ได้** ปุ่มบนเว็บจะซ่อนไว้และแสดงเหตุผลแทน (ยังหมุนผ่านแอป Mi Home ได้ตามปกติ)

> **สถานะ:** ยังไม่ได้ตรวจกับกล้องจริงว่า C301 รองรับคำสั่งหมุนผ่าน MIoT หรือไม่
