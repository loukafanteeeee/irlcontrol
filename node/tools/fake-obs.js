/**
 * Simulated OBS WebSocket server (port 5.x protocol) for local UI testing.
 * Usage:  node tools/fake-obs.js [port] [password]
 * Then point Settings → OBS WebSocket at 127.0.0.1:<port> with the password.
 *
 * Implements enough of obs-websocket 5.x for the dashboard:
 *   Hello → Identify → Identified, GetSceneList, GetStats, GetStreamStatus,
 *   GetRecordStatus, GetInputList, GetInputMute, SetInputMute,
 *   SetCurrentProgramScene, GetSceneItemList, SaveSourceScreenshot (SVG data URI).
 */
import net from 'node:net';
import crypto from 'node:crypto';

const port = Number(process.argv[2] ?? 44550);
const password = process.argv[3] ?? 'testpw';

const SCENES = ['Ingest', 'Ingest Low-bitrate', 'BRB', 'Starting Soon'];
const INPUTS = ['Mic Main', 'Mic Second', 'Desktop Audio'];
let current = SCENES[0];
let streamActive = true;
let streamStartedAt = Date.now() - 754_000;
let recordActive = false;
let recordPaused = false;
let bytes = 2_100_000_000;
const mutes = { 'Mic Main': false, 'Mic Second': true, 'Desktop Audio': false };

const server = net.createServer((sock) => {
    let buffer = Buffer.alloc(0);
    let identified = false;
    const challenge = crypto.randomBytes(16).toString('base64');
    const salt = crypto.randomBytes(16).toString('base64');
    console.log(`[fake-obs] client connected ${sock.remoteAddress}`);

    sock.on('error', () => {});
    sock.on('close', () => console.log('[fake-obs] client disconnected'));

    const sendJson = (obj) => writeFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8'));

    // ---- WebSocket handshake (server side)
    sock.once('data', function onData(chunk) {
        buffer = Buffer.concat([buffer, chunk]);
        const idx = buffer.indexOf('\r\n\r\n');
        if (idx === -1) {
            sock.once('data', onData);
            return;
        }
        const headers = buffer.subarray(0, idx).toString('utf8');
        buffer = buffer.subarray(idx + 4);
        const key = (headers.match(/Sec-WebSocket-Key:\s*(.+)/i) ?? [])[1]?.trim();
        const accept = crypto.createHash('sha1')
            .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
            .digest('base64');
        sock.write(
            'HTTP/1.1 101 Switching Protocols\r\n' +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
        );
        // Hello
        sendJson({
            op: 0,
            d: {
                obsWebSocketVersion: '5.5.1 (fake)',
                rpcVersion: 1,
                authentication: { challenge, salt },
            },
        });

        sock.on('data', (c) => {
            buffer = Buffer.concat([buffer, c]);
            for (;;) {
                const frame = tryParse();
                if (!frame) break;
                handleFrame(frame);
            }
        });
    });

    function tryParse() {
        const b = buffer;
        if (b.length < 2) return null;
        const opcode = b[0] & 0x0f;
        const masked = (b[1] & 0x80) !== 0;
        let len = b[1] & 0x7f;
        let off = 2;
        if (len === 126) {
            if (b.length < 4) return null;
            len = (b[2] << 8) | b[3];
            off = 4;
        } else if (len === 127) {
            if (b.length < 10) return null;
            len = Number(b.readBigUInt64BE(2));
            off = 10;
        }
        let mask = null;
        if (masked) {
            if (b.length < off + 4) return null;
            mask = b.subarray(off, off + 4);
            off += 4;
        }
        if (b.length < off + len) return null;
        let payload = b.subarray(off, off + len);
        if (mask) {
            const un = Buffer.allocUnsafe(len);
            for (let i = 0; i < len; i++) un[i] = payload[i] ^ mask[i % 4];
            payload = un;
        }
        buffer = b.subarray(off + len);
        return { opcode, payload };
    }

    function handleFrame({ opcode, payload }) {
        if (opcode === 0x8) { sock.destroy(); return; }
        if (opcode === 0x9) { writeFrame(0xA, payload); return; }
        if (opcode !== 0x1 && opcode !== 0x2) return;
        let msg;
        try { msg = JSON.parse(payload.toString('utf8')); } catch { return; }

        if (msg.op === 1) { // Identify
            const secret = crypto.createHash('sha256').update(password + salt).digest('base64');
            const expected = crypto.createHash('sha256').update(secret + challenge).digest('base64');
            if (msg.d?.authentication !== expected) {
                console.log('[fake-obs] auth failed — closing with 4004');
                writeFrame(0x8, Buffer.from([0x0f, 0xa4])); // 4004
                sock.destroy();
                return;
            }
            identified = true;
            sendJson({ op: 2, d: { negotiatedRpcVersion: 1 } });
            return;
        }
        if (msg.op !== 6) return; // Request
        const { requestType, requestId, requestData: rd = {} } = msg.d ?? {};
        const reply = (responseData) => sendJson({
            op: 7,
            d: { requestId, requestStatus: { result: true, code: 100 }, responseData },
        });
        const fail = (code, comment) => sendJson({
            op: 7,
            d: { requestId, requestStatus: { result: false, code, comment } },
        });

        switch (requestType) {
            case 'GetSceneList':
                reply({ currentProgramSceneName: current, scenes: SCENES.map((s) => ({ sceneName: s, sceneIndex: SCENES.indexOf(s) })) });
                break;
            case 'GetStats':
                reply({ activeFps: 60.0, cpuUsage: 14.2, memoryUsage: 861.0, outputSkippedFrames: 12, outputCongestion: 0.01 });
                break;
            case 'GetStreamStatus': {
                bytes += 800_000;
                reply({
                    outputActive: streamActive,
                    outputTimecode: timecode(Date.now() - streamStartedAt),
                    outputDuration: Date.now() - streamStartedAt,
                    outputBytes: bytes,
                    outputSkippedFrames: 12,
                    outputCongestion: 0.01,
                });
                break;
            }
            case 'GetRecordStatus':
                reply({ outputActive: recordActive, outputPaused: recordPaused, outputTimecode: '00:00:12.000', outputDuration: 12000 });
                break;
            case 'GetInputList':
                reply({ inputs: INPUTS.map((n) => ({ inputName: n, inputKind: 'pulse_input_capture' })) });
                break;
            case 'GetInputMute':
                if (!(rd.inputName in mutes)) return fail(300, 'input not found');
                reply({ inputMuted: mutes[rd.inputName] });
                break;
            case 'SetInputMute':
                if (!(rd.inputName in mutes)) return fail(300, 'input not found');
                mutes[rd.inputName] = !!rd.inputMuted;
                reply({});
                break;
            case 'SetCurrentProgramScene':
                if (!SCENES.includes(rd.sceneName)) return fail(300, 'scene not found');
                current = rd.sceneName;
                reply({});
                break;
            case 'GetSceneItemList':
                reply({
                    sceneItems: [
                        { sourceName: 'USB Capture', sourceType: 'input', inputKind: 'dshow_input', sceneItemEnabled: true },
                        { sourceName: 'Mic Main', sourceType: 'input', inputKind: 'pulse_input_capture', sceneItemEnabled: true },
                    ],
                });
                break;
            case 'StartStream':
                if (!streamActive) { streamActive = true; streamStartedAt = Date.now(); }
                reply({});
                break;
            case 'StopStream':
                streamActive = false;
                reply({});
                break;
            case 'StartRecord':
                recordActive = true; recordPaused = false;
                reply({});
                break;
            case 'StopRecord':
                recordActive = false; recordPaused = false;
                reply({});
                break;
            case 'PauseRecord': recordPaused = true; reply({}); break;
            case 'ResumeRecord': recordPaused = false; reply({}); break;
            case 'SaveSourceScreenshot': {
                if (!identified) return fail(203, 'not identified');
                const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"><rect width="960" height="540" fill="#22303c"/><text x="480" y="270" font-size="60" font-family="Arial" fill="#ffffff" text-anchor="middle" font-weight="bold">${rd.sourceName ?? 'Scene'}</text><text x="20" y="40" font-size="18" fill="#e8a33d" font-family="Arial">FAKE OBS · ${new Date().toISOString()}</text></svg>`;
                const b64 = Buffer.from(svg).toString('base64');
                reply({ imageData: `data:image/jpeg;base64,${b64}` });
                break;
            }
            default:
                fail(203, `unknown request ${requestType}`);
        }
    }

    function writeFrame(opcode, payload) {
        const len = payload.length;
        let header;
        if (len < 126) {
            header = Buffer.from([0x80 | opcode, len]);
        } else if (len < 65536) {
            header = Buffer.alloc(4);
            header[0] = 0x80 | opcode;
            header[1] = 126;
            header.writeUInt16BE(len, 2);
        } else {
            header = Buffer.alloc(10);
            header[0] = 0x80 | opcode;
            header[1] = 127;
            header.writeBigUInt64BE(BigInt(len), 2);
        }
        try { sock.write(Buffer.concat([header, payload])); } catch { /* ignore */ }
    }
});

server.listen(port, () => {
    console.log(`[fake-obs] simulated OBS WebSocket on 127.0.0.1:${port} (password: ${password})`);
    console.log('[fake-obs] scenes:', SCENES.join(', '));
});

function timecode(ms) {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return [h, m, sec].map((v) => String(v).padStart(2, '0')).join(':');
}
