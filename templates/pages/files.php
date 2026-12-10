<?php /** Cloud file manager — uploads live on the hosted server. */ ?>
<div class="page-head">
  <h1>File Manager</h1>
  <p class="muted">Files are stored on the hosted IRLControl server (MySQL metadata + server storage). Get them onto the streaming PC via your remote-access session, or paste a file’s <b>direct link</b> into an OBS browser/media source — OBS on the PC pulls it from the cloud.</p>
</div>

<div class="dropzone" id="dropzone">
  <?= icon('upload', 30) ?>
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
    <button class="btn btn-dark btn-sm" id="btn-files-refresh"><?= icon('refresh', 14) ?> Refresh</button>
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
</div>
