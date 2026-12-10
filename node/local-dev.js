/**
 * Local dev server — runs the same Express app Vercel will serve.
 * Usage:  npm run dev   (then open http://127.0.0.1:8010)
 * Loads .env from the project root when present (no dotenv dependency).
 */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

// minimal .env loader
try {
    const envFile = readFileSync(join(root, '.env'), 'utf8');
    for (const line of envFile.split('\n')) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
        if (m && process.env[m[1]] === undefined) {
            process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
        }
    }
} catch { /* no .env — fine */ }

const { default: app } = await import('./api/index.js');

const port = Number(process.env.PORT ?? 8010);
createServer(app).listen(port, () => {
    console.log(`IRLControl (Node) dev server → http://127.0.0.1:${port}`);
});
