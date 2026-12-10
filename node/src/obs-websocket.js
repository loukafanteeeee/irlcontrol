/**
 * obs-websocket 5.x protocol client in pure Node (net/tls sockets, no deps).
 * Port of ObsWebSocket.php — connects from the hosted server to the streaming
 * PC's OBS WebSocket. Direct outbound TCP; no IRLControl software on the PC.
 */
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';

const OP_EVENT = 5;
const OP_REQUEST = 6;
const OP_RESPONSE = 7;

export class ObsError extends Error {}
export class ObsClosedError extends ObsError {
    constructor(closeCode) {
        super();
        this.closeCode = closeCode;
        const authCodes = [4004, 4005, 4006];
        if (authCodes.includes(closeCode)) {
            this.message = 'Authentication failed — the OBS WebSocket password is wrong (Settings → OBS WebSocket).';
        } else if (closeCode === 4009) {
            this.message = 'OBS closed the connection before identification completed.';
        } else {
            this.message = `OBS closed the WebSocket connection (code ${closeCode}).`;
        }
        this.code = closeCode;
    }
}
export class ObsRequestError extends ObsError {
    constructor(requestType, code, comment) {
        super(`OBS rejected ${requestType}: ${comment}`);
        this.requestCode = code;
        this.requestType = requestType;
    }
}

export class ObsWebSocket {
    #sock = null;
    #reqCounter = 0;
    #connectMs = 0;
    #obsVersion = '';
    #buffer = Buffer.alloc(0);
    /** @type {Array<{op:number, payload:Buffer}>} */
    #queue = [];
    #waiters = []; // {resolve} for raw frames
    #closed = false;
    #handshakeDone = false;

    version() {
        return this.#obsVersion;
    }

    connectLatencyMs() {
        return Math.round(this.#connectMs);
    }

    /** @throws ObsError with a friendly, honest message on any failure */
    connect(host, port, password, timeoutSeconds = 2.5) {
        if (host === '') {
            throw new ObsError('OBS WebSocket host is not configured (Settings → OBS WebSocket).');
        }
        // wss://host (TLS, e.g. through a Cloudflare Tunnel) or ws://host (plain)
        let scheme = 'tcp';
        const lower = host.toLowerCase();
        if (lower.startsWith('wss://')) {
            scheme = 'ssl';
            host = host.slice(6);
        } else if (lower.startsWith('ws://')) {
            host = host.slice(5);
        }
        host = host.replace(/\/+$/, '');

        const t0 = Date.now();
        return new Promise((resolve, reject) => {
            let settled = false;
            const done = (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (err) reject(err);
                else resolve();
            };
            const timer = setTimeout(() => {
                done(new ObsError('Connection timed out — the host is unreachable from the IRLControl server (check port forwarding / firewall / VPN).'));
            }, timeoutSeconds * 1000);

            const onError = (err) => {
                const msg = String(err?.message ?? err);
                const code = err?.code ?? '';
                if (code === 'ECONNREFUSED' || msg.includes('refused')) {
                    done(new ObsError('Connection refused — is OBS running and is the WebSocket server enabled (Tools → WebSocket Server Settings)? Is host/port reachable from this server?'));
                } else if (code === 'ETIMEDOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'ENOTFOUND' || code === 'EAI_AGAIN' || msg.includes('timed out')) {
                    done(new ObsError('Connection timed out — the host is unreachable from the IRLControl server (check port forwarding / firewall / VPN).'));
                } else if (scheme === 'ssl' && (code.includes('CERT') || msg.includes('certificate'))) {
                    done(new ObsError(`TLS/certificate error connecting to OBS WebSocket (${msg})`));
                } else {
                    done(new ObsError(`Cannot connect to OBS WebSocket (${msg})`));
                }
            };

            const sock = scheme === 'ssl'
                ? tls.connect({ host, port, servername: host })
                : net.connect({ host, port });
            this.#sock = sock;
            this.#closed = false;
            this.#buffer = Buffer.alloc(0);

            sock.once('error', onError);
            sock.setTimeout(timeoutSeconds * 1000, () => onError({ code: 'ETIMEDOUT', message: 'timed out' }));

            sock.once('connect', async () => {
                sock.setTimeout(0);
                this.#connectMs = (Date.now() - t0);
                sock.on('data', (chunk) => this.#onData(chunk));
                sock.once('close', () => this.#onClose());
                try {
                    await this.#handshake(host, port);
                    await this.#identify(password);
                    done(null);
                } catch (e) {
                    this.close();
                    done(e);
                }
            });
        });
    }

    async call(requestType, requestData = null, timeoutSeconds = 4.0) {
        if (!this.#sock || this.#closed) throw new ObsError('Not connected.');
        this.#reqCounter++;
        const id = String(this.#reqCounter);
        const d = { requestType, requestId: id };
        if (requestData !== null && requestData !== undefined) d.requestData = requestData;
        this.#writeFrame(0x1, JSON.stringify({ op: OP_REQUEST, d }));

        const deadline = Date.now() + timeoutSeconds * 1000;
        while (Date.now() < deadline) {
            const frame = await this.#nextFrame(deadline);
            let data;
            try {
                data = JSON.parse(frame.payload.toString('utf8'));
            } catch {
                continue;
            }
            if (!data || typeof data !== 'object' || data.op !== OP_RESPONSE) continue; // events (op 5) or unknown
            const dd = data.d ?? {};
            if (String(dd.requestId ?? '') !== id) continue;
            const status = dd.requestStatus ?? {};
            if (!status.result) {
                throw new ObsRequestError(requestType, Number(status.code ?? 0), String(status.comment ?? 'request failed'));
            }
            return dd.responseData ?? null;
        }
        throw new ObsError('OBS request timed out.');
    }

    close() {
        this.#closed = true;
        const sock = this.#sock;
        this.#sock = null;
        for (const w of this.#waiters) w.reject(new ObsError('OBS connection closed or timed out.'));
        this.#waiters = [];
        if (sock) {
            try { sock.destroy(); } catch { /* ignore */ }
        }
    }

    // ------------------------------------------------------------- internals

    #onClose() {
        if (this.#closed) return;
        this.#closed = true;
        for (const w of this.#waiters) {
            w.reject(new ObsClosedError(1006));
        }
        this.#waiters = [];
    }

    #onData(chunk) {
        this.#buffer = Buffer.concat([this.#buffer, chunk]);
        if (!this.#handshakeDone) return; // handshake owns the buffer until the 101 is consumed
        // parse every complete frame currently in the buffer
        for (;;) {
            const frame = this.#tryParseFrame();
            if (!frame) break;
            this.#handleFrame(frame);
        }
    }

    #handleFrame(frame) {
        const { opcode, payload } = frame;
        if (opcode === 0x9) { // ping → pong
            this.#writeFrame(0xA, payload);
            return;
        }
        if (opcode === 0xA) return; // pong
        if (opcode === 0x8) { // close
            const code = payload.length >= 2 ? (payload[0] << 8) | payload[1] : 0;
            const err = new ObsClosedError(code);
            this.#closed = true;
            for (const w of this.#waiters) w.reject(err);
            this.#waiters = [];
            this.close();
            return;
        }
        // text (0x1) / binary (0x2) / continuation (0x0) — assembled frames land here
        const waiter = this.#waiters.shift();
        if (waiter) waiter.resolve({ opcode, payload });
        else this.#queue.push({ opcode, payload });
    }

    /** Waits for the next assembled text frame; events (op 5) are simply
     * skipped by callers, exactly like the PHP readFrameText + loop. */
    #nextFrame(deadline) {
        const queued = this.#queue.shift();
        if (queued) {
            if (!this.#validateDeadline(deadline)) throw new ObsError('OBS request timed out.');
            return Promise.resolve(queued);
        }
        return new Promise((resolve, reject) => {
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                reject(new ObsError('OBS request timed out.'));
                return;
            }
            const timer = setTimeout(() => {
                const i = this.#waiters.findIndex((w) => w.reject === reject);
                if (i !== -1) this.#waiters.splice(i, 1);
                reject(new ObsError('OBS connection closed or timed out.'));
            }, remaining);
            this.#waiters.push({
                resolve: (frame) => {
                    clearTimeout(timer);
                    resolve(frame);
                },
                reject: (err) => {
                    clearTimeout(timer);
                    reject(err);
                },
            });
        });
    }

    #validateDeadline(deadline) {
        return Date.now() < deadline;
    }

    /** Attempt to parse one complete frame from #buffer; null if incomplete. */
    #tryParseFrame() {
        const buf = this.#buffer;
        if (buf.length < 2) return null;
        const b1 = buf[0];
        const b2 = buf[1];
        const fin = (b1 & 0x80) !== 0;
        const opcode = b1 & 0x0f;
        const masked = (b2 & 0x80) !== 0;
        let len = b2 & 0x7f;
        let off = 2;
        if (len === 126) {
            if (buf.length < off + 2) return null;
            len = (buf[off] << 8) | buf[off + 1];
            off += 2;
        } else if (len === 127) {
            if (buf.length < off + 8) return null;
            len = 0;
            for (let i = 0; i < 8; i++) {
                len = len * 256 + buf[off + i];
            }
            off += 8;
        }
        let maskKey = null;
        if (masked) {
            if (buf.length < off + 4) return null;
            maskKey = buf.subarray(off, off + 4);
            off += 4;
        }
        if (buf.length < off + len) return null;
        let payload = buf.subarray(off, off + len);
        if (maskKey) {
            const unmasked = Buffer.allocUnsafe(len);
            for (let i = 0; i < len; i++) {
                unmasked[i] = payload[i] ^ maskKey[i % 4];
            }
            payload = unmasked;
        }
        this.#buffer = buf.subarray(off + len);
        if (!fin) {
            // continuation frame — fold into the queued stream as raw payload;
            // OBS never fragments its JSON in practice, treat like text.
            return { opcode: opcode || 0x1, payload, fin };
        }
        return { opcode, payload, fin };
    }

    async #handshake(host, port) {
        const key = crypto.randomBytes(16).toString('base64');
        const req =
            `GET / HTTP/1.1\r\n` +
            `Host: ${host}:${port}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`;
        this.#sock.write(req);

        const deadline = Date.now() + 3000;
        let headers = '';
        while (Date.now() < deadline) {
            const nl = this.#buffer.indexOf('\r\n\r\n');
            if (nl !== -1) {
                headers = this.#buffer.subarray(0, nl + 4).toString('utf8');
                this.#buffer = this.#buffer.subarray(nl + 4);
                break;
            }
            await this.#waitForRawData(deadline); // data lands in #buffer via #onData
        }
        if (!/HTTP\/1\.[01] 101/i.test(headers)) {
            const trimmed = headers.replace(/\s+/g, ' ').trim().slice(0, 120);
            throw new ObsError('WebSocket upgrade rejected by OBS — unexpected response.' + (trimmed !== '' ? ` Response: ${trimmed}` : ''));
        }
        const m = headers.match(/Sec-WebSocket-Accept:\s*(.+)/i);
        if (!m) throw new ObsError('WebSocket handshake missing accept header.');
        const expected = crypto.createHash('sha1')
            .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
            .digest('base64');
        if (m[1].trim() !== expected) throw new ObsError('WebSocket handshake failed validation.');

        // from here on the buffer carries WebSocket frames only
        this.#handshakeDone = true;
        for (;;) {
            const frame = this.#tryParseFrame();
            if (!frame) break;
            this.#handleFrame(frame);
        }
    }

    /** Passive wait for the next raw data event (bytes land in #buffer). */
    #waitForRawData(deadline) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return Promise.resolve();
        return new Promise((resolve) => {
            const sock = this.#sock;
            const timer = setTimeout(() => {
                sock.removeListener('data', onData);
                sock.removeListener('close', onClose);
                resolve();
            }, remaining);
            const onData = () => {
                clearTimeout(timer);
                sock.removeListener('close', onClose);
                resolve();
            };
            const onClose = () => {
                clearTimeout(timer);
                sock.removeListener('data', onData);
                resolve();
            };
            sock.once('data', onData);
            sock.once('close', onClose);
        });
    }

    async #identify(password) {
        const helloFrame = await this.#nextFrame(Date.now() + 4000);
        let hello;
        try {
            hello = JSON.parse(helloFrame.payload.toString('utf8'));
        } catch {
            hello = null;
        }
        if (!hello || typeof hello !== 'object' || hello.op !== 0) {
            throw new ObsError('OBS WebSocket: unexpected hello message.');
        }
        const d = hello.d ?? {};
        this.#obsVersion = String(d.obsWebSocketVersion ?? '');
        let auth = null;
        const challenge = d.authentication?.challenge ?? null;
        const salt = d.authentication?.salt ?? null;
        if (challenge !== null && salt !== null) {
            if (password === '') {
                throw new ObsError('OBS requires a WebSocket password — set it in Settings → OBS WebSocket.');
            }
            const secret = crypto.createHash('sha256').update(password + salt).digest('base64');
            auth = crypto.createHash('sha256').update(secret + challenge).digest('base64');
        }
        const identify = { op: 1, d: { rpcVersion: 1, eventSubscriptions: 0 } };
        if (auth !== null) identify.d.authentication = auth;
        this.#writeFrame(0x1, JSON.stringify(identify));

        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
            const frame = await this.#nextFrame(deadline);
            let data;
            try {
                data = JSON.parse(frame.payload.toString('utf8'));
            } catch {
                continue;
            }
            if (!data || typeof data !== 'object') continue;
            const op = data.op;
            if (op === 2) return; // Identified
            // ignore events and everything else, exactly like the PHP loop
        }
        throw new ObsError('OBS WebSocket: identification was not acknowledged.');
    }

    #writeFrame(opcode, payload) {
        const sock = this.#sock;
        if (!sock) return;
        const body = Buffer.from(payload, 'utf8');
        const len = body.length;
        const mask = crypto.randomBytes(4);
        const masked = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) {
            masked[i] = body[i] ^ mask[i % 4];
        }
        const header = Buffer.allocUnsafe(2);
        header[0] = 0x80 | opcode;
        if (len < 126) {
            header[1] = 0x80 | len;
        } else if (len < 65536) {
            header[1] = 0x80 | 126;
            const ext = Buffer.allocUnsafe(2);
            ext.writeUInt16BE(len, 0);
            sock.write(Buffer.concat([header, ext, mask, masked]));
            return;
        } else {
            header[1] = 0x80 | 127;
            const ext = Buffer.alloc(8);
            ext.writeBigUInt64BE(BigInt(len), 0);
            sock.write(Buffer.concat([header, ext, mask, masked]));
            return;
        }
        sock.write(Buffer.concat([header, mask, masked]));
    }
}
