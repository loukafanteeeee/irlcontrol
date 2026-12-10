/**
 * Per-ingest sampling with honest classification (port of IngestMonitor.php).
 * Sources: 'interface' (SNMP counters), 'obs' (obs-websocket), 'rtmp' (HTTP
 * stats endpoint). Every value is either measured or explicitly unavailable.
 */
import * as Repo from './repo.js';
import { nowSec } from './render.js';

export async function sampleAll(ingests, obs, snmp) {
    const out = [];
    for (const ing of ingests) {
        const id = Number(ing.id);
        const warn = Number(ing.warn_kbps);
        const off = Number(ing.offline_kbps);
        const s = {
            id,
            name: String(ing.name),
            type: String(ing.type),
            status: 'unavailable',
            error: null,
            bitrate_kbps: null,
            rx_kbps: null,
            tx_kbps: null,
            uptime_sec: null,
            last_activity: await Repo.metric('ingest_activity_' + id),
            detail: {},
            mute_input: String(ing.mute_input ?? ''),
            thresholds: { warn, offline: off },
            history: [],
        };

        switch (ing.type) {
            case 'obs':
                sampleObs(s, obs, warn, off);
                break;
            case 'interface':
                sampleInterface(s, snmp, warn, off, String(ing.iface ?? ''));
                break;
            case 'rtmp':
                await sampleRtmp(s, String(ing.stats_url ?? ''), String(ing.stream_name ?? ''), warn, off);
                break;
        }

        if (s.bitrate_kbps !== null && s.bitrate_kbps >= Math.max(50, off)) {
            await Repo.setMetric('ingest_activity_' + id, nowSec());
            s.last_activity = nowSec();
        }
        await Repo.addSample(id, s.bitrate_kbps ?? 0, s.rx_kbps, s.tx_kbps, s.status);
        s.history = await history(id, 60);
        out.push(s);
    }
    return out;
}

function sampleObs(s, obs, warn, off) {
    const rt = obs.runtime;
    if (obs.status !== 'connected' || rt === null || rt === undefined || typeof rt !== 'object') {
        s.error = `OBS is ${obs.status ?? 'disconnected'}${obs.error ? ' — ' + obs.error : ''}`;
        return;
    }
    s.detail = {
        fps: rt.fps,
        congestion: rt.congestion !== null && rt.congestion !== undefined
            ? Math.round(Number(rt.congestion) * 100) + ' %'
            : null,
    };
    if (!rt.stream_active) {
        s.status = 'idle';
        return;
    }
    s.bitrate_kbps = rt.bitrate_kbps;
    s.uptime_sec = rt.stream_duration_sec;
    s.status = classify(s.bitrate_kbps, warn, off, 'offline');
}

function sampleInterface(s, snmp, warn, off, ifaceFilter) {
    if (!snmp.enabled) {
        s.error = 'SNMP monitoring is disabled — enable it in Settings (agent-free, uses the OS SNMP service).';
        return;
    }
    if ((snmp.status ?? '') !== 'online') {
        s.error = 'SNMP agent offline' + (snmp.error ? ' — ' + snmp.error : '');
        return;
    }
    const ifaces = snmp.ifaces ?? [];
    let chosen = null;
    const wantedName = ifaceFilter.trim().toLowerCase();
    for (const iface of ifaces) {
        const n = String(iface.name).toLowerCase();
        if (wantedName !== '' && (n === wantedName || n.includes(wantedName) || wantedName.includes(n))) {
            chosen = iface;
            break;
        }
    }
    if (chosen === null && wantedName === '') {
        // no filter configured: pick the interface with the most incoming traffic
        const withRates = ifaces.filter((i) => i.rx_bps !== null && i.rx_bps !== undefined);
        if (withRates.length) {
            withRates.sort((a, b) => (b.rx_bps ?? 0) - (a.rx_bps ?? 0));
            chosen = withRates[0];
        } else {
            const up = ifaces.filter((i) => (i.oper ?? '') === 'up');
            chosen = up[0] ?? ifaces[0] ?? null;
        }
    }
    if (chosen === null) {
        s.status = 'offline';
        s.error = `Interface '${wantedName}' not found in SNMP interface table.`;
        s.detail.available = ifaces.map((i) => i.name).join(', ') || '—';
        return;
    }
    s.detail = {
        interface: chosen.name,
        link: chosen.oper ?? '—',
        total_rx: chosen.rx_bytes_total,
    };
    s.rx_kbps = chosen.rx_bps !== null && chosen.rx_bps !== undefined
        ? Math.round((chosen.rx_bps * 8) / 1000)
        : null;
    s.tx_kbps = chosen.tx_bps !== null && chosen.tx_bps !== undefined
        ? Math.round((chosen.tx_bps * 8) / 1000)
        : null;
    s.bitrate_kbps = s.rx_kbps;
    s.status = classify(s.bitrate_kbps, warn, off, 'idle');
}

async function sampleRtmp(s, statsUrl, streamName, warn, off) {
    if (statsUrl === '') {
        s.error = 'No RTMP stats URL configured for this ingest.';
        return;
    }
    let xmlRaw;
    try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3000);
        const res = await fetch(statsUrl, { signal: ctrl.signal });
        clearTimeout(timer);
        xmlRaw = await res.text();
    } catch {
        s.error = 'Stats endpoint unreachable from the IRLControl server (NAT/firewall?) — values cannot be measured.';
        return;
    }
    const streams = parseRtmpStreams(xmlRaw);
    if (streams === null) {
        s.error = 'Stats endpoint returned malformed XML.';
        return;
    }
    if (!streams.length) {
        s.status = 'offline';
        s.error = 'RTMP server reports no streams.';
        return;
    }
    let chosen = null;
    if (streamName !== '') {
        for (const st of streams) {
            if (st.name === streamName || `${st.app}/${st.name}` === streamName) {
                chosen = st;
                break;
            }
        }
    }
    if (chosen === null) {
        chosen = streams.find((st) => st.active) ?? streams[0];
    }
    s.detail = { app: chosen.app, stream: chosen.name, clients: chosen.clients };
    if (!chosen.active) {
        s.status = 'idle';
        return;
    }
    s.bitrate_kbps = chosen.bw_in !== null ? Math.round((chosen.bw_in * 8) / 1000) : null;
    s.uptime_sec = chosen.time_ms !== null ? Math.round(chosen.time_ms / 1000) : null;
    s.status = classify(s.bitrate_kbps, warn, off, 'offline');
}

/** nginx-rtmp /stat XML → list of {app, name, active, bw_in, time_ms, clients}.
 * Returns null when the payload is not parseable XML. */
export function parseRtmpStreams(xmlRaw) {
    try {
        const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: true });
        const doc = parser.parse(xmlRaw);
        // find every <stream> node together with its nearest <application> ancestor
        const streams = [];
        const walk = (node, app) => {
            if (node === null || typeof node !== 'object') return;
            for (const [key, value] of Object.entries(node)) {
                if (key === 'application') {
                    const appName = textOf(Array.isArray(value) ? value[0] : value);
                    walk(value, appName);
                } else if (key === 'stream') {
                    for (const st of Array.isArray(value) ? value : [value]) {
                        streams.push({
                            app: app ?? '',
                            name: textOf(st?.name),
                            active: String(st?.active ?? '') === '1',
                            bw_in: numOf(st?.bw_in),
                            time_ms: numOf(st?.time),
                            clients: numOf(st?.nclients),
                        });
                    }
                } else {
                    walk(value, app);
                }
            }
        };
        walk(doc, null);
        return streams;
    } catch {
        return null;
    }
}

function textOf(node) {
    if (node === null || node === undefined) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (typeof node === 'object' && '#text' in node) return String(node['#text']);
    return '';
}

function numOf(node) {
    const t = textOf(node);
    if (t === '' || !/^-?\d+(\.\d+)?$/.test(t)) return null;
    return Number(t);
}

/** Honest classification shared with Demo mode. */
export function classify(kbps, warn, off, treatBelowOfflineAs) {
    if (kbps === null || kbps === undefined) {
        return 'unavailable';
    }
    if (kbps >= warn) {
        return 'online';
    }
    if (kbps > off) {
        return 'low';
    }
    return treatBelowOfflineAs; // 'idle' (interface up, no stream) or 'offline' (stream stalled)
}

import { XMLParser } from 'fast-xml-parser';

export async function history(ingestId, limit) {
    const rows = await Repo.recentSamples(ingestId, limit);
    return rows.map((r) => ({ t: Number(r.ts), v: Number(r.bitrate), s: String(r.status) }));
}
