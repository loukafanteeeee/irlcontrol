/**
 * On-demand polling engine — port of Monitor.php, adapted for serverless.
 *
 * The dashboard polls ?api=status every ~2 s. Each poll:
 *  - serves the cached snapshot when fresh,
 *  - otherwise (under a MySQL advisory lock, so only ONE poll runs at a time)
 *    opens ONE short OBS WebSocket session, does one SNMP round, updates the
 *    cache + history and returns fresh data.
 *
 * Serverless adaptation: the file-based cache (status.json / preview.jpg) is
 * replaced by two rows in the `metrics` table (cache_status, cache_preview)
 * so ALL function instances share one coherent cache. No daemons, no cron.
 */
import * as db from './db.js';
import * as Repo from './repo.js';
import * as Snmp from './snmp.js';
import * as WakeOnLan from './wakeonlan.js';
import * as IngestMonitor from './ingest-monitor.js';
import * as Demo from './demo.js';
import { ObsWebSocket, ObsError, ObsRequestError } from './obs-websocket.js';
import { microtime, nowSec } from './render.js';

const CACHE_TTL_MS = 2000;
const PREVIEW_TTL_MS = 2500;

async function readStatusCache(maxAgeMs) {
    try {
        const v = await Repo.metric('cache_status');
        if (!v || typeof v !== 'object' || !v.at || !v.snap) return null;
        if (microtime() * 1000 - v.at > maxAgeMs) return null;
        return v.snap;
    } catch {
        return null;
    }
}

async function writeStatusCache(snap) {
    await Repo.setMetric('cache_status', { at: microtime() * 1000, snap }).catch(() => {});
}

export async function poll(withPreview = false) {
    const fresh = await readStatusCache(CACHE_TTL_MS);
    if (fresh !== null && !(withPreview && (await previewStale()))) {
        return fresh;
    }
    if (!(await db.lock('irl_poll', 0))) {
        // another request is already polling — serve what we have
        const stale = await readStatusCache(30000);
        if (stale !== null) return stale;
        return emptySnapshot('Waiting for the first poll…');
    }
    try {
        // double-check freshness inside the lock
        const fresh2 = await readStatusCache(CACHE_TTL_MS);
        if (fresh2 !== null && !(withPreview && (await previewStale()))) {
            return fresh2;
        }

        // ---- Demo mode: fully simulated snapshot, no real connections
        if (await Demo.enabled()) {
            const snap = await Demo.snapshot();
            snap.events = (await Repo.recentEvents(8)).slice(0, 8);
            if (withPreview) {
                try {
                    await Demo.preview();
                    snap.obs.preview_ok = true;
                } catch (e) {
                    snap.obs.preview_error = e.message;
                }
            }
            snap.now = nowSec();
            await writeStatusCache(snap);
            return snap;
        }

        const snap = await emptySnapshot();
        await pollSnmp(snap);
        await pollObs(snap, withPreview);
        snap.ingests = await IngestMonitor.sampleAll(await Repo.ingests(), snap.obs, snap.pc.snmp);

        // events trail (short)
        snap.events = (await Repo.recentEvents(8)).slice(0, 8);
        snap.now = nowSec();

        await Repo.setMetric('last_poll', nowSec());
        await writeStatusCache(snap);
        if (1 + Math.floor(Math.random() * 120) === 1) {
            await Repo.pruneSamples();
        }
        return snap;
    } finally {
        await db.unlock('irl_poll');
    }
}

/** Serves the cached preview image; returns null when unavailable. */
export async function preview() {
    if (await Demo.enabled()) {
        if (await previewStale()) {
            try {
                await Demo.preview();
            } catch {
                return null;
            }
        }
        return readPreviewCache(60_000);
    }
    if (await previewStale()) {
        await poll(true); // triggers screenshot refresh if OBS is reachable
    }
    return readPreviewCache(60_000);
}

async function readPreviewCache(maxAgeSec) {
    try {
        const v = await Repo.metric('cache_preview');
        if (!v || typeof v !== 'object' || !v.b64) return null;
        if (nowSec() - v.at >= maxAgeSec) return null;
        return { data: Buffer.from(v.b64, 'base64'), mime: v.mime ?? 'image/jpeg', ts: v.at };
    } catch {
        return null;
    }
}

async function previewStale() {
    const v = await Repo.metric('cache_preview');
    if (!v || typeof v !== 'object' || !v.at) return true;
    return microtime() * 1000 - v.at > PREVIEW_TTL_MS;
}

// ------------------------------------------------------------- OBS

async function pollObs(snap, withPreview) {
    const s = (await Repo.settings()).obs;
    const obs = new ObsWebSocket();
    try {
        await obs.connect(s.host, Number(s.port), s.password);
        snap.obs.status = 'connected';
        snap.obs.error = null;
        snap.obs.version = obs.version();
        snap.obs.latency_ms = obs.connectLatencyMs();

        const scenes = await obs.call('GetSceneList');
        const sceneNames = [];
        for (const sc of scenes?.scenes ?? []) {
            if (sc?.sceneName) sceneNames.push(String(sc.sceneName));
        }
        snap.obs.scenes = sceneNames;
        snap.obs.current = scenes?.currentProgramSceneName ?? sceneNames[0] ?? null;

        const stats = (await obs.call('GetStats')) ?? {};
        const stream = (await obs.call('GetStreamStatus')) ?? {};
        const record = (await obs.call('GetRecordStatus')) ?? {};

        // measured output bitrate from byte counters (delta between polls)
        const now = microtime();
        const prev = await Repo.metric('obs_bytes'); // ['bytes'=>, 'ts'=>, 'skipped'=>, 'ema'=>]
        let bitrateKbps = null;
        let droppedPerSec = null;
        const bytes = Math.floor(Number(stream.outputBytes ?? 0));
        const skipped = Math.floor(Number(stream.outputSkippedFrames ?? stats.outputSkippedFrames ?? 0));
        if (prev && typeof prev === 'object' && prev.ts && now - Number(prev.ts) > 0.8 && Number(prev.ts) > 0) {
            const dt = now - Number(prev.ts);
            if (bytes >= Number(prev.bytes ?? 0)) {
                const instant = ((bytes - Number(prev.bytes ?? 0)) * 8 / 1000) / dt;
                const ema = prev.ema !== undefined && prev.ema !== null
                    ? Number(prev.ema) * 0.55 + instant * 0.45
                    : instant;
                bitrateKbps = Math.round(ema);
                await Repo.setMetric('obs_bytes', { bytes, ts: now, skipped, ema });
            } else {
                await Repo.setMetric('obs_bytes', { bytes, ts: now, skipped, ema: 0 });
            }
            if (skipped >= Number(prev.skipped ?? 0)) {
                droppedPerSec = Math.round(((skipped - Number(prev.skipped ?? 0)) / dt) * 10) / 10;
            }
        } else {
            await Repo.setMetric('obs_bytes', { bytes, ts: now, skipped, ema: prev?.ema ?? null });
        }

        let durationSec = null;
        if (stream.outputDuration !== undefined && stream.outputDuration !== null && !Number.isNaN(Number(stream.outputDuration))) {
            durationSec = Math.round(Number(stream.outputDuration) / 1000);
        } else if (stream.outputTimecode) {
            durationSec = timecodeToSeconds(String(stream.outputTimecode));
        }

        snap.obs.runtime = {
            bitrate_kbps: bitrateKbps,
            fps: stats.activeFps !== undefined && stats.activeFps !== null ? Math.round(Number(stats.activeFps) * 10) / 10 : null,
            cpu: stats.cpuUsage !== undefined && stats.cpuUsage !== null ? Math.round(Number(stats.cpuUsage) * 10) / 10 : null,
            mem_mb: stats.memoryUsage !== undefined && stats.memoryUsage !== null ? Math.round(Number(stats.memoryUsage)) : null,
            dropped_total: skipped || null,
            dropped_per_sec: droppedPerSec,
            congestion: stream.outputCongestion ?? stats.outputCongestion ?? null,
            stream_active: !!(stream.outputActive ?? false),
            record_active: !!(record.outputActive ?? false),
            record_paused: !!(record.outputPaused ?? false),
            stream_timecode: stream.outputTimecode ?? null,
            stream_duration_sec: durationSec,
        };

        // mute states for watched inputs (from ingest configs)
        const mutes = {};
        for (const ing of await Repo.ingests()) {
            const input = String(ing.mute_input ?? '').trim();
            if (input === '' || input in mutes) continue;
            try {
                const res = await obs.call('GetInputMute', { inputName: input });
                mutes[input] = !!(res?.inputMuted ?? false);
            } catch {
                mutes[input] = null;
            }
        }
        snap.obs.mutes = mutes;

        // transitions → events
        const lastStatus = await Repo.metric('obs_status');
        if (lastStatus !== 'connected') {
            Repo.logEvent('obs', 'info', `Connected to OBS WebSocket (${snap.obs.version})`);
        }
        await Repo.setMetric('obs_status', 'connected');

        if (withPreview) {
            const scene = snap.obs.current ?? null;
            if (scene) {
                const result = await captureScreenshot(obs, scene);
                if (result.ok) {
                    snap.obs.preview_ok = true;
                } else {
                    snap.obs.preview_error = result.error;
                }
            }
        }
    } catch (e) {
        if (e instanceof ObsError) obsOffline(snap, e.message);
        else obsOffline(snap, 'OBS error: ' + e.message);
    } finally {
        obs.close();
    }
}

async function obsOffline(snap, error) {
    snap.obs.status = 'disconnected';
    snap.obs.error = error;
    snap.obs.runtime = null;
    snap.obs.mutes = {};
    if ((await Repo.metric('obs_status')) === 'connected') {
        Repo.logEvent('obs', 'warn', 'Lost connection to OBS: ' + error);
    }
    await Repo.setMetric('obs_status', 'disconnected');
    await Repo.setMetric('obs_bytes', null);
}

// ------------------------------------------------------------- SNMP / PC

async function pollSnmp(snap) {
    const cfg = (await Repo.settings()).snmp;
    const block = {
        enabled: !!cfg.enabled,
        status: 'unconfigured',
        error: null,
        hostname: null,
        uptime_sec: null,
        latency_ms: null,
        ifaces: [],
    };
    if (!cfg.enabled || String(cfg.host ?? '').trim() === '') {
        snap.pc.snmp = block;
        return;
    }
    const t0 = microtime();
    try {
        const sys = await Snmp.get(
            String(cfg.host), String(cfg.community),
            [Snmp.OID_SYS_NAME, Snmp.OID_SYS_UPTIME],
            Number(cfg.port), Number(cfg.timeout_ms)
        );
        block.status = 'online';
        block.hostname = typeof sys[Snmp.OID_SYS_NAME] === 'string' ? sys[Snmp.OID_SYS_NAME] : null;
        const ticks = typeof sys[Snmp.OID_SYS_UPTIME] === 'number' ? sys[Snmp.OID_SYS_UPTIME] : 0;
        block.uptime_sec = Math.round(ticks / 100);
        block.latency_ms = Math.round((microtime() - t0) * 1000);

        const descr = await Snmp.walkColumn(String(cfg.host), String(cfg.community), Snmp.ROOT_IF_DESCR, Number(cfg.port), Number(cfg.timeout_ms));
        const oper = await Snmp.walkColumn(String(cfg.host), String(cfg.community), Snmp.ROOT_IF_OPER, Number(cfg.port), Number(cfg.timeout_ms));
        const inCounters = await Snmp.walkColumn(String(cfg.host), String(cfg.community), Snmp.ROOT_IF_IN, Number(cfg.port), Number(cfg.timeout_ms));
        const outCounters = await Snmp.walkColumn(String(cfg.host), String(cfg.community), Snmp.ROOT_IF_OUT, Number(cfg.port), Number(cfg.timeout_ms));
        let speed = {};
        try {
            speed = await Snmp.walkColumn(String(cfg.host), String(cfg.community), Snmp.ROOT_IF_SPEED, Number(cfg.port), Number(cfg.timeout_ms));
        } catch { /* speed is optional */ }

        const now = microtime();
        const prev = await Repo.metric('snmp_counters'); // ['ts'=>, 'in'=>{idx:cnt}, 'out'=>{idx:cnt}]
        const ifaces = [];
        for (const [idx, name] of Object.entries(descr)) {
            const rx = typeof inCounters[idx] === 'number' ? inCounters[idx] : null;
            const tx = typeof outCounters[idx] === 'number' ? outCounters[idx] : null;
            let rxBps = null;
            let txBps = null;
            if (rx !== null && tx !== null && prev && typeof prev === 'object' && prev.ts && now - Number(prev.ts) > 0.8) {
                const dt = now - Number(prev.ts);
                const pin = Number(prev.in?.[idx] ?? -1);
                const pout = Number(prev.out?.[idx] ?? -1);
                if (pin >= 0 && rx >= pin) {
                    let delta = rx - pin;
                    if (delta < 0) delta += 4294967296; // 32-bit counter wrap
                    rxBps = Math.round(delta / dt);
                }
                if (pout >= 0 && tx >= pout) {
                    let delta = tx - pout;
                    if (delta < 0) delta += 4294967296;
                    txBps = Math.round(delta / dt);
                }
            }
            ifaces.push({
                index: String(idx),
                name: String(name),
                oper: typeof oper[idx] === 'number' ? (Number(oper[idx]) === 1 ? 'up' : 'down') : null,
                rx_bps: rxBps,
                tx_bps: txBps,
                mbps: typeof speed[idx] === 'number' ? Number(speed[idx]) : null,
                rx_bytes_total: rx,
            });
        }
        block.ifaces = ifaces;
        await Repo.setMetric('snmp_counters', { ts: now, in: inCounters, out: outCounters });

        if ((await Repo.metric('snmp_status')) !== 'online') {
            Repo.logEvent('snmp', 'info', `SNMP agent online (${block.hostname})`);
        }
        await Repo.setMetric('snmp_status', 'online');
    } catch (e) {
        block.status = 'offline';
        block.error = e.message;
        if ((await Repo.metric('snmp_status')) === 'online') {
            Repo.logEvent('snmp', 'warn', 'SNMP agent unreachable: ' + e.message);
        }
        await Repo.setMetric('snmp_status', 'offline');
        await Repo.setMetric('snmp_counters', null);
    }
    snap.pc.snmp = block;
}

// ------------------------------------------------------------- misc

function timecodeToSeconds(tc) {
    const m = tc.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
    if (!m) return null;
    const h = Number(m[1] ?? 0);
    const mi = Number(m[2]);
    const sec = Math.round(Number(m[3]));
    return h * 3600 + mi * 60 + sec;
}

export async function emptySnapshot(obsError = null) {
    const s = await Repo.settings();
    return {
        now: nowSec(),
        obs: {
            status: 'disconnected',
            error: obsError ?? 'Not polled yet — connect to refresh.',
            host: s.obs.host,
            port: Number(s.obs.port),
            version: null,
            scenes: [],
            current: null,
            runtime: null,
            mutes: {},
        },
        pc: { snmp: { enabled: false, status: 'unconfigured', hostname: null, uptime_sec: null, latency_ms: null, ifaces: [] } },
        ingests: [],
        events: [],
    };
}

// ------------------------------------------------------------- WoL

/** Advance the honest WoL state machine; called on each ?api=wol poll. */
export async function wolTick() {
    const log = await Repo.wolLatest();
    if (!log) {
        return { status: 'idle', started_at: null, finished_at: null, error: null, packets: 0, target_mac: null };
    }
    const settings = (await Repo.settings()).wol;
    const deadline = Number(log.started_at) + Number(settings.timeout_ms) / 1000;
    let state = String(log.status);

    if (state === 'waiting') {
        const reachable = await pcReachable();
        if (reachable) {
            await Repo.wolUpdate(Number(log.id), { status: 'reachable' });
            Repo.logEvent('wol', 'info', 'PC is reachable — wake confirmed.');
            state = 'reachable';
        } else if (nowSec() >= deadline) {
            const error = `The PC did not become reachable within ${Math.round(Number(settings.timeout_ms) / 1000)}`
                + ' s. The magic packet was sent, but the machine may be powered off, may not support WoL, or is not reachable from this server.';
            await Repo.wolUpdate(Number(log.id), { status: 'failed', finished_at: nowSec(), error });
            Repo.logEvent('wol', 'warn', 'Wake-on-LAN failed — PC never became reachable.');
            state = 'failed';
        }
    } else if (state === 'reachable' && nowSec() - Number(log.started_at) >= 4) {
        await Repo.wolUpdate(Number(log.id), { status: 'online', finished_at: nowSec() });
        state = 'online';
    }

    const latest = (await Repo.wolLatest()) ?? log;
    return {
        status: state,
        started_at: Number(latest.started_at),
        finished_at: latest.finished_at !== null && latest.finished_at !== undefined ? Number(latest.finished_at) : null,
        error: latest.error ?? null,
        packets: Number(latest.packets ?? 0),
        target_mac: latest.mac,
        deadline,
    };
}

/**
 * SaveSourceScreenshot with graceful obs-websocket version handling:
 *  - OBS 28–30 accepts the request without imageFilePath,
 *  - OBS 31+ (obs-websocket 5.5) REQUIRES it — a path on the PC where OBS
 *    may write the temp file. We auto-probe known-safe locations and
 *    remember which one worked; the user can override it in Settings.
 */
async function captureScreenshot(obs, scene) {
    const s = (await Repo.settings()).obs;
    const userPath = String(s.screenshot_path ?? '').trim();
    const remembered = await Repo.metric('obs_preview_path'); // 'none' | 'win' | 'tmp' | 'user' | null

    let candidates;
    if (userPath !== '') {
        candidates = [userPath];
    } else {
        switch (remembered) {
            case 'none': candidates = [null]; break;
            case 'win': candidates = ['C:/Users/Public/irl-preview.jpg']; break;
            case 'tmp': candidates = ['/tmp/irl-preview.jpg']; break;
            default: candidates = [null, 'C:/Users/Public/irl-preview.jpg', '/tmp/irl-preview.jpg'];
        }
    }

    let lastError = null;
    for (const path of candidates) {
        const req = {
            sourceName: scene,
            imageFormat: 'jpeg',
            imageWidth: 960,
            imageHeight: 540,
            imageCompressionQuality: 70,
        };
        if (path !== null) req.imageFilePath = path;
        try {
            const res = await obs.call('SaveSourceScreenshot', req, 6.0);
            const dataUri = String(res?.imageData ?? '');
            if (dataUri.startsWith('data:image/jpeg;base64,')) {
                const b64 = dataUri.slice(23);
                await Repo.setMetric('cache_preview', { at: nowSec(), mime: 'image/jpeg', b64 });
                if (userPath !== '') await Repo.setMetric('obs_preview_path', 'user');
                else if (path === null) await Repo.setMetric('obs_preview_path', 'none');
                else if (String(path).startsWith('C:/Users/Public')) await Repo.setMetric('obs_preview_path', 'win');
                else await Repo.setMetric('obs_preview_path', 'tmp');
                return { ok: true, error: null };
            }
            // OBS wrote the file PC-side but returned no image data
            lastError = `OBS saved the screenshot PC-side${path !== null ? ` (${path})` : ''}`
                + ' but did not return the image data. Set a writable screenshot path in Settings -> OBS WebSocket.';
        } catch (e) {
            if (e instanceof ObsRequestError) {
                lastError = e;
                continue; // e.g. "missing the imageFilePath field" — try the next candidate
            }
            if (e instanceof ObsError) return { ok: false, error: e.message };
            return { ok: false, error: e.message };
        }
    }

    let msg = lastError instanceof Error ? lastError.message : String(lastError);
    if (msg.includes('imageFilePath')) {
        msg += ' — Your obs-websocket version requires a writable temp path on the streaming PC. '
            + 'Set it in Settings -> OBS WebSocket ("Screenshot temp path"), e.g. C:/Users/Public/irl-preview.jpg or /tmp/irl-preview.jpg.';
    }
    return { ok: false, error: msg };
}

/** Run a closure inside one short-lived OBS WebSocket session. */
export async function withObs(fn) {
    const s = (await Repo.settings()).obs;
    const obs = new ObsWebSocket();
    try {
        await obs.connect(s.host, Number(s.port), s.password);
        const result = await fn(obs);
        return result !== null && result !== undefined ? result : { ok: true };
    } catch (e) {
        return { ok: false, error: e.message };
    } finally {
        obs.close();
    }
}

async function pcReachable() {
    const settings = await Repo.settings();
    const wol = settings.wol;
    if (String(wol.check_host ?? '') !== '' && Number(wol.check_port) > 0) {
        return WakeOnLan.tcpReachable(String(wol.check_host), Number(wol.check_port), 1.2);
    }
    if (settings.snmp.enabled && String(settings.snmp.host ?? '').trim() !== '') {
        try {
            await Snmp.get(String(settings.snmp.host), String(settings.snmp.community), [Snmp.OID_SYS_NAME], Number(settings.snmp.port), 1200);
            return true;
        } catch {
            return false;
        }
    }
    // fall back to the OBS WebSocket port if configured
    if (String(settings.obs.host ?? '').trim() !== '') {
        return WakeOnLan.tcpReachable(String(settings.obs.host), Number(settings.obs.port), 1.2);
    }
    return false;
}
