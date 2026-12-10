<?php
declare(strict_types=1);

/**
 * obs-websocket 5.x protocol client in pure PHP (stream sockets, no extensions).
 * Connects from the hosted server to the streaming PC's OBS WebSocket.
 *
 * Requires the PC to be network-reachable at host:port — e.g. OBS port forwarded
 * (with a strong password!) or a VPN overlay such as Tailscale/ZeroTier between
 * the server host and the streaming PC. This is a direct outbound TCP connection
 * from the cloud host; no IRLControl software runs on the PC.
 */
final class ObsWebSocket
{
    private const OP_EVENT     = 5;
    private const OP_REQUEST   = 6;
    private const OP_RESPONSE  = 7;

    /** @var resource|null */
    private $sock = null;
    private int $reqCounter = 0;
    private float $connectMs = 0;
    private string $obsVersion = '';

    public function version(): string
    {
        return $this->obsVersion;
    }

    public function connectLatencyMs(): int
    {
        return (int)round($this->connectMs);
    }

    /**
     * @throws ObsException with a friendly, honest message on any failure
     */
    public function connect(string $host, int $port, string $password, float $timeoutSeconds = 2.5): void
    {
        if ($host === '') {
            throw new ObsException('OBS WebSocket host is not configured (Settings → OBS WebSocket).');
        }
        // wss://host (TLS, e.g. through a Cloudflare Tunnel) or ws://host (plain)
        $scheme = 'tcp';
        $lower = strtolower($host);
        if (str_starts_with($lower, 'wss://')) {
            $scheme = 'ssl';
            $host = substr($host, 6);
        } elseif (str_starts_with($lower, 'ws://')) {
            $host = substr($host, 5);
        }
        $host = rtrim($host, '/');

        $t0 = microtime(true);
        $errno = 0;
        $errstr = '';
        $context = stream_context_create($scheme === 'ssl' ? [
            'ssl' => ['SNI_enabled' => true, 'peer_name' => $host],
        ] : []);
        $this->sock = @stream_socket_client(
            "{$scheme}://{$host}:{$port}",
            $errno,
            $errstr,
            $timeoutSeconds,
            STREAM_CLIENT_CONNECT,
            $context
        );
        if ($this->sock === false) {
            $code = $errno;
            if ($code === 111 || str_contains($errstr, 'refused')) {
                throw new ObsException('Connection refused — is OBS running and is the WebSocket server enabled (Tools → WebSocket Server Settings)? Is host/port reachable from this server?');
            }
            if (str_contains($errstr, 'timed out') || $code === 110) {
                throw new ObsException('Connection timed out — the host is unreachable from the IRLControl server (check port forwarding / firewall / VPN).');
            }
            throw new ObsException("Cannot connect to OBS WebSocket ({$errstr})");
        }
        stream_set_timeout($this->sock, (int)$timeoutSeconds, (int)(($timeoutSeconds - (int)$timeoutSeconds) * 1e6));
        $this->connectMs = (microtime(true) - $t0) * 1000;

        try {
            $this->handshake($host, $port);
            $this->identify($password);
        } catch (Throwable $e) {
            $this->close();
            throw $e;
        }
    }

    public function call(string $requestType, ?array $requestData = null, float $timeoutSeconds = 4.0): ?array
    {
        if ($this->sock === null) {
            throw new ObsException('Not connected.');
        }
        stream_set_timeout($this->sock, (int)$timeoutSeconds, (int)(($timeoutSeconds - (int)$timeoutSeconds) * 1e6));
        $this->reqCounter++;
        $id = (string)$this->reqCounter;
        $msg = [
            'op' => self::OP_REQUEST,
            'd'  => array_filter([
                'requestType' => $requestType,
                'requestId'   => $id,
                'requestData' => $requestData ?? null,
            ], static fn($v) => $v !== null),
        ];
        $this->writeTextFrame(json_encode($msg, JSON_UNESCAPED_SLASHES));

        $deadline = microtime(true) + $timeoutSeconds;
        while (microtime(true) < $deadline) {
            $payload = $this->readFrameText($deadline);
            $data = json_decode($payload, true);
            if (!is_array($data) || ($data['op'] ?? null) !== self::OP_RESPONSE) {
                continue; // events (op 5) or unknown
            }
            $d = $data['d'];
            if (($d['requestId'] ?? null) !== $id) {
                continue;
            }
            $status = $d['requestStatus'] ?? [];
            if (($status['result'] ?? false) !== true) {
                throw new ObsRequestException($requestType, (int)($status['code'] ?? 0), (string)($status['comment'] ?? 'request failed'));
            }
            return $d['responseData'] ?? null;
        }
        throw new ObsException('OBS request timed out.');
    }

    public function close(): void
    {
        if (is_resource($this->sock)) {
            @fclose($this->sock);
        }
        $this->sock = null;
    }

    public function __destruct()
    {
        $this->close();
    }

    // ------------------------------------------------------------- internals

    private function handshake(string $host, int $port): void
    {
        $key = base64_encode(random_bytes(16));
        $req =
            "GET / HTTP/1.1\r\n" .
            "Host: {$host}:{$port}\r\n" .
            "Upgrade: websocket\r\n" .
            "Connection: Upgrade\r\n" .
            "Sec-WebSocket-Key: {$key}\r\n" .
            "Sec-WebSocket-Version: 13\r\n\r\n";
        fwrite($this->sock, $req);

        $headers = '';
        $deadline = microtime(true) + 3.0;
        while (microtime(true) < $deadline) {
            $line = fgets($this->sock, 4096);
            if ($line === false) {
                break;
            }
            $headers .= $line;
            if ($line === "\r\n") {
                break;
            }
        }
        if (!preg_match('#HTTP/1\.[01] 101#i', $headers)) {
            throw new ObsException('WebSocket upgrade rejected by OBS — unexpected response.' . (trim($headers) !== '' ? ' Response: ' . preg_replace('/\s+/', ' ', substr(trim($headers), 0, 120)) : ''));
        }
        if (!preg_match('/Sec-WebSocket-Accept:\s*(.+)/i', $headers, $m)) {
            throw new ObsException('WebSocket handshake missing accept header.');
        }
        $expected = base64_encode(sha1($key . '258EAFA5-E914-47DA-95CA-C5AB0DC85B11', true));
        if (trim($m[1]) !== $expected) {
            throw new ObsException('WebSocket handshake failed validation.');
        }
    }

    private function identify(string $password): void
    {
        $helloFrame = $this->readFrameText(microtime(true) + 4.0);
        $hello = json_decode($helloFrame, true);
        if (!is_array($hello) || ($hello['op'] ?? null) !== 0) {
            throw new ObsException('OBS WebSocket: unexpected hello message.');
        }
        $d = $hello['d'] ?? [];
        $this->obsVersion = (string)($d['obsWebSocketVersion'] ?? '');
        $auth = null;
        $challenge = $d['authentication']['challenge'] ?? null;
        $salt = $d['authentication']['salt'] ?? null;
        if ($challenge !== null && $salt !== null) {
            if ($password === '') {
                throw new ObsException('OBS requires a WebSocket password — set it in Settings → OBS WebSocket.');
            }
            $secret = base64_encode(hash('sha256', $password . $salt, true));
            $auth = base64_encode(hash('sha256', $secret . $challenge, true));
        } elseif ($password !== '') {
            // OBS without password enabled; fine — send without authentication.
        }
        $identify = [
            'op' => 1,
            'd'  => array_filter([
                'rpcVersion'         => 1,
                'eventSubscriptions' => 0,
                'authentication'     => $auth,
            ], static fn($v) => $v !== null),
        ];
        $this->writeTextFrame(json_encode($identify, JSON_UNESCAPED_SLASHES));

        $deadline = microtime(true) + 4.0;
        while (microtime(true) < $deadline) {
            $payload = $this->readFrameText($deadline);
            $data = json_decode($payload, true);
            if (!is_array($data)) {
                continue;
            }
            $op = $data['op'] ?? null;
            if ($op === 2) {
                return; // Identified
            }
            if ($op === -1 || ($data['d']['negotiatedRpcVersion'] ?? null) !== null && $op !== 5) {
                continue;
            }
        }
        throw new ObsException('OBS WebSocket: identification was not acknowledged.');
    }

    private function readFrameText(float $deadline): string
    {
        $buffer = '';
        $firstOp = null;
        while (true) {
            $header = $this->readBytes(2, $deadline);
            if ($header === null) {
                throw new ObsException($buffer !== '' ? 'OBS connection closed mid-message.' : 'OBS connection closed or timed out.');
            }
            $b1 = ord($header[0]);
            $b2 = ord($header[1]);
            $fin = ($b1 & 0x80) !== 0;
            $op = $b1 & 0x0F;
            $masked = ($b2 & 0x80) !== 0;
            $len = $b2 & 0x7F;
            if ($len === 126) {
                $ext = $this->readBytes(2, $deadline);
                if ($ext === null) {
                    throw new ObsException('OBS connection closed mid-message.');
                }
                $len = (ord($ext[0]) << 8) | ord($ext[1]);
            } elseif ($len === 127) {
                $ext = $this->readBytes(8, $deadline);
                if ($ext === null) {
                    throw new ObsException('OBS connection closed mid-message.');
                }
                $len = 0;
                for ($i = 0; $i < 8; $i++) {
                    $len = ($len << 8) | ord($ext[$i]);
                }
                if (PHP_INT_SIZE < 8) {
                    throw new ObsException('64-bit PHP required for large frames.');
                }
            }
            $maskKey = '';
            if ($masked) {
                $mk = $this->readBytes(4, $deadline);
                if ($mk === null) {
                    throw new ObsException('OBS connection closed mid-message.');
                }
                $maskKey = $mk;
            }
            $payload = $this->readBytes($len, $deadline);
            if ($payload === null) {
                throw new ObsException('OBS connection closed mid-message.');
            }
            if ($masked && $maskKey !== '') {
                $len2 = strlen($payload);
                for ($i = 0; $i < $len2; $i++) {
                    $payload[$i] = chr(ord($payload[$i]) ^ ord($maskKey[$i % 4]));
                }
            }

            switch ($op) {
                case 0x1: // text
                case 0x2: // binary (treat as text)
                    $firstOp = $op;
                    $buffer .= $payload;
                    break;
                case 0x0: // continuation
                    $buffer .= $payload;
                    break;
                case 0x9: // ping → pong
                    $this->writeFrame(0xA, $payload);
                    continue 2;
                case 0xA: // pong
                    continue 2;
                case 0x8: // close
                    $code = strlen($payload) >= 2 ? (ord($payload[0]) << 8) | ord($payload[1]) : 0;
                    $this->close();
                    throw new ObsClosedException($code);
                default:
                    continue 2;
            }

            if ($fin && $firstOp !== null) {
                return $buffer;
            }
        }
    }

    private function writeTextFrame(string $text): void
    {
        $this->writeFrame(0x1, $text);
    }

    private function writeFrame(int $opcode, string $payload): void
    {
        if ($this->sock === null) {
            return;
        }
        $len = strlen($payload);
        $header = chr(0x80 | $opcode);
        if ($len < 126) {
            $header .= chr(0x80 | $len); // client frames are always masked
        } elseif ($len < 65536) {
            $header .= chr(0x80 | 126) . pack('n', $len);
        } else {
            $header .= chr(0x80 | 127) . pack('J', $len);
        }
        $mask = random_bytes(4);
        $masked = $payload;
        for ($i = 0; $i < $len; $i++) {
            $masked[$i] = chr(ord($payload[$i]) ^ ord($mask[$i % 4]));
        }
        fwrite($this->sock, $header . $mask . $masked);
    }

    private function readBytes(int $n, float $deadline): ?string
    {
        if ($this->sock === null || $n === 0) {
            return $n === 0 ? '' : null;
        }
        $out = '';
        $remaining = $n;
        while ($remaining > 0) {
            $sec = max(0, (int)($deadline - microtime(true)));
            stream_set_timeout($this->sock, $sec, 200_000);
            $chunk = fread($this->sock, $remaining);
            if ($chunk === false || $chunk === '') {
                $meta = stream_get_meta_data($this->sock);
                if (($meta['timed_out'] ?? false) && microtime(true) < $deadline) {
                    continue;
                }
                return null;
            }
            $out .= $chunk;
            $remaining -= strlen($chunk);
        }
        return $out;
    }
}

class ObsException extends RuntimeException
{
}

/** WebSocket close from OBS side — carry the close code for auth diagnostics. */
final class ObsClosedException extends ObsException
{
    public int $closeCode;
    public function __construct(int $closeCode)
    {
        $this->closeCode = $closeCode;
        $authCodes = [4004, 4005, 4006];
        if (in_array($closeCode, $authCodes, true)) {
            parent::__construct('Authentication failed — the OBS WebSocket password is wrong (Settings → OBS WebSocket).');
        } elseif ($closeCode === 4009) {
            parent::__construct('OBS closed the connection before identification completed.');
        } else {
            parent::__construct("OBS closed the WebSocket connection (code {$closeCode}).");
        }
        $this->code = $closeCode;
    }
}

final class ObsRequestException extends ObsException
{
    public int $requestCode;
    public function __construct(string $requestType, int $code, string $comment)
    {
        $this->requestCode = $code;
        parent::__construct("OBS rejected {$requestType}: {$comment}");
    }
}
