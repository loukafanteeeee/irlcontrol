/**
 * IRLControl front controller — all pages and API endpoints (port of
 * public/index.php) as a single Express app for Vercel's Node runtime.
 * Deploy: any request that isn't a static /assets file is rewritten here.
 */
import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';

import config from '../src/config.js';
import * as db from '../src/db.js';
import * as Auth from '../src/auth.js';
import * as Repo from '../src/repo.js';
import * as Monitor from '../src/monitor.js';
import * as IngestMonitor from '../src/ingest-monitor.js';
import * as Demo from '../src/demo.js';
import { ObsWebSocket } from '../src/obs-websocket.js';
import * as Snmp from '../src/snmp.js';
import * as WakeOnLan from '../src/wakeonlan.js';
import { layout, setupPage, loginPage } from '../src/views/layout.js';
import {
    dashboardPage, ingestsPage, scenesPage, remotePage, filesPage, settingsPage,
} from '../src/views/pages.js';

const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');

// ------------------------------------------------------------------ boot

app.use((req, res, next) => {
    db.ensureSchema();
    next();
});
app.use(Auth.sessionMiddleware);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 100 * 1024 * 1024 }, // hard stop, real limit enforced below
});

// ------------------------------------------------------------------ helpers

function jsonOut(res, data, code = 200) {
    res.status(code)
        .set('Content-Type', 'application/json; charset=utf-8')
        .set('Cache-Control', 'no-store')
        .json(data);
}

function requireLoginApi(req, res) {
    const u = Auth.user(req);
    if (!u) {
        jsonOut(res, { ok: false, error: 'Not authenticated' }, 401);
        return null;
    }
    return u;
}

function requireCsrf(req, res) {
    const token = req.headers['x-csrf-token'] ?? req.body?.csrf ?? null;
    if (!Auth.checkCsrf(req, typeof token === 'string' ? token : null)) {
        jsonOut(res, { ok: false, error: 'Invalid CSRF token' }, 403);
        return false;
    }
    return true;
}

function renderPage(res, html) {
    // HTML pages must never be cached — the panel is live state.
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate')
        .set('Pragma', 'no-cache')
        .type('html')
        .send(html);
}

function clientIp(req) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim() !== '') return xff.split(',')[0].trim();
    return req.socket?.remoteAddress ?? '0.0.0.0';
}

function isValidIpv4(s) {
    return /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(s);
}

function isValidUrl(s) {
    try {
        new URL(s);
        return true;
    } catch {
        return false;
    }
}

// ------------------------------------------------------------------ auth routes

app.get('/setup', async (req, res, next) => {
    try {
        if (await Auth.usersExist()) return res.redirect('/login');
        renderPage(res, setupPage([]));
    } catch (e) { next(e); }
});

app.post('/setup', async (req, res, next) => {
    try {
        if (await Auth.usersExist()) return res.redirect('/login');
        const errors = [];
        try {
            await db.installSchema(); // first-run table creation (idempotent)
        } catch (e) {
            errors.push('Schema install failed: ' + e.message);
        }
        if (!errors.length) {
            errors.push(...(await Auth.setup(
                String(req.body?.username ?? '').trim(),
                String(req.body?.password ?? ''),
                String(req.body?.confirm ?? '')
            )));
        }
        if (!errors.length) {
            await Auth.login(req, res, String(req.body?.username ?? '').trim(), String(req.body?.password ?? ''));
            return res.redirect('/');
        }
        renderPage(res, setupPage(errors));
    } catch (e) { next(e); }
});

app.get('/login', async (req, res, next) => {
    try {
        if (Auth.user(req)) return res.redirect('/');
        if (!(await Auth.usersExist())) return res.redirect('/setup');
        renderPage(res, loginPage(null));
    } catch (e) { next(e); }
});

app.post('/login', async (req, res, next) => {
    try {
        if (Auth.user(req)) return res.redirect('/');
        if (!(await Auth.usersExist())) return res.redirect('/setup');
        let error = null;
        if (await Auth.loginRateLimited(clientIp(req))) {
            error = 'Too many login attempts — try again in a few minutes.';
        } else {
            const ok = await Auth.login(
                req, res,
                String(req.body?.username ?? '').trim(),
                String(req.body?.password ?? '')
            );
            if (ok) return res.redirect('/');
            await Auth.recordAttempt(clientIp(req)); // only FAILED attempts count
            error = 'Wrong username or password.';
        }
        renderPage(res, loginPage(error));
    } catch (e) { next(e); }
});

// public direct file links (for OBS browser/media sources) — gated by a setting
app.get('/f/:id([a-f0-9]{16})', async (req, res, next) => {
    try {
        const settings = await Repo.settings();
        if (!settings.files.public_links) {
            return res.status(404).send('Not found');
        }
        const f = await Repo.file(req.params.id);
        if (!f) return res.status(404).send('Not found');
        const content = await Repo.fileContent(req.params.id);
        if (!content?.content) return res.status(404).send('Not found');
        res.status(200)
            .set('Content-Type', f.mime || 'application/octet-stream')
            .set('Content-Length', String(Number(f.size)))
            .set('Content-Disposition', `inline; filename="${encodeURIComponent(f.orig_name)}"`)
            .send(content.content);
    } catch (e) { next(e); }
});

// everything below requires auth
app.use(async (req, res, next) => {
    if (Auth.user(req)) return next();
    // No account exists yet? The visitor must complete first-run setup first.
    if (!(await Auth.usersExist())) return res.redirect('/setup');
    res.redirect('/login');
});

// ------------------------------------------------------------------ pages

const PAGES = {
    '/': dashboardPage,
    '/dashboard': dashboardPage,
    '/ingests': ingestsPage,
    '/scenes': scenesPage,
    '/remote': remotePage,
    '/files': filesPage,
    '/settings': settingsPage,
};

for (const path of Object.keys(PAGES)) {
    app.get(path, async (req, res, next) => {
        try {
            const user = Auth.user(req);
            const csrf = Auth.csrfToken(req);
            const publicSettings = await Repo.publicSettings();
            const page = path === '/' || path === '/dashboard' ? 'dashboard' : path.slice(1);
            const content = PAGES[path](page === 'remote' ? publicSettings : page === 'settings' ? publicSettings : undefined);
            renderPage(res, layout(page, user, csrf, content));
        } catch (e) { next(e); }
    });
}

app.use(async (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.status(404).send('<h1>404</h1><p><a href="/">Back to dashboard</a></p>');
});

// ------------------------------------------------------------------ API

app.use('/api', async (req, res, next) => {
    const readonly = req.method === 'GET';
    if (!readonly && !requireCsrf(req, res)) return;
    next();
});

app.get('/api/status', async (req, res, next) => {
    try {
        const withPreview = req.query.preview === '1';
        const snap = await Monitor.poll(withPreview);
        jsonOut(res, { ok: true, snapshot: snap });
    } catch (e) {
        jsonOut(res, { ok: false, error: e.message }, 502);
    }
});

app.get('/api/preview', async (req, res, next) => {
    try {
        const file = await Monitor.preview();
        if (file === null) {
            return res.status(404)
                .set('Content-Type', 'application/json')
                .json({ ok: false, error: 'Preview unavailable — OBS is offline or does not answer screenshot requests.' });
        }
        res.status(200)
            .set('Content-Type', file.mime)
            .set('X-Preview-Timestamp', String(file.ts))
            .set('Cache-Control', 'no-store')
            .send(file.data);
    } catch (e) { next(e); }
});

app.post('/api/scene-switch', async (req, res, next) => {
    try {
        const body = req.body ?? {};
        const scene = String(body.scene ?? '').trim();
        if (scene === '') return jsonOut(res, { ok: false, error: 'Missing scene' }, 400);
        if (await Demo.enabled()) return jsonOut(res, await Demo.apply('scene', body));
        const out = await Monitor.withObs(async (obs) => {
            await obs.call('SetCurrentProgramScene', { sceneName: scene });
            return { ok: true, current: scene };
        });
        if (out.ok) await Repo.setMetric('cache_status', null); // next poll must reflect reality
        jsonOut(res, out);
    } catch (e) { next(e); }
});

app.get('/api/scene-items', async (req, res, next) => {
    try {
        const scene = String(req.query.scene ?? '').trim();
        if (scene === '') return jsonOut(res, { ok: false, error: 'Missing scene' }, 400);
        if (await Demo.enabled()) return jsonOut(res, await Demo.sceneItems(scene));
        jsonOut(res, await Monitor.withObs(async (obs) => {
            const resData = (await obs.call('GetSceneItemList', { sceneName: scene })) ?? {};
            const items = [];
            for (const i of resData.sceneItems ?? []) {
                items.push({
                    name: i.sourceName ?? '?',
                    type: i.sourceType ?? '?',
                    kind: i.inputKind ?? (i.sceneKind ?? null),
                    visible: !!(i.sceneItemEnabled ?? false),
                });
            }
            return { ok: true, items };
        }));
    } catch (e) { next(e); }
});

app.post('/api/obs', async (req, res, next) => {
    try {
        const body = req.body ?? {};
        const action = String(body.action ?? '');
        if (await Demo.enabled()) {
            const demoMap = {
                'stream-start': 'stream-start',
                'stream-stop': 'stream-stop',
                'record-start': 'record-start',
                'record-stop': 'record-stop',
                'record-pause': 'record-pause',
                'record-resume': 'record-resume',
                'refresh-scenes': null,
            };
            if (!(action in demoMap)) return jsonOut(res, { ok: false, error: 'Unknown action' }, 400);
            return jsonOut(res, demoMap[action] === null ? { ok: true } : await Demo.apply(demoMap[action], body));
        }
        const map = {
            'stream-start': 'StartStream',
            'stream-stop': 'StopStream',
            'record-start': 'StartRecord',
            'record-stop': 'StopRecord',
            'record-pause': 'PauseRecord',
            'record-resume': 'ResumeRecord',
            'refresh-scenes': 'GetSceneList',
        };
        const type = map[action];
        if (!type) return jsonOut(res, { ok: false, error: 'Unknown action' }, 400);
        const out = await Monitor.withObs(async (obs) => {
            await obs.call(type);
            return { ok: true };
        });
        if (out.ok && action !== 'refresh-scenes') await Repo.setMetric('cache_status', null);
        jsonOut(res, out);
    } catch (e) { next(e); }
});

app.get('/api/inputs', async (req, res, next) => {
    try {
        if (await Demo.enabled()) return jsonOut(res, await Demo.inputs());
        jsonOut(res, await Monitor.withObs(async (obs) => {
            const resData = (await obs.call('GetInputList')) ?? {};
            const inputs = [];
            for (const i of resData.inputs ?? []) {
                const kind = String(i.inputKind ?? '');
                let muted = null;
                try {
                    const m = await obs.call('GetInputMute', { inputName: String(i.inputName ?? '') });
                    muted = !!(m?.inputMuted ?? false);
                } catch { /* muted stays null */ }
                inputs.push({ name: String(i.inputName ?? ''), kind, muted });
            }
            return { ok: true, inputs };
        }));
    } catch (e) { next(e); }
});

app.post('/api/mute', async (req, res, next) => {
    try {
        const body = req.body ?? {};
        const input = String(body.input ?? '').trim();
        const mute = !!body.mute;
        if (input === '') return jsonOut(res, { ok: false, error: 'Missing input name' }, 400);
        if (await Demo.enabled()) return jsonOut(res, await Demo.apply('mute', body));
        const out = await Monitor.withObs(async (obs) => {
            await obs.call('SetInputMute', { inputName: input, inputMuted: mute });
            return { ok: true, muted: mute };
        });
        if (out.ok) await Repo.setMetric('cache_status', null);
        jsonOut(res, out);
    } catch (e) { next(e); }
});

app.post('/api/wol', async (req, res, next) => {
    try {
        const settings = (await Repo.settings()).wol;
        const mac = WakeOnLan.normalizeMac(settings.mac ?? '');
        if (!mac) {
            return jsonOut(res, { ok: false, error: 'No valid MAC address configured — set it in Settings → Wake-on-LAN' }, 400);
        }
        let sent;
        try {
            sent = await WakeOnLan.send(mac, String(settings.broadcast), Number(settings.port));
        } catch (e) {
            return jsonOut(res, { ok: false, error: e.message }, 502);
        }
        const id = await Repo.wolStart(mac);
        await Repo.wolUpdate(id, { packets: sent });
        Repo.logEvent('wol', 'info', `Wake-on-LAN: sent ${sent} magic packet(s) to ${mac.toUpperCase()} via ${settings.broadcast}:${settings.port}`);
        jsonOut(res, { ok: true, wol: await Monitor.wolTick() });
    } catch (e) { next(e); }
});

app.get('/api/wol', async (req, res, next) => {
    try {
        jsonOut(res, { ok: true, wol: await Monitor.wolTick() });
    } catch (e) { next(e); }
});

app.post('/api/demo', async (req, res, next) => {
    try {
        const body = req.body ?? {};
        await Demo.setEnabled(!!body.enabled);
        await Repo.setMetric('cache_status', null);
        jsonOut(res, { ok: true, demo: await Demo.enabled() });
    } catch (e) { next(e); }
});

app.post('/api/fix', async (req, res, next) => {
    try {
        const cmd = String(config.fixCommand ?? '');
        if (cmd.trim() === '') {
            return jsonOut(res, { ok: false, error: 'No fix command is configured on the server (FIX_COMMAND environment variable).' }, 409);
        }
        exec(`${cmd} 2>&1`, { timeout: 15000 }, (code, stdout) => {
            const exitCode = typeof code === 'number' ? code : 1;
            Repo.logEvent('fix', exitCode === 0 ? 'info' : 'warn', `Fix command executed (exit ${exitCode})`);
            const lines = String(stdout ?? '').split('\n').slice(-30).join('\n');
            jsonOut(res, { ok: exitCode === 0, exit_code: exitCode, output: lines });
        });
    } catch (e) { next(e); }
});

app.post('/api/connection', async (req, res, next) => {
    try {
        const body = req.body ?? {};
        if ((body.action ?? '') === 'refresh') {
            const snap = await Monitor.poll(true);
            return jsonOut(res, { ok: true, snapshot: snap });
        }
        jsonOut(res, { ok: false, error: 'Unknown action' }, 400);
    } catch (e) {
        jsonOut(res, { ok: false, error: e.message }, 502);
    }
});

app.get('/api/settings', async (req, res, next) => {
    try {
        jsonOut(res, { ok: true, settings: await Repo.publicSettings(), ingests: await Repo.ingests() });
    } catch (e) { next(e); }
});

app.post('/api/settings', async (req, res, next) => {
    try {
        const body = req.body ?? {};
        const errors = [];
        const patch = {};

        if (body.settings && typeof body.settings === 'object') {
            const inData = body.settings;
            const cur = await Repo.settings();

            if (inData.obs && typeof inData.obs === 'object') {
                const o = inData.obs;
                const host = String(o.host ?? cur.obs.host).trim();
                if (host !== '' && !/^(wss?:\/\/)?[a-zA-Z0-9.\-]{1,253}$/i.test(host)) {
                    errors.push('OBS host must be a hostname/IP, optionally with a ws:// or wss:// prefix.');
                }
                const port = Number(o.port ?? cur.obs.port);
                if (!Number.isInteger(port) || port < 1 || port > 65535) {
                    errors.push('OBS port must be 1–65535.');
                }
                const p = { host, port, password: cur.obs.password, screenshot_path: cur.obs.screenshot_path ?? '' };
                // optional PC-side temp path for SaveSourceScreenshot (OBS 31+)
                p.screenshot_path = String(o.screenshot_path ?? p.screenshot_path ?? '').trim().slice(0, 300);
                if (Object.prototype.hasOwnProperty.call(o, 'password')) {
                    const pw = String(o.password ?? '');
                    if (pw !== '') p.password = pw;
                }
                if (!!(o.clear_password)) p.password = '';
                patch.obs = p;
            }

            if (inData.snmp && typeof inData.snmp === 'object') {
                const n = inData.snmp;
                const snmpHost = String(n.host ?? cur.snmp.host).trim();
                if (snmpHost !== '' && !/^[a-zA-Z0-9.\-]{1,253}$/.test(snmpHost)) {
                    errors.push('SNMP host must be a hostname or IP.');
                }
                const community = String(n.community ?? cur.snmp.community);
                if (community.length > 64) errors.push('SNMP community is too long.');
                patch.snmp = {
                    enabled: !!n.enabled,
                    host: snmpHost,
                    port: Math.max(1, Math.min(65535, Number(n.port ?? cur.snmp.port))),
                    community: community !== '' ? community : 'public',
                    timeout_ms: Math.max(200, Math.min(10000, Number(n.timeout_ms ?? cur.snmp.timeout_ms))),
                };
            }

            if (inData.wol && typeof inData.wol === 'object') {
                const w = inData.wol;
                const macRaw = String(w.mac ?? cur.wol.mac).trim();
                const mac = macRaw === '' ? '' : (WakeOnLan.normalizeMac(macRaw) ?? '');
                if (macRaw !== '' && mac === '') {
                    errors.push('WoL MAC address must look like AA:BB:CC:DD:EE:FF.');
                }
                const bcast = String(w.broadcast ?? cur.wol.broadcast).trim();
                if (bcast !== '' && !isValidIpv4(bcast)) {
                    errors.push('WoL broadcast must be an IPv4 address.');
                }
                const checkHost = String(w.check_host ?? cur.wol.check_host).trim();
                if (checkHost !== '' && !/^[a-zA-Z0-9.\-]{1,253}$/.test(checkHost)) {
                    errors.push('WoL reachability check host must be a hostname or IP.');
                }
                patch.wol = {
                    mac: macRaw,
                    broadcast: bcast !== '' ? bcast : '255.255.255.255',
                    port: Math.max(1, Math.min(65535, Number(w.port ?? cur.wol.port))),
                    timeout_ms: Math.max(10000, Math.min(600000, Number(w.timeout_ms ?? cur.wol.timeout_ms))),
                    check_host: checkHost,
                    check_port: Math.max(0, Math.min(65535, Number(w.check_port ?? cur.wol.check_port))),
                };
            }

            if (inData.remote && typeof inData.remote === 'object') {
                const url = String(inData.remote.url ?? '').trim();
                if (url !== '' && !isValidUrl(url)) {
                    errors.push('Remote access URL is not a valid URL.');
                }
                patch.remote = { url: url !== '' ? url : '' };
            }

            if (inData.files && typeof inData.files === 'object') {
                const f = inData.files;
                patch.files = {
                    max_upload_mb: Math.max(1, Math.min(65536, Math.round(Number(f.max_upload_mb ?? cur.files.max_upload_mb)))),
                    public_links: !!f.public_links,
                };
            }

            if (inData.demo && typeof inData.demo === 'object') {
                patch.demo = { enabled: !!inData.demo.enabled };
            }
        }

        if (body.ingests && typeof body.ingests === 'object') {
            errors.push(...(await Repo.saveIngests(body.ingests)));
        }

        if (errors.length) return jsonOut(res, { ok: false, errors }, 400);
        if (Object.keys(patch).length) {
            await Repo.saveSettings(patch);
            Repo.logEvent('settings', 'info', 'Settings updated');
        }
        // invalidate cache so the next poll uses new settings immediately
        await Repo.setMetric('cache_status', null);
        jsonOut(res, { ok: true, settings: await Repo.publicSettings(), ingests: await Repo.ingests() });
    } catch (e) { next(e); }
});

app.post('/api/test', async (req, res, next) => {
    try {
        const target = String((req.body ?? {}).target ?? '');
        const tests = { obs: selfTestObs, snmp: selfTestSnmp, rtmp: selfTestRtmp, wol: selfTestWol, remote: selfTestRemote };
        const fn = tests[target];
        if (!fn) return jsonOut(res, { ok: false, error: 'Unknown test target' });
        jsonOut(res, await fn());
    } catch (e) { next(e); }
});

app.get('/api/events', async (req, res, next) => {
    try {
        jsonOut(res, { ok: true, items: await Repo.recentEvents(50) });
    } catch (e) { next(e); }
});

app.get('/api/files', async (req, res, next) => {
    try {
        const settings = await Repo.settings();
        jsonOut(res, { ok: true, files: await Repo.files(), public_links: !!settings.files.public_links });
    } catch (e) { next(e); }
});

app.post('/api/files/upload', upload.single('file'), async (req, res, next) => {
    try {
        const settings = (await Repo.settings()).files;
        const up = req.file;
        if (!up) {
            return jsonOut(res, { ok: false, error: 'Missing file (multipart field "file")' }, 400);
        }
        // Vercel request-body limit — be honest about what the platform allows
        const contentLen = Number(req.headers['content-length'] ?? 0);
        const platformMaxBytes = config.serverMaxUploadMb * 1024 * 1024;
        if (contentLen > platformMaxBytes + 64 * 1024) {
            return jsonOut(res, { ok: false, error: `File too large — the serverless platform accepts at most ~${config.serverMaxUploadMb} MB per request` }, 413);
        }
        if (up.size > platformMaxBytes) {
            return jsonOut(res, { ok: false, error: `File too large — the serverless platform accepts at most ~${config.serverMaxUploadMb} MB per request` }, 413);
        }
        const maxBytes = Number(settings.max_upload_mb) * 1024 * 1024;
        if (up.size > maxBytes) {
            return jsonOut(res, { ok: false, error: `File too large (limit ${Math.min(Number(settings.max_upload_mb), config.serverMaxUploadMb)} MB — platform cap ${config.serverMaxUploadMb} MB)` }, 413);
        }
        let orig = (up.originalname ?? 'file').split(/[\\/]/).pop();
        orig = orig.replace(/[\x00-\x1F\x7F]/g, '_');
        if (orig === '' || orig === '.') orig = 'file';
        const stored = crypto.randomBytes(16).toString('hex'); // no disk — name kept for schema parity
        let mime = String(req.body?.mime ?? '');
        if (mime === '' || !/^[\w.\-]+\/[\w.\-+#]+$/.test(mime)) {
            mime = up.mimetype && /^[\w.\-]+\/[\w.\-+#]+$/.test(up.mimetype) ? up.mimetype : 'application/octet-stream';
        }
        const f = await Repo.addFile(orig, stored, up.size, mime, crypto.createHash('sha256').update(up.buffer).digest('hex'), up.buffer);
        Repo.logEvent('files', 'info', `Uploaded ${f.orig_name} (${Math.max(1, Math.round(Number(f.size) / 1024))} KB)`);
        jsonOut(res, { ok: true, file: f });
    } catch (e) { next(e); }
});

app.post('/api/files/delete', async (req, res, next) => {
    try {
        const id = String((req.body ?? {}).id ?? '');
        if (!(await Repo.deleteFile(id))) {
            return jsonOut(res, { ok: false, error: 'File not found' }, 404);
        }
        jsonOut(res, { ok: true });
    } catch (e) { next(e); }
});

app.get('/api/files/download', async (req, res, next) => {
    try {
        const id = String(req.query.id ?? '');
        const f = await Repo.file(id);
        if (!f) return res.status(404).send('Not found');
        const content = await Repo.fileContent(id);
        if (!content?.content) return res.status(404).send('Not found');
        res.status(200)
            .set('Content-Type', 'application/octet-stream')
            .set('Content-Length', String(Number(f.size)))
            .set('Content-Disposition', `attachment; filename="${encodeURIComponent(f.orig_name)}"`)
            .send(content.content);
    } catch (e) { next(e); }
});

app.post('/api/logout', async (req, res, next) => {
    try {
        await Auth.logout(req, res);
        jsonOut(res, { ok: true });
    } catch (e) { next(e); }
});

app.post('/api/password', async (req, res, next) => {
    try {
        const b = req.body ?? {};
        const errors = await Auth.changePassword(req, String(b.current ?? ''), String(b.new ?? ''), String(b.confirm ?? ''));
        if (errors.length) return jsonOut(res, { ok: false, errors }, 400);
        jsonOut(res, { ok: true });
    } catch (e) { next(e); }
});

app.use('/api', (req, res) => {
    jsonOut(res, { ok: false, error: 'Not found' }, 404);
});

// ------------------------------------------------------------------ test helpers

async function selfTestObs() {
    const s = (await Repo.settings()).obs;
    const t0 = Date.now();
    const obs = new ObsWebSocket();
    try {
        await obs.connect(s.host, Number(s.port), s.password);
        const v = obs.version();
        obs.close();
        return { ok: true, version: v, latency_ms: Math.round(Date.now() - t0), error: null };
    } catch (e) {
        obs.close();
        return { ok: false, error: e.message };
    }
}

async function selfTestSnmp() {
    const s = (await Repo.settings()).snmp;
    if (!s.enabled || String(s.host ?? '').trim() === '') {
        return { ok: false, error: 'SNMP is disabled or has no host configured.' };
    }
    const t0 = Date.now();
    try {
        const res = await Snmp.get(String(s.host), String(s.community), [Snmp.OID_SYS_NAME, Snmp.OID_SYS_UPTIME], Number(s.port), Number(s.timeout_ms));
        const name = typeof res[Snmp.OID_SYS_NAME] === 'string' ? res[Snmp.OID_SYS_NAME] : '?';
        const uptimeTicks = typeof res[Snmp.OID_SYS_UPTIME] === 'number' ? res[Snmp.OID_SYS_UPTIME] : 0;
        return {
            ok: true,
            error: null,
            hostname: name,
            uptime_sec: Math.round(uptimeTicks / 100),
            latency_ms: Math.round(Date.now() - t0),
        };
    } catch (e) {
        return { ok: false, error: e.message };
    }
}

async function selfTestRtmp() {
    const ingests = await Repo.ingests();
    let url = null;
    for (const i of ingests) {
        if (i.type === 'rtmp' && i.stats_url) {
            url = String(i.stats_url);
            break;
        }
    }
    if (url === null) {
        return { ok: false, error: 'No ingest with an RTMP stats URL is configured.' };
    }
    const t0 = Date.now();
    let raw;
    try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 4000);
        const res = await fetch(url, { signal: ctrl.signal });
        clearTimeout(timer);
        raw = await res.text();
    } catch {
        return { ok: false, error: 'Endpoint unreachable from this server.' };
    }
    const streams = IngestMonitor.parseRtmpStreams(raw);
    if (streams === null) {
        return { ok: false, error: 'Endpoint returned malformed XML.' };
    }
    return { ok: true, error: null, streams: streams.length, latency_ms: Math.round(Date.now() - t0) };
}

async function selfTestWol() {
    const s = (await Repo.settings()).wol;
    const mac = WakeOnLan.normalizeMac(String(s.mac ?? ''));
    if (!mac) return { ok: false, error: 'MAC address missing or invalid (Settings → Wake-on-LAN).' };
    if (!isValidIpv4(String(s.broadcast ?? ''))) {
        return { ok: false, error: 'Broadcast address is not a valid IPv4 address.' };
    }
    return {
        ok: true, error: null, mac: mac.toUpperCase(),
        note: 'Broadcast delivery beyond the server\'s own LAN is limited by network design — see documentation.',
    };
}

async function selfTestRemote() {
    const url = String((await Repo.settings()).remote.url ?? '').trim();
    if (url === '') return { ok: false, error: 'Remote access URL is not configured.' };
    try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow' });
        clearTimeout(timer);
        const statusLine = `HTTP/1.1 ${res.status} ${res.statusText}`;
        return { ok: true, error: null, status: statusLine };
    } catch {
        return { ok: false, error: 'Remote access server unreachable from this server.' };
    }
}

// ------------------------------------------------------------------ errors

app.use((err, req, res, next) => {
    console.error('[irlcontrol]', req.method, req.path, err);
    if (req.path.startsWith('/api')) {
        if (!res.headersSent) jsonOut(res, { ok: false, error: 'Internal server error' }, 500);
        return;
    }
    if (!res.headersSent) {
        res.status(500).send('<h1>500</h1><p><a href="/">Back to dashboard</a></p>');
    }
    next?.(err);
});

export default app;
