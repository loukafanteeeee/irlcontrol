/**
 * Wake-on-LAN — UDP magic packets + honest TCP reachability probe
 * (port of WakeOnLan.php).
 */
import dgram from 'node:dgram';
import net from 'node:net';

export function normalizeMac(raw) {
    const hex = String(raw ?? '').replace(/[^0-9a-fA-F]/g, '').toLowerCase();
    return hex.length === 12 ? hex : null;
}

function magicPacket(macHex) {
    const mac = Buffer.from(macHex, 'hex');
    const header = Buffer.alloc(6, 0xff);
    const body = Buffer.alloc(16 * mac.length);
    for (let i = 0; i < 16; i++) {
        mac.copy(body, i * mac.length);
    }
    return Buffer.concat([header, body]);
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

/** Sends a burst of 3 magic packets. Throws on socket failure. */
export async function send(macHex, broadcast, port, count = 3) {
    const packet = magicPacket(macHex);
    let sent = 0;

    for (let i = 0; i < count; i++) {
        const ok = await new Promise((resolve) => {
            const sock = dgram.createSocket('udp4');
            let settled = false;
            const done = (value) => {
                if (settled) return;
                settled = true;
                try { sock.close(); } catch { /* ignore */ }
                resolve(value);
            };
            sock.once('error', (err) => {
                done(err);
            });
            sock.bind(() => {
                try {
                    sock.setBroadcast(true);
                    sock.send(packet, port, broadcast, (err) => done(err ?? true));
                } catch (err) {
                    done(err);
                }
            });
            setTimeout(() => done(new Error('send timed out')), 3000);
        });
        if (ok instanceof Error) {
            const err = ok.message;
            if (i === 0) {
                throw new Error(`Magic packet send failed (${err}). Note: UDP broadcasts do not cross the public internet — the panel host must be able to reach the PC's LAN broadcast address (same L2 network, router with subnet-directed broadcast forwarding, or a VPN overlay).`);
            }
            break;
        }
        sent++;
        if (i < count - 1) await sleep(150);
    }
    return sent;
}

/** TCP reachability probe used to honestly verify the PC came online. */
export function tcpReachable(host, port, timeoutSeconds = 1.5) {
    if (host === '' || port <= 0) return Promise.resolve(false);
    return new Promise((resolve) => {
        const sock = net.connect({ host, port });
        let settled = false;
        const done = (value) => {
            if (settled) return;
            settled = true;
            sock.destroy();
            resolve(value);
        };
        sock.setTimeout(timeoutSeconds * 1000, () => done(false));
        sock.once('connect', () => done(true));
        sock.once('error', () => done(false));
    });
}
