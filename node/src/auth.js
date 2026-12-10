/**
 * Database-backed session storage + authentication (port of Auth.php).
 * All state lives on the hosted MySQL server — nothing on the streaming PC.
 * Express middleware replaces PHP's session handler; the sessions table and
 * IRLSESS cookie are shared with the original design.
 */
import crypto from 'node:crypto';
import * as db from './db.js';
import config from './config.js';
import { nowSec } from './render.js';

const COOKIE = 'IRLSESS';

function parseCookies(req) {
    const out = {};
    const raw = req.headers.cookie;
    if (!raw) return out;
    for (const part of raw.split(';')) {
        const i = part.indexOf('=');
        if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
}

function setSessionCookie(req, res, id) {
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.setHeader(
        'Set-Cookie',
        `${COOKIE}=${id}; Max-Age=${config.sessionLifetime}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`
    );
}

function clearSessionCookie(res) {
    res.setHeader('Set-Cookie', `${COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict`);
}

function randomId() {
    return crypto.randomBytes(32).toString('hex'); // 64 chars, matches CHAR(64)
}

/** Starts (or resumes) the DB-backed session; persists before the response ends.
 * The write is awaited inside a patched res.end — on serverless, work after
 * `finish` may never run (the instance is frozen right after the response). */
export function sessionMiddleware(req, res, next) {
    const cookies = parseCookies(req);
    const id = /^\w{64}$/.test(cookies[COOKIE] ?? '') ? cookies[COOKIE] : null;

    const load = async () => {
        if (!id) return;
        try {
            const row = await db.one('SELECT data FROM sessions WHERE id = ?', [id]);
            if (row) {
                try {
                    const parsed = JSON.parse(String(row.data));
                    if (parsed && typeof parsed === 'object') {
                        req.session = parsed;
                        req.__sessionExisted = true;
                    }
                } catch {
                    // e.g. leftover PHP-serialized data — start fresh
                }
            }
        } catch {
            /* DB unavailable — behave like an empty session */
        }
    };

    load().then(() => {
        req.session = req.session ?? {};
        req.sessionId = id ?? randomId();
        setSessionCookie(req, res, req.sessionId);

        const originalEnd = res.end.bind(res);
        res.end = async function patchedEnd(...args) {
            try {
                await persist(req);
            } catch {
                /* session persistence must never break the response */
            }
            return originalEnd(...args);
        };
        next();
    });
}

async function persist(req) {
    const session = req.session;
    if (!session || req.__sessionDestroyed) return;
    const dirty = Object.keys(session).length > 0 || req.__sessionExisted;
    if (!dirty) return; // anonymous visitor with an empty session — nothing to store
    const uid = session.uid ?? null;
    await db.run(
        'INSERT INTO sessions (id, user_id, data, updated_at) VALUES (?,?,?,?) ' +
        'ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), data = VALUES(data), updated_at = VALUES(updated_at)',
        [req.sessionId, uid, JSON.stringify(session), nowSec()]
    );
    // occasional GC, mirrors PHP's probabilistic session GC (7-day lifetime)
    if (Math.floor(Math.random() * 100) === 0) {
        await db.run('DELETE FROM sessions WHERE updated_at < ?', [nowSec() - config.sessionLifetime]);
    }
}

export async function destroySession(req, res) {
    req.__sessionDestroyed = true;
    req.session = {};
    if (req.sessionId) {
        try { await db.run('DELETE FROM sessions WHERE id = ?', [req.sessionId]); } catch { /* ignore */ }
    }
    req.sessionId = randomId();
    req.__sessionExisted = false;
    setSessionCookie(req, res, req.sessionId);
}

/** session_regenerate_id(true) equivalent — new id, old row deleted. */
export async function regenerateSession(req, res) {
    const old = req.sessionId;
    const keep = req.session;
    if (old) {
        try { await db.run('DELETE FROM sessions WHERE id = ?', [old]); } catch { /* ignore */ }
    }
    req.sessionId = randomId();
    req.session = keep;
    setSessionCookie(req, res, req.sessionId);
}

export async function usersExist() {
    try {
        const row = await db.one('SELECT COUNT(*) AS c FROM users');
        return Number(row?.c ?? 0) > 0;
    } catch {
        return false; // schema not installed yet → setup flow handles it
    }
}

/** @returns {string[]} validation errors (empty = success) */
export async function setup(username, password, confirm) {
    const errors = [];
    if (await usersExist()) errors.push('Setup already completed — please sign in.');
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
        errors.push('Username must be 3–32 characters (letters, digits, . _ -).');
    }
    if (password.length < 10) errors.push('Password must be at least 10 characters.');
    if (password !== confirm) errors.push('Passwords do not match.');
    if (errors.length) return errors;

    const hash = bcryptHash(password);
    await db.insert(
        'INSERT INTO users (username, password_hash, created_at) VALUES (?,?,?)',
        [username, hash, nowSec()]
    );
    logEvent('auth', 'info', 'Admin account created');
    return [];
}

export async function login(req, res, username, password) {
    const user = await db.one('SELECT * FROM users WHERE username = ?', [username]);
    if (!user || !bcryptVerify(password, String(user.password_hash))) {
        return false;
    }
    await regenerateSession(req, res);
    req.session.uid = Number(user.id);
    req.session.username = String(user.username);
    logEvent('auth', 'info', 'Login: ' + user.username);
    return true;
}

export async function logout(req, res) {
    await destroySession(req, res);
}

export function user(req) {
    if (!req.session?.uid) return null;
    return { id: Number(req.session.uid), username: String(req.session.username ?? 'admin') };
}

export async function changePassword(req, current, newPw, confirm) {
    const u = user(req);
    if (!u) return ['Not signed in.'];
    const row = await db.one('SELECT * FROM users WHERE id = ?', [u.id]);
    if (!row || !bcryptVerify(current, String(row.password_hash))) {
        return ['Current password is wrong.'];
    }
    if (newPw.length < 10) return ['New password must be at least 10 characters.'];
    if (newPw !== confirm) return ['Passwords do not match.'];
    await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [bcryptHash(newPw), u.id]);
    logEvent('auth', 'info', 'Password changed');
    return [];
}

export function csrfToken(req) {
    if (!req.session?.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
    return req.session.csrf;
}

export function checkCsrf(req, token) {
    const known = req.session?.csrf;
    if (typeof token !== 'string' || !known || known.length !== token.length) return false;
    return crypto.timingSafeEqual(Buffer.from(known), Buffer.from(token));
}

export async function loginRateLimited(ip) {
    const since = nowSec() - 600;
    await db.run('DELETE FROM login_attempts WHERE ts < ?', [since - 3600]);
    const row = await db.one('SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ? AND ts > ?', [ip, since]);
    return Number(row?.c ?? 0) >= 8;
}

export async function recordAttempt(ip) {
    await db.run('INSERT INTO login_attempts (ip, ts) VALUES (?,?)', [ip, nowSec()]);
}

export function logEvent(kind, level, message) {
    // never break a request because of logging
    db.insert('INSERT INTO events (ts, kind, level, message) VALUES (?,?,?,?)', [
        nowSec(), kind, level, String(message).slice(0, 480),
    ]).catch(() => {});
}

// bcrypt helpers — bcryptjs is pure JS and reads PHP's $2y$ hashes directly.
import bcrypt from 'bcryptjs';
function bcryptHash(pw) {
    return bcrypt.hashSync(pw, 12); // same cost PHP 8.4's PASSWORD_DEFAULT uses
}
function bcryptVerify(pw, hash) {
    try { return bcrypt.compareSync(pw, hash); } catch { return false; }
}
