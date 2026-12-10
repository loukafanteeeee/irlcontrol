# Third-party notices & licensing

IRLControl's own code (all PHP in `src/` + `public/index.php`, all JS/CSS in
`public/assets/`, `sql/schema.sql`, the bash/Node tools) is **original work** —
written from scratch for this project, no copied GPL/proprietary code.

## Bundled / referenced third-party material

| Item | Where | License | Notes |
|---|---|---|---|
| Icon path geometry (inline SVGs) | `src/bootstrap.php` (`icon()`), `public/assets/app.js` | Inspired by **Lucide** icons — ISC license | Free for any use incl. commercial; keep this notice if you redistribute the code |
| `ws` npm package | `tools/fake-obs-node/` (dev tool only) | MIT | Only used if you run the local fake OBS |
| Font *names* (Inter, JetBrains Mono) | CSS font stacks only — no font files are bundled or loaded | OFL (if installed locally) | The panel uses whatever fonts the visitor's OS provides |
| Generated JPEG demo frames | `tools/fake-obs-node/preview_*.jpg` | Original (programmatically generated) | No third-party content |

## External software YOU install on your own machines (not distributed by this repo)

These are standard open-source packages installed from the Ubuntu repositories
or upstream releases. Running them is unrestricted:

- **OBS Studio** — GPLv2+ (you run it; we only speak its WebSocket protocol)
- **x11vnc** — GPLv2+ · **noVNC/websockify** — MPL-2.0 / BSD-3
- **snmpd (net-snmp)** — BSD-style · **ethtool** — GPLv2
- **cloudflared** — Apache-2.0 (Cloudflare's own client)
- **MySQL / MariaDB server** — GPL/FLOSS exception (hosted DB you connect to)

## Brand / name notes

- "IRLControl" and the red "IRL" badge are your own project branding; the term
  "IRL" is a generic streaming term. Fine for personal/open use — do a
  trademark check only if you ever commercialize it.
- The dashboard layout is an original interpretation of the common IRL-panel
  genre (dark panels, colored action buttons) — no assets were copied from any
  existing product.

## Hosting terms compliance

- **Vercel Hobby (free)**: personal, non-commercial use ✓. The panel transfers
  only small JSON control data + a ~30 KB preview JPEG every 2 s per open tab —
  not video streaming, within fair use.
- **InfinityFree**: prohibits proxy/tunnel/streaming usage on their hosting —
  this panel complies (the Cloudflare Tunnel / websockify run on YOUR PC, not
  on their servers).

## Secrets hygiene

DB passwords and the OBS WebSocket password were shared in a chat session
during setup. If this panel is ever exposed beyond your own use, rotate:
the Aiven service password (Aiven console), the MySQL user password, and the
obs-websocket password (OBS → Tools → WebSocket Server Settings), then update
Settings in the panel.
