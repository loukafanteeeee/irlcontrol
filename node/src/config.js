/**
 * IRLControl configuration — environment based (Vercel env vars / .env).
 * All infrastructure credentials come from the environment; everything else
 * (OBS WebSocket, SNMP, WoL, …) is configured in the web UI and stored in the
 * database — never here.
 */

function env(name, fallback = '') {
    const v = process.env[name];
    return v === undefined || v === '' ? fallback : v;
}

const cfg = {
    db: {
        host: env('DB_HOST', '127.0.0.1'),
        port: parseInt(env('DB_PORT', '3306'), 10),
        name: env('DB_NAME', 'irlcontrol'),
        user: env('DB_USER', 'irlcontrol'),
        pass: env('DB_PASS', ''),
        charset: 'utf8mb4',
    },
    /** Optional dashboard "Fix" command executed inside the serverless function. */
    fixCommand: env('FIX_COMMAND'),
    /**
     * Server-side upload cap. On Vercel the request body limit is ~4.5 MB, so
     * anything above ~4 MB cannot arrive at all — the panel reports this
     * honestly instead of letting uploads fail mysteriously.
     */
    serverMaxUploadMb: Math.max(1, parseInt(env('SERVER_MAX_UPLOAD_MB', '4'), 10) || 4),
    /** Session lifetime in seconds (7 days, same as the PHP original). */
    sessionLifetime: 7 * 24 * 3600,
};

export function get(key) {
    return cfg[key] ?? null;
}
export default cfg;
