/* File Manager page — cloud uploads with progress, list, download, direct links. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const CSRF = document.querySelector('meta[name="csrf-token"]')?.content || '';

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers: Object.assign({ 'X-CSRF-Token': CSRF }, opts.body ? { 'Content-Type': 'application/json' } : {}),
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
    let data = null;
    try { data = await res.json(); } catch { /* ignore */ }
    if (res.status === 401) { window.location.href = '/login'; throw new Error('auth'); }
    if (!res.ok) throw new Error((data && (data.error || (data.errors && data.errors.join('; ')))) || `HTTP ${res.status}`);
    return data;
  }

  const fmtBytes = (b) => {
    if (b == null || !isFinite(b)) return '—';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0, v = b;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return v.toFixed(i ? 1 : 0) + ' ' + u[i];
  };

  const queue = []; // {id, name, size, progress, phase, error}
  let publicLinks = true;

  function renderQueue() {
    const el = $('upload-queue');
    $('upload-panel').hidden = queue.length === 0;
    el.innerHTML = queue.map((q) => `
      <div class="queue-item">
        <div class="qi-top">
          <span class="qi-name">${esc(q.name)}</span>
          <span>${q.phase === 'error'
            ? `<span class="pill pill-red">${esc(q.error || 'Failed')}</span>`
            : q.phase === 'done'
              ? '<span class="pill pill-green">Stored on server</span>'
              : `<span class="mono">${q.progress}% · ${fmtBytes(q.size)}</span>`}</span>
        </div>
        ${q.phase === 'uploading' ? `<div class="progress"><div class="progress-fill" style="width:${q.progress}%"></div></div>` : ''}
      </div>`).join('');
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function uploadFile(file, item) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/files/upload');
      xhr.setRequestHeader('X-CSRF-Token', CSRF);
      xhr.withCredentials = true;
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          item.progress = Math.round((e.loaded / e.total) * 100);
          renderQueue();
        }
      };
      xhr.onload = () => {
        let body = null;
        try { body = JSON.parse(xhr.responseText); } catch { /* ignore */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body);
        else reject(new Error((body && body.error) || `Upload failed (HTTP ${xhr.status})`));
      };
      xhr.onerror = () => reject(new Error('Network error during upload'));
      const fd = new FormData();
      fd.append('file', file, file.name);
      fd.append('csrf', CSRF);
      xhr.send(fd);
    });
  }

  async function uploadFiles(files) {
    for (const file of files) {
      const item = { id: file.name + file.size + Math.random(), name: file.name, size: file.size, progress: 0, phase: 'uploading' };
      queue.unshift(item);
      renderQueue();
      try {
        await uploadFile(file, item);
        item.phase = 'done';
        item.progress = 100;
      } catch (e) {
        item.phase = 'error';
        item.error = e.message;
      }
      renderQueue();
    }
    await loadFiles();
    setTimeout(() => {
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].phase === 'done') queue.splice(i, 1);
      }
      renderQueue();
    }, 4000);
  }

  function typeBadge(mime, name) {
    const ext = (name.split('.').pop() || '').toUpperCase().slice(0, 5);
    return `<span class="pill pill-muted">${esc(ext || mime)}</span>`;
  }

  async function loadFiles() {
    try {
      const res = await api('/api/files');
      publicLinks = !!res.public_links;
      const rows = res.files || [];
      $('files-count').textContent = rows.length ? `${rows.length} file(s)` : '';
      $('files-empty').hidden = rows.length > 0;
      $('files-tbody').innerHTML = rows.map((f) => `
        <tr>
          <td>${esc(f.orig_name)}</td>
          <td>${typeBadge(f.mime, f.orig_name)}</td>
          <td class="mono">${fmtBytes(f.size)}</td>
          <td class="mono">${new Date(f.uploaded_at * 1000).toLocaleString([], { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</td>
          <td class="td-actions">
            <a class="btn btn-dark btn-sm" href="/api/files/download?id=${f.id}" title="Download">${'⬇'}</a>
            ${publicLinks ? `<button class="btn btn-dark btn-sm" data-copy="/f/${f.id}" title="Copy public direct link (for OBS sources)">🔗</button>` : ''}
            <button class="btn btn-dark btn-sm" data-del="${f.id}" data-name="${esc(f.orig_name)}" title="Delete">✕</button>
          </td>
        </tr>`).join('');
      $('files-tbody').querySelectorAll('[data-copy]').forEach((b) => {
        b.addEventListener('click', () => {
          navigator.clipboard.writeText(window.location.origin + b.dataset.copy)
            .then(() => { b.textContent = '✓'; setTimeout(() => { b.textContent = '🔗'; }, 1200); })
            .catch(() => alert(window.location.origin + b.dataset.copy));
        });
      });
      $('files-tbody').querySelectorAll('[data-del]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!window.confirm(`Delete "${b.dataset.name}" from the IRLControl server?`)) return;
          try { await api('/api/files/delete', { method: 'POST', body: { id: b.dataset.del } }); await loadFiles(); }
          catch (e) { showError(e.message); }
        });
      });
    } catch (e) {
      showError(e.message);
    }
  }

  function showError(msg) {
    const el = $('files-error');
    el.textContent = msg;
    el.hidden = false;
    setTimeout(() => { el.hidden = true; }, 6000);
  }

  // dropzone
  const dz = $('dropzone');
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('drag');
    uploadFiles(Array.from(e.dataTransfer.files));
  });
  $('btn-browse').addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', (e) => {
    uploadFiles(Array.from(e.target.files));
    e.target.value = '';
  });
  $('btn-clear-queue').addEventListener('click', () => { queue.length = 0; renderQueue(); });
  $('btn-files-refresh').addEventListener('click', loadFiles);

  // fetch upload limit hint from settings + the PHP server limit
  api('/api/settings').then((res) => {
    const f = res.settings?.files;
    const cfg = f?.max_upload_mb, srv = f?.server_max_upload_mb;
    const eff = Math.min(cfg ?? srv ?? 10, srv ?? cfg ?? 10);
    let text = `Max upload size: ${eff} MB` +
      (srv !== cfg ? ` (config: ${cfg} MB, server PHP limit: ${srv} MB)` : '');
    if (f?.serverless) {
      text += ' - serverless hosting: uploaded files are stored temporarily and may disappear (quick transfers only)';
    } else {
      text += ' - files are stored on the IRLControl server, not on the streaming PC';
    }
    $('dz-limit').textContent = text;
  }).catch(() => {});

  loadFiles();
})();
