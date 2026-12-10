/* Settings page — load, edit, validate, test, save (all stored in MySQL). */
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
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let settings = null;
  let ingests = [];
  let obsInputs = [];
  let dirty = false;

  function markDirty() {
    dirty = true;
    $('savebar').hidden = false;
  }
  function bindInput(id) {
    $(id)?.addEventListener('input', markDirty);
    $(id)?.addEventListener('change', markDirty);
  }

  function fill() {
    $('set-obs-host').value = settings.obs.host || '';
    $('set-obs-port').value = settings.obs.port;
    $('set-obs-shotpath').value = settings.obs.screenshot_path || '';
    $('set-obs-pass').placeholder = settings.obs.password_set ? '•••••••• (configured — leave blank to keep)' : 'Required if OBS enforces one';
    $('set-snmp-enabled').checked = !!settings.snmp.enabled;
    $('set-snmp-host').value = settings.snmp.host || '';
    $('set-snmp-community').value = settings.snmp.community || 'public';
    $('set-snmp-port').value = settings.snmp.port;
    $('set-snmp-timeout').value = settings.snmp.timeout_ms;
    $('set-wol-mac').value = settings.wol.mac || '';
    $('set-wol-broadcast').value = settings.wol.broadcast || '255.255.255.255';
    $('set-wol-port').value = settings.wol.port;
    $('set-wol-timeout').value = settings.wol.timeout_ms;
    $('set-wol-checkhost').value = settings.wol.check_host || '';
    $('set-wol-checkport').value = settings.wol.check_port || '';
    $('set-remote-url').value = settings.remote.url || '';
    $('set-files-max').value = settings.files.max_upload_mb;
    $('set-files-public').checked = !!settings.files.public_links;
    $('set-demo-enabled').checked = !!(settings.demo && settings.demo.enabled);
    renderIngests();
  }

  function renderIngests() {
    const el = $('ingest-editor');
    el.innerHTML = ingests.map((ing, i) => `
      <div class="ingest-edit" data-idx="${i}">
        <div class="ingest-edit-head">
          <b>Ingest ${i + 1}</b>
          ${ingests.length > 1 ? `<button class="btn btn-red btn-sm" data-remove="${i}">Remove</button>` : ''}
        </div>
        <div class="field-row three">
          <label class="field"><span>Name</span><input class="input" data-f="name" value="${esc(ing.name)}"></label>
          <label class="field"><span>Source type</span>
            <select class="input" data-f="type">
              ${['interface', 'obs', 'rtmp'].map((t) => `<option value="${t}" ${ing.type === t ? 'selected' : ''}>${{ interface: 'Network interface (SNMP)', obs: 'OBS output', rtmp: 'RTMP stats URL' }[t]}</option>`).join('')}
            </select>
          </label>
          <label class="field"><span>OBS audio input (Mute/Unmute)</span>
            <select class="input" data-f="mute_input">
              <option value="">— none —</option>
              ${obsInputs.map((inp) => `<option value="${esc(inp.name)}" ${ing.mute_input === inp.name ? 'selected' : ''}>${esc(inp.name)}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="field-row three">
          <label class="field"><span>Interface name (for SNMP source)</span><input class="input" data-f="iface" value="${esc(ing.iface || '')}" placeholder="e.g. eth0, enp3s0, Wi-Fi"></label>
          <label class="field"><span>RTMP stats URL</span><input class="input" data-f="stats_url" value="${esc(ing.stats_url || '')}" placeholder="http://…/stat"></label>
          <label class="field"><span>RTMP stream name</span><input class="input" data-f="stream_name" value="${esc(ing.stream_name || '')}"></label>
        </div>
        <div class="field-row three">
          <label class="field"><span>Low-bitrate threshold (kbit/s)</span><input class="input" type="number" data-f="warn_kbps" value="${ing.warn_kbps}"></label>
          <label class="field"><span>Offline threshold (kbit/s)</span><input class="input" type="number" data-f="offline_kbps" value="${ing.offline_kbps}"></label>
          <div></div>
        </div>
      </div>`).join('');

    el.querySelectorAll('[data-f]').forEach((inp) => inp.addEventListener('input', () => {
      const idx = Number(inp.closest('[data-idx]').dataset.idx);
      ingests[idx][inp.dataset.f] = inp.value;
      markDirty();
    }));
    el.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => {
      ingests.splice(Number(b.dataset.remove), 1);
      renderIngests();
      markDirty();
    }));
  }

  $('btn-add-ingest').addEventListener('click', () => {
    if (ingests.length >= 4) { alert('Maximum 4 ingests.'); return; }
    ingests.push({ name: `Ingest ${ingests.length + 1}`, type: 'interface', iface: '', stats_url: '', stream_name: '', warn_kbps: 1500, offline_kbps: 300, mute_input: '' });
    renderIngests();
    markDirty();
  });

  // save
  $('btn-save').addEventListener('click', async () => {
    const btn = $('btn-save');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      const payload = {
        settings: {
          obs: { host: $('set-obs-host').value.trim(), port: Number($('set-obs-port').value), password: $('set-obs-pass').value, clear_password: $('set-obs-clear').checked, screenshot_path: $('set-obs-shotpath').value.trim() },
          snmp: { enabled: $('set-snmp-enabled').checked, host: $('set-snmp-host').value.trim(), community: $('set-snmp-community').value.trim(), port: Number($('set-snmp-port').value), timeout_ms: Number($('set-snmp-timeout').value) },
          wol: {
            mac: $('set-wol-mac').value.trim(), broadcast: $('set-wol-broadcast').value.trim(),
            port: Number($('set-wol-port').value), timeout_ms: Number($('set-wol-timeout').value),
            check_host: $('set-wol-checkhost').value.trim(), check_port: Number($('set-wol-checkport').value || 0),
          },
          remote: { url: $('set-remote-url').value.trim() },
          files: { max_upload_mb: Number($('set-files-max').value), public_links: $('set-files-public').checked },
          demo: { enabled: $('set-demo-enabled').checked },
        },
        ingests: ingests.map((i) => ({
          name: i.name, type: i.type, iface: i.iface || '', stats_url: i.stats_url || '',
          stream_name: i.stream_name || '', warn_kbps: Number(i.warn_kbps), offline_kbps: Number(i.offline_kbps),
          mute_input: i.mute_input || '',
        })),
      };
      const res = await api('/api/settings', { method: 'POST', body: payload });
      settings = res.settings;
      ingests = res.ingests;
      $('set-obs-pass').value = '';
      $('set-obs-clear').checked = false;
      fill();
      dirty = false;
      $('savebar').hidden = true;
      showResult('save', true, 'Saved — next poll uses the new settings.');
    } catch (e) {
      showResult('save', false, e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save settings';
    }
  });

  // test buttons
  document.querySelectorAll('[data-test]').forEach((b) => {
    b.addEventListener('click', async () => {
      const target = b.dataset.test;
      const out = document.querySelector(`[data-result="${target}"]`);
      b.disabled = true;
      out.textContent = 'Testing…';
      out.className = 'test-result';
      try {
        const res = await api('/api/test', { method: 'POST', body: { target } });
        if (res.ok) {
          const detail = target === 'obs' ? `OBS ${res.version || ''} · ${res.latency_ms ?? '?'} ms`
            : target === 'snmp' ? `${res.hostname} · uptime ${Math.round((res.uptime_sec || 0) / 60)}m · ${res.latency_ms} ms`
            : target === 'rtmp' ? `${res.streams} stream(s) · ${res.latency_ms} ms`
            : target === 'wol' ? `MAC ${res.mac} — ${res.note}`
            : res.status || 'reachable';
          out.textContent = '✓ ' + detail;
          out.className = 'test-result ok';
        } else {
          out.textContent = '✗ ' + (res.error || 'failed');
          out.className = 'test-result err';
        }
      } catch (e) {
        out.textContent = '✗ ' + e.message;
        out.className = 'test-result err';
      }
      b.disabled = false;
    });
  });

  // password change
  $('btn-password').addEventListener('click', async () => {
    const out = $('pw-result');
    out.textContent = '…';
    try {
      await api('/api/password', { method: 'POST', body: { current: $('pw-current').value, new: $('pw-new').value, confirm: $('pw-confirm').value } });
      out.textContent = '✓ Password changed';
      out.className = 'test-result ok';
      $('pw-current').value = $('pw-new').value = $('pw-confirm').value = '';
    } catch (e) {
      out.textContent = '✗ ' + e.message;
      out.className = 'test-result err';
    }
  });

  function showResult(_key, ok, msg) {
    const bar = $('savebar');
    bar.hidden = false;
    bar.querySelector('.muted').textContent = (ok ? '✓ ' : '✗ ') + msg;
    if (ok && !dirty) setTimeout(() => { bar.hidden = true; }, 2500);
  }

  ['set-obs-host', 'set-obs-port', 'set-obs-pass', 'set-obs-clear', 'set-obs-shotpath', 'set-snmp-enabled', 'set-snmp-host', 'set-snmp-community',
   'set-snmp-port', 'set-snmp-timeout', 'set-wol-mac', 'set-wol-broadcast', 'set-wol-port', 'set-wol-timeout',
   'set-wol-checkhost', 'set-wol-checkport', 'set-remote-url', 'set-files-max', 'set-files-public', 'set-demo-enabled'].forEach(bindInput);

  // initial load
  (async () => {
    try {
      const res = await api('/api/settings');
      settings = res.settings;
      ingests = res.ingests || [];
      fill();
      // populate OBS input list for the mute dropdown (best effort)
      try {
        const inputs = await api('/api/inputs');
        obsInputs = (inputs.inputs || []).filter((i) => i.name);
        renderIngests();
      } catch { /* OBS offline — dropdown stays manual */ }
    } catch (e) {
      document.querySelector('.settings-grid').innerHTML = `<div class="panel"><div class="panel-body form-error">Failed to load settings: ${esc(e.message)}</div></div>`;
    }
  })();
})();
