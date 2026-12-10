<?php /** Settings — all runtime configuration, stored in MySQL, secrets never returned to the browser. */ ?>
<div class="page-head"><h1>Settings</h1></div>

<div class="settings-grid">
  <!-- OBS WebSocket -->
  <section class="panel">
    <header class="panel-head"><h2><?= icon('video', 15) ?> OBS WebSocket</h2></header>
    <div class="panel-body">
      <p class="hint">IRLControl (cloud) connects directly to the PC’s OBS WebSocket — the PC must be reachable (port forward with a <b>strong</b> password, or a VPN overlay like Tailscale/ZeroTier on both machines, or a <b>Cloudflare Tunnel</b> — then enter the host as <code>wss://obs.yourdomain.com</code> and port <code>443</code>). No IRLControl software runs on the PC.</p>
      <label class="field"><span>Host / IP</span><input class="input" id="set-obs-host" placeholder="127.0.0.1 — or wss://obs.yourdomain.com via Cloudflare Tunnel"></label>
      <div class="field-row">
        <label class="field"><span>Port (default 4455)</span><input class="input" type="number" id="set-obs-port" min="1" max="65535"></label>
        <label class="field"><span>Password</span><input class="input" type="password" id="set-obs-pass" placeholder="<?= !empty($publicSettings['obs']['password_set']) ? '••••••••  (configured — leave blank to keep)' : 'Required if OBS enforces one' ?>"></label>
      </div>
      <label class="check"><input type="checkbox" id="set-obs-clear"> Clear stored password</label>
      <label class="field"><span>Screenshot temp path (on the streaming PC) — optional</span>
        <input class="input" id="set-obs-shotpath" placeholder="e.g. C:/Users/Public/irl-preview.jpg (Windows) or /tmp/irl-preview.jpg (Linux)">
      </label>
      <p class="hint">Only needed if previews fail: OBS 31+ requires a writable PC-side path for SaveSourceScreenshot. IRLControl auto-probes public locations first; set this to override. The file is written and read by OBS on the PC — the panel never stores it.</p>
      <div class="btn-row mt"><button class="btn btn-dark btn-sm" data-test="obs">Test connection</button><span class="test-result" data-result="obs"></span></div>
    </div>
  </section>

  <!-- Remote + files -->
  <section class="panel">
    <header class="panel-head"><h2><?= icon('monitor', 15) ?> Remote Access</h2></header>
    <div class="panel-body">
      <label class="field"><span>Remote desktop gateway URL</span><input class="input" id="set-remote-url" placeholder="https://guacamole.example.com/…"></label>
      <p class="hint">Embedded on the Remote OBS page. Gateway credentials stay inside the gateway.</p>
      <div class="btn-row mt"><button class="btn btn-dark btn-sm" data-test="remote">Test URL</button><span class="test-result" data-result="remote"></span></div>
      <h3 class="mt"><?= icon('folder', 15) ?> File storage</h3>
      <div class="field-row">
        <label class="field"><span>Max upload size (MB)</span><input class="input" type="number" id="set-files-max" value="2048"></label>
        <label class="check"><input type="checkbox" id="set-files-public"> Allow public direct file links (for OBS sources)</label>
      </div>
    </div>
  </section>

  <!-- Ingests -->
  <section class="panel settings-wide">
    <header class="panel-head"><h2><?= icon('radio', 15) ?> Ingests</h2>
      <button class="btn btn-dark btn-sm" id="btn-add-ingest"><?= icon('upload', 14) ?> Add ingest</button>
    </header>
    <div class="panel-body">
      <p class="hint">1–4 ingests. Each card needs a source, quality thresholds (used for the status colours and the chart lines) and an optional OBS audio input for the Mute/Unmute buttons.</p>
      <div id="ingest-editor"></div>
    </div>
  </section>

  <!-- PC connection mode -->
  <section class="panel">
    <header class="panel-head"><h2><?= icon('radio', 15) ?> PC Connection</h2></header>
    <div class="panel-body">
      <p class="hint">How the hosted panel reaches OBS on your streaming PC.</p>
      <label class="check"><input type="radio" name="conmode" value="direct" id="set-con-direct"> <b>Direct</b> — the panel connects out to the PC's OBS WebSocket (needs port forward / VPN, IP:4455 in the OBS section)</label>
      <label class="check"><input type="radio" name="conmode" value="bridge" id="set-con-bridge"> <b>Browser-source bridge</b> (recommended, no ports) — a Browser Source inside OBS connects out to the panel and relays everything. The OBS WebSocket password never leaves your PC.</label>
      <div id="bridge-config" hidden>
        <p class="hint">Add this link as a <b>Browser Source</b> in OBS (one time — it stays hidden and runs silently):</p>
        <div class="btn-row">
          <input class="input mono" id="bridge-url" readonly>
          <button class="btn btn-blue btn-sm" id="btn-generate">Generate link</button>
          <button class="btn btn-dark btn-sm" id="btn-copy-bridge">Copy</button>
        </div>
        <p class="hint">In OBS: Sources → + → Browser → paste the link, width 1, height 1 (tiny is fine). The OBS WebSocket password and port are entered <b>inside that browser source's own settings</b> on the PC — the panel never sees them.</p>
      </div>
    </div>
  </section>

  <!-- Stream servers / auto switcher -->
  <section class="panel settings-wide">
    <header class="panel-head"><h2><?= icon('activity', 15) ?> Stream servers &amp; auto switcher</h2>
      <button class="btn btn-dark btn-sm" id="btn-add-server"><?= icon('plus', 14) ?> Add server</button>
    </header>
    <div class="panel-body">
      <p class="hint">NOALBS-Cloud-style auto switching: the browser-source bridge polls each stats URL every second inside OBS and switches scenes on your triggers — the bitrate signal decides, with a hold time so brief dips don’t flip scenes. The panel stores the config and history; the switching runs on your PC.</p>
      <div class="field-row three mt">
        <label class="check"><input type="checkbox" id="set-sw-auto"> Enable auto scene switching</label>
        <label class="field"><span>Hold time before switching (seconds)</span><input class="input" type="number" id="set-sw-hold" value="5" min="1" max="60"></label>
        <div></div>
      </div>
      <div class="field-row three">
        <label class="field"><span>Live scene (recovered)</span><input class="input" id="set-sw-live" placeholder="LIVE"></label>
        <label class="field"><span>Low-bitrate scene</span><input class="input" id="set-sw-low" placeholder="LOW"></label>
        <label class="field"><span>BRB / offline scene</span><input class="input" id="set-sw-brb" placeholder="BRB"></label>
      </div>
      <div id="server-editor" class="mt"></div>
    </div>
  </section>

  <!-- Demo mode -->
  <section class="panel">
    <header class="panel-head"><h2><?= icon('play', 15) ?> Demo Mode</h2></header>
    <div class="panel-body">
      <label class="check"><input type="checkbox" id="set-demo-enabled"> Enable demo mode (simulated OBS &amp; PC)</label>
      <p class="hint">Shows a fully simulated streaming setup — fake OBS scenes, stream, preview and two demo ingests — so you can explore the panel without hardware. Your real settings are untouched and resume as soon as demo mode is off. The dashboard also offers a one-click “Try demo mode” button when OBS is offline.</p>
    </div>
  </section>

  <!-- Integrations / fix command -->
  <section class="panel">
    <header class="panel-head"><h2><?= icon('wrench', 15) ?> Integrations</h2></header>
    <div class="panel-body">
      <p class="hint">Optional server-side hook: a command the IRLControl server may execute (configured by the host admin in <code>config.php</code> → <code>'fix_command'</code>) when the dashboard “Fix” button is pressed — e.g. <code>ssh pc@tailscale 'systemctl restart ingestrmp'</code>. It runs on the <b>server</b>, not on the PC; keep it audited.</p>
    </div>
  </section>

  <!-- Security -->
  <section class="panel">
    <header class="panel-head"><h2><?= icon('lock', 15) ?> Security</h2></header>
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
</div>
