<?php /** Dashboard — mirrors the IRL control-panel reference layout. */ ?>

<div class="grid grid-dash-top">
  <!-- 1 · STREAM -->
  <section class="panel" data-panel="stream">
    <header class="panel-head">
      <h2>Stream <span class="pill pill-red" id="pill-stream">Offline</span></h2>
      <button class="icon-btn collapse" aria-label="Collapse"><?= icon('chevron', 18) ?></button>
    </header>
    <div class="panel-body">
      <div class="btn-stack">
        <button class="btn btn-green btn-big" id="btn-stream-start" disabled><?= icon('video', 18) ?> Start</button>
        <button class="btn btn-red btn-big" id="btn-stream-stop" disabled><?= icon('stop', 18) ?> Stop</button>
      </div>
      <div class="btn-stack row-2">
        <button class="btn btn-dark" id="btn-record" disabled><?= icon('play', 15) ?> Record</button>
        <button class="btn btn-dark" id="btn-refresh" title="Force a fresh poll from the streaming PC"><?= icon('refresh', 15) ?> Refresh</button>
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
      <button class="icon-btn collapse" aria-label="Collapse"><?= icon('chevron', 18) ?></button>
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
      <button class="icon-btn collapse" aria-label="Collapse"><?= icon('chevron', 18) ?></button>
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
      <button class="icon-btn collapse" aria-label="Collapse"><?= icon('chevron', 18) ?></button>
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
      <button class="icon-btn collapse" aria-label="Collapse"><?= icon('chevron', 18) ?></button>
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
  <!-- EVENTS -->
  <section class="panel" data-panel="events">
    <header class="panel-head">
      <h2>Recent activity</h2>
      <button class="icon-btn collapse" aria-label="Collapse"><?= icon('chevron', 18) ?></button>
    </header>
    <div class="panel-body">
      <div id="event-list" class="events"><div class="muted center pad">No events yet.</div></div>
    </div>
  </section>

  <!-- OBS STATUS -->
  <section class="panel" data-panel="obsstatus">
    <header class="panel-head">
      <h2>OBS Status</h2>
      <button class="icon-btn collapse" aria-label="Collapse"><?= icon('chevron', 18) ?></button>
    </header>
    <div class="panel-body">
      <div class="kv">
        <div class="kv-row"><span>Connection</span><b id="obs-status"><span class="dot"></span> —</b></div>
        <div class="kv-row"><span>Version</span><b class="mono" id="obs-version">—</b></div>
        <div class="kv-row"><span>WebSocket</span><b class="mono" id="obs-ws">—</b></div>
        <div class="kv-row"><span>Latency</span><b class="mono" id="obs-latency">—</b></div>
        <div class="kv-row"><span>Error</span><b class="mono wrap" id="obs-error">—</b></div>
      </div>
    </div>
  </section>
</div>
