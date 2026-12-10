<?php
/** Fake obs-websocket 5.x server for testing the IRLControl client (dev tool only).
 *  Usage: php tools/fake-obs.php [port] [password]
 */
declare(strict_types=1);

$port = (int)($argv[1] ?? 44550);
$password = (string)($argv[2] ?? 'testpw');
// strict mode mimics OBS 31+ / obs-websocket 5.5: SaveSourceScreenshot REQUIRES imageFilePath
$strict = in_array('strict', array_slice($argv, 3), true);

$server = stream_socket_server("tcp://127.0.0.1:$port", $errno, $errstr);
if (!$server) {
    fwrite(STDERR, "listen failed: $errstr\n");
    exit(1);
}
echo "fake-obs listening on 127.0.0.1:$port (password: " . ($password !== '' ? 'yes' : 'no') . ")\n";

$tinyJpeg = base64_decode('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDs0NDX/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABmX/9k=');

// persistent accept loop (large but finite timeout; restart accept on failure)
while (true) {
    $client = @stream_socket_accept($server, 86400);
    if ($client === false) {
        continue;
    }
    echo "client connected\n";

    // ---- HTTP upgrade
    $key = '';
    $headers = '';
    while (($line = fgets($client)) !== false) {
        $headers .= $line;
        if (rtrim($line) === '') {
            break;
        }
        if (preg_match('/Sec-WebSocket-Key:\s*(.+)/i', $line, $m)) {
            $key = trim($m[1]);
        }
    }
    $accept = base64_encode(sha1($key . '258EAFA5-E914-47DA-95CA-C5AB0DC85B11', true));
    fwrite($client, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n");

    // ---- hello
    $salt = 'salt' . bin2hex(random_bytes(4));
    $challenge = 'chal' . bin2hex(random_bytes(4));
    sendFrame($client, json_encode([
        'op' => 0,
        'd' => ['obsWebSocketVersion' => 'fake-obs/1.0', 'rpcVersion' => 1, 'authentication' => ['challenge' => $challenge, 'salt' => $salt]],
    ]));

    // ---- identify
    $payload = readFrame($client);
    $identify = json_decode($payload, true);
    $ok = ($identify['op'] ?? null) === 1;
    if ($ok && $password !== '') {
        $secret = base64_encode(hash('sha256', $password . $salt, true));
        $expected = base64_encode(hash('sha256', $secret . $challenge, true));
        $ok = ($identify['d']['authentication'] ?? '') === $expected;
    }
    if (!$ok) {
        echo "auth FAILED\n";
        sendClose($client, 4006);
        fclose($client);
        continue;
    }
    sendFrame($client, json_encode(['op' => 2, 'd' => ['negotiatedRpcVersion' => 1]]));
    echo "identified\n";

    $counter = 0;
    // ---- request loop
    while (true) {
        $data = @fread($client, 65536);
        if ($data === '' || $data === false) {
            break;
        }
        // may contain multiple frames; process sequentially via buffered reader
        static $buf = '';
        $buf .= $data;
        while (strlen($buf) >= 2) {
            $b1 = ord($buf[0]);
            $b2 = ord($buf[1]);
            $op = $b1 & 0x0F;
            $len = $b2 & 0x7F;
            $pos = 2;
            if ($len === 126) {
                if (strlen($buf) < 4) break;
                $len = (ord($buf[2]) << 8) | ord($buf[3]);
                $pos = 4;
            } elseif ($len === 127) {
                if (strlen($buf) < 10) break;
                $len = 0;
                for ($i = 2; $i < 10; $i++) { $len = ($len << 8) | ord($buf[$i]); }
                $pos = 10;
            }
            $masked = ($b2 & 0x80) !== 0;
            $frameLen = $pos + ($masked ? 4 : 0) + $len;
            if (strlen($buf) < $frameLen) break;
            $payload = substr($buf, $pos + ($masked ? 4 : 0), $len);
            if ($masked) {
                $maskKey = substr($buf, $pos, 4);
                for ($i = 0; $i < $len; $i++) {
                    $payload[$i] = chr(ord($payload[$i]) ^ ord($maskKey[$i % 4]));
                }
            }
            $buf = substr($buf, $frameLen);

            if ($op === 9) { // ping → pong
                sendFrameRaw($client, 0xA, $payload);
                continue;
            }
            if ($op === 8) { echo "client closed\n"; break 2; }
            if ($op !== 1) continue;

            $msg = json_decode($payload, true);
            if (($msg['op'] ?? null) !== 6) continue;
            $type = $msg['d']['requestType'] ?? '';
            $reqId = $msg['d']['requestId'] ?? '';
            $reqData = $msg['d']['requestData'] ?? [];
            if ($strict && $type === 'SaveSourceScreenshot' && empty($reqData['imageFilePath'])) {
                sendFrame($client, json_encode([
                    'op' => 7,
                    'd' => ['requestType' => $type, 'requestId' => $reqId,
                            'requestStatus' => ['result' => false, 'code' => 203, 'comment' => "Your request is missing the 'imageFilePath' field."]],
                ]));
                continue;
            }
            $responseData = handleRequest($type, $tinyJpeg);
            $counter++;
            sendFrame($client, json_encode([
                'op' => 7,
                'd' => ['requestType' => $type, 'requestId' => $reqId, 'requestStatus' => ['result' => $responseData !== null, 'code' => $responseData === null ? 300 : 100], 'responseData' => $responseData],
            ]));
        }
    }
    fclose($client);
    echo "client disconnected ($counter requests served)\n";
}

function handleRequest(string $type, string $tinyJpeg): ?array
{
    switch ($type) {
        case 'GetVersion':
            return ['obsVersion' => '31.0.2', 'obsWebSocketVersion' => '5.5.0'];
        case 'GetSceneList':
            return ['scenes' => [['sceneName' => 'Ingest'], ['sceneName' => 'BRB'], ['sceneName' => 'Starting Soon']], 'currentProgramSceneName' => $GLOBALS['current'] ?? 'Ingest'];
        case 'GetStats':
            return ['cpuUsage' => 12.5, 'memoryUsage' => 812.4, 'activeFps' => 60.0, 'outputSkippedFrames' => 3, 'outputCongestion' => 0.02];
        case 'GetStreamStatus':
            return ['outputActive' => true, 'outputReconnecting' => false, 'outputTimecode' => '00:04:12.500', 'outputDuration' => 252500, 'outputBytes' => random_int(7900000, 8100000), 'outputSkippedFrames' => random_int(3, 6), 'outputCongestion' => 0.02];
        case 'GetRecordStatus':
            return ['outputActive' => false, 'outputPaused' => false];
        case 'GetInputList':
            return ['inputs' => [['inputName' => 'Mic Main', 'inputKind' => 'wasapi_input_capture'], ['inputName' => 'Mic Second', 'inputKind' => 'wasapi_input_capture']]];
        case 'GetInputMute':
            return ['inputMuted' => false, 'inputName' => 'x'];
        case 'SetInputMute':
            return [];
        case 'SetCurrentProgramScene':
            $GLOBALS['current'] = 'BRB';
            return [];
        case 'SaveSourceScreenshot':
            return ['imageData' => 'data:image/jpeg;base64,' . base64_encode($tinyJpeg), 'imageFilePath' => 'fake'];
        case 'StartStream': case 'StopStream': case 'StartRecord': case 'StopRecord':
            return [];
        default:
            return null;
    }
}

function sendFrame($client, string $payload): void
{
    sendFrameRaw($client, 0x1, $payload);
}

function sendFrameRaw($client, int $op, string $payload): void
{
    $len = strlen($payload);
    if ($len < 126) {
        fwrite($client, chr(0x80 | $op) . chr($len) . $payload);
    } elseif ($len < 65536) {
        fwrite($client, chr(0x80 | $op) . chr(126) . pack('n', $len) . $payload);
    } else {
        fwrite($client, chr(0x80 | $op) . chr(127) . pack('J', $len) . $payload);
    }
}

function sendClose($client, int $code): void
{
    fwrite($client, chr(0x88) . chr(2) . pack('n', $code));
}

function readFrame($client): string
{
    while (true) {
        $h = fread($client, 2);
        if (strlen($h) < 2) exit("client gone\n");
        $b1 = ord($h[0]);
        $b2 = ord($h[1]);
        $op = $b1 & 0x0F;
        $len = $b2 & 0x7F;
        $mask = ($b2 & 0x80) !== 0;
        if ($len === 126) { $h = fread($client, 2); $len = (ord($h[0]) << 8) | ord($h[1]); }
        elseif ($len === 127) { $h = fread($client, 8); $len = 0; for ($i = 0; $i < 8; $i++) { $len = ($len << 8) | ord($h[$i]); } }
        $maskKey = $mask ? fread($client, 4) : '';
        $payload = $len > 0 ? fread($client, $len) : '';
        if ($mask && $maskKey !== '') {
            for ($i = 0; $i < strlen($payload); $i++) { $payload[$i] = chr(ord($payload[$i]) ^ ord($maskKey[$i % 4])); }
        }
        if ($op === 8) exit("close frame\n");
        if ($op === 9) { sendFrameRaw($client, 0xA, $payload); continue; }
        if ($op === 0xA) continue;
        return $payload;
    }
}
