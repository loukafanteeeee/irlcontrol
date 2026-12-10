<?php
/** CLI probe: connect to an OBS WebSocket server and dump basic info.
 *  Usage: php tools/test-obs.php ws://127.0.0.1:4455 [password]
 *  (ws:// prefix is accepted, only host:port is used.)
 */
declare(strict_types=1);
require dirname(__DIR__) . '/src/bootstrap.php';

$arg = $argv[1] ?? '';
$password = $argv[2] ?? '';
$arg = preg_replace('#^wss?://#', '', $arg);
[$host, $port] = array_pad(explode(':', $arg), 2, 4455);

if ($host === '') {
    fwrite(STDERR, "Usage: php tools/test-obs.php <host[:port]> [password]\n");
    exit(1);
}

$obs = new ObsWebSocket();
try {
    $obs->connect((string)$host, (int)$port, $password);
    echo "Connected. OBS version: " . ($obs->version() ?: '?') . "\n";
    echo "Handshake latency: {$obs->connectLatencyMs()} ms\n";
    $scenes = $obs->call('GetSceneList');
    $names = array_column($scenes['scenes'] ?? [], 'sceneName');
    echo "Scenes: " . implode(', ', $names) . "\n";
    echo "Current program: " . ($scenes['currentProgramSceneName'] ?? '?') . "\n";
    $stats = $obs->call('GetStats');
    echo "OBS CPU: " . round((float)($stats['cpuUsage'] ?? 0), 1) . "%  RAM: " . round((float)($stats['memoryUsage'] ?? 0)) . " MB\n";
    $st = $obs->call('GetStreamStatus');
    echo "Stream active: " . (($st['outputActive'] ?? false) ? 'yes' : 'no') . "  bytes: " . ($st['outputBytes'] ?? 0) . "\n";
} catch (Throwable $e) {
    fwrite(STDERR, 'FAILED: ' . $e->getMessage() . "\n");
    exit(1);
}
