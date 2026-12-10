<?php
declare(strict_types=1);

/**
 * Minimal SNMP v2c client in pure PHP (UDP + BER, no extensions needed).
 * Reads standard MIB-II data from the streaming PC so IRLControl can monitor
 * uptime and per-interface traffic WITHOUT any software on the PC:
 *   sysName.0       1.3.6.1.2.1.1.5.0
 *   sysUpTime.0     1.3.6.1.2.1.1.3.0
 *   ifDescr         1.3.6.1.2.1.2.2.1.2.<ifIndex>
 *   ifOperStatus    1.3.6.1.2.1.2.2.1.8.<ifIndex>
 *   ifInOctets      1.3.6.1.2.1.2.2.1.10.<ifIndex>   (32-bit, wrap-corrected)
 *   ifOutOctets     1.3.6.1.2.1.2.2.1.16.<ifIndex>
 * On the streaming PC this is provided by the OS's SNMP service
 * (Windows "SNMP Service" feature or net-snmp `snmpd` on Linux/Xubuntu).
 */
final class Snmp
{
    public const OID_SYS_DESCR   = '1.3.6.1.2.1.1.1.0';
    public const OID_SYS_NAME    = '1.3.6.1.2.1.1.5.0';
    public const OID_SYS_UPTIME  = '1.3.6.1.2.1.1.3.0';
    public const ROOT_IF_DESCR   = '1.3.6.1.2.1.2.2.1.2';
    public const ROOT_IF_OPER    = '1.3.6.1.2.1.2.2.1.8';
    public const ROOT_IF_IN      = '1.3.6.1.2.1.2.2.1.10';
    public const ROOT_IF_OUT     = '1.3.6.1.2.1.2.2.1.16';
    public const ROOT_IF_SPEED   = '1.3.6.1.2.1.2.2.1.5';

    /**
     * GET several OIDs at once. Returns map oid => int|string|null.
     * @throws RuntimeException on network error / malformed reply / error status
     */
    public static function get(string $host, string $community, array $oids, int $port = 161, int $timeoutMs = 1200): array
    {
        if ($community === '') {
            $community = 'public';
        }
        $reqId = random_int(1, 0x7fffffff);
        $varbinds = '';
        foreach ($oids as $oid) {
            $varbinds .= self::tlv(0x30, self::tlv(0x06, self::encodeOid($oid)) . "\x05\x00");
        }
        $pdu = self::tlv(0xA0,
            self::tlv(0x02, self::encodeInt($reqId)) .
            self::tlv(0x02, "\x00") .
            self::tlv(0x02, "\x00") .
            self::tlv(0x30, $varbinds)
        );
        $packet = self::tlv(0x30,
            self::tlv(0x02, "\x01") .                 // version: 1 = v2c
            self::tlv(0x04, $community) .
            $pdu
        );
        $raw = self::udpExchange($host, $port, $packet, $timeoutMs);
        return self::parseResponse($raw, $reqId);
    }

    /** Walk a single column under a root OID. Returns map ifIndex => value. */
    public static function walkColumn(string $host, string $community, string $rootOid, int $port = 161, int $timeoutMs = 1200, int $maxRows = 48): array
    {
        $out = [];
        $oid = $rootOid;
        for ($i = 0; $i < $maxRows + 4; $i++) {
            $reqId = random_int(1, 0x7fffffff);
            $varbind = self::tlv(0x30, self::tlv(0x06, self::encodeOid($oid)) . "\x05\x00");
            $pdu = self::tlv(0xA1,
                self::tlv(0x02, self::encodeInt($reqId)) .
                self::tlv(0x02, "\x00") .
                self::tlv(0x02, "\x00") .
                self::tlv(0x30, $varbind)
            );
            $packet = self::tlv(0x30, self::tlv(0x02, "\x01") . self::tlv(0x04, $community) . $pdu);
            $raw = self::udpExchange($host, $port, $packet, $timeoutMs);
            $res = self::parseResponse($raw, $reqId);
            $keys = array_keys($res);
            if (!$keys) {
                break;
            }
            $nextOid = $keys[0];
            $value = $res[$nextOid];
            if (!self::oidIsChildOf($nextOid, $rootOid)) {
                break;
            }
            if ($value === null) { // endOfMibView / noSuchInstance
                break;
            }
            $idx = substr($nextOid, strlen($rootOid) + 1);
            $out[$idx] = $value;
            $oid = $nextOid;
            if (count($out) >= $maxRows) {
                break;
            }
        }
        return $out;
    }

    // ------------------------------------------------------------- transport

    private static function udpExchange(string $host, int $port, string $packet, int $timeoutMs): string
    {
        // Preferred: ext-sockets. Fallback: fsockopen udp:// (hosts without the
        // sockets extension, e.g. InfinityFree free hosting).
        if (function_exists('socket_create')) {
            $sock = @socket_create(AF_INET, SOCK_DGRAM, SOL_UDP);
            if ($sock === false) {
                throw new RuntimeException('SNMP: cannot create UDP socket');
            }
            try {
                socket_set_option($sock, SOL_SOCKET, SO_RCVTIMEO, ['sec' => intdiv($timeoutMs, 1000), 'usec' => ($timeoutMs % 1000) * 1000]);
                socket_set_option($sock, SOL_SOCKET, SO_SNDTIMEO, ['sec' => intdiv($timeoutMs, 1000), 'usec' => ($timeoutMs % 1000) * 1000]);
                if (@socket_sendto($sock, $packet, strlen($packet), 0, $host, $port) === false) {
                    throw new RuntimeException('SNMP: send failed — ' . socket_strerror(socket_last_error($sock)));
                }
                $buf = '';
                $from = '';
                $portFrom = 0;
                $bytes = @socket_recvfrom($sock, $buf, 65535, 0, $from, $portFrom);
                if ($bytes === false || $bytes === 0) {
                    $errno = socket_last_error($sock);
                    if ($errno === 11 || $errno === 10060) { // EAGAIN / WSAETIMEDOUT
                        throw new RuntimeException('SNMP: timeout — no response from agent (is the SNMP service enabled and the community correct?)');
                    }
                    throw new RuntimeException('SNMP: receive failed — ' . socket_strerror($errno));
                }
                return $buf;
            } finally {
                socket_close($sock);
            }
        }

        $sock = @fsockopen('udp://' . $host, $port, $errno, $errstr, $timeoutMs / 1000);
        if ($sock === false) {
            throw new RuntimeException("SNMP: cannot open UDP socket ($errstr)");
        }
        try {
            stream_set_timeout($sock, intdiv($timeoutMs, 1000), ($timeoutMs % 1000) * 1000);
            if (@fwrite($sock, $packet) === false) {
                throw new RuntimeException('SNMP: send failed');
            }
            $buf = fread($sock, 65535);
            if ($buf === false || $buf === '') {
                throw new RuntimeException('SNMP: timeout — no response from agent (is the SNMP service enabled and the community correct?)');
            }
            return $buf;
        } finally {
            fclose($sock);
        }
    }

    private static function parseResponse(string $raw, int $reqId): array
    {
        [$tag, $body, ] = self::decodeTlv($raw, 0);
        if ($tag !== 0x30) {
            throw new RuntimeException('SNMP: malformed response');
        }
        $off = 0;
        $values = [];
        $pduTag = null;
        $pduBody = '';
        while ($off < strlen($body)) {
            [$t, $b, $used] = self::decodeTlv($body, $off);
            $off += $used;
            if ($t === 0xA2) { // GetResponse PDU
                $pduTag = $t;
                $pduBody = $b;
            }
        }
        if ($pduTag === null) {
            throw new RuntimeException('SNMP: no GetResponse PDU in reply');
        }
        $poff = 0;
        $parts = [];
        while ($poff < strlen($pduBody)) {
            [$t, $b, $used] = self::decodeTlv($pduBody, $poff);
            $poff += $used;
            $parts[] = [$t, $b];
        }
        if (count($parts) < 4) {
            throw new RuntimeException('SNMP: truncated PDU');
        }
        $errStatus = self::decodeInt($parts[1][1]);
        if ($errStatus !== 0) {
            $names = [1 => 'tooBig', 2 => 'noSuchName', 3 => 'badValue', 4 => 'readOnly', 5 => 'genErr', 6 => 'noAccess', 10 => 'wrongType', 11 => 'wrongLength', 12 => 'wrongEncoding', 13 => 'wrongValue', 17 => 'resourceUnavailable', 18 => 'commitFailed', 20 => 'authorizationError'];
            $what = $names[$errStatus] ?? ('error ' . $errStatus);
            throw new RuntimeException("SNMP: agent returned error ($what) — check community string and ACLs");
        }
        $varbindList = $parts[3][1];
        $voff = 0;
        while ($voff < strlen($varbindList)) {
            [$t, $b, $used] = self::decodeTlv($varbindList, $voff);
            $voff += $used;
            if ($t !== 0x30) {
                continue;
            }
            [$oid, $value] = self::parseVarbind($b);
            if ($oid !== null) {
                $values[$oid] = $value;
            }
        }
        return $values;
    }

    /** @return array{0:?string,1:int|string|null} */
    private static function parseVarbind(string $body): array
    {
        $off = 0;
        $oid = null;
        $value = null;
        while ($off < strlen($body)) {
            [$t, $b, $used] = self::decodeTlv($body, $off);
            $off += $used;
            if ($t === 0x06) {
                $oid = self::decodeOid($b);
            } else {
                $value = self::decodeValue($t, $b);
            }
        }
        return [$oid, $value];
    }

    private static function decodeValue(int $tag, string $bytes): int|string|null
    {
        switch ($tag) {
            case 0x02: return self::decodeInt($bytes); // INTEGER
            case 0x04: return $bytes;                  // OCTET STRING
            case 0x40: // IpAddress
                return implode('.', array_map('ord', str_split($bytes)));
            case 0x41: // Counter32
            case 0x42: // Gauge32
            case 0x43: // TimeTicks
                return self::decodeUnsigned($bytes);
            case 0x46: return self::decodeUnsigned($bytes); // Counter64
            case 0x06: return self::decodeOid($bytes);
            case 0x80: case 0x81: case 0x82: return null;   // noSuchObject/Instance/endOfMibView
            default:   return strlen($bytes) === 0 ? null : $bytes;
        }
    }

    // ------------------------------------------------------------- BER encode

    private static function tlv(int $tag, string $payload): string
    {
        $len = strlen($payload);
        if ($len < 0x80) {
            return chr($tag) . chr($len) . $payload;
        }
        $lenBytes = '';
        $l = $len;
        while ($l > 0) {
            $lenBytes = chr($l & 0x7F) . $lenBytes;
            $l >>= 8;
        }
        return chr($tag) . chr(0x80 | strlen($lenBytes)) . $lenBytes . $payload;
    }

    private static function encodeInt(int $v): string
    {
        if ($v === 0) {
            return "\x00";
        }
        $bytes = '';
        $x = $v;
        while ($x > 0) {
            $bytes = chr($x & 0xFF) . $bytes;
            $x >>= 8;
        }
        // ASN.1 INTEGER is two's complement — keep positive values positive
        if ((ord($bytes[0]) & 0x80) !== 0) {
            $bytes = "\x00" . $bytes;
        }
        return $bytes;
    }

    private static function encodeOid(string $oid): string
    {
        $parts = array_map('intval', explode('.', trim($oid, '.')));
        if (count($parts) < 2) {
            throw new RuntimeException("SNMP: invalid OID '$oid'");
        }
        $out = chr($parts[0] * 40 + $parts[1]);
        for ($i = 2; $i < count($parts); $i++) {
            $v = $parts[$i];
            if ($v < 0x80) {
                $out .= chr($v);
                continue;
            }
            $enc = '';
            $x = $v;
            $buf = '';
            do {
                $buf = chr(($x & 0x7F) | (count($buf) ? 0x80 : 0x00)) . $buf;
                $x >>= 7;
            } while ($x > 0);
            $enc = $buf;
            $out .= $enc;
        }
        return $out;
    }

    // ------------------------------------------------------------- BER decode

    /** @return array{0:int,1:string,2:int} tag, payload bytes, consumed length */
    private static function decodeTlv(string $data, int $offset): array
    {
        if ($offset + 2 > strlen($data)) {
            throw new RuntimeException('SNMP: BER truncated');
        }
        $tag = ord($data[$offset]);
        $lenByte = ord($data[$offset + 1]);
        $pos = $offset + 2;
        if ($lenByte < 0x80) {
            $len = $lenByte;
        } else {
            $count = $lenByte & 0x7F;
            if ($pos + $count > strlen($data)) {
                throw new RuntimeException('SNMP: BER length truncated');
            }
            $len = 0;
            for ($i = 0; $i < $count; $i++) {
                $len = ($len << 8) | ord($data[$pos + $i]);
            }
            $pos += $count;
        }
        if ($pos + $len > strlen($data)) {
            throw new RuntimeException('SNMP: BER payload truncated');
        }
        return [$tag, substr($data, $pos, $len), $pos + $len - $offset];
    }

    private static function decodeInt(string $bytes): int
    {
        if ($bytes === '') {
            return 0;
        }
        $v = ord($bytes[0]) & 0x80 ? -1 : 0;
        for ($i = 0; $i < strlen($bytes); $i++) {
            $v = ($v << 8) | ord($bytes[$i]);
        }
        return $v;
    }

    private static function decodeUnsigned(string $bytes): int
    {
        $v = 0;
        for ($i = 0; $i < strlen($bytes); $i++) {
            $v = ($v << 8) | ord($bytes[$i]);
        }
        return $v;
    }

    private static function decodeOid(string $bytes): string
    {
        if ($bytes === '') {
            return '';
        }
        $first = ord($bytes[0]);
        $a1 = intdiv($first, 40);
        $a2 = $first % 40;
        if ($first >= 80) {
            $a1 = 2;
            $a2 = $first - 80;
        }
        $out = "$a1.$a2";
        $v = 0;
        for ($i = 1; $i < strlen($bytes); $i++) {
            $b = ord($bytes[$i]);
            $v = ($v << 7) | ($b & 0x7F);
            if (($b & 0x80) === 0) {
                $out .= '.' . $v;
                $v = 0;
            }
        }
        return $out;
    }

    private static function oidIsChildOf(string $oid, string $root): bool
    {
        return $oid === $root || str_starts_with($oid, $root . '.');
    }
}
