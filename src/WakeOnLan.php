<?php
declare(strict_types=1);

final class WakeOnLan
{
    public static function normalizeMac(string $raw): ?string
    {
        $hex = strtolower(preg_replace('/[^0-9a-fA-F]/', '', $raw) ?? '');
        return strlen($hex) === 12 ? $hex : null;
    }

    /** Sends a burst of 3 magic packets. Throws on socket failure. */
    public static function send(string $macHex, string $broadcast, int $port, int $count = 3): int
    {
        $mac = pack('H*', $macHex);
        $packet = str_repeat("\xff\xff\xff\xff\xff\xff", 1) . str_repeat($mac, 16);
        $sent = 0;

        if (function_exists('socket_create')) {
            $sock = socket_create(AF_INET, SOCK_DGRAM, SOL_UDP);
            if ($sock === false) {
                throw new RuntimeException('Cannot create UDP socket: ' . socket_strerror(socket_last_error()));
            }
            try {
                if (!socket_set_option($sock, SOL_SOCKET, SO_BROADCAST, 1)) {
                    throw new RuntimeException('Cannot enable broadcast: ' . socket_strerror(socket_last_error($sock)));
                }
                for ($i = 0; $i < $count; $i++) {
                    $bytes = @socket_sendto($sock, $packet, strlen($packet), 0, $broadcast, $port);
                    if ($bytes === false) {
                        $err = socket_strerror(socket_last_error($sock));
                        if ($i === 0) {
                            throw new RuntimeException("Magic packet send failed ($err). Note: UDP broadcasts do not cross the public internet — the panel host must be able to reach the PC's LAN broadcast address (same L2 network, router with subnet-directed broadcast forwarding, or a VPN overlay).");
                        }
                        break;
                    }
                    $sent++;
                    if ($i < $count - 1) {
                        usleep(150_000);
                    }
                }
            } finally {
                socket_close($sock);
            }
            return $sent;
        }

        // fsockopen fallback (no ext-sockets). Sending UDP datagrams only —
        // broadcast permission depends on the host's firewall.
        for ($i = 0; $i < $count; $i++) {
            $sock = @fsockopen('udp://' . $broadcast, $port, $errno, $errstr, 2.0);
            if ($sock === false) {
                if ($i === 0) {
                    throw new RuntimeException("Magic packet send failed ($errstr). Note: UDP broadcasts do not cross the public internet — the panel host must be able to reach the PC's LAN broadcast address (same L2 network, router with subnet-directed broadcast forwarding, or a VPN overlay).");
                }
                break;
            }
            fwrite($sock, $packet);
            fclose($sock);
            $sent++;
            if ($i < $count - 1) {
                usleep(150_000);
            }
        }
        return $sent;
    }

    /** TCP reachability probe used to honestly verify the PC came online. */
    public static function tcpReachable(string $host, int $port, float $timeoutSeconds = 1.5): bool
    {
        if ($host === '' || $port <= 0) {
            return false;
        }
        $errno = 0;
        $errstr = '';
        $sock = @fsockopen($host, $port, $errno, $errstr, $timeoutSeconds);
        if ($sock !== false) {
            fclose($sock);
            return true;
        }
        return false;
    }
}
