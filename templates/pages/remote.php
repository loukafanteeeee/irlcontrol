<?php /** Remote access — embeds YOUR hosted remote desktop gateway (no remote-access software in IRLControl). */ ?>
<div class="page-head">
  <h1>Remote OBS</h1>
  <p class="muted">IRLControl embeds your existing remote-access web client. It authenticates against that system — IRLControl never stores gateway credentials.</p>
</div>

<?php $remoteUrl = trim((string)($publicSettings['remote']['url'] ?? '')); ?>
<?php if ($remoteUrl === ''): ?>
  <div class="panel">
    <div class="panel-body center pad-lg">
      <?= icon('monitor', 34) ?>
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
      <a class="btn btn-blue mt" href="/settings"><?= icon('gear', 15) ?> Set remote URL in Settings</a>
    </div>
  </div>
<?php else: ?>
  <div class="panel">
    <header class="panel-head">
      <h2 class="mono small"><?= e($remoteUrl) ?></h2>
      <div class="head-actions">
        <button class="btn btn-dark btn-sm" id="remote-toggle"><?= icon('globe', 14) ?> Show embedded</button>
        <a class="btn btn-blue btn-sm" href="<?= e($remoteUrl) ?>" target="_blank" rel="noopener noreferrer"><?= icon('external', 14) ?> Open externally</a>
      </div>
    </header>
    <div class="panel-body">
      <div id="remote-hidden" class="center pad-lg muted">
        <?= icon('monitor', 30) ?><br>The embedded session is hidden. Show it here or open the gateway in a new tab.
      </div>
      <div id="remote-frame-wrap" hidden>
        <iframe id="remote-frame" class="remote-frame" title="Remote desktop gateway"
                referrerpolicy="no-referrer" allow="clipboard-read; clipboard-write; fullscreen"></iframe>
      </div>
      <p class="hint">If the gateway refuses to be embedded (X-Frame-Options / CSP), use “Open externally” — the gateway itself handles its own login.</p>
    </div>
  </div>
<?php endif; ?>
