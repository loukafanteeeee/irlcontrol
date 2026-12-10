/**
 * Minimal SNMP v2c client in pure Node (UDP + BER, no deps) — port of Snmp.php.
 * Reads standard MIB-II data from the streaming PC so IRLControl can monitor
 * uptime and per-interface traffic WITHOUT any software on the PC.
 * Provided by the OS's SNMP service (Windows "SNMP Service" / net-snmp snmpd).
 */
import dgram from 'node:dgram';
import crypto from 'node:crypto';

export const OID_SYS_DESCR = '1.3.6.1.2.1.1.1.0';
export const OID_SYS_NAME = '1.3.6.1.2.1.1.5.0';
export const OID_SYS_UPTIME = '1.3.6.1.2.1.1.3.0';
export const ROOT_IF_DESCR = '1.3.6.1.2.1.2.2.1.2';
export const ROOT_IF_OPER = '1.3.6.1.2.1.2.2.1.8';
export const ROOT_IF_IN = '1.3.6.1.2.1.2.2.1.10';
export const ROOT_IF_OUT = '1.3.6.1.2.1.2.2.1.16';
export const ROOT_IF_SPEED = '1.3.6.1.2.1.2.2.1.5';

/** GET several OIDs at once. Returns map oid => int|string|null. */
export async function get(host, community, oids, port = 161, timeoutMs = 1200) {
    if (community === '') community = 'public';
    const reqId = 1 + Math.floor(Math.random() * 0x7ffffffe);
    let varbinds = Buffer.alloc(0);
    for (const oid of oids) {
        varbinds = Buffer.concat([varbinds, tlv(0x30, Buffer.concat([tlv(0x06, encodeOid(oid)), Buffer.from([0x05, 0x00])]))]);
    }
    const pdu = tlv(0xA0, Buffer.concat([
        tlv(0x02, encodeInt(reqId)),
        tlv(0x02, Buffer.from([0x00])),
        tlv(0x02, Buffer.from([0x00])),
        tlv(0x30, varbinds),
    ]));
    const packet = tlv(0x30, Buffer.concat([
        tlv(0x02, Buffer.from([0x01])), // version: 1 = v2c
        tlv(0x04, Buffer.from(community, 'utf8')),
        pdu,
    ]));
    const raw = await udpExchange(host, port, packet, timeoutMs);
    return parseResponse(raw, reqId);
}

/** Walk a single column under a root OID. Returns map "ifIndex" => value. */
export async function walkColumn(host, community, rootOid, port = 161, timeoutMs = 1200, maxRows = 48) {
    const out = {};
    let oid = rootOid;
    for (let i = 0; i < maxRows + 4; i++) {
        const reqId = 1 + Math.floor(Math.random() * 0x7ffffffe);
        const varbind = tlv(0x30, Buffer.concat([tlv(0x06, encodeOid(oid)), Buffer.from([0x05, 0x00])]));
        const pdu = tlv(0xA1, Buffer.concat([
            tlv(0x02, encodeInt(reqId)),
            tlv(0x02, Buffer.from([0x00])),
            tlv(0x02, Buffer.from([0x00])),
            tlv(0x30, varbind),
        ]));
        const packet = tlv(0x30, Buffer.concat([
            tlv(0x02, Buffer.from([0x01])),
            tlv(0x04, Buffer.from(community, 'utf8')),
            pdu,
        ]));
        const raw = await udpExchange(host, port, packet, timeoutMs);
        const res = parseResponse(raw, reqId);
        const keys = Object.keys(res);
        if (!keys.length) break;
        const nextOid = keys[0];
        const value = res[nextOid];
        if (!oidIsChildOf(nextOid, rootOid)) break;
        if (value === null || value === undefined) break; // endOfMibView / noSuchInstance
        const idx = nextOid.slice(rootOid.length + 1);
        out[idx] = value;
        oid = nextOid;
        if (Object.keys(out).length >= maxRows) break;
    }
    return out;
}

// ------------------------------------------------------------- transport

function udpExchange(host, port, packet, timeoutMs) {
    return new Promise((resolve, reject) => {
        const sock = dgram.createSocket('udp4');
        let settled = false;
        const finish = (err, buf) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { sock.close(); } catch { /* ignore */ }
            if (err) reject(err);
            else resolve(buf);
        };
        const timer = setTimeout(() => {
            finish(new Error('SNMP: timeout — no response from agent (is the SNMP service enabled and the community correct?)'));
        }, timeoutMs);

        sock.once('error', (err) => {
            finish(new Error(`SNMP: ${err.message}`));
        });
        sock.once('message', (buf) => finish(null, buf));
        sock.send(packet, port, host, (err) => {
            if (err) finish(new Error(`SNMP: send failed — ${err.message}`));
        });
    });
}

function parseResponse(raw, reqId) {
    const [tag, body] = decodeTlv(raw, 0);
    if (tag !== 0x30) throw new Error('SNMP: malformed response');
    let off = 0;
    let pduBody = null;
    while (off < body.length) {
        const [t, b, used] = decodeTlv(body, off);
        off += used;
        if (t === 0xA2) pduBody = b; // GetResponse PDU
    }
    if (pduBody === null) throw new Error('SNMP: no GetResponse PDU in reply');
    let poff = 0;
    const parts = [];
    while (poff < pduBody.length) {
        const [t, b, used] = decodeTlv(pduBody, poff);
        poff += used;
        parts.push([t, b]);
    }
    if (parts.length < 4) throw new Error('SNMP: truncated PDU');

    const errStatus = decodeInt(parts[1][1]);
    if (errStatus !== 0) {
        const names = { 1: 'tooBig', 2: 'noSuchName', 3: 'badValue', 4: 'readOnly', 5: 'genErr', 6: 'noAccess', 10: 'wrongType', 11: 'wrongLength', 12: 'wrongEncoding', 13: 'wrongValue', 17: 'resourceUnavailable', 18: 'commitFailed', 20: 'authorizationError' };
        const what = names[errStatus] ?? `error ${errStatus}`;
        throw new Error(`SNMP: agent returned error (${what}) — check community string and ACLs`);
    }
    // request-id is parts[0]; echo validation is advisory in the PHP version too
    void reqId;

    const varbindList = parts[3][1];
    let voff = 0;
    const values = {};
    while (voff < varbindList.length) {
        const [t, b, used] = decodeTlv(varbindList, voff);
        voff += used;
        if (t !== 0x30) continue;
        const [oid, value] = parseVarbind(b);
        if (oid !== null) values[oid] = value;
    }
    return values;
}

function parseVarbind(body) {
    let off = 0;
    let oid = null;
    let value = null;
    while (off < body.length) {
        const [t, b, used] = decodeTlv(body, off);
        off += used;
        if (t === 0x06) oid = decodeOid(b);
        else value = decodeValue(t, b);
    }
    return [oid, value];
}

function decodeValue(tag, bytes) {
    switch (tag) {
        case 0x02: return decodeInt(bytes); // INTEGER
        case 0x04: return bytes.toString('utf8'); // OCTET STRING
        case 0x40: // IpAddress
            return Array.from(bytes).join('.');
        case 0x41: // Counter32
        case 0x42: // Gauge32
        case 0x43: // TimeTicks
            return decodeUnsigned(bytes);
        case 0x46: return decodeUnsigned(bytes); // Counter64
        case 0x06: return decodeOid(bytes);
        case 0x80:
        case 0x81:
        case 0x82: return null; // noSuchObject/Instance/endOfMibView
        default: return bytes.length === 0 ? null : bytes.toString('utf8');
    }
}

// ------------------------------------------------------------- BER encode

function tlv(tag, payload) {
    const len = payload.length;
    if (len < 0x80) {
        return Buffer.concat([Buffer.from([tag, len]), payload]);
    }
    const lenBytes = [];
    let l = len;
    while (l > 0) {
        lenBytes.unshift(l & 0x7f);
        l = Math.floor(l / 256);
    }
    return Buffer.concat([Buffer.from([tag, 0x80 | lenBytes.length]), Buffer.from(lenBytes), payload]);
}

function encodeInt(v) {
    if (v === 0) return Buffer.from([0x00]);
    const bytes = [];
    let x = v;
    while (x > 0) {
        bytes.unshift(x & 0xff);
        x = Math.floor(x / 256);
    }
    // ASN.1 INTEGER is two's complement — keep positive values positive
    if ((bytes[0] & 0x80) !== 0) bytes.unshift(0x00);
    return Buffer.from(bytes);
}

function encodeOid(oid) {
    const parts = oid.replace(/^\.+|\.+$/g, '').split('.').map(Number);
    if (parts.length < 2) throw new Error(`SNMP: invalid OID '${oid}'`);
    const out = [parts[0] * 40 + parts[1]];
    for (let i = 2; i < parts.length; i++) {
        let v = parts[i];
        if (v < 0x80) {
            out.push(v);
            continue;
        }
        const buf = [];
        do {
            buf.unshift((v & 0x7f) | (buf.length ? 0x80 : 0x00));
            v = Math.floor(v / 128);
        } while (v > 0);
        out.push(...buf);
    }
    return Buffer.from(out);
}

// ------------------------------------------------------------- BER decode

/** Returns [tag, payload Buffer, consumed length]. */
function decodeTlv(data, offset) {
    if (offset + 2 > data.length) throw new Error('SNMP: BER truncated');
    const tag = data[offset];
    const lenByte = data[offset + 1];
    let pos = offset + 2;
    let len;
    if (lenByte < 0x80) {
        len = lenByte;
    } else {
        const count = lenByte & 0x7f;
        if (pos + count > data.length) throw new Error('SNMP: BER length truncated');
        len = 0;
        for (let i = 0; i < count; i++) {
            len = len * 256 + data[pos + i];
        }
        pos += count;
    }
    if (pos + len > data.length) throw new Error('SNMP: BER payload truncated');
    return [tag, data.subarray(pos, pos + len), pos + len - offset];
}

function decodeInt(bytes) {
    if (bytes.length === 0) return 0;
    let v = (bytes[0] & 0x80) ? -1 : 0;
    for (let i = 0; i < bytes.length; i++) {
        v = v * 256 + bytes[i];
    }
    return v;
}

function decodeUnsigned(bytes) {
    let v = 0;
    for (let i = 0; i < bytes.length; i++) {
        v = v * 256 + bytes[i];
    }
    return v;
}

function decodeOid(bytes) {
    if (bytes.length === 0) return '';
    const first = bytes[0];
    let a1 = Math.floor(first / 40);
    let a2 = first % 40;
    if (first >= 80) {
        a1 = 2;
        a2 = first - 80;
    }
    let out = `${a1}.${a2}`;
    let v = 0;
    for (let i = 1; i < bytes.length; i++) {
        const b = bytes[i];
        v = v * 128 + (b & 0x7f);
        if ((b & 0x80) === 0) {
            out += '.' + v;
            v = 0;
        }
    }
    return out;
}

function oidIsChildOf(oid, root) {
    return oid === root || oid.startsWith(root + '.');
}

// keep crypto import referenced (parity with PHP random_int usage above)
void crypto;
