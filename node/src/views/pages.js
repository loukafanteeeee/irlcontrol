/** Authenticated pages (ports of templates/pages/*.php). */
import { icon } from '../icons.js';
import { e } from '../render.js';

export function dashboardPage() {
    return `
<div class="grid grid-dash-top">
  <!-- 1 · STREAM -->
  <section class="panel" data-panel="stream">
    <header class="panel-head">
      <h2>Stream <span class="pill pill-red" id="pill-stream">Offline</span></h2>
      <button class="icon-btn collapse" aria-label="Collapse">${icon('chevron', 18)}</button>
    </header>
    <div class="panel-body">
      <div class="btn-stack">
        <button class="btn btn-green btn-big" id="btn-stream-start" disabled>${icon('video', 18)} Start</button>
        <button class="btn btn-red btn-big" id="btn-stream-stop" disabled>${icon('stop', 18)} Stop</button>
      </div>
      <div class="btn-stack row-2">
        <button class="btn btn-dark" id="btn-record" disabled>${icon('play', 15)} Record</button>
        <button class="btn btn-dark" id="btn-refresh" title="Force a fresh poll from the streaming PC">${icon('refresh', 15)} Refresh</button>
      </div>
      <div class="kv mt">
        <div class="kv-row"><span>Bitrate</span><b class="mono" id="st-bitrate">—</b></div>
        <div class="kv-row"><span>Duration</span><b class="mono" id="st-duration">—</b></div>
        <div class="kv-row"><span>FPS</span><b class="mono" id="st-fps">—</b></div>
        <div class="kv-row"><span>OBS CPU / RAM</span><b class="mono" id="st-cpu">—</b></div>
        <div class="kv-row"><span>Dropped frames</span><b class="mono" id="st-dropped">—</b></div>
      </div>
      <p class="hint" id="stream-hint" hidden></p>
      <button class="btn btn-yellow mt" id="btn-try-demo" hidden title="Explore the panel with simulated OBS &amp; PC data">Try demo mode</button>
    </div>
  </section>

  <!-- 3 · INGEST -->
  <section class="panel" data-panel="ingests">
    <header class="panel-head">
      <h2>Ingest</h2>
      <button class="icon-btn collapse" aria-label="Collapse">${icon('chevron', 18)}</button>
    </header>
    <div class="panel-body">
      <div id="ingest-rows"><div class="muted center pad">Loading ingest data…</div></div>
      <p class="hint">Mute/Unmute controls the OBS audio input configured for each ingest (Settings → Ingests). “Fix” runs the fix command configured on the IRLControl server (Settings → Integrations), if any.</p>
    </div>
  </section>

  <!-- 4 · SCENE -->
  <section class="panel" data-panel="scenes">
    <header class="panel-head">
      <h2>Scene <span class="pill pill-green" id="pill-scene" hidden>Ingest</span></h2>
      <button class="icon-btn collapse" aria-label="Collapse">${icon('chevron', 18)}</button>
    </header>
    <div class="panel-body">
      <div class="btn-stack" id="scene-list"><div class="muted center pad">OBS scenes appear here.</div></div>
      <p class="hint" id="scene-hint" hidden></p>
    </div>
  </section>
</div>

<div class="grid grid-dash-mid">
  <!-- 5 · PREVIEW -->
  <section class="panel" data-panel="preview">
    <header class="panel-head">
      <h2>Ingest Preview <span class="rt">real-time</span></h2>
      <button class="icon-btn collapse" aria-label="Collapse">${icon('chevron', 18)}</button>
    </header>
    <div class="panel-body">
      <div class="preview" id="preview-box">
        <img id="preview-img" alt="OBS program output preview" hidden>
        <div class="preview-placeholder" id="preview-placeholder">
          <div class="brand-mark huge">IRL</div>
          <div class="preview-placeholder-text" id="preview-placeholder-text">Preview Currently Offline</div>
          <div class="muted small" id="preview-error"></div>
        </div>
        <span class="preview-live" id="preview-live" hidden>LIVE</span>
      </div>
    </div>
  </section>

  <!-- 6 · BITRATE CHART -->
  <section class="panel" data-panel="bitrate">
    <header class="panel-head">
      <h2>Ingest Bitrate <span class="rt">past 60 sec</span>
        <select id="chart-ingest" class="select-inline" aria-label="Ingest"></select>
      </h2>
      <button class="icon-btn collapse" aria-label="Collapse">${icon('chevron', 18)}</button>
    </header>
    <div class="panel-body">
      <div class="legend">
        <span class="legend-chip chip-warn">Low-bitrate</span>
        <span class="legend-chip chip-err">Offline</span>
      </div>
      <div id="bitrate-chart" class="chart-wrap"></div>
      <p class="hint" id="chart-hint"></p>
    </div>
  </section>
</div>

<div class="grid grid-dash-bot">
  <!-- SERVER / PC -->
  <section class="panel" data-panel="server">
    <header class="panel-head">
      <h2>Streaming PC</h2>
      <button class="icon-btn collapse" aria-label="Collapse">${icon('chevron', 18)}</button>
    </header>
    <div class="panel-body">
      <div class="kv">
        <div class="kv-row"><span>PC status</span><b id="pc-status"><span class="dot"></span> —</b></div>
        <div class="kv-row"><span>Hostname</span><b class="mono" id="pc-hostname">—</b></div>
        <div class="kv-row"><span>Machine uptime</span><b class="mono" id="pc-uptime">—</b></div>
        <div class="kv-row"><span>SNMP latency</span><b class="mono" id="pc-latency">—</b></div>
        <div class="kv-row"><span>Load / RAM</span><b class="mono" id="pc-load">—</b></div>
        <div class="kv-row"><span>OBS</span><b id="obs-status"><span class="dot"></span> —</b></div>
        <div class="kv-row"><span>OBS version</span><b class="mono" id="obs-version">—</b></div>
        <div class="kv-row"><span>OBS error</span><b class="mono wrap" id="obs-error">—</b></div>
      </div>
      <div class="mt">
        <button class="btn btn-yellow" id="btn-wake">${icon('zap', 15)} Wake-on-LAN</button>
        <span class="muted small" id="wol-target"></span>
      </div>
      <div class="wol-steps" id="wol-steps" hidden>
        <div class="wol-step" data-step="sending">Magic packet sent</div>
        <div class="wol-step" data-step="waiting">Waiting for PC…</div>
        <div class="wol-step" data-step="reachable">PC reachable</div>
        <div class="wol-step" data-step="online">Confirmed online</div>
        <div class="wol-error" id="wol-error" hidden></div>
      </div>
      <p class="hint" id="pc-hint" hidden></p>
    </div>
  </section>

  <!-- EVENTS -->
  <section class="panel" data-panel="events">
    <header class="panel-head">
      <h2>Recent activity</h2>
      <button class="icon-btn collapse" aria-label="Collapse">${icon('chevron', 18)}</button>
    </header>
    <div class="panel-body">
      <div id="event-list" class="events"><div class="muted center pad">No events yet.</div></div>
    </div>
  </section>
</div>`;
}

export function ingestsPage() {
    return `
<div class="page-head">
  <h1>Ingests</h1>
  <p class="muted">Only <b>measured</b> values are shown. When a metric cannot be measured (source unreachable), it is displayed as “—” with an explanation — never guessed.</p>
</div>

<div class="info-banner">${icon('alert', 15)}
  <div>Sources: <b>network interface</b> (SNMP counters from the streaming PC — agent-free), <b>OBS output</b> (obs-websocket), or <b>RTMP stats</b> (HTTP endpoint, must be reachable from this server). Configure them in <a href="/settings">Settings → Ingests</a>.</div>
</div>

<div class="grid grid-ingests" id="ingest-cards">
  <div class="muted center pad">Waiting for the first poll…</div>
</div>`;
}

export function scenesPage() {
    return `
<div class="grid grid-scenes">
  <div class="scenes-main">
    <section class="panel">
      <header class="panel-head"><h2>Program Preview <span class="rt">real-time</span></h2>
        <div class="head-actions">
          <span class="pill pill-muted" id="scenes-obs-pill">OBS —</span>
          <button class="btn btn-dark btn-sm" id="scenes-refresh">${icon('refresh', 14)} Refresh</button>
        </div>
      </header>
      <div class="panel-body">
        <div class="preview" id="scenes-preview-box">
          <img id="scenes-preview-img" alt="OBS program output preview" hidden>
          <div class="preview-placeholder" id="scenes-preview-placeholder">
            <div class="brand-mark huge">IRL</div>
            <div class="preview-placeholder-text" id="scenes-preview-text">Preview Currently Offline</div>
          </div>
        </div>
      </div>
    </section>

    <section class="panel">
      <header class="panel-head"><h2>Scenes</h2>
        <span class="muted small" id="scene-count"></span>
      </header>
      <div class="panel-body">
        <div class="scene-grid" id="scenes-grid">
          <div class="muted center pad">Scenes appear here once OBS is connected.</div>
        </div>
        <p class="hint" id="scenes-hint" hidden></p>
      </div>
    </section>
  </div>

  <div class="scenes-side">
    <section class="panel">
      <header class="panel-head"><h2>Sources</h2><span class="muted small" id="sources-scene"></span></header>
      <div class="panel-body">
        <div id="sources-list"><div class="muted center pad">Select a scene to list its sources.</div></div>
      </div>
    </section>
    <section class="panel">
      <header class="panel-head"><h2>OBS status</h2></header>
      <div class="panel-body">
        <div class="kv">
          <div class="kv-row"><span>Connection</span><b id="scenes-kv-conn">—</b></div>
          <div class="kv-row"><span>Version</span><b class="mono" id="scenes-kv-version">—</b></div>
          <div class="kv-row"><span>WebSocket</span><b class="mono" id="scenes-kv-ws">—</b></div>
          <div class="kv-row"><span>Latency</span><b class="mono" id="scenes-kv-latency">—</b></div>
        </div>
      </div>
    </section>
  </div>
</div>`;
}

export function remotePage(publicSettings) {
    const remoteUrl = String(publicSettings?.remote?.url ?? '').trim();
    if (remoteUrl === '') {
        return `
<div class="page-head">
  <h1>Remote OBS</h1>
  <p class="muted">IRLControl embeds your existing remote-access web client. It authenticates against that system — IRLControl never stores gateway credentials.</p>
</div>

  <div class="panel">
    <div class="panel-body center pad-lg">
      ${icon('monitor', 34)}
      <h3 class="mt">Remote access is not configured</h3>
      <p class="muted max-w">The streaming PC is behind NAT, so no cloud service can push a remote desktop onto it.
      Run a remote-access gateway yourself and IRLControl will embed it here:</p>
      <div class="setup-steps text-left">
        <div class="setup-step"><b>x11vnc + noVNC (lightweight, Linux/Xubuntu PC)</b>
          <pre>sudo apt install x11vnc novnc websockify
x11vnc -forever -passwd 'STRONG-PASSWORD' -display :0
websockify --web /usr/share/novnc 6080 localhost:5900</pre>
          <span class="muted small">Then set the remote URL to <code>http://PC-IP:6080/vnc.html</code> — requires a reachable PC (port forward or VPN overlay such as Tailscale/ZeroTier on both machines).</span>
        </div>
        <div class="setup-step"><b>Apache Guacamole (clientless RDP/VNC/SSH)</b>
          <span class="muted small">Host Guacamole on your server; connect it to the PC via xrdp/VNC. Set the Guacamole web URL here.</span>
        </div>
        <div class="setup-step"><b>MeshCentral / RustDesk server</b>
          <span class="muted small">Self-hosted alternatives with browser clients and NAT traversal (outbound from the PC).</span>
        </div>
      </div>
      <a class="btn btn-blue mt" href="/settings">${icon('gear', 15)} Set remote URL in Settings</a>
    </div>
  </div>`;
    }
    return `
<div class="page-head">
  <h1>Remote OBS</h1>
  <p class="muted">IRLControl embeds your existing remote-access web client. It authenticates against that system — IRLControl never stores gateway credentials.</p>
</div>

  <div class="panel">
    <header class="panel-head">
      <h2 class="mono small">${e(remoteUrl)}</h2>
      <div class="head-actions">
        <button class="btn btn-dark btn-sm" id="remote-toggle">${icon('globe', 14)} Show embedded</button>
        <a class="btn btn-blue btn-sm" href="${e(remoteUrl)}" target="_blank" rel="noopener noreferrer">${icon('external', 14)} Open externally</a>
      </div>
    </header>
    <div class="panel-body">
      <div id="remote-hidden" class="center pad-lg muted">
        ${icon('monitor', 30)}<br>The embedded session is hidden. Show it here or open the gateway in a new tab.
      </div>
      <div id="remote-frame-wrap" hidden>
        <iframe id="remote-frame" class="remote-frame" title="Remote desktop gateway"
                referrerpolicy="no-referrer" allow="clipboard-read; clipboard-write; fullscreen"></iframe>
      </div>
      <p class="hint">If the gateway refuses to be embedded (X-Frame-Options / CSP), use “Open externally” — the gateway itself handles its own login.</p>
    </div>
  </div>`;
}

export function filesPage() {
    return `
<div class="page-head">
  <h1>File Manager</h1>
  <p class="muted">Files are stored on the hosted IRLControl server (in MySQL — the serverless filesystem is ephemeral). Get them onto the streaming PC via your remote-access session, or paste a file’s <b>direct link</b> into an OBS browser/media source — OBS on the PC pulls it from the cloud.</p>
</div>

<div class="dropzone" id="dropzone">
  ${icon('upload', 30)}
  <p class="dz-title">Drag &amp; drop files here — they upload to the IRLControl server</p>
  <p class="muted small" id="dz-limit">Max upload size: …</p>
  <button class="btn btn-blue mt" id="btn-browse">Browse files</button>
  <input type="file" id="file-input" multiple hidden>
</div>

<div class="panel" id="upload-panel" hidden>
  <header class="panel-head"><h2>Uploads</h2>
    <button class="btn btn-ghost btn-sm" id="btn-clear-queue">Clear</button>
  </header>
  <div class="panel-body"><div id="upload-queue" class="queue"></div></div>
</div>

<div class="panel">
  <header class="panel-head">
    <h2>Stored files <span class="muted small" id="files-count"></span></h2>
    <button class="btn btn-dark btn-sm" id="btn-files-refresh">${icon('refresh', 14)} Refresh</button>
  </header>
  <div class="panel-body">
    <p class="form-error" id="files-error" hidden></p>
    <div class="table-wrap">
      <table class="table" id="files-table">
        <thead><tr><th>Name</th><th>Type</th><th>Size</th><th>Uploaded</th><th class="th-actions"></th></tr></thead>
        <tbody id="files-tbody"></tbody>
      </table>
      <div class="muted center pad" id="files-empty">No files uploaded yet.</div>
    </div>
  </div>
</div>`;
}

export function settingsPage(publicSettings) {
    const passPlaceholder = publicSettings?.obs?.password_set
        ? '••••••••  (configured — leave blank to keep)'
        : 'Required if OBS enforces one';
    return `
<div class="page-head"><h1>Settings</h1></div>

<div class="settings-grid">
  <!-- OBS WebSocket -->
  <section class="panel">
    <header class="panel-head"><h2>${icon('video', 15)} OBS WebSocket</h2></header>
    <div class="panel-body">
      <p class="hint">IRLControl (cloud) connects directly to the PC’s OBS WebSocket — the PC must be reachable (port forward with a <b>strong</b> password, or a VPN overlay like Tailscale/ZeroTier on both machines, or a <b>Cloudflare Tunnel</b> — then enter the host as <code>wss://obs.yourdomain.com</code> and port <code>443</code>). No IRLControl software runs on the PC.</p>
      <label class="field"><span>Host / IP</span><input class="input" id="set-obs-host" placeholder="127.0.0.1 — or wss://obs.yourdomain.com via Cloudflare Tunnel"></label>
      <div class="field-row">
        <label class="field"><span>Port (default 4455)</span><input class="input" type="number" id="set-obs-port" min="1" max="65535"></label>
        <label class="field"><span>Password</span><input class="input" type="password" id="set-obs-pass" placeholder="${passPlaceholder}"></label>
      </div>
      <label class="check"><input type="checkbox" id="set-obs-clear"> Clear stored password</label>
      <label class="field"><span>Screenshot temp path (on the streaming PC) — optional</span>
        <input class="input" id="set-obs-shotpath" placeholder="e.g. C:/Users/Public/irl-preview.jpg (Windows) or /tmp/irl-preview.jpg (Linux)">
      </label>
      <p class="hint">Only needed if previews fail: OBS 31+ requires a writable PC-side path for SaveSourceScreenshot. IRLControl auto-probes public locations first; set this to override. The file is written and read by OBS on the PC — the panel never stores it.</p>
      <div class="btn-row mt"><button class="btn btn-dark btn-sm" data-test="obs">Test connection</button><span class="test-result" data-result="obs"></span></div>
    </div>
  </section>

  <!-- SNMP -->
  <section class="panel">
    <header class="panel-head"><h2>${icon('activity', 15)} PC Monitoring (SNMP)</h2></header>
    <div class="panel-body">
      <p class="hint">Agent-free machine monitoring: uptime, link status and per-interface traffic via the <b>standard SNMP service</b> of the PC’s OS (Windows “SNMP Service” feature, or <code>snmpd</code> on Xubuntu/Linux). This is network infrastructure, not IRLControl software.</p>
      <label class="check"><input type="checkbox" id="set-snmp-enabled"> Enable SNMP monitoring</label>
      <div class="field-row">
        <label class="field"><span>PC host/IP</span><input class="input" id="set-snmp-host" placeholder="PC LAN/WAN/VPN address"></label>
        <label class="field"><span>Community</span><input class="input" id="set-snmp-community" placeholder="public"></label>
      </div>
      <div class="field-row">
        <label class="field"><span>Port</span><input class="input" type="number" id="set-snmp-port" value="161"></label>
        <label class="field"><span>Timeout (ms)</span><input class="input" type="number" id="set-snmp-timeout" value="1200"></label>
      </div>
      <div class="btn-row mt"><button class="btn btn-dark btn-sm" data-test="snmp">Test SNMP</button><span class="test-result" data-result="snmp"></span></div>
    </div>
  </section>

  <!-- WoL -->
  <section class="panel">
    <header class="panel-head"><h2>${icon('zap', 15)} Wake-on-LAN</h2></header>
    <div class="panel-body">
      <div class="field-row">
        <label class="field"><span>PC MAC address</span><input class="input mono" id="set-wol-mac" placeholder="AA:BB:CC:DD:EE:FF"></label>
        <label class="field"><span>Broadcast address</span><input class="input mono" id="set-wol-broadcast" value="255.255.255.255"></label>
      </div>
      <div class="field-row">
        <label class="field"><span>UDP port</span><input class="input" type="number" id="set-wol-port" value="9"></label>
        <label class="field"><span>Startup timeout (ms)</span><input class="input" type="number" id="set-wol-timeout" value="120000"></label>
      </div>
      <div class="field-row">
        <label class="field"><span>Reachability check host</span><input class="input" id="set-wol-checkhost" placeholder="host to TCP-probe (default: OBS host)"></label>
        <label class="field"><span>Check port</span><input class="input" type="number" id="set-wol-checkport" placeholder="e.g. 4455"></label>
      </div>
      <p class="hint">${icon('alert', 13)} UDP broadcasts do not cross the public internet. Wake-on-LAN from the cloud only works if the broadcast reaches the PC’s LAN (same L2 network, a router with subnet-directed broadcast forwarding, or a VPN overlay). The panel never claims the PC is on before confirming reachability.</p>
      <div class="btn-row mt"><button class="btn btn-dark btn-sm" data-test="wol">Validate settings</button><span class="test-result" data-result="wol"></span></div>
    </div>
  </section>

  <!-- Remote + files -->
  <section class="panel">
    <header class="panel-head"><h2>${icon('monitor', 15)} Remote Access</h2></header>
    <div class="panel-body">
      <label class="field"><span>Remote desktop gateway URL</span><input class="input" id="set-remote-url" placeholder="https://guacamole.example.com/…"></label>
      <p class="hint">Embedded on the Remote OBS page. Gateway credentials stay inside the gateway.</p>
      <div class="btn-row mt"><button class="btn btn-dark btn-sm" data-test="remote">Test URL</button><span class="test-result" data-result="remote"></span></div>
      <h3 class="mt">${icon('folder', 15)} File storage</h3>
      <div class="field-row">
        <label class="field"><span>Max upload size (MB)</span><input class="input" type="number" id="set-files-max" value="2048"></label>
        <label class="check"><input type="checkbox" id="set-files-public"> Allow public direct file links (for OBS sources)</label>
      </div>
    </div>
  </section>

  <!-- Ingests -->
  <section class="panel settings-wide">
    <header class="panel-head"><h2>${icon('radio', 15)} Ingests</h2>
      <button class="btn btn-dark btn-sm" id="btn-add-ingest">${icon('upload', 14)} Add ingest</button>
    </header>
    <div class="panel-body">
      <p class="hint">1–4 ingests. Each card needs a source, quality thresholds (used for the status colours and the chart lines) and an optional OBS audio input for the Mute/Unmute buttons.</p>
      <div id="ingest-editor"></div>
    </div>
  </section>

  <!-- Demo mode -->
  <section class="panel">
    <header class="panel-head"><h2>${icon('play', 15)} Demo Mode</h2></header>
    <div class="panel-body">
      <label class="check"><input type="checkbox" id="set-demo-enabled"> Enable demo mode (simulated OBS &amp; PC)</label>
      <p class="hint">Shows a fully simulated streaming setup — fake OBS scenes, stream, preview and two demo ingests — so you can explore the panel without hardware. Your real settings are untouched and resume as soon as demo mode is off. The dashboard also offers a one-click “Try demo mode” button when OBS is offline.</p>
    </div>
  </section>

  <!-- Integrations / fix command -->
  <section class="panel">
    <header class="panel-head"><h2>${icon('wrench', 15)} Integrations</h2></header>
    <div class="panel-body">
      <p class="hint">Optional server-side hook: a command the IRLControl server may execute (configured by the host admin via the <code>FIX_COMMAND</code> environment variable) when the dashboard “Fix” button is pressed — e.g. <code>ssh pc@tailscale 'systemctl restart ingest'</code>. It runs on the <b>server</b>, not on the PC; keep it audited.</p>
    </div>
  </section>

  <!-- Security -->
  <section class="panel">
    <header class="panel-head"><h2>${icon('lock', 15)} Security</h2></header>
    <div class="panel-body">
      <div class="field-row three">
        <label class="field"><span>Current password</span><input class="input" type="password" id="pw-current"></label>
        <label class="field"><span>New password</span><input class="input" type="password" id="pw-new"></label>
        <label class="field"><span>Confirm</span><input class="input" type="password" id="pw-confirm"></label>
      </div>
      <div class="btn-row mt"><button class="btn btn-blue btn-sm" id="btn-password">Change password</button><span class="test-result" id="pw-result"></span></div>
    </div>
  </section>
</div>

<div class="savebar" id="savebar" hidden>
  <span class="muted">Unsaved changes</span>
  <button class="btn btn-green" id="btn-save">Save settings</button>
</div>`;
}
