/**
 * End-to-end smoke test for the Node port.
 * Usage: node tools/smoke-test.js [baseUrl]
 * Assumes the local MySQL (ServBay) has the irlcontrol database and resets the
 * admin password to a known value first via a direct SQL UPDATE.
 */
import net from 'node:net';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8010';

// ---- 0. reset admin password to a known value in the LOCAL dev DB
const conn = await mysql.createConnection({
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_USER ?? 'irlcontrol',
    password: process.env.DB_PASS ?? '',
    database: process.env.DB_NAME ?? 'irlcontrol',
});
const hash = bcrypt.hashSync('IRL-27d082b732', 12);
await conn.query('UPDATE users SET password_hash = ? WHERE username = ?', [hash, 'admin']);
await conn.query("DELETE FROM settings WHERE skey = 'app'");
await conn.query('DELETE FROM sessions');
await conn.query('DELETE FROM login_attempts'); // rate limiter — keep tests deterministic
await conn.end();
console.log('0) local admin password reset');

// ---- tiny cookie-jar fetch helper
let jar = {};
let csrf = null;

async function req(method, path, { json, form, headers = {}, expect = null } = {}) {
    const h = { ...headers };
    if (jar && Object.keys(jar).length) {
        h.Cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    }
    if (csrf) h['X-CSRF-Token'] = csrf;
    let body;
    if (json !== undefined) {
        h['Content-Type'] = 'application/json';
        body = JSON.stringify(json);
    } else if (form !== undefined) {
        h['Content-Type'] = 'application/x-www-form-urlencoded';
        body = new URLSearchParams(form).toString();
    }
    const res = await fetch(BASE + path, { method, headers: h, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie?.() ?? []) {
        const [pair] = c.split(';');
        const i = pair.indexOf('=');
        jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
    }
    if (expect && res.status !== expect) {
        throw new Error(`${method} ${path}: expected ${expect}, got ${res.status}`);
    }
    return res;
}

// ---- 1. setup should redirect to /login (users exist)
{
    jar = {};
    const res = await req('GET', '/setup', { expect: 302 });
    console.log('1) /setup redirect →', res.headers.get('location'), res.headers.get('location') === '/login' ? 'OK' : 'FAIL');
}

// ---- 2. wrong login → 200 with error, then real login → redirect /
{
    const res = await req('POST', '/login', { form: { username: 'admin', password: 'wrong-password' }, expect: 200 });
    const hasError = (await res.text()).includes('Wrong username or password');
    console.log('2a) wrong login shows error:', hasError ? 'OK' : 'FAIL');
}
{
    const res = await req('POST', '/login', { form: { username: 'admin', password: 'IRL-27d082b732' }, expect: 302 });
    console.log('2b) login redirect →', res.headers.get('location') === '/' ? 'OK' : 'FAIL');
}

// ---- 3. dashboard HTML with csrf token
{
    const res = await req('GET', '/', { expect: 200 });
    const html = await res.text();
    const m = html.match(/csrf-token" content="([0-9a-f]{48})"/);
    csrf = m?.[1] ?? null;
    const okLayout = html.includes('IRLControl — Dashboard') && html.includes('id="preview-img"') && csrf !== null;
    console.log('3) dashboard + CSRF:', okLayout ? 'OK' : 'FAIL');
}

// ---- 4. status poll (OBS not configured → honest offline snapshot)
{
    const res = await req('GET', '/api/status', { expect: 200 });
    const data = await res.json();
    const ok = data.ok === true && data.snapshot.obs.status === 'disconnected' && Array.isArray(data.snapshot.events);
    console.log('4) status poll (offline):', ok ? 'OK' : 'FAIL', JSON.stringify(data.snapshot?.obs?.error ?? '').slice(0, 80));
}

// ---- 5. enable demo mode, poll → demo snapshot + SVG preview
{
    const res = await req('POST', '/api/demo', { json: { enabled: true }, expect: 200 });
    const d = await res.json();
    console.log('5a) demo enable:', d.ok && d.demo === true ? 'OK' : 'FAIL');
    const res2 = await req('GET', '/api/status?preview=1', { expect: 200 });
    const snap = (await res2.json()).snapshot;
    const ok = snap.demo === true && snap.obs.status === 'connected' && snap.obs.scenes.length === 6 && snap.ingests.length === 2;
    console.log('5b) demo snapshot:', ok ? 'OK' : 'FAIL');
    const res3 = await req('GET', '/api/preview?t=' + Date.now(), { expect: 200 });
    const mime = res3.headers.get('content-type');
    const text = await res3.text();
    console.log('5c) demo preview:', mime.includes('svg') && text.startsWith('<svg') ? 'OK' : 'FAIL');
    // demo actions
    const res4 = await req('POST', '/api/scene-switch', { json: { scene: 'BRB' } });
    const d4 = await res4.json();
    const res5 = await req('GET', '/api/status', { expect: 200 });
    const cur = (await res5.json()).snapshot.obs.current;
    console.log('5d) demo scene switch:', d4.ok && cur === 'BRB' ? 'OK' : 'FAIL');
}

// ---- 6. disable demo, point at the fake OBS, poll real protocol
{
    await req('POST', '/api/demo', { json: { enabled: false } });
    // start fake OBS
    const child = await spawnFakeObs();

    // configure OBS settings via API
    const res = await req('POST', '/api/settings', {
        json: { settings: { obs: { host: '127.0.0.1', port: 44550, password: 'testpw' } } },
        expect: 200,
    });
    const d = await res.json();
    console.log('6a) settings save:', d.ok === true ? 'OK' : 'FAIL');

    // test connection endpoint
    const resT = await req('POST', '/api/test', { json: { target: 'obs' } });
    const dT = await resT.json();
    console.log('6b) OBS self-test:', dT.ok === true && dT.latency_ms >= 0 ? 'OK' : 'FAIL', JSON.stringify(dT.version ?? dT.error));

    const res2 = await req('GET', '/api/status?preview=1', { expect: 200 });
    const snap = (await res2.json()).snapshot;
    const ok = snap.obs.status === 'connected' && snap.obs.version.includes('fake')
        && snap.obs.runtime?.stream_active === true && snap.obs.scenes.length === 4;
    console.log('6c) real-protocol snapshot:', ok ? 'OK' : 'FAIL', JSON.stringify({ v: snap.obs.version, cur: snap.obs.current }));

    // scene switch against fake OBS
    await req('POST', '/api/scene-switch', { json: { scene: 'BRB' } });
    const res3 = await req('GET', '/api/status', { expect: 200 });
    const cur = (await res3.json()).snapshot.obs.current;
    console.log('6d) OBS scene switch:', cur === 'BRB' ? 'OK' : 'FAIL');

    // preview JPEG(SVG data URI decoded by OBS client) served from DB cache
    const res4 = await req('GET', '/api/preview?t=' + Date.now(), { expect: 200 });
    const ct = res4.headers.get('content-type');
    console.log('6e) OBS preview content-type:', ct.includes('image/') ? 'OK' : 'FAIL', ct);

    // inputs + mute
    const res5 = await req('GET', '/api/inputs', { expect: 200 });
    const d5 = await res5.json();
    const micMain = d5.inputs.find((i) => i.name === 'Mic Main');
    await req('POST', '/api/mute', { json: { input: 'Mic Main', mute: true } });
    const res6 = await req('GET', '/api/inputs', { expect: 200 });
    const micAfter = (await res6.json()).inputs.find((i) => i.name === 'Mic Main');
    console.log('6f) inputs + mute:', Array.isArray(d5.inputs) && micMain?.muted === false && micAfter?.muted === true ? 'OK' : 'FAIL');

    // stream stop/start
    await req('POST', '/api/obs', { json: { action: 'stream-stop' } });
    const res7 = await req('GET', '/api/status', { expect: 200 });
    const stopped = (await res7.json()).snapshot.obs.runtime?.stream_active === false;
    await req('POST', '/api/obs', { json: { action: 'stream-start' } });
    console.log('6g) stream stop/start:', stopped ? 'OK' : 'FAIL');

    child.kill();
}

// ---- 7. file upload → list → direct link → download → delete
{
    const boundary = '----smoke' + Date.now();
    const fileContent = Buffer.from('IRLControl node port smoke test file', 'utf8');
    const parts = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="mime"\r\n\r\ntext/plain\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="smoke.txt"\r\nContent-Type: text/plain\r\n\r\n`
    );
    const end = Buffer.from(`\r\n--${boundary}--\r\n`);
    const body = Buffer.concat([parts, fileContent, end]);
    const res = await fetch(BASE + '/api/files/upload', {
        method: 'POST',
        headers: {
            Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '),
            'X-CSRF-Token': csrf,
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body,
    });
    const d = await res.json();
    const okUpload = res.status === 200 && d.ok === true && d.file?.id?.length === 16;
    console.log('7a) upload:', okUpload ? 'OK' : 'FAIL', JSON.stringify({ status: res.status, err: d.error ?? '' }));
    const id = d.file?.id;

    const res2 = await req('GET', '/api/files', { expect: 200 });
    const d2 = await res2.json();
    console.log('7b) file list:', d2.files.length === 1 ? 'OK' : 'FAIL');

    jar = {}; // anonymous — public link must still work
    const res3 = await fetch(`${BASE}/f/${id}`);
    const text = await res3.text();
    console.log('7c) anonymous direct link:', res3.status === 200 && text.includes('smoke test file') ? 'OK' : 'FAIL');
    const res4 = await fetch(`${BASE}/api/files/download?id=${id}`, { redirect: 'manual' });
    console.log('7d) anonymous download gated:', res4.status === 302 ? 'OK' : 'FAIL', '→', res4.headers.get('location'));

    // delete needs auth again — restore jar by re-login
    await req('POST', '/login', { form: { username: 'admin', password: 'IRL-27d082b732' }, expect: 302 });
    const res5 = await req('GET', '/', { expect: 200 });
    csrf = (await res5.text()).match(/csrf-token" content="([0-9a-f]{48})"/)?.[1] ?? null;
    const res4b = await fetch(`${BASE}/api/files/download?id=${id}`, {
        headers: { Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    console.log('7e) authed download:', res4b.status === 200 && (await res4b.text()).includes('smoke test') ? 'OK' : 'FAIL');
    const res6 = await req('POST', '/api/files/delete', { json: { id } });
    const d6 = await res6.json();
    console.log('7e) delete:', d6.ok === true ? 'OK' : 'FAIL');
}

// ---- 8. events + password change + logout
{
    const res = await req('GET', '/api/events', { expect: 200 });
    const d = await res.json();
    const okEvents = d.ok && Array.isArray(d.items) && d.items.length > 0;
    console.log('8a) events:', okEvents ? 'OK' : 'FAIL');

    const res2 = await req('POST', '/api/password', { json: { current: 'IRL-27d082b732', new: 'IRL-tmp-98765', confirm: 'IRL-tmp-98765' } });
    const d2 = await res2.json();
    const res3 = await req('POST', '/api/password', { json: { current: 'IRL-tmp-98765', new: 'IRL-27d082b732', confirm: 'IRL-27d082b732' } });
    console.log('8b) password change round-trip:', d2.ok && (await res3.json()).ok ? 'OK' : 'FAIL');

    await req('POST', '/api/logout', { json: {} });
    jar = {};
    const res4 = await req('GET', '/', { expect: 302 });
    console.log('8c) logout → redirect:', res4.headers.get('location') === '/login' ? 'OK' : 'FAIL');
}

console.log('\nSMOKE TEST DONE');
process.exit(0);

// ---- helper: start fake OBS as a subprocess
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

function spawnFakeObs() {
    const self = fileURLToPath(import.meta.url);
    const child = spawn(process.execPath, [join(dirname(self), 'fake-obs.js'), '44550', 'testpw'], { stdio: 'ignore' });
    // wait for the port to accept connections
    return new Promise((resolve) => {
        const tryConnect = (tries = 0) => {
            const s = net.connect(44550, '127.0.0.1');
            s.once('connect', () => { s.destroy(); resolve(child); });
            s.once('error', () => { s.destroy(); if (tries > 50) { resolve(child); } else setTimeout(() => tryConnect(tries + 1), 100); });
        };
        tryConnect();
    });
}
