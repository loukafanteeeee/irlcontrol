<?php /** Scenes page — preview + scene grid + sources. */ ?>
<div class="grid grid-scenes">
  <div class="scenes-main">
    <section class="panel">
      <header class="panel-head"><h2>Program Preview <span class="rt">real-time</span></h2>
        <div class="head-actions">
          <span class="pill pill-muted" id="scenes-obs-pill">OBS —</span>
          <button class="btn btn-dark btn-sm" id="scenes-refresh"><?= icon('refresh', 14) ?> Refresh</button>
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
</div>
