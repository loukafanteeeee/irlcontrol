# IRLControl

Self-hosted, **remotely hosted** control panel for IRL streamers — pure **PHP + MySQL**, no build step, no frameworks, no local agent.

> **Architecture rule:** *nothing IRLControl-related runs on the streaming PC.* The PC needs only
> **OBS Studio with the WebSocket server enabled** and network reachability. The panel, its API,
> auth, database, file storage and connection management all live on the hosted PHP/MySQL server.

```
Browser ──► IRLControl (PHP + MySQL, hosted) ──► OBS WebSocket (outbound TCP from the server to the PC)
                    │
                    ├─► SNMP (standard MIB-II, agent-free PC monitoring: uptime, links, per-interface traffic)
                    ├─► UDP magic packets (Wake-on-LAN)
                    ├─► File storage (uploads live on the server; direct links usable from OBS sources)
                    └─► Your remote desktop gateway (Guacamole / noVNC / …), embedded on the Remote OBS page
```

---

## Features

| Area | What it does | Data honesty |
|---|---|---|
| Dashboard | Stream Start/Stop, record, ingest rows with per-ingest status, scene switching, live preview, 60-second bitrate chart with Low-bitrate/Offline threshold lines, WoL panel, event log, sticky status pills | Only measured values; everything unavailable shows “—” plus the reason |
| Ingests | 1–4 configurable ingests: OBS output, SNMP network interface, or RTMP stats URL | Bitrate/uptime/activity measured per source or explicitly “Unavailable” |
| OBS Scenes | Scene list, one-click program switching (green = live), sources per scene, preview | via obs-websocket |
| Remote OBS | Embeds **your** hosted remote-access gateway (Apache Guacamole, noVNC, MeshCentral, …) | IRLControl stores no gateway credentials |
| File Manager | Drag & drop uploads with progress, list, download, delete, **public direct links** for OBS browser/media sources | Files live on the hosted server (see “Getting files onto the PC”) |
| Settings | OBS WebSocket, SNMP, Wake-on-LAN, remote URL, ingest editor, upload limits, password change — persisted in MySQL | Secrets never leave the server (masked as “configured”) |
| Security | Login + first-run setup wizard, bcrypt password hashing, DB-backed sessions (HttpOnly / SameSite=Strict cookies), CSRF tokens on every POST, login rate limiting | |

---

## Deploying the server

### Requirements
- PHP **8.2+** with `pdo_mysql`, `sockets`, `openssl`, `mbstring`, `session`, `json`
- MySQL 8 / MariaDB 10.6+
- Any web server (nginx/Apache) — or PHP’s built-in server for a quick test

### Xubuntu / Debian / Ubuntu (LAMP)
```bash
sudo apt install nginx mysql-server php8.3-fpm php8.3-mysql php8.3-curl
sudo mysql -e "CREATE DATABASE irlcontrol CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
               CREATE USER 'irlcontrol'@'localhost' IDENTIFIED BY 'STRONG-DB-PASSWORD';
               GRANT ALL ON irlcontrol.* TO 'irlcontrol'@'localhost'; FLUSH PRIVILEGES;"
sudo cp -r irlcontrol /var/www/irlcontrol
sudo cp /var/www/irlcontrol/config.example.php /var/www/irlcontrol/config.php
sudo nano /var/www/irlcontrol/config.php          # DB credentials + data dir
sudo chown -R www-data:www-data /var/www/irlcontrol/data
```

nginx vhost (document root must point at `public/`):
```nginx
server {
    listen 80;
    server_name panels.example.com;
    root /var/www/irlcontrol/public;
    index index.php;
    location / { try_files $uri $uri/ /index.php?$query_string; }
    location ~ \.php$ {
        include snippets/fastcgi-php.conf;
        fastcgi_pass unix:/run/php/php8.3-fpm.sock;
    }
}
```
Put the panel behind HTTPS (Let’s Encrypt) — sessions then get the `Secure` cookie flag automatically.

### Windows (ServBay) — the local dev site already configured here
- Site: **http://irlcontrol.loc** (hosts entry + nginx vhost `C:\ServBay\etc\nginx\vhosts\irlcontrol.loc.conf`, PHP-CGI on 9084)
- First run opens the **setup wizard** → create the admin account → dashboard.
- HTTPS also listens on 443 with a **self-signed** cert (one-time browser warning). For a warning-free cert, add the site in the ServBay GUI (domain `irlcontrol.loc`, root `C:\Users\louka\Desktop\irlcontrol\public`) so ServBay issues its local CA certificate.

### First run
1. Open the site → **Setup** → create the admin account (username + ≥10-char password).
2. **Settings → OBS WebSocket**: host/IP of the PC, port (default 4455), password → *Test connection*.
3. **Settings → Ingests**: add 1–4 ingests and thresholds.
4. Optional: SNMP, WoL, remote gateway URL.

---

## Connecting to the streaming PC (Xubuntu example)

The server makes a **direct outbound TCP connection** to the PC’s OBS WebSocket. Choose one:

1. **VPN overlay (recommended, no port forwarding):** install [Tailscale](https://tailscale.com) (or ZeroTier) on the **server host** and on the PC — that’s network software, not IRLControl software. Then set the OBS host to the PC’s tailnet IP (`100.x.y.z`).
2. **Port forwarding:** forward a port to the PC and set OBS’s WebSocket to bind accordingly. **Use a strong OBS WebSocket password** — the port is internet-exposed.

On the PC (Xubuntu):
```bash
sudo apt install obs-studio            # OBS 28+ ships obs-websocket 5.x
# In OBS: Tools → WebSocket Server Settings → Enable, set a strong password, Server Port 4455
```

### Optional: agent-free PC monitoring (SNMP)
Uptime, link states and per-interface traffic come from the PC’s **standard SNMP service** — an OS feature, not IRLControl software:
```bash
sudo apt install snmpd
# /etc/snmp/snmpd.conf →  agentAddress udp:161
#                         rocommunity STRONG-COMMUNITY  (restrict to the panel server's IP!)
sudo systemctl enable --now snmpd
```
Then enable SNMP in Settings → PC Monitoring. Windows PCs: enable the “SNMP Service” optional feature instead.

### Remote desktop (Xubuntu PC)
```bash
sudo apt install x11vnc novnc websockify
x11vnc -forever -passwd 'STRONG-VNC-PASSWORD' -display :0 &
websockify --web /usr/share/novnc 6080 localhost:5900 &
```
Set `http://PC-REACHABLE-IP:6080/vnc.html` as the Remote Access URL (same reachability rules as OBS), or host Apache Guacamole centrally and point it at the PC.

---

## Honest limitations (by design — no fakes, no local daemons)

- **PC behind NAT without VPN/port-forward:** the panel cannot reach OBS, SNMP or the desktop. No workaround exists *without* either network reachability or an on-PC helper — which the architecture forbids. Recommended: Tailscale/ZeroTier on both machines.
- **Wake-on-LAN from the cloud:** UDP broadcasts don’t cross the internet. The magic packet only reaches the PC’s LAN if the panel server sits in the same L2 network, your router forwards subnet-directed broadcasts, or you use a VPN overlay that carries broadcasts (e.g. some ZeroTier/Tailscale setups via a relay node). The panel **never claims the PC powered on** — it polls the configured reachability probe (TCP port or SNMP) and reports the truth.
- **PC-wide CPU/RAM:** not available without an agent; SNMP on Linux gives **load averages + memory** (shown when present) and OBS provides its own CPU/RAM. Windows SNMP exposes neither, so those fields stay “—” there.
- **Restart OBS button:** impossible without an on-PC helper — the button intentionally does not exist. Restart OBS via the Remote OBS page.
- **File delivery:** uploads are stored on the hosted server (spec: cloud backend). Pull them to the PC via remote desktop, or paste a file’s **direct link** (`/f/<id>`) into an OBS browser/media source — OBS fetches from the cloud. Direct links can be disabled in Settings.
- **RTMP ingest stats:** only measurable when the RTMP stats endpoint is reachable from the panel server.
- **Fix button:** runs an optional, admin-configured command on the **hosted server** (`config.php` → `fix_command`, e.g. an SSH one-liner to the PC over VPN). Empty = button reports honestly that it isn’t configured.

### Hosting on InfinityFree (free tier)

The app is **already 100% PHP + MySQL** — no build step, no Node, no Composer, no CLI tools needed. Upload over FTP and it runs.

**Exact layout** (your InfinityFree account root contains `htdocs/`):

```
youraccount/
├── htdocs/              ← copy the CONTENTS of public/ here (index.php, .htaccess, assets/)
├── src/                 ← copy the whole src/ folder here (beside htdocs)
├── sql/                 ← copy sql/ here
├── config.php           ← copy of config.example.php, edited
└── data/                (created automatically; keep outside htdocs)
```

Steps:

1. **Database** — create it in the InfinityFree panel (MySQL Databases); note the `sqlXXXX.epizy.com` host, DB name, username, password.
2. **Upload** — FTP the files as in the layout above. The schema installs itself on first run (statement-by-statement, compatible with shared-host MySQL).
3. **`config.php`** — DB credentials from the panel, `'data_dir' => __DIR__ . '/data'`.
4. **PHP version** — pick PHP 8.x in the panel. `pdo_mysql`, `mbstring`, `session`, `json`, `openssl`, `gd` are available. `sockets` is not: SNMP + Wake-on-LAN auto-fall back to `fsockopen` UDP.
5. **Open your subdomain** → the setup wizard creates the admin account.

Honest caveats, all handled or documented:

1. **Uploads** — free tier caps `upload_max_filesize` at ~10 MB. The File Manager reads the server's real PHP limit and displays it; anything bigger fails with a clear message. (Set `Max upload size` in Settings accordingly.)
2. **Outbound ports** — free accounts may restrict non-HTTP outbound ports. If the panel can't reach OBS on `4455`: put OBS behind a **Cloudflare Tunnel** (section below) and enter the host as `wss://obs.yourdomain.com`, port `443` — shared hosting can always reach port 443.
3. **No cron** on the free tier — and none needed: monitoring runs on-demand from dashboard polls; history accrues while the dashboard is open.
4. **HTTPS** — forced via Cloudflare; session cookies automatically gain the `Secure` flag. The noVNC embed must also be HTTPS (use the Cloudflare Tunnel `vnc.` hostname) — plain HTTP desktop URLs should use the Remote OBS page's *Open externally* button instead.

### Cloudflare Tunnel (free plan) — recommended bridge for the streaming PC

One `cloudflared` process on the PC gives the panel **both** OBS control (`wss://`, port 443 — reachable even from InfinityFree) and the remote desktop (HTTPS noVNC, no mixed content, no port forwarding).

Requirements: a domain added to Cloudflare (free plan is enough). Without a domain you can only use temporary `trycloudflare.com` quick tunnels (`cloudflared tunnel --url http://localhost:6080`), whose URLs change on every restart.

On the streaming PC (Xubuntu):

```bash
# 1. install cloudflared
wget https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -O cloudflared
chmod +x cloudflared && sudo mv cloudflared /usr/local/bin/

# 2. authenticate and create a tunnel (opens a browser)
cloudflared tunnel login
cloudflared tunnel create irlpc

# 3. point two hostnames at it
cloudflared tunnel route dns irlpc obs.yourdomain.com
cloudflared tunnel route dns irlpc vnc.yourdomain.com

# 4. ingress: OBS WebSocket + noVNC
sudo mkdir -p /etc/cloudflared
sudo tee /etc/cloudflared/config.yml >/dev/null <<'EOF'
tunnel: irlpc
credentials-file: /root/.cloudflared/PUT-TUNNEL-ID-HERE.json
ingress:
  - hostname: obs.yourdomain.com
    service: http://localhost:4455
  - hostname: vnc.yourdomain.com
    service: http://localhost:6080
  - service: http_status:404
EOF

# 5. run as a service
sudo cloudflared service install
sudo systemctl enable --now cloudflared
```

In IRLControl → Settings:
- **OBS WebSocket**: host `wss://obs.yourdomain.com`, port `443`, your OBS password
- **Remote Access**: `https://vnc.yourdomain.com/vnc.html`

Cloudflare proxies WebSockets on the free plan, so scene switching, stats and previews all work through the tunnel. The obs-websocket password is still enforced — Cloudflare is transport only. For extra hardening you can put Cloudflare Access (free, email OTP) in front of the `vnc.` hostname.

## Dev tools

```bash
php tools/test-obs.php  127.0.0.1:44550 PASSWORD   # probe a real OBS WebSocket
php tools/test-snmp.php 192.168.1.50 public        # probe SNMP (uptime + interface table)
php tools/fake-obs.php  44550 testpw               # simulated OBS WebSocket for UI demos
php -S 127.0.0.1:8000 -t public                    # quick run without nginx
```

With the fake OBS running, configure Settings → OBS WebSocket (host `127.0.0.1`, port `44550`, password `testpw`) to see the whole dashboard alive.

## Node.js / Vercel deployment

The same application is also ported to **Node.js 20 + Express** for deployment
on **Vercel** — identical routes, JSON APIs, database schema and frontend
assets. See **[node/README.md](node/README.md)** for deployment steps, env
vars and the serverless-specific notes (DB-backed uploads, ~4 MB cap,
self-installing schema).
