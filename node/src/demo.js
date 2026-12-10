/**
 * Demo Mode — a built-in simulated OBS + streaming PC so the panel can be
 * explored without any real hardware (port of Demo.php).
 *
 * PHP drew the demo preview with GD; here it is an animated SVG — zero
 * native dependencies, and SMIL animation keeps it moving between polls.
 */
import * as db from './db.js';
import * as Repo from './repo.js';
import { classify } from './ingest-monitor.js';
import { nowSec } from './render.js';

export const INGEST_A = 900001;
export const INGEST_B = 900002;

const SCENES = ['Ingest', 'Ingest Low-bitrate', 'Ingest Offline', 'Second Ingest', 'BRB', 'Starting Soon'];
const INPUTS = ['Mic Main', 'Mic Second', 'Desktop Audio'];

export async function enabled() {
    const s = await Repo.settings();
    return !!(s.demo?.enabled);
}

export async function setEnabled(on) {
    await Repo.saveSettings({ demo: { enabled: on } });
    Repo.logEvent('demo', 'info', on
        ? 'Demo mode enabled — panel is showing simulated data'
        : 'Demo mode disabled — back to real connections');
    await Repo.setMetric('cache_status', null);
    if (!on) {
        // clear demo ingest history so a later demo starts fresh
        await db.run('DELETE FROM ingest_samples WHERE ingest_id IN (?,?)', [INGEST_A, INGEST_B]);
        await Repo.setMetric('demo_state', null);
    }
}

// ------------------------------------------------------------ state

export async function state() {
    const st = await Repo.metric('demo_state');
    if (st && typeof st === 'object' && st.seeded) return st;
    const now = nowSec();
    const fresh = {
        seeded: true,
        scene: 'Ingest',
        stream_active: true,
        record_active: false,
        record_paused: false,
        stream_started_at: now - 754,
        record_started_at: null,
        mutes: { 'Mic Main': false, 'Mic Second': true, 'Desktop Audio': false },
        bitrate_a: 3400,
        bitrate_b: 1150,
        bytes: 2100000000 + Math.floor(Math.random() * 300000000),
        b_up_since: now - 400,
        uptime_base: 3 * 86400 + 4721, // demo PC uptime base (s)
        last_tick: now,
    };
    await Repo.setMetric('demo_state', fresh);
    await seedHistory(now);
    return fresh;
}

async function seedHistory(now) {
    let a = 3400;
    let b = 1150;
    for (let i = 60; i >= 1; i--) {
        a = walk(a, 2800, 4300, 0.06, [1200, 2400]);
        b = walk(b, 900, 1400, 0.05, [80, 300]);
        await Repo.addSample(INGEST_A, a, a + rand(-30, 30), 60 + rand(-20, 20), a > 300 ? 'online' : 'low');
        await Repo.addSample(INGEST_B, b, b + rand(-20, 20), 40 + rand(-15, 15), b > 100 ? 'online' : 'low');
    }
}

function rand(min, max) {
    return min + Math.floor(Math.random() * (max - min + 1));
}

/** random walk with clamping and occasional dips (for "low/offline" states) */
function walk(v, min, max, dipChance, dipRange) {
    if (Math.random() < dipChance) {
        return rand(dipRange[0], dipRange[1]);
    }
    v += rand(-140, 140);
    return Math.max(min, Math.min(max, v));
}

/** advance the simulation one poll (~2 s) */
async function tick(st) {
    const now = nowSec();
    const dt = Math.max(1, now - Number(st.last_tick ?? now - 2));
    if (!st.stream_active) {
        st.last_tick = now;
        await Repo.setMetric('demo_state', st);
        return st;
    }
    st.bitrate_a = walk(Number(st.bitrate_a), 2800, 4300, 0.06, [1200, 2400]);
    st.bitrate_b = walk(Number(st.bitrate_b), 900, 1400, 0.05, [80, 300]);
    st.bytes = Number(st.bytes) + Math.round(Number(st.bitrate_a) * 1000 / 8 * dt);
    st.last_tick = now;

    if (Number(st.bitrate_b) > 300) {
        if (!st.b_up_since) st.b_up_since = now;
    } else {
        st.b_up_since = null;
    }
    await Repo.setMetric('demo_state', st);

    // record samples (history)
    await Repo.addSample(INGEST_A, Number(st.bitrate_a), Number(st.bitrate_a) + rand(-30, 30), 60, Number(st.bitrate_a) > 300 ? 'online' : 'low');
    await Repo.addSample(INGEST_B, Number(st.bitrate_b), Number(st.bitrate_b) + rand(-20, 20), 40, Number(st.bitrate_b) > 100 ? 'online' : 'low');
    if (Number(st.bitrate_a) >= 300) {
        await Repo.setMetric('ingest_activity_' + INGEST_A, now);
    }
    if (Number(st.bitrate_b) >= 100) {
        await Repo.setMetric('ingest_activity_' + INGEST_B, now);
    }
    return st;
}

// ------------------------------------------------------------ snapshot

export async function snapshot() {
    const st = await tick(await state());
    const now = nowSec();
    const duration = st.stream_active ? now - Number(st.stream_started_at) : null;
    const a = Number(st.bitrate_a);
    const b = Number(st.bitrate_b);

    return {
        demo: true,
        now,
        obs: {
            status: 'connected',
            error: null,
            host: 'demo.local (simulated)',
            port: 4455,
            version: 'demo 31.0.2 (simulated)',
            scenes: SCENES,
            current: st.scene,
            runtime: {
                bitrate_kbps: st.stream_active ? a : null,
                fps: st.stream_active ? 60.0 : 0.0,
                cpu: Math.round((14 + Math.random() * 6) * 10) / 10,
                mem_mb: 860 + rand(0, 40),
                dropped_total: 12,
                dropped_per_sec: 0.0,
                congestion: 0.01,
                stream_active: !!st.stream_active,
                record_active: !!st.record_active,
                record_paused: !!st.record_paused,
                stream_timecode: duration !== null ? timecode(duration) : null,
                stream_duration_sec: duration,
            },
            mutes: st.mutes,
        },
        pc: {
            snmp: {
                enabled: true,
                status: 'online',
                error: null,
                hostname: 'demo-pc (simulated)',
                uptime_sec: Number(st.uptime_base) + (now - Number(st.last_tick ?? now)),
                latency_ms: 12 + rand(0, 8),
                load: [Math.round((0.6 + Math.random() * 0.9) * 100) / 100, 1.02, 0.94],
                mem_used_pct: 41 + rand(0, 6),
                ifaces: [
                    { index: '1', name: 'eth0 (demo)', oper: 'up', rx_bps: Math.floor(a * 1000 / 8), tx_bps: 90000, mbps: 1000, rx_bytes_total: st.bytes },
                    { index: '2', name: 'wlan0 (demo)', oper: 'up', rx_bps: Math.floor(b * 1000 / 8), tx_bps: 40000, mbps: 300, rx_bytes_total: Math.floor(Number(st.bytes) / 3) },
                ],
            },
        },
        ingests: [
            await demoSample(INGEST_A, 'Main Ingest', 'obs', a, a, 60, duration, a, 300),
            await demoSample(INGEST_B, 'Second Ingest', 'interface', b, b, 40, st.b_up_since ? now - Number(st.b_up_since) : null, b, 100),
        ],
    };
}

async function demoSample(id, name, type, bitrate, rx, tx, uptime, value, off) {
    const warnMap = { [INGEST_A]: 1500, [INGEST_B]: 800 };
    const warn = warnMap[id] ?? 1500;
    const status = classify(bitrate, warn, off, 'offline');
    if (bitrate !== null && bitrate >= off) {
        await Repo.setMetric('ingest_activity_' + id, nowSec());
    }
    return {
        id,
        name: name + ' (demo)',
        type,
        status,
        error: null,
        bitrate_kbps: bitrate,
        rx_kbps: rx,
        tx_kbps: tx,
        uptime_sec: uptime,
        last_activity: nowSec(),
        detail: type === 'obs' ? { fps: 60, congestion: '1 %' } : { interface: 'wlan0 (demo)', link: 'up' },
        mute_input: id === INGEST_A ? 'Mic Main' : 'Mic Second',
        thresholds: { warn, offline: off },
        history: await demoHistory(id),
    };
}

async function demoHistory(id) {
    const rows = await Repo.recentSamples(id, 60);
    return rows.map((r) => ({ t: Number(r.ts), v: Number(r.bitrate), s: String(r.status) }));
}

// ------------------------------------------------------------ actions

/** @param body decoded request body */
export async function apply(action, body) {
    const st = await state();
    switch (action) {
        case 'scene': {
            const scene = String(body?.scene ?? '').trim();
            if (SCENES.includes(scene)) st.scene = scene;
            break;
        }
        case 'stream-start':
            if (!st.stream_active) {
                st.stream_active = true;
                st.stream_started_at = nowSec();
                st.bytes = 0;
            }
            break;
        case 'stream-stop':
            st.stream_active = false;
            break;
        case 'record-start':
            st.record_active = true;
            st.record_paused = false;
            st.record_started_at = nowSec();
            break;
        case 'record-stop':
            st.record_active = false;
            st.record_paused = false;
            break;
        case 'record-pause':
            st.record_paused = true;
            break;
        case 'record-resume':
            st.record_paused = false;
            break;
        case 'mute': {
            const input = String(body?.input ?? '').trim();
            if (Object.prototype.hasOwnProperty.call(st.mutes, input)) {
                st.mutes[input] = !!(body?.mute ?? false);
            }
            break;
        }
        default:
            return { ok: false, error: 'Unknown demo action' };
    }
    await Repo.setMetric('demo_state', st);
    // the dashboard polls every ~2 s, but a scene switch should show immediately
    await Repo.setMetric('cache_status', null);
    return { ok: true };
}

export async function inputs() {
    const st = await state();
    const out = [];
    INPUTS.forEach((name, i) => {
        out.push({
            name,
            kind: i < 2 ? 'pulse_input_capture (demo)' : 'pulse_output_capture (demo)',
            muted: !!(st.mutes[name] ?? false),
        });
    });
    return { ok: true, inputs: out };
}

export async function sceneItems(scene) {
    const items = {
        Ingest: [
            { name: 'USB Capture (demo)', type: 'input', kind: 'dshow_input', visible: true },
            { name: 'Mic Main (demo)', type: 'input', kind: 'pulse_input_capture', visible: true },
            { name: 'Overlay (demo)', type: 'input', kind: 'browser_source', visible: true },
        ],
        BRB: [
            { name: 'BRB image (demo)', type: 'input', kind: 'image_source', visible: true },
            { name: 'Music (demo)', type: 'input', kind: 'pulse_output_capture', visible: true },
        ],
    };
    return {
        ok: true,
        items: items[scene] ?? [{ name: 'Color source (demo)', type: 'input', kind: 'color_source_v2', visible: true }],
    };
}

// ------------------------------------------------------------ preview image

const W = 960;
const H = 540;

/** Renders a live-looking demo frame as animated SVG (replaces GD JPEG). */
export async function preview() {
    const st = await state();
    let svg;
    if (!st.stream_active) {
        svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect x="${W / 2 - 120}" y="${H / 2 - 90}" width="240" height="110" rx="14" fill="#a93737"/>
  <text x="${W / 2}" y="${H / 2 - 20}" text-anchor="middle" font-family="Arial, sans-serif" font-size="64" font-weight="bold" fill="#ffffff">IRL</text>
  <text x="${W / 2}" y="${H / 2 + 46}" text-anchor="middle" font-family="Arial, sans-serif" font-size="26" fill="#8d969c">Stream Offline (demo)</text>
  <text x="18" y="52" font-family="Arial, sans-serif" font-size="12" font-weight="bold" fill="#e8a33d">DEMO</text>
</svg>`;
    } else {
        const kbps = Number(st.bitrate_a);
        // pre-compute two smooth wave paths
        const t = Date.now() / 1000;
        const wave = (phase, speed, base, amp1, amp2) => {
            let d = '';
            for (let x = 0; x <= W; x += 8) {
                const y = base
                    + Math.sin(x / 90 + t * speed + phase) * amp1
                    + Math.sin(x / 37 + t * speed * 1.65 + phase * 2) * amp2;
                d += (x === 0 ? 'M' : 'L') + x + ' ' + y.toFixed(1) + ' ';
            }
            return d;
        };
        const p1 = wave(0, 2, 300, 46, 12);
        const p2 = wave(2, 2.6, 360, 30, 0);
        const dots = [];
        for (let i = 0; i < 26; i++) {
            const x = Math.floor((t * 220 + i * 137) % W);
            const y = Math.floor(120 + ((t * 60 + i * 53) % 340));
            dots.push(`<circle cx="${x}" cy="${y}" r="1.6" fill="#ffffff"><animate attributeName="opacity" values="1;0.15;1" dur="1.8s" begin="${(i * 0.07).toFixed(2)}s" repeatCount="indefinite"/></circle>`);
        }
        svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#161b20"/><stop offset="1" stop-color="#2e3a47"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <path d="${p1}" fill="none" stroke="#2b7fd4" stroke-width="2"/>
  <path d="${p2}" fill="none" stroke="#60beff" stroke-width="2"/>
  ${dots.join('')}
  <rect x="${W / 2 - 110}" y="90" width="220" height="100" rx="12" fill="#e05252"/>
  <text x="${W / 2}" y="160" text-anchor="middle" font-family="Arial, sans-serif" font-size="60" font-weight="bold" fill="#ffffff">IRL</text>
  <rect x="18" y="16" width="60" height="22" rx="4" fill="#c94343"/>
  <text x="48" y="32" text-anchor="middle" font-family="Arial, sans-serif" font-size="11" fill="#ffffff">LIVE</text>
  <rect x="18" y="${H - 46}" width="302" height="30" rx="4" fill="#000000" opacity="0.9"/>
  <text x="28" y="${H - 26}" font-family="Arial, sans-serif" font-size="13" fill="#e8eaec">Scene: ${st.scene}</text>
  <rect x="${W - 460}" y="${H - 46}" width="442" height="30" rx="4" fill="#000000" opacity="0.9"/>
  <text x="${W - 450}" y="${H - 26}" font-family="Arial, sans-serif" font-size="12" fill="#9aa1a6">${Number(kbps).toLocaleString('en-US')} kbit/s · REC ${st.record_active ? 'on' : 'off'} · SIMULATED FEED</text>
  <text x="18" y="52" font-family="Arial, sans-serif" font-size="12" font-weight="bold" fill="#e8a33d">DEMO</text>
</svg>`;
    }
    const b64 = Buffer.from(svg, 'utf8').toString('base64');
    await Repo.setMetric('cache_preview', { at: nowSec(), mime: 'image/svg+xml', b64 });
    return { data: Buffer.from(svg, 'utf8'), mime: 'image/svg+xml', ts: nowSec() };
}

function timecode(sec) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}
