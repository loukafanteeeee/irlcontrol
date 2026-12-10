/**
 * Settings, ingests, events, metrics, samples, WoL log, files — all in MySQL
 * (port of Repo.php). Uploaded files live in the files.content BLOB because
 * the Vercel filesystem is ephemeral.
 */
import crypto from 'node:crypto';
import * as db from './db.js';
import config from './config.js';
import { nowSec } from './render.js';

// ------------------------------------------------------------ settings

export function defaultSettings() {
    return {
        demo: { enabled: false },
        obs: { host: '', port: 4455, password: '', screenshot_path: '' },
        snmp: { enabled: false, host: '', port: 161, community: 'public', timeout_ms: 1200 },
        wol: { mac: '', broadcast: '255.255.255.255', port: 9, timeout_ms: 120000, check_host: '', check_port: 0 },
        remote: { url: '' },
        files: { max_upload_mb: 2048, public_links: true },
    };
}

/** array_replace_recursive equivalent: patch wins on scalars, arrays merge. */
function deepReplace(base, patch) {
    if (!Array.isArray(patch) && patch && typeof patch === 'object') {
        const out = (base && typeof base === 'object' && !Array.isArray(base)) ? { ...base } : {};
        for (const [k, v] of Object.entries(patch)) {
            out[k] = deepReplace(out[k], v);
        }
        return out;
    }
    return patch;
}

export async function settings() {
    let stored = {};
    try {
        const row = await db.one("SELECT svalue FROM settings WHERE skey = 'app'");
        if (row) {
            const parsed = JSON.parse(String(row.svalue));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) stored = parsed;
        }
    } catch {
        /* missing schema → defaults */
    }
    return deepReplace(defaultSettings(), stored);
}

export async function saveSettings(patch) {
    const merged = deepReplace(await settings(), patch);
    await db.run(
        "INSERT INTO settings (skey, svalue) VALUES ('app', ?) ON DUPLICATE KEY UPDATE svalue = VALUES(svalue)",
        [JSON.stringify(merged)]
    );
    return merged;
}

/** Effective per-file limit imposed by the platform (Vercel body ≈ 4.5 MB). */
export function iniUploadMaxMb() {
    return config.serverMaxUploadMb;
}

/** Public (masked) settings — secrets never leave the server. */
export async function publicSettings() {
    const s = await settings();
    return {
        demo: { enabled: !!(s.demo?.enabled) },
        obs: {
            host: s.obs.host, port: Number(s.obs.port),
            password_set: s.obs.password !== '',
            screenshot_path: s.obs.screenshot_path ?? '',
        },
        snmp: {
            enabled: !!s.snmp.enabled, host: s.snmp.host, port: Number(s.snmp.port),
            community: s.snmp.community, timeout_ms: Number(s.snmp.timeout_ms),
        },
        wol: s.wol,
        remote: s.remote,
        files: {
            max_upload_mb: Number(s.files.max_upload_mb),
            public_links: !!s.files.public_links,
            server_max_upload_mb: iniUploadMaxMb(),
        },
    };
}

// ------------------------------------------------------------ ingests

export function ingests() {
    return db.all('SELECT * FROM ingests ORDER BY position, id');
}

/** @returns {Promise<string[]>} errors */
export async function saveIngests(list) {
    if (!Array.isArray(list) || list.length < 1 || list.length > 4) {
        return ['Provide between 1 and 4 ingests.'];
    }
    const errors = [];
    const clean = [];
    let pos = 0;
    for (const raw of list) {
        pos++;
        const name = String(raw?.name ?? '').trim();
        const type = String(raw?.type ?? '');
        if (name === '' || name.length > 64) {
            errors.push(`Ingest #${pos}: name must be 1–64 characters.`);
            continue;
        }
        if (!['obs', 'interface', 'rtmp'].includes(type)) {
            errors.push(`Ingest #${pos}: unknown type.`);
            continue;
        }
        const warn = Math.max(50, Math.min(100000, Math.round(Number(raw?.warn_kbps ?? 1500))));
        const off = Math.max(10, Math.min(warn, Math.round(Number(raw?.offline_kbps ?? 300))));
        const row = {
            position: pos - 1,
            name,
            type,
            iface: null,
            stats_url: null,
            stream_name: null,
            warn_kbps: warn,
            offline_kbps: off,
            mute_input: null,
        };
        if (type === 'interface') {
            const iface = String(raw?.iface ?? '').trim();
            row.iface = iface !== '' ? iface.slice(0, 120) : null;
        } else if (type === 'rtmp') {
            const url = String(raw?.stats_url ?? '').trim();
            let okUrl = true;
            let scheme = '';
            if (url !== '') {
                try {
                    const u = new URL(url);
                    scheme = u.protocol.toLowerCase().replace(':', '');
                } catch {
                    okUrl = false;
                }
            }
            if (url !== '' && !okUrl) {
                errors.push(`Ingest #${pos}: stats URL is not a valid http(s) URL.`);
                continue;
            }
            if (url !== '' && !['http', 'https'].includes(scheme)) {
                errors.push(`Ingest #${pos}: stats URL must be http(s).`);
                continue;
            }
            row.stats_url = url !== '' ? url : null;
            const sn = String(raw?.stream_name ?? '').trim();
            row.stream_name = sn !== '' ? sn.slice(0, 120) : null;
        }
        const mi = String(raw?.mute_input ?? '').trim();
        row.mute_input = mi !== '' ? mi.slice(0, 120) : null;
        clean.push(row);
    }
    if (errors.length) return errors;

    await db.withConnection(async (conn) => {
        await conn.beginTransaction();
        try {
            await conn.query('DELETE FROM ingests');
            for (const c of clean) {
                await conn.query(
                    'INSERT INTO ingests (position, name, type, iface, stats_url, stream_name, warn_kbps, offline_kbps, mute_input) VALUES (?,?,?,?,?,?,?,?,?)',
                    [c.position, c.name, c.type, c.iface, c.stats_url, c.stream_name, c.warn_kbps, c.offline_kbps, c.mute_input]
                );
            }
            await conn.commit();
        } catch (e) {
            await conn.rollback();
            throw e;
        }
    });
    // mute inputs changed → refresh watched set next poll
    await setMetric('obs_mutes', null);
    return [];
}

// ------------------------------------------------------------ events

export function logEvent(kind, level, message) {
    db.insert('INSERT INTO events (ts, kind, level, message) VALUES (?,?,?,?)', [
        nowSec(), kind, level, String(message).slice(0, 480),
    ]).catch(() => {});
}

export async function recentEvents(limit = 40) {
    const n = Math.max(1, Math.min(200, limit));
    const rows = await db.all(`SELECT ts, kind, level, message FROM events ORDER BY id DESC LIMIT ${n}`);
    return rows.reverse();
}

// ------------------------------------------------------------ kv metrics

export async function metric(key, fallback = null) {
    try {
        const row = await db.one('SELECT mvalue FROM metrics WHERE mkey = ?', [key]);
        if (!row) return fallback;
        return JSON.parse(String(row.mvalue));
    } catch {
        return fallback;
    }
}

export async function setMetric(key, value) {
    if (value === null || value === undefined) {
        await db.run('DELETE FROM metrics WHERE mkey = ?', [key]);
        return;
    }
    await db.run(
        'INSERT INTO metrics (mkey, mvalue) VALUES (?,?) ON DUPLICATE KEY UPDATE mvalue = VALUES(mvalue)',
        [key, JSON.stringify(value)]
    );
}

// ------------------------------------------------------------ samples

export function addSample(ingestId, bitrate, rx, tx, status) {
    return db.run(
        'INSERT INTO ingest_samples (ingest_id, ts, bitrate, rx, tx, status) VALUES (?,?,?,?,?,?)',
        [ingestId, nowSec(), bitrate, rx, tx, status]
    );
}

export async function recentSamples(ingestId, limit = 60) {
    const rows = await db.all(
        `SELECT ts, bitrate, rx, tx, status FROM ingest_samples WHERE ingest_id = ? ORDER BY ts DESC, id DESC LIMIT ${Math.max(1, limit)}`,
        [ingestId]
    );
    return rows.reverse();
}

export async function pruneSamples(olderThanHours = 24) {
    await db.run('DELETE FROM ingest_samples WHERE ts < ?', [nowSec() - olderThanHours * 3600]);
    await db.run('DELETE FROM wol_log WHERE started_at < ?', [nowSec() - 7 * 24 * 3600]);
    await db.run('DELETE FROM events WHERE ts < ?', [nowSec() - 7 * 24 * 3600]);
    await db.run('DELETE FROM sessions WHERE updated_at < ?', [nowSec() - 7 * 24 * 3600]);
}

// ------------------------------------------------------------ wake-on-lan log

export async function wolStart(mac) {
    return db.insert(
        'INSERT INTO wol_log (started_at, mac, packets, status) VALUES (?,?,0,?)',
        [nowSec(), mac, 'waiting']
    );
}

export async function wolUpdate(id, patch) {
    const allowed = ['finished_at', 'packets', 'status', 'error'];
    const row = await db.one('SELECT * FROM wol_log WHERE id = ?', [id]);
    if (!row) return;
    const sets = [];
    const args = [];
    for (const col of allowed) {
        if (Object.prototype.hasOwnProperty.call(patch, col)) {
            sets.push(`${col} = ?`);
            args.push(patch[col]);
        }
    }
    if (!sets.length) return;
    args.push(id);
    await db.run(`UPDATE wol_log SET ${sets.join(', ')} WHERE id = ?`, args);
}

export async function wolLatest() {
    return db.one('SELECT * FROM wol_log ORDER BY id DESC LIMIT 1');
}

// ------------------------------------------------------------ files

export async function addFile(origName, storedName, size, mime, sha256, content) {
    const id = randomId();
    await db.insert(
        'INSERT INTO files (id, orig_name, stored_name, size, mime, sha256, uploaded_at, content) VALUES (?,?,?,?,?,?,?,?)',
        [id, origName, storedName, size, mime, sha256, nowSec(), content]
    );
    return db.one('SELECT id, orig_name, stored_name, size, mime, sha256, uploaded_at FROM files WHERE id = ?', [id]);
}

export function files() {
    return db.all('SELECT id, orig_name, size, mime, sha256, uploaded_at FROM files ORDER BY uploaded_at DESC');
}

export async function file(id) {
    return db.one('SELECT id, orig_name, stored_name, size, mime, sha256, uploaded_at FROM files WHERE id = ?', [id]);
}

export async function fileContent(id) {
    return db.one('SELECT content FROM files WHERE id = ?', [id]);
}

export async function deleteFile(id) {
    const f = await file(id);
    if (!f) return false;
    await db.run('DELETE FROM files WHERE id = ?', [id]);
    return true;
}

export function randomId() {
    return crypto.randomBytes(8).toString('hex').slice(0, 16);
}
