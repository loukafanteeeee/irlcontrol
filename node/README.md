# IRLControl — Node.js / Vercel version

The original PHP app (repo root) ported to **Node 20 + Express + mysql2**, packaged
for **Vercel**. Same routes, same JSON APIs, same cookies, same database tables —
the entire frontend (`assets/app.js`, `files.js`, `settings.js`) is reused
unchanged.

```
node/
├── api/index.js        ← the whole front controller (one serverless function)
├── src/
│   ├── config.js       ← env-var based config
│   ├── db.js           ← mysql2 pool, schema (self-installing), advisory locks
│   ├── auth.js         ← DB-backed sessions, bcrypt, CSRF, rate limiting
│   ├── repo.js         ← settings/ingests/events/metrics/files
│   ├── obs-websocket.js← obs-websocket 5.x client (pure Node, net/tls)
│   ├── snmp.js         ← SNMP v2c client (UDP + BER, pure Node, dgram)
│   ├── wakeonlan.js    ← magic packets + honest TCP reachability probe
│   ├── monitor.js      ← the 2-second polling engine (advisory-locked)
│   ├── ingest-monitor.js
│   ├── demo.js         ← demo mode (SVG preview instead of PHP/GD)
│   └── views/          ← HTML templates as JS functions
├── public/assets/      ← static files (served directly by Vercel's CDN)
├── tools/              ← fake-obs.js, test-obs.js, test-snmp.js, smoke-test.js
├── vercel.json         ← rewrite everything except /assets → the function
└── local-dev.js        ← run the same app locally (npm run dev)
```

## What changed for serverless (honest notes)

| PHP original | Node/Vercel version |
|---|---|
| `data/cache/status.json` snapshot cache | `metrics` table rows (`cache_status`, `cache_preview`) — shared by all instances |
| uploaded files on disk | stored in `files.content` (LONGBLOB); **~4 MB per upload** (Vercel request limit), reported honestly in the UI |
| GD-generated demo preview JPEG | animated SVG preview (no native image libs) |
| `config.php` | environment variables |
| session files / handler | same `sessions` table, same `IRLSESS` cookie (HttpOnly, SameSite=Strict) |
| runs next to MySQL on one host | MySQL must accept **remote** connections (see below) |

Everything else behaves the same, including the honest-data rules: unavailable
metrics are shown as "—" with a reason, never guessed.

## Deploying

### 1. MySQL that accepts remote connections

Vercel functions need to reach your MySQL over the internet. InfinityFree's
MySQL **cannot** be used (it refuses all remote connections by design). Free
options that work:

- **Aiven** free tier (MySQL 8) — recommended
- Clever Cloud, Railway, or any managed MySQL

Create the database and a user, then note host/port/user/password/database name.
The **schema installs itself** on first boot (CREATE TABLE IF NOT EXISTS, plus an
idempotent `files.content` migration for databases coming from the PHP version).

### 2. Vercel

```bash
cd node
npm install
vercel                    # link the project (root directory: node/)
```

Set the environment variables (Vercel dashboard → Settings → Environment
Variables, all environments):

| Variable | Example |
|---|---|
| `DB_HOST` | `your-host.aivencloud.com` |
| `DB_PORT` | `12345` |
| `DB_NAME` | `irlcontrol` |
| `DB_USER` | `avnadmin` (or a dedicated user) |
| `DB_PASS` | `••••••` |
| `SERVER_MAX_UPLOAD_MB` | `4` (optional, default 4) |
| `FIX_COMMAND` | empty (optional, see below) |

Then `vercel --prod`. Open the URL → **Setup wizard** → create the admin
account → Settings.

### 3. Local development

```bash
cd node
copy .env.example .env      # fill in DB credentials
npm run dev                 # http://127.0.0.1:8010
npm run fake-obs            # simulated OBS on 127.0.0.1:44550 / password testpw
```

Point Settings → OBS WebSocket at `127.0.0.1:44550` with `testpw` and the whole
dashboard comes alive. `npm run test-obs` / `npm run test-snmp` probe real
hardware; `node tools/smoke-test.js` runs the 24-check end-to-end suite against
a running dev server.

## Serverless caveats (by design, honestly reported)

- **SNMP / Wake-on-LAN** use outbound UDP (`dgram`). Vercel's Node runtime
  generally allows outbound UDP, but it isn't a documented guarantee — test the
  SNMP "Test SNMP" button after deploying. TCP probes (OBS WebSocket, WoL
  reachability) always work.
- **Wake-on-LAN** still cannot cross the public internet (no VPN overlay = no
  broadcasts). The panel still verifies reachability honestly instead of
  pretending the PC powered on.
- **File uploads** are capped at ~4 MB per file by the platform's request size
  limit; the File Manager shows the real effective cap.
- **"Fix" command** (`FIX_COMMAND`) runs inside a short-lived function; it can
  make outbound calls (e.g. an SSH one-liner over Tailscale) but has no
  persistent state.
- **Cold starts**: the first poll after idle includes a DB connection +
  schema check (~100–300 ms extra). Polls are advisory-locked so only one
  instance polls OBS at a time; concurrent requests share the cached snapshot.

## Connecting to the streaming PC

Unchanged from the main README: OBS WebSocket over a port forward (strong
password!) or — recommended — a VPN overlay (Tailscale/ZeroTier) on both
machines, or a Cloudflare Tunnel (then use `wss://obs.yourdomain.com`, port
`443`).
