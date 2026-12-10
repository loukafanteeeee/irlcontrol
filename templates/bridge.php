<?php /** Browser-source bridge page (standalone, no panel login). $token validated by the router. */ ?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>IRLControl bridge</title>
<link rel="stylesheet" href="assets/style.css?v=<?= asset_v() ?>">
<style>
  body { background:#191d20; color:#e8eaec; font:13px/1.5 "Segoe UI", system-ui, sans-serif; display:flex; align-items:center; justify-content:center; min-height:100vh; margin:0; }
  .wrap { width:min(430px, 92vw); }
  .brand-mark { font-weight:800; font-size:20px; background:linear-gradient(135deg,#e05252,#b23a3a); color:#fff; padding:4px 12px; border-radius:6px; width:fit-content; margin:0 auto 18px; }
  .card { background:#2e3438; border:1px solid #23282c; border-radius:8px; padding:16px; }
  h1 { font-size:15px; margin:0 0 12px; }
  .st { display:flex; align-items:center; gap:8px; padding:5px 0; font-weight:600; }
  .dot { width:9px; height:9px; border-radius:50%; background:#6f777d; flex-shrink:0; }
  .dot.ok { background:#43a047; } .dot.err { background:#c94343; }
  .fld { margin:10px 0; } .fld span { display:block; font-size:12px; color:#9aa1a6; margin-bottom:4px; }
  input { width:100%; box-sizing:border-box; background:#111826; border:1px solid #3a4146; border-radius:5px; padding:7px 9px; color:#e8eaec; font-size:13px; }
  button { background:#2b7fd4; color:#fff; border:0; border-radius:5px; padding:7px 14px; font-size:13px; cursor:pointer; }
  .note { color:#6f777d; font-size:11px; margin-top:10px; }
  .err { color:#f87171; font-size:12px; margin-top:8px; min-height:16px; }
</style>
</head>
<body>
<div class="wrap">
  <div class="brand-mark">IRL</div>
  <div class="card">
    <h1>Browser-source bridge</h1>
    <div class="st"><span class="dot" id="d-panel"></span> IRLControl panel</div>
    <div class="st"><span class="dot" id="d-obs"></span> OBS WebSocket</div>
    <div id="cfg">
      <div class="fld"><span>OBS WebSocket host (localhost = this PC)</span>
        <input id="obs-host" value="127.0.0.1"></div>
      <div class="fld"><span>Port</span>
        <input id="obs-port" value="4455"></div>
      <div class="fld"><span>Password</span>
        <input id="obs-pass" type="password" placeholder="as set in OBS"></div>
      <div class="fld"><span>Screenshot path on this PC (only if previews fail, OBS 31+)</span>
        <input id="obs-shotpath" placeholder="e.g. C:/Users/Public/irl-preview.jpg or /tmp/irl.jpg"></div>
      <button id="btn-save">Save &amp; connect</button>
      <div class="err" id="err"></div>
    </div>
    <p class="note">Keep this source loaded in OBS at all times. It connects out to the panel — nothing on this PC needs to be reachable from the internet.</p>
  </div>
</div>
<script>
(function () {
  'use strict';
  const TOKEN = <?= json_encode($token) ?>;
  const $ = (id) => document.getElementById(id);

  const cfg = {
    host: localStorage.getItem('irl.bridge.host') || '127.0.0.1',
    port: localStorage.getItem('irl.bridge.port') || '4455',
    pass: localStorage.getItem('irl.bridge.pass') || '',
    shotPath: localStorage.getItem('irl.bridge.shotpath') || '',
    shotMode: localStorage.getItem('irl.bridge.shotmode') || '', // '' | 'none' | 'win' | 'tmp'
  };
  $('obs-host').value = cfg.host;
  $('obs-port').value = cfg.port;
  $('obs-pass').value = cfg.pass;
  $('obs-shotpath').value = cfg.shotPath;

  function saveCfg() {
    cfg.host = $('obs-host').value.trim() || '127.0.0.1';
    cfg.port = $('obs-port').value.trim() || '4455';
    cfg.pass = $('obs-pass').value;
    cfg.shotPath = $('obs-shotpath').value.trim();
    localStorage.setItem('irl.bridge.host', cfg.host);
    localStorage.setItem('irl.bridge.port', cfg.port);
    localStorage.setItem('irl.bridge.pass', cfg.pass);
    localStorage.setItem('irl.bridge.shotpath', cfg.shotPath);
    connectObs();
  }
  $('btn-save').addEventListener('click', saveCfg);

  function setDot(id, ok) { $(id).className = 'dot ' + (ok ? 'ok' : 'err'); }

  // ---------------------------------------------------------- obs-ws client
  let obsWs = null;
  let obsReady = false;
  let reqCounter = 0;
  const pending = new Map(); // requestId -> resolve

  async function sha256B64(text) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    let bin = '';
    new Uint8Array(digest).forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin);
  }

  function connectObs() {
    try { if (obsWs) { obsWs.onclose = null; obsWs.close(); } } catch (e) { /* ignore */ }
    obsWs = null;
    obsReady = false;
    pending.clear();
    setDot('d-obs', false);

    let ws;
    try {
      ws = new WebSocket('ws://' + cfg.host + ':' + cfg.port);
    } catch (e) {
      $('err').textContent = 'Invalid host/port';
      scheduleReconnect();
      return;
    }
    obsWs = ws;

    ws.onmessage = async (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      const op = msg.op;

      if (op === 0) { // Hello → Identify
        const d = msg.d || {};
        let auth;
        if (d.authentication) {
          const secret = await sha256B64(cfg.pass + d.authentication.salt);
          auth = await sha256B64(secret + d.authentication.challenge);
        }
        const identify = { op: 1, d: Object.assign({ rpcVersion: 1, eventSubscriptions: 0 }, auth ? { authentication: auth } : {}) };
        ws.send(JSON.stringify(identify));
        return;
      }
      if (op === 2) { // Identified
        obsReady = true;
        setDot('d-obs', true);
        $('err').textContent = '';
        return;
      }
      if (msg.op === 7) { // Response
        const p = pending.get(msg.d.requestId);
        if (p) {
          pending.delete(msg.d.requestId);
          p(msg.d);
        }
      }
    };

    ws.onclose = (ev) => {
      obsReady = false;
      setDot('d-obs', false);
      pending.clear();
      if (ev.code === 4006) $('err').textContent = 'Wrong OBS WebSocket password';
      scheduleReconnect();
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  let reconnectTimer = null;
  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connectObs(); }, 3000);
  }

  function obsCall(requestType, requestData, timeoutMs) {
    return new Promise((resolve) => {
      if (!obsReady) return resolve({ ok: false, error: 'not connected' });
      const id = 'c' + (++reqCounter);
      const timer = setTimeout(() => {
        if (pending.has(id)) { pending.delete(id); resolve({ ok: false, error: 'timeout' }); }
      }, timeoutMs || 6000);
      pending.set(id, (d) => {
        clearTimeout(timer);
        const st = d.requestStatus || {};
        resolve(st.result ? { ok: true, data: d.responseData || {} } : { ok: false, error: st.comment || 'request failed' });
      });
      obsWs.send(JSON.stringify({
        op: 6,
        d: Object.assign({ requestType, requestId: id }, requestData ? { requestData } : {}),
      }));
    });
  }

  // ---------------------------------------------------------- switcher engine
  let switcherCfg = null;   // {enabled, holdSec, scenes:{live,low,brb}, servers:[{name,type,url,stream,warn,offline}]}
  let pendingCommands = []; // commands dispatched in the previous cycle
  let watchedMutes = [];    // audio inputs the panel's mute buttons control
  let wantPreview = false;
  let streamActive = false;
  let autoState = 'unknown';
  let autoSince = null;
  let autoScene = null;
  const lastBytesByServer = new Map();
  const serverReadings = []; // this cycle's readings

  function parseStatsBody(type, text, streamName) {
    if (type === 'nginx') {
      try {
        const doc = new DOMParser().parseFromString(text, 'text/xml');
        let best = null, bestName = '';
        doc.querySelectorAll('stream').forEach((st) => {
          const g = (t) => st.querySelector(t)?.textContent;
          const bw = parseFloat(g('bw_in') || '0');
          const name = g('name') || '';
          const active = g('active') === '1';
          const match = streamName && name.includes(streamName);
          if (bw > 0 && (match || (active && (best === null || bw > best)))) { best = bw; bestName = name; }
        });
        return best != null ? { kbps: Math.round(best * 8 / 1000), stream: bestName } : null;
      } catch { return null; }
    }
    let j;
    try { j = JSON.parse(text); } catch { return null; }
    if (type === 'sls') {
      const streams = j?.servers?.[0]?.streams || j?.streams || [];
      let best = null;
      (Array.isArray(streams) ? streams : []).forEach((s) => {
        const kbps = typeof s.kbps === 'number' ? Math.round(s.kbps) : (typeof s.bitrate === 'number' ? Math.round(s.bitrate * 8 / 1000) : null);
        const name = s.name || '';
        const match = streamName && name.includes(streamName);
        if (kbps != null && (match || best === null || kbps > best.kbps)) best = { kbps, stream: name };
      });
      return best;
    }
    if (type === 'mediamtx') {
      const sources = j?.sources || {};
      let best = null;
      Object.entries(sources).forEach(([p, info]) => {
        let kbps = 0;
        (info?.trackBitrates || []).forEach((tb) => { if (typeof tb === 'number') kbps += Math.round(tb / 1000); });
        const match = streamName && p.includes(streamName);
        if ((match || best === null) && kbps >= 0) best = { kbps, source: p };
      });
      return best;
    }
    if (type === 'belabox') {
      const trim = text.trim();
      if (/^\d+$/.test(trim)) return { kbps: Math.round(parseInt(trim, 10) / 1000) };
      if (typeof j?.bitrate === 'number') return { kbps: j.bitrate };
      if (typeof j?.bitrate_bps === 'number') return { kbps: Math.round(j.bitrate_bps / 1000) };
      return null;
    }
    for (const k of ['bitrate_kbps', 'kbps', 'bitrate', 'bitrate_in', 'bitrate_bps']) {
      if (typeof j?.[k] === 'number') {
        return { kbps: k === 'bitrate_bps' ? Math.round(j[k] / 1000) : (k === 'bitrate' || k === 'bitrate_in' ? Math.round(j[k] / 1000) : j[k]) };
      }
    }
    return null;
  }

  async function fetchServerStats(sv) {
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 3500);
      const res = await fetch(sv.url, { signal: ac.signal, cache: 'no-store' });
      clearTimeout(t);
      if (!res.ok) return { kbps: null, error: 'HTTP ' + res.status };
      const text = await res.text();
      const parsed = parseStatsBody(sv.type, text, sv.stream || '');
      if (!parsed || parsed.kbps == null) return { kbps: null, error: parsed?.error || 'no bitrate in stats' };
      return { kbps: parsed.kbps, stream: parsed.stream || parsed.source || '' };
    } catch (e) {
      return { kbps: null, error: e.name === 'AbortError' ? 'timeout' : 'unreachable' };
    }
  }

  // NOALBS-style trigger evaluation: state from the first server with a
  // valid reading; scene switches are debounced by holdSec.
  const targetHold = new Map(); // targetState -> first seen ts

  function evaluateTriggers() {
    const cfg = switcherCfg;
    if (!cfg || !cfg.enabled || !obsReady) return;
    const valid = serverReadings.filter((r) => r.kbps != null);
    let active = null;
    for (const s of cfg.servers) {
      const r = valid.find((x) => x.name === s.name);
      if (r) { active = { server: s, kbps: r.kbps }; break; }
    }
    let target;
    if (!active) target = cfg.scenes.brb ? 'brb' : null;
    else if (active.kbps >= active.server.warn) target = 'live';
    else if (active.kbps > active.server.offline) target = 'low';
    else target = 'brb';

    targetHold.clear();
    if (!target) return;
    if (!state.scenes.includes(cfg.scenes[target])) return; // scene not in OBS

    const now = Date.now();
    if (!targetHold.has(target)) targetHold.set(target, now);
    if (now - targetHold.get(target) >= cfg.holdSec * 1000) {
      targetHold.clear();
      if (state.currentScene !== cfg.scenes[target]) {
        autoState = target;
        autoSince = now;
        autoScene = cfg.scenes[target];
        obsCall('SetCurrentProgramScene', { sceneName: cfg.scenes[target] });
      }
    }
  }

  // ---------------------------------------------------------- pass-through sync
  let lastBytes = null;
  let lastBytesTs = 0;
  let bitrateKbps = null;
  let lastSkipped = null;
  let lastSkippedTs = 0;
  let pendingCommands = []; // commands dispatched in the previous cycle
  let watchedMutes = [];    // audio inputs the panel's mute buttons control
  let wantPreview = false;
  let streamActive = false;

  async function syncOnce() {
    if (!obsReady) {
      // heartbeat: panel knows the bridge runs but OBS data is unavailable
      setDot('d-panel', false, 'err');
      try {
        await fetch('/bridge/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: TOKEN, obs: null, results: [] }),
        });
      } catch (e) { /* panel unreachable */ }
      return;
    }

    // 1. execute commands dispatched in the previous cycle
    const results = [];
    for (const cmd of pendingCommands) {
      const r = await obsCall(cmd.requestType, cmd.requestData || undefined);
      results.push({ id: cmd.id, ok: r.ok, data: r.data || { error: r.error || null } });
    }
    pendingCommands = [];

    // 2. collect live data from OBS + poll stream-server stats (auto switch)
    const [scenesR, statsR, streamR, recordR, versionR] = await Promise.all([
      obsCall('GetSceneList'), obsCall('GetStats'), obsCall('GetStreamStatus'),
      obsCall('GetRecordStatus'), obsCall('GetVersion'),
    ]);

    const scenes = scenesR.ok ? (scenesR.data.scenes || []).map((s) => s.sceneName) : [];
    const current = scenesR.ok ? (scenesR.data.currentProgramSceneName || null) : null;
    const stats = statsR.ok ? statsR.data : {};
    const stream = streamR.ok ? streamR.data : {};
    const record = recordR.ok ? recordR.data : {};
    streamActive = !!stream.outputActive;

    // stream-server stats polling (auto switch engine)
    serverReadings.length = 0;
    if (switcherCfg && Array.isArray(switcherCfg.servers)) {
      const readings = await Promise.all(switcherCfg.servers.map((sv) => fetchServerStats(sv)));
      switcherCfg.servers.forEach((sv, i) => {
        const r = readings[i];
        let st = r.kbps == null ? 'unavailable' : (r.kbps >= sv.warn ? 'live' : r.kbps > sv.offline ? 'low' : 'offline');
        serverReadings.push({ name: sv.name, kbps: r.kbps, status: st, warn: sv.warn, offline: sv.offline, error: r.error || null });
      });
      evaluateTriggers();
    }


    // measured bitrate from outputBytes deltas
    let kbps = null;
    const bytes = typeof stream.outputBytes === 'number' ? stream.outputBytes : null;
    const now = Date.now();
    if (bytes !== null && lastBytes !== null && now > lastBytesTs && bytes >= lastBytes) {
      const dt = (now - lastBytesTs) / 1000;
      const instant = ((bytes - lastBytes) * 8 / 1000) / dt;
      bitrateKbps = Math.round(bitrateKbps === null ? instant : bitrateKbps * 0.6 + instant * 0.4);
    }
    if (bytes !== null) { lastBytes = bytes; lastBytesTs = now; }

    let droppedPerSec = null;
    const skipped = typeof stream.outputSkippedFrames === 'number' ? stream.outputSkippedFrames : null;
    if (skipped !== null && lastSkipped !== null && now > lastSkippedTs && skipped >= lastSkipped) {
      droppedPerSec = Math.round((skipped - lastSkipped) / ((now - lastSkippedTs) / 1000) * 10) / 10;
    }
    if (skipped !== null) { lastSkipped = skipped; lastSkippedTs = now; }

    const durationSec = typeof stream.outputDuration === 'number'
      ? Math.round(stream.outputDuration / 1000)
      : tcToSec(stream.outputTimecode);

    // 3. mute states for the watched inputs
    const mutes = {};
    for (const n of watchedMutes) {
      const r = await obsCall('GetInputMute', { inputName: n }, 4000);
      mutes[n] = r.ok ? !!r.data.inputMuted : null;
    }

    // 4. screenshot when the panel wants one
    let preview = null;
    if (wantPreview && current) {
      const req = { sourceName: current, imageFormat: 'jpeg', imageWidth: 960, imageHeight: 540, imageCompressionQuality: 70 };
      if (cfg.shotPath) req.imageFilePath = cfg.shotPath;
      else if (cfg.shotMode === 'win') req.imageFilePath = 'C:/Users/Public/irl-preview.jpg';
      else if (cfg.shotMode === 'tmp') req.imageFilePath = '/tmp/irl-preview.jpg';
      const shot = await obsCall('SaveSourceScreenshot', req, 8000);
      if (shot.ok && shot.data.imageData) {
        preview = shot.data.imageData;
        if (!cfg.shotPath && cfg.shotMode === '') { cfg.shotMode = 'none'; localStorage.setItem('irl.bridge.shotmode', 'none'); }
      } else {
        const msg = shot.error || '';
        if (/imageFilePath/i.test(msg) && cfg.shotMode === '') {
          cfg.shotMode = 'win'; // first fallback; 'tmp' follows if this PC is not Windows
          localStorage.setItem('irl.bridge.shotmode', cfg.shotMode);
        }
      }
    }

    // 5. report to the panel + receive the next commands
    const payload = {
      token: TOKEN,
      obs: {
        status: 'connected',
        error: null,
        version: versionR.ok ? (versionR.data.obsVersion || null) : null,
        scenes,
        current,
        runtime: {
          bitrate_kbps: streamActive ? bitrateKbps : null,
          fps: typeof stats.activeFps === 'number' ? Math.round(stats.activeFps * 10) / 10 : null,
          cpu: typeof stats.cpuUsage === 'number' ? Math.round(stats.cpuUsage * 10) / 10 : null,
          mem_mb: typeof stats.memoryUsage === 'number' ? Math.round(stats.memoryUsage) : null,
          dropped_total: skipped,
          dropped_per_sec: droppedPerSec,
          congestion: typeof stream.outputCongestion === 'number' ? stream.outputCongestion : null,
          stream_active: streamActive,
          record_active: !!record.outputActive,
          record_paused: !!record.outputPaused,
          stream_timecode: streamActive ? (stream.outputTimecode || null) : null,
          stream_duration_sec: durationSec,
        },
        mutes,
      },
      servers: serverReadings.slice(),
      auto: { state: autoState, since: autoSince, scene: autoScene },
      preview,
      results,
    };

    try {
      const res = await fetch('/bridge/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json();
        pendingCommands = data.commands || [];
        watchedMutes = data.muteInputs || watchedMutes;
        wantPreview = !!data.wantPreview;
        if (data.switcher) switcherCfg = data.switcher;
        setDot('d-panel', true);
      } else {
        setDot('d-panel', false, 'err');
      }
    } catch (e) {
      setDot('d-panel', false, 'err');
    }
  }

  function tcToSec(tc) {
    const m = /^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(tc || '');
    return m ? Math.round(+(m[1] || 0) * 3600 + +m[2] * 60 + +m[3]) : null;
  }

  setInterval(syncOnce, 1000);
  connectObs();
})();
</script>
</body>
</html>
