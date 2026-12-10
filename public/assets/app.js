/* IRLControl — client app (vanilla JS, no build step).
 * Polls the hosted PHP API every 2 s and renders real measurements.
 * Everything unavailable is displayed honestly as "-". ASCII-only strings:
 * this file may be round-tripped by text tools without encoding damage. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const CSRF = document.querySelector('meta[name="csrf-token"]')?.content || '';
  const page = document.body.dataset.page;

  // ------------------------------------------------------------ helpers

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers: Object.assign(
        { 'X-CSRF-Token': CSRF },
        opts.body ? { 'Content-Type': 'application/json' } : {}
      ),
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
    let data = null;
    try { data = await res.json(); } catch { /* non-json */ }
    if (res.status === 401) { window.location.href = '/login'; throw new Error('auth'); }
    if (!res.ok) {
      const msg = (data && (data.error || (data.errors && data.errors.join('; ')))) || `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return data;
  }

  function fmtKbps(v) {
    if (v == null || !isFinite(v)) return '-';
    return v >= 1000 ? (v / 1000).toFixed(2) + ' Mbit/s' : Math.round(v) + ' kbit/s';
  }
  function fmtUptime(sec) {
    if (sec == null || !isFinite(sec) || sec < 0) return '-';
    const s = Math.floor(sec);
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    if (d) return `${d}d ${h}h ${m}m`;
    if (h) return `${h}h ${m}m ${ss}s`;
    if (m) return `${m}m ${ss}s`;
    return `${ss}s`;
  }
  function fmtDur(sec) {
    if (sec == null || !isFinite(sec)) return '-';
    const s = Math.floor(sec);
    return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60]
      .map((x) => String(x).padStart(2, '0')).join(':');
  }
  function fmtBytes(b) {
    if (b == null || !isFinite(b)) return '-';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0, v = b;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return v.toFixed(i ? 1 : 0) + ' ' + u[i];
  }
  function fmtTime(ts) {
    return ts ? new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '-';
  }
  function setDot(el, state) {
    if (!el) return;
    el.className = 'dot ' + (state === 'online' || state === 'connected' ? 'ok pulse'
      : state === 'offline' || state === 'failed' ? 'err'
      : state === 'low' || state === 'connecting' || state === 'waiting' ? 'warn pulse' : '');
  }
  function setPill(el, text, cls) {
    if (!el) return;
    el.textContent = text;
    el.className = 'pill ' + cls;
  }
  const STATUS_PILL = {
    online: ['online', 'pill-green'], connected: ['connected', 'pill-green'],
    low: ['low', 'pill-yellow'], idle: ['idle', 'pill-gray'],
    offline: ['offline', 'pill-red'], unavailable: ['n/a', 'pill-gray'],
    disconnected: ['offline', 'pill-red'], connecting: ['...', 'pill-yellow'],
  };
  function pillFor(status) { return STATUS_PILL[status] || ['-', 'pill-gray']; }

  function confirmDialog(msg) { return window.confirm(msg); }

  // ------------------------------------------------------------ navigation drawer + logout

  const drawer = $('nav-drawer'), backdrop = $('nav-backdrop');
  function toggleDrawer(open) {
    if (!drawer) return;
    drawer.hidden = !open;
    backdrop.hidden = !open;
  }
  $('nav-toggle')?.addEventListener('click', () => toggleDrawer(true));
  $('nav-close')?.addEventListener('click', () => toggleDrawer(false));
  backdrop?.addEventListener('click', () => toggleDrawer(false));
  $('logout-btn')?.addEventListener('click', async (e) => {
    e.preventDefault();
    try { await api('/api/logout', { method: 'POST', body: {} }); } catch { /* ignore */ }
    window.location.href = '/login';
  });

  // collapsible panels (persisted)
  document.querySelectorAll('.panel[data-panel], .panel').forEach((p) => {
    const key = 'irl.collapse.' + (p.dataset.panel || p.querySelector('.panel-head h2')?.textContent?.trim() || p.id);
    if (localStorage.getItem(key) === '1') p.classList.add('collapsed');
    p.querySelector('.collapse')?.addEventListener('click', () => {
      p.classList.toggle('collapsed');
      localStorage.setItem(key, p.classList.contains('collapsed') ? '1' : '0');
    });
  });

  // ------------------------------------------------------------ realtime state

  const state = {
    snap: null,
    pollTimer: null,
    previewTimer: null,
    wolTimer: null,
    visible: document.visibilityState === 'visible',
  };
  document.addEventListener('visibilitychange', () => { state.visible = document.visibilityState === 'visible'; });

  function setConn(stateOk) {
    const dot = $('conn-dot'), label = $('conn-label');
    if (!dot) return;
    if (stateOk === true) { dot.className = 'dot ok'; label.textContent = 'Live'; }
    else if (stateOk === false) { dot.className = 'dot err'; label.textContent = 'Reconnecting...'; }
    else { dot.className = 'dot warn'; label.textContent = 'Connecting...'; }
  }

  // ------------------------------------------------------------ polling

  function startPolling() {
    if (state.pollTimer) return;
    const tick = async () => {
      if (!state.visible) return;
      try {
        const wantPreview = page === 'dashboard' || page === 'scenes';
        const res = await api('/api/status' + (wantPreview ? '?preview=1' : ''));
        state.snap = res.snapshot;
        setConn(true);
        render();
      } catch (e) {
        if (e.message !== 'auth') setConn(false);
      }
    };
    tick();
    state.pollTimer = setInterval(tick, 2000);
  }

  // ------------------------------------------------------------ bitrate chart

  function renderChart(container, ingest) {
    if (!container || !ingest) return;
    const hist = ingest.history || [];
    const warn = ingest.thresholds?.warn ?? 1500;
    const off = ingest.thresholds?.offline ?? 300;
    const W = 600, H = 220, padL = 44, padR = 10, padT = 14, padB = 18;
    const iw = W - padL - padR, ih = H - padT - padB;
    const values = hist.map((h) => h.v);
    const yMax = Math.max(warn * 1.25, Math.max(1, ...values) * 1.15);
    const x = (i) => padL + (hist.length <= 1 ? iw / 2 : (i / (hist.length - 1)) * iw);
    const y = (v) => padT + ih - (Math.max(0, v) / yMax) * ih;

    let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">`;
    const gridSteps = 4;
    for (let g = 0; g <= gridSteps; g++) {
      const gy = padT + (ih / gridSteps) * g;
      const gv = Math.round((yMax * (1 - g / gridSteps)));
      svg += `<line x1="${padL}" y1="${gy}" x2="${W - padR}" y2="${gy}" stroke="#3a4146" stroke-width="1"/>`;
      svg += `<text x="${padL - 6}" y="${gy + 3}" text-anchor="end" font-size="9" fill="#6f777d">${gv >= 1000 ? (gv / 1000).toFixed(1) + 'M' : gv + 'k'}</text>`;
    }
    [[off, '#c94343', 'Offline'], [warn, '#e8a33d', 'Low-bitrate']].forEach(([v, color, label]) => {
      const ty = y(v);
      svg += `<line x1="${padL}" y1="${ty}" x2="${W - padR}" y2="${ty}" stroke="${color}" stroke-width="1.4" stroke-dasharray="5 4"/>`;
      svg += `<rect x="${W - padR - 78}" y="${ty - 8}" rx="2" width="74" height="15" fill="${color}"/><text x="${W - padR - 41}" y="${ty + 3}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#232323">${label}</text>`;
    });
    if (hist.length >= 2) {
      const pts = hist.map((h, i) => `${x(i).toFixed(1)},${y(h.v).toFixed(1)}`).join(' ');
      svg += `<polygon points="${padL},${y(0)} ${pts} ${x(hist.length - 1)},${y(0)}" fill="rgba(255,255,255,0.05)"/>`;
      svg += `<polyline points="${pts}" fill="none" stroke="#e8eaec" stroke-width="1.8" stroke-linejoin="round"/>`;
      hist.forEach((h, i) => {
        if (i % Math.ceil(hist.length / 30) === 0 || i === hist.length - 1) {
          svg += `<circle cx="${x(i).toFixed(1)}" cy="${y(h.v).toFixed(1)}" r="2.4" fill="#fff"/>`;
        }
      });
    } else {
      svg += `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" font-size="12" fill="#6f777d">collecting samples...</text>`;
    }
    svg += '</svg>';
    container.innerHTML = svg;
  }

  /* Inline SVG icons — geometry inspired by the Lucide set (ISC license). */

  function icon(name, size) {
    const p = {
      mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/>',
      'mic-off': '<path d="M2 2l20 20"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V5a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/>',
      video: '<path d="m16 13 5.22 3.48a.5.5 0 0 0 .78-.42V7.87a.5.5 0 0 0-.75-.43L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
      stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
      play: '<polygon points="6 3 20 12 6 21 6 3"/>',
      check: '<path d="M20 6 9 17l-5-5"/>',
      zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
      image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
    }[name] || '';
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${size || 15}" height="${size || 15}" style="vertical-align:-3px">${p}</svg>`;
  }
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ------------------------------------------------------------ ingest rows (dashboard)

  function renderIngestRow(ing) {
    const [pillText, pillCls] = pillFor(ing.status);
    const muted = ing.mute_input ? state.snap?.obs?.mutes?.[ing.mute_input] : null;
    const muteConfigured = !!ing.mute_input;
    const obsUp = state.snap?.obs?.status === 'connected';
    const muteBtn = muteConfigured
      ? `<button class="btn btn-blue btn-sm" data-mute="${esc(ing.mute_input)}" data-to="${muted ? '0' : '1'}" ${obsUp ? '' : 'disabled'}>${icon(muted ? 'mic' : 'mic-off', 13)} ${muted ? 'Unmute' : 'Mute'}</button>`
      : '';
    return `
      <div class="ingest-row">
        <div class="ingest-name">${icon('mic', 15)}<span class="nm">${esc(ing.name)}</span></div>
        <div class="ingest-sub">${fmtKbps(ing.bitrate_kbps)} - up ${fmtUptime(ing.uptime_sec)}</div>
        <span class="pill ${pillCls}" style="margin-left:6px">${pillText}</span>
        <div class="ingest-actions">
          ${muteBtn}
          <button class="btn btn-yellow btn-sm" data-fix="1" title="Run the server-side fix command (if configured)">Fix</button>
        </div>
      </div>
      ${ing.status === 'unavailable' && ing.error ? `<div class="ingest-sub wrap">${esc(ing.error)}</div>` : ''}`;
  }

  function bindDynamic() {
    document.querySelectorAll('[data-mute]').forEach((b) => {
      if (b.dataset.bound) return;
      b.dataset.bound = '1';
      b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          await api('/api/mute', { method: 'POST', body: { input: b.dataset.mute, mute: b.dataset.to === '1' } });
        } catch (e) { alert(e.message); }
        setTimeout(() => { b.disabled = false; }, 600);
      });
    });
    document.querySelectorAll('[data-fix]').forEach((b) => {
      if (b.dataset.bound) return;
      b.dataset.bound = '1';
      b.addEventListener('click', async () => {
        if (!confirmDialog('Run the server-side fix command?')) return;
        b.disabled = true;
        try {
          const res = await api('/api/fix', { method: 'POST', body: {} });
          if (!res.ok) alert(res.error || 'Fix command failed (exit ' + res.exit_code + ').\n' + (res.output || ''));
        } catch (e) { alert(e.message); }
        b.disabled = false;
      });
    });
  }

  // ------------------------------------------------------------ main render

  function updateDemo(snap) {
    const banner = $('demo-banner');
    if (banner) {
      banner.hidden = !snap?.demo;
      const exit = $('demo-exit');
      if (exit && !exit.dataset.bound) {
        exit.dataset.bound = '1';
        exit.addEventListener('click', async () => {
          exit.disabled = true;
          try { await api('/api/demo', { method: 'POST', body: { enabled: false } }); } catch { /* ignore */ }
          window.location.reload();
        });
      }
    }
    const tryBtn = $('btn-try-demo');
    if (tryBtn) {
      tryBtn.hidden = !!snap?.demo || snap?.obs?.status === 'connected';
      if (!tryBtn.dataset.bound) {
        tryBtn.dataset.bound = '1';
        tryBtn.addEventListener('click', async () => {
          tryBtn.disabled = true;
          tryBtn.textContent = 'Starting demo...';
          try { await api('/api/demo', { method: 'POST', body: { enabled: true } }); } catch (e) { alert(e.message); }
          window.location.reload();
        });
      }
    }
  }

  // ---------------------------------------------------------- state banner + stream servers

  function renderSwitcher(s) {
    const sw = s.switcher;
    if (!sw) return;
    const auto = sw.auto || { state: 'unknown', since: null };
    const banner = $('state-banner');
    if (banner) {
      banner.hidden = auto.state === 'unknown';
      banner.dataset.state = auto.state;
      const label = { live: 'LIVE', low: 'LOW BITRATE', brb: 'BRB', offline: 'OFFLINE' }[auto.state] || auto.state.toUpperCase();
      $('sb-state').textContent = label;
      const sinceSec = auto.since ? Math.max(0, (s.now || Date.now() / 1000) - auto.since) : null;
      $('sb-since').textContent = sinceSec != null ? 'for ' + fmtUptime(sinceSec) : '';
      const cur = s.obs?.current;
      $('sb-sub').textContent = cur ? 'On air scene: ' + cur + (sw.servers?.length ? ' · monitored: ' + sw.servers.map((x) => x.name).join(', ') : '') : '';
    }
    const autoPill = $('srv-auto-pill');
    if (autoPill) {
      autoPill.textContent = auto.state === 'unknown' ? 'auto: idle' : 'auto: ' + auto.state.toUpperCase();
      autoPill.className = 'pill ' + (auto.state === 'live' ? 'pill-green' : auto.state === 'low' ? 'pill-yellow' : auto.state === 'brb' || auto.state === 'offline' ? 'pill-red' : 'pill-muted');
    }

    // server cards
    const grid = $('servers-grid');
    if (grid && Array.isArray(sw.servers) && sw.servers.length) {
      grid.innerHTML = sw.servers.map((sv) => {
        const kbps = sv.kbps;
        const stCls = sv.status === 'live' ? 'pill-green' : sv.status === 'low' ? 'pill-yellow' : sv.status === 'offline' ? 'pill-red' : 'pill-gray';
        const stText = sv.status === 'live' ? 'OK' : sv.status === 'low' ? 'Low' : sv.status === 'offline' ? 'Offline' : sv.status === 'unavailable' ? 'n/a' : sv.status;
        const hist = (sv.history || []).map((h) => h.v);
        return `
        <div class="server-card">
          <div class="sc-name"><span>${esc(sv.name)}</span><span class="pill ${stCls}">${stText}</span></div>
          <div class="sc-kbps">${fmtKbps(kbps)}</div>
          <div class="sc-chart" id="srv-chart-${esc(sv.name)}"></div>
          <div class="sc-status">thresholds: low < ${sv.warn} kbps · offline ≤ ${sv.offline} kbps</div>
        </div>`;
      }).join('');
      sw.servers.forEach((sv) => {
        const holder = document.getElementById('srv-chart-' + sv.name);
        if (holder) renderServerChart(holder, sv);
      });
    }
    const hint = $('servers-hint');
    if (hint) {
      hint.hidden = !sw.servers?.length;
      hint.textContent = sw.servers?.length
        ? 'The browser-source bridge polls these stats URLs every second and switches scenes on the triggers above.'
        : 'Configure stream servers in Settings → Stream servers to enable auto scene switching.';
    }
  }

  function renderServerChart(container, sv) {
    const hist = sv.history || [];
    const warn = sv.warn ?? 1500;
    const off = sv.offline ?? 300;
    const W = 240, H = 60, padL = 6, padR = 4, padT = 4, padB = 4;
    const iw = W - padL - padR, ih = H - padT - padB;
    const values = hist.map((h) => h.v);
    const yMax = Math.max(warn * 1.3, Math.max(1, ...values) * 1.15);
    const x = (i) => padL + (hist.length <= 1 ? iw / 2 : (i / (hist.length - 1)) * iw);
    const y = (v) => padT + ih - (Math.max(0, v) / yMax) * ih;
    let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">`;
    [[off, '#c94343'], [warn, '#e8a33d']].forEach(([v, color]) => {
      svg += `<line x1="${padL}" y1="${y(v).toFixed(1)}" x2="${W - padR}" y2="${y(v).toFixed(1)}" stroke="${color}" stroke-width="1" stroke-dasharray="4 4" opacity="0.8"/>`;
    });
    if (hist.length >= 2) {
      const pts = hist.map((h, i) => `${x(i).toFixed(1)},${y(h.v).toFixed(1)}`).join(' ');
      svg += `<polygon points="${padL},${y(0)} ${pts} ${x(hist.length - 1)},${y(0)}" fill="rgba(43,127,212,0.15)"/>`;
      svg += `<polyline points="${pts}" fill="none" stroke="#67e8f9" stroke-width="1.6"/>`;
    }
    svg += '</svg>';
    container.innerHTML = svg;
  }

  function render() {
    const s = state.snap;
    if (!s) return;
    updateDemo(s);
    renderSwitcher(s);
    const obs = s.obs || {}, rt = obs.runtime, snmp = s.pc?.snmp;

    // --- stream panel
    const streamOn = !!(rt && rt.stream_active);
    setPill($('pill-stream'), streamOn ? 'Live' : 'Offline', streamOn ? 'pill-green' : 'pill-red');
    const obsUp = obs.status === 'connected';
    $('btn-stream-start').disabled = !obsUp || streamOn;
    $('btn-stream-stop').disabled = !obsUp || !streamOn;
    $('btn-record').disabled = !obsUp;
    $('btn-record').innerHTML = rt && rt.record_active
      ? icon('stop', 15) + ' Stop rec' + (rt.record_paused ? ' (paused)' : '')
      : icon('play', 15) + ' Record';
    $('btn-record').classList.toggle('btn-red', !!(rt && rt.record_active));
    $('btn-record').classList.toggle('btn-dark', !(rt && rt.record_active));
    $('st-bitrate').textContent = streamOn ? fmtKbps(rt.bitrate_kbps) : '-';
    $('st-duration').textContent = streamOn ? (rt.stream_timecode || fmtDur(rt.stream_duration_sec)) : '-';
    $('st-fps').textContent = obsUp ? (rt.fps ?? '-') : '-';
    $('st-cpu').textContent = obsUp ? ((rt.cpu != null ? rt.cpu + ' %' : '-') + ' / ' + (rt.mem_mb != null ? rt.mem_mb + ' MB' : '-')) : '-';
    $('st-dropped').textContent = obsUp ? (rt.dropped_total != null ? rt.dropped_total + (rt.dropped_per_sec != null ? ` (${rt.dropped_per_sec}/s)` : '') : '-') : '-';
    const hint = $('stream-hint');
    if (!obsUp) { hint.hidden = false; hint.textContent = obs.error || 'OBS is offline.'; } else hint.hidden = true;

    // --- ingest rows (dashboard compact)
    const rowsEl = $('ingest-rows');
    if (rowsEl) {
      const ings = s.ingests || [];
      rowsEl.innerHTML = ings.length
        ? ings.map(renderIngestRow).join('')
        : '<div class="muted center pad">No ingests configured - add them in Settings.</div>';
      bindDynamic();
    }

    // --- scenes panel
    const pillScene = $('pill-scene');
    if (pillScene) {
      pillScene.hidden = false;
      pillScene.textContent = obs.current ? 'Ingest' : '-';
    }
    const sceneList = $('scene-list');
    if (sceneList) {
      const scenes = obs.scenes || [];
      sceneList.innerHTML = obsUp && scenes.length
        ? scenes.slice(0, 8).map((sc) => {
            const cur = sc === obs.current;
            return `<button class="btn ${cur ? 'btn-green' : 'btn-blue'}" data-scene="${esc(sc)}">${cur ? icon('check', 15) : icon('image', 15)} ${esc(sc)}</button>`;
          }).join('')
        : `<div class="muted center pad">${obsUp ? 'No scenes found in OBS.' : 'OBS is offline.'}</div>`;
      sceneList.querySelectorAll('[data-scene]').forEach((b) => {
        if (b.dataset.bound) return;
        b.dataset.bound = '1';
        b.addEventListener('click', async () => {
          b.disabled = true;
          try { await api('/api/scene-switch', { method: 'POST', body: { scene: b.dataset.scene } }); }
          catch (e) { alert(e.message); }
          setTimeout(() => { b.disabled = false; }, 800);
        });
      });
    }

    // --- preview
    updatePreview($('preview-img'), $('preview-placeholder'), $('preview-placeholder-text'), $('preview-live'), $('preview-error'));

    // --- chart
    renderCharts(s);

    // --- events
    const evEl = $('event-list');
    if (evEl) {
      const evs = s.events || [];
      evEl.innerHTML = evs.length ? evs.map((ev) =>
        `<div class="event-row"><span class="event-time">${new Date(ev.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span><span class="${ev.level === 'warn' ? 'event-warn' : ev.level === 'error' ? 'event-error' : ''}">${esc(ev.message)}</span></div>`
      ).join('') : '<div class="muted center pad">No events yet.</div>';
    }

    // --- status bar pills
    const bar = $('statusbar');
    if (bar) {
      bar.hidden = false;
      const pills = [];
      pills.push(`<span class="pill ${streamOn ? 'pill-green' : 'pill-red'}">Stream ${streamOn ? 'Live' : 'Offline'}</span>`);
      (s.ingests || []).forEach((ing) => {
        const [t, c] = pillFor(ing.status);
        pills.push(`<span class="pill ${c}">${esc(ing.name)} ${t}</span>`);
      });
      pills.push(`<span class="pill ${obsUp ? 'pill-green' : 'pill-red'}">OBS ${obsUp ? 'Online' : 'Offline'}</span>`);
      $('statusbar-pills').innerHTML = pills.join('');
    }
  }

  // ------------------------------------------------------------ preview

  let lastPreviewTs = 0;
  function updatePreview(img, placeholder, textEl, liveEl, errorEl) {
    if (!img) return;
    const now = Date.now();
    if (now - lastPreviewTs < 1800) return;
    lastPreviewTs = now;
    const probe = new Image();
    probe.onload = () => {
      img.src = probe.src;
      img.hidden = false;
      placeholder.hidden = true;
      if (liveEl) liveEl.hidden = false;
    };
    probe.onerror = () => {
      img.hidden = true;
      if (placeholder) placeholder.hidden = false;
      if (liveEl) liveEl.hidden = true;
      if (textEl) textEl.textContent = 'Preview Currently Offline';
      if (errorEl && state.snap?.obs?.preview_error) errorEl.textContent = state.snap.obs.preview_error;
    };
    probe.src = '/api/preview?t=' + now;
  }

  // ------------------------------------------------------------ charts on both pages

  function renderCharts(s) {
    const ings = s.ingests || [];
    if (page === 'dashboard') {
      const sel = $('chart-ingest');
      if (sel) {
        const cur = sel.value;
        sel.innerHTML = ings.map((i) => `<option value="${i.id}">${esc(i.name)}</option>`).join('');
        if (cur && ings.some((i) => String(i.id) === cur)) sel.value = cur;
        if (!sel.dataset.bound) {
          sel.dataset.bound = '1';
          sel.addEventListener('change', () => {
            const ing = ings.find((i) => String(i.id) === sel.value);
            renderChart($('bitrate-chart'), ing);
            const hint = $('chart-hint');
            if (hint) hint.textContent = ing ? `Thresholds: low < ${ing.thresholds.warn} kbit/s, offline <= ${ing.thresholds.offline} kbit/s` : '';
          });
        }
        const ing = ings.find((i) => String(i.id) === sel.value) || ings[0];
        renderChart($('bitrate-chart'), ing);
        const hint = $('chart-hint');
        if (hint && ing) hint.textContent = `Thresholds: low < ${ing.thresholds.warn} kbit/s, offline <= ${ing.thresholds.offline} kbit/s`;
      }
    }
    if (page === 'ingests') {
      const wrap = $('ingest-cards');
      if (wrap) {
        wrap.innerHTML = ings.length ? ings.map((ing) => ingCardHtml(ing)).join('') : '<div class="muted center pad">No ingests configured.</div>';
        ings.forEach((ing) => renderChart(document.getElementById('chart-' + ing.id), ing));
      }
    }
  }

  function ingCardHtml(ing) {
    const [pillText, pillCls] = pillFor(ing.status);
    const measured = ingest_bitrate(ing) != null;
    return `
    <section class="panel">
      <header class="panel-head"><h2>${esc(ing.name)} <span class="pill ${pillCls}">${pillText}</span></h2>
        <span class="pill ${measured ? 'pill-blue' : 'pill-gray'}">${measured ? 'Measured' : 'Unavailable'}</span>
      </header>
      <div class="panel-body">
        <div class="legend"><span class="legend-chip chip-warn">Low-bitrate</span><span class="legend-chip chip-err">Offline</span></div>
        <div class="chart-wrap" id="chart-${ing.id}"></div>
        <div class="kv mt">
          <div class="kv-row"><span>Bitrate (in)</span><b class="mono">${fmtKbps(ingest_bitrate(ing))}</b></div>
          <div class="kv-row"><span>Bandwidth in / out</span><b class="mono">${ing.rx_kbps != null ? fmtKbps(ing.rx_kbps) : '-'} / ${ing.tx_kbps != null ? fmtKbps(ing.tx_kbps) : '-'}</b></div>
          <div class="kv-row"><span>Stream uptime</span><b class="mono">${fmtUptime(ing.uptime_sec)}</b></div>
          <div class="kv-row"><span>Last activity</span><b class="mono">${fmtTime(ing.last_activity)}</b></div>
          <div class="kv-row"><span>Source</span><b>${esc(sourceLabel(ing.type))}</b></div>
          ${Object.entries(ing.detail || {}).filter(([, v]) => v != null).map(([k, v]) => `<div class="kv-row"><span>${esc(k)}</span><b class="mono">${esc(String(v))}</b></div>`).join('')}
          ${ing.error ? `<div class="kv-row"><span>Note</span><b class="wrap">${esc(ing.error)}</b></div>` : ''}
        </div>
      </div>
    </section>`;
  }
  function ingest_bitrate(ing) { return ing.bitrate_kbps; }
  function sourceLabel(t) {
    return { interface: 'Network interface (SNMP)', obs: 'OBS output (obs-websocket)', rtmp: 'RTMP stats endpoint' }[t] || t;
  }

  // ------------------------------------------------------------ dashboard actions

  $('btn-stream-start')?.addEventListener('click', () => obsAction('stream-start', $('btn-stream-start')));
  $('btn-stream-stop')?.addEventListener('click', () => obsAction('stream-stop', $('btn-stream-stop')));
  $('btn-record')?.addEventListener('click', () => {
    const rt = state.snap?.obs?.runtime;
    if (!rt) return;
    const action = !rt.record_active ? 'record-start' : rt.record_paused ? 'record-resume' : 'record-stop';
    if (!rt.record_active || confirmDialog(rt.record_paused ? 'Resume recording?' : 'Stop the recording?')) obsAction(action, $('btn-record'));
  });
  $('btn-refresh')?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await api('/api/connection', { method: 'POST', body: { action: 'refresh' } }); render(); }
    catch (err) { alert(err.message); }
    b.disabled = false;
  });

  async function obsAction(action, btn) {
    if (btn) btn.disabled = true;
    try { await api('/api/obs', { method: 'POST', body: { action } }); }
    catch (e) { alert(e.message); }
    if (btn) setTimeout(() => { btn.disabled = false; }, 800);
  }

  // ------------------------------------------------------------ scenes page

  if (page === 'scenes') {
    $('scenes-refresh')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      try { await api('/api/connection', { method: 'POST', body: { action: 'refresh' } }); } catch (err) { alert(err.message); }
      e.currentTarget.disabled = false;
    });
    render = function () {
      const s = state.snap;
      if (!s) return;
      const obs = s.obs || {};
      const pill = $('scenes-obs-pill');
      if (pill) {
        const up = obs.status === 'connected';
        pill.textContent = 'OBS ' + (up ? 'Online' : 'Offline');
        pill.className = 'pill ' + (up ? 'pill-green' : 'pill-red');
      }
      updatePreview($('scenes-preview-img'), $('scenes-preview-placeholder'), $('scenes-preview-text'), null, null);
      const grid = $('scenes-grid');
      if (grid) {
        const scenes = obs.scenes || [];
        $('scenes-hint').hidden = obs.status === 'connected';
        $('scenes-hint').textContent = obs.error || '';
        grid.innerHTML = obs.status === 'connected' && scenes.length
          ? scenes.map((sc) => {
              const cur = sc === obs.current;
              return `<button class="btn ${cur ? 'btn-green' : 'btn-blue'} scene-btn" data-scene="${esc(sc)}">${cur ? icon('check', 15) : icon('image', 15)} ${esc(sc)}${cur ? '<span class="pill" style="margin-left:auto;background:rgba(0,0,0,.25)">LIVE</span>' : ''}</button>`;
            }).join('')
          : `<div class="muted center pad">${obs.status === 'connected' ? 'No scenes found.' : 'OBS is offline - ' + esc(obs.error || '')}</div>`;
        grid.querySelectorAll('[data-scene]').forEach((b) => {
          if (b.dataset.bound) return;
          b.dataset.bound = '1';
          b.addEventListener('click', async () => {
            b.disabled = true;
            try {
              await api('/api/scene-switch', { method: 'POST', body: { scene: b.dataset.scene } });
              loadSources(b.dataset.scene);
            } catch (e) { alert(e.message); }
            setTimeout(() => { b.disabled = false; }, 800);
          });
        });
        $('scene-count').textContent = scenes.length ? scenes.length + ' scenes' : '';
        $('scenes-kv-conn').textContent = obs.status;
        $('scenes-kv-version').textContent = obs.version || '-';
        $('scenes-kv-ws').textContent = (obs.host || '-') + ':' + (obs.port || '-');
        $('scenes-kv-latency').textContent = obs.latency_ms != null ? obs.latency_ms + ' ms' : '-';
      }
    };
    async function loadSources(scene) {
      $('sources-scene').textContent = scene ? '- ' + scene : '';
      $('sources-list').innerHTML = '<div class="muted center pad">Loading...</div>';
      try {
        const res = await api('/api/scene-items?scene=' + encodeURIComponent(scene));
        $('sources-list').innerHTML = (res.items || []).map((i) =>
          `<div class="source-row"><span class="src-name">${esc(i.name)}</span><span class="muted small">${esc(i.kind || i.type)} <span class="dot ${i.visible ? 'ok' : ''}" style="margin:0"></span></span></div>`
        ).join('') || '<div class="muted center pad">Empty scene.</div>';
      } catch (e) {
        $('sources-list').innerHTML = `<div class="muted center pad">${esc(e.message)}</div>`;
      }
    }
    const srcTimer = setInterval(() => {
      const cur = state.snap?.obs?.current;
      if (cur) { clearInterval(srcTimer); loadSources(cur); }
    }, 1500);
  }

  // ------------------------------------------------------------ remote page

  if (page === 'remote') {
    const btn = $('remote-toggle');
    btn?.addEventListener('click', () => {
      const wrap = $('remote-frame-wrap');
      const frame = $('remote-frame');
      const show = wrap.hidden;
      wrap.hidden = !show;
      $('remote-hidden').hidden = show;
      if (show && frame && !frame.src) frame.src = document.querySelector('.panel-head .mono')?.textContent?.trim() || '';
      btn.textContent = '';
      btn.innerHTML = (show ? icon('globe', 14) + ' Hide embedded' : icon('globe', 14) + ' Show embedded');
    });
  }

  // ------------------------------------------------------------ go

  startPolling();
})();
