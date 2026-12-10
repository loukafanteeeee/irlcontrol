<?php
declare(strict_types=1);

/**
 * IRLControl front controller — all pages and API endpoints.
 * Deploy the /public directory as the web root (or use the included .htaccess).
 */

require dirname(__DIR__) . '/src/bootstrap.php';

Auth::boot();

// Resolve the request path from REQUEST_URI (authoritative on every server —
// PATH_INFO is unreliable: vercel-php strips the /api prefix from it).
$uri = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$script = str_replace('\\', '/', $_SERVER['SCRIPT_NAME'] ?? '/index.php');
$scriptDir = rtrim(dirname($script), '/');
if ($scriptDir !== '' && ($uri === $script || str_starts_with($uri, $scriptDir . '/index.php'))) {
    // Direct hit on the front controller file (e.g. /api/index.php)
    $uri = substr($uri, strlen($scriptDir));
}
$path = $uri === '' ? '/' : $uri;

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$user = Auth::user();

// ------------------------------------------------------------------ helpers

function json_out(mixed $data, int $code = 200): never
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_SLASHES);
    exit;
}

function json_in(): array
{
    $raw = file_get_contents('php://input');
    if ($raw === false || trim($raw) === '') {
        return [];
    }
    $data = json_decode($raw, true);
    return is_array($data) ? $data : [];
}

function require_login_api(): array
{
    $u = Auth::user();
    if (!$u) {
        json_out(['ok' => false, 'error' => 'Not authenticated'], 401);
    }
    return $u;
}

function require_csrf(): void
{
    $token = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($_POST['csrf'] ?? null);
    if (!Auth::checkCsrf(is_string($token) ? $token : null)) {
        json_out(['ok' => false, 'error' => 'Invalid CSRF token'], 403);
    }
}

function render(string $template, array $vars = []): never
{
    // HTML pages must never be cached — the panel is live state.
    header('Cache-Control: no-store, no-cache, must-revalidate');
    header('Pragma: no-cache');
    extract($vars, EXTR_SKIP);
    $pages = ['dashboard', 'ingests', 'scenes', 'remote', 'files', 'settings'];
    if (in_array($template, $pages, true)) {
        $contentTemplate = dirname(__DIR__) . '/templates/pages/' . $template . '.php';
        require dirname(__DIR__) . '/templates/layout.php';
    } else {
        require dirname(__DIR__) . '/templates/' . $template . '.php';
    }
    exit;
}

/** Version tag for asset cache-busting — bump when CSS/JS changes. */
function asset_v(): string
{
    return '6';
}

function client_ip(): string
{
    // Behind proxies/CDNs (Vercel, Cloudflare, nginx) REMOTE_ADDR is the
    // proxy — the real client IP is in the forwarded headers.
    foreach (['HTTP_X_VERCEL_FORWARDED_FOR', 'HTTP_X_FORWARDED_FOR'] as $header) {
        if (!empty($_SERVER[$header])) {
            $ip = trim((string)explode(',', $_SERVER[$header])[0]);
            if (filter_var($ip, FILTER_VALIDATE_IP)) {
                return $ip;
            }
        }
    }
    return (string)($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
}

function e(?string $s): string
{
    return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
}

// ------------------------------------------------------------------ public / auth routes

// ---- Browser-source bridge (public, token-authed — the browser source in
//      OBS carries its own token; no panel session is involved)
if ($path === '/bridge/sync' && $method === 'POST') {
    $body = json_in();
    $token = (string)($body['token'] ?? ($_GET['token'] ?? ''));
    if (!Bridge::tokenValid($token)) {
        json_out(['ok' => false, 'error' => 'Invalid bridge token'], 403);
    }
    $result = Bridge::sync($body);
    if (!empty($result['ok'])) {
        // audio inputs the dashboard's mute buttons control (from ingest config)
        $result['muteInputs'] = array_values(array_unique(array_filter(
            array_column(Repo::ingests(), 'mute_input'),
            static fn($m) => trim((string)$m) !== ''
        )));
    }
    json_out($result);
}

if ($path === '/bridge' && $method === 'GET') {
    $token = (string)($_GET['token'] ?? '');
    if (!Bridge::tokenValid($token)) {
        http_response_code(403);
        exit('Invalid bridge token — regenerate the link in Settings → PC Connection.');
    }
    render('bridge', ['token' => $token]);
}

if ($path === '/setup') {
    if (Auth::usersExist()) {
        header('Location: /login');
        exit;
    }
    $errors = [];
    if ($method === 'POST') {
        try {
            Db::installSchema(); // first-run table creation (idempotent)
        } catch (Throwable $e) {
            $errors[] = 'Schema install failed: ' . $e->getMessage();
        }
        if (!$errors) {
            $errors = Auth::setup(
                trim((string)($_POST['username'] ?? '')),
                (string)($_POST['password'] ?? ''),
                (string)($_POST['confirm'] ?? '')
            );
        }
        if (!$errors) {
            Auth::login(trim((string)$_POST['username']), (string)$_POST['password']);
            header('Location: /');
            exit;
        }
    }
    render('setup', ['errors' => $errors]);
}

if ($path === '/login') {
    if ($user) {
        header('Location: /');
        exit;
    }
    // no account at all → send to setup (can't log in to an empty user table)
    if (!Auth::usersExist()) {
        header('Location: /setup');
        exit;
    }
    $error = null;
    if ($method === 'POST') {
        if (Auth::loginRateLimited(ip: client_ip())) {
            $error = 'Too many login attempts — try again in a few minutes.';
        } else {
            if (Auth::login(trim((string)($_POST['username'] ?? '')), (string)($_POST['password'] ?? ''))) {
                header('Location: /');
                exit;
            }
            // only FAILED attempts count toward the rate limit
            Auth::recordAttempt(client_ip());
            $error = 'Wrong username or password.';
        }
    }
    render('login', ['error' => $error]);
}

// public direct file links (for OBS browser/media sources) — gated by a setting
if (preg_match('#^/f/([a-f0-9]{16})#', $path, $m) && $method === 'GET') {
    $settings = Repo::settings();
    if (empty($settings['files']['public_links'])) {
        http_response_code(404);
        exit('Not found');
    }
    $f = Repo::file($m[1]);
    if (!$f) {
        http_response_code(404);
        exit('Not found');
    }
    header('Content-Type: ' . ($f['mime'] ?: 'application/octet-stream'));
    header('Content-Length: ' . (string)$f['size']);
    header('Content-Disposition: inline; filename="' . rawurlencode($f['orig_name']) . '"');
    readfile(Config::uploadsDir() . '/' . $f['stored_name']);
    exit;
}

// everything below requires auth
if (!$user) {
    // JSON APIs get a machine-readable 401 (client redirects to login);
    // pages redirect to setup/login.
    if (str_starts_with($path, '/api')) {
        json_out(['ok' => false, 'error' => 'Not authenticated'], 401);
    }
    if (!Auth::usersExist()) {
        header('Location: /setup');
        exit;
    }
    header('Location: /login');
    exit;
}

// ------------------------------------------------------------------ pages

$page = match ($path) {
    '/', '/dashboard' => 'dashboard',
    '/ingests'        => 'ingests',
    '/scenes'         => 'scenes',
    '/remote'         => 'remote',
    '/files'          => 'files',
    '/settings'       => 'settings',
    default           => null,
};

if ($page === null && !str_starts_with($path, '/api')) {
    http_response_code(404);
    echo '<h1>404</h1><p><a href="/">Back to dashboard</a></p>';
    exit;
}

if ($page !== null) {
    $csrf = Auth::csrfToken();
    $publicSettings = Repo::publicSettings();
    render($page, ['page' => $page, 'user' => $user, 'csrf' => $csrf, 'publicSettings' => $publicSettings]);
}

// ------------------------------------------------------------------ API

if (!str_starts_with($path, '/api')) {
    http_response_code(404);
    json_out(['ok' => false, 'error' => 'Not found'], 404);
}

$api = substr($path, 4);
$readonly = $method === 'GET';

if (!$readonly) {
    require_csrf();
}

switch (true) {
    case $api === '/status' && $readonly:
        $withPreview = (($_GET['preview'] ?? '0') === '1');
        try {
            $snap = Monitor::poll($withPreview);
            json_out(['ok' => true, 'snapshot' => $snap]);
        } catch (Throwable $e) {
            json_out(['ok' => false, 'error' => $e->getMessage()], 502);
        }
        break;

    case $api === '/preview' && $readonly:
        $file = Monitor::preview();
        if ($file === null) {
            http_response_code(404);
            header('Content-Type: application/json');
            echo json_encode(['ok' => false, 'error' => 'Preview unavailable — OBS is offline or does not answer screenshot requests.']);
            exit;
        }
        header('Content-Type: image/jpeg');
        header('X-Preview-Timestamp: ' . (string)filemtime($file));
        readfile($file);
        exit;

    case $api === '/scene-switch' && $method === 'POST':
        $body = json_in();
        $scene = trim((string)($body['scene'] ?? ''));
        if ($scene === '') {
            json_out(['ok' => false, 'error' => 'Missing scene'], 400);
        }
        if (Demo::enabled()) {
            json_out(Demo::apply('scene', $body));
        }
        if (Bridge::enabled()) {
            Bridge::enqueue('SetCurrentProgramScene', ['sceneName' => $scene]);
            json_out(['ok' => true, 'queued' => true, 'current' => $scene]);
        }
        json_out(Monitor::withObs(function (ObsWebSocket $obs) use ($scene) {
            $obs->call('SetCurrentProgramScene', ['sceneName' => $scene]);
            return ['ok' => true, 'current' => $scene];
        }));
        break;

    case $api === '/scene-items' && $readonly:
        $scene = trim((string)($_GET['scene'] ?? ''));
        if ($scene === '') {
            json_out(['ok' => false, 'error' => 'Missing scene'], 400);
        }
        if (Demo::enabled()) {
            json_out(Demo::sceneItems($scene));
        }
        json_out(Monitor::withObs(function (ObsWebSocket $obs) use ($scene) {
            $res = $obs->call('GetSceneItemList', ['sceneName' => $scene]) ?? [];
            $items = [];
            foreach (($res['sceneItems'] ?? []) as $i) {
                $items[] = [
                    'name' => $i['sourceName'] ?? '?',
                    'type' => $i['sourceType'] ?? '?',
                    'kind' => $i['inputKind'] ?? ($i['sceneKind'] ?? null),
                    'visible' => (bool)($i['sceneItemEnabled'] ?? false),
                ];
            }
            return ['ok' => true, 'items' => $items];
        }));
        break;

    case $api === '/obs' && $method === 'POST':
        $body = json_in();
        $action = (string)($body['action'] ?? '');
        if (Demo::enabled()) {
            $demoMap = [
                'stream-start'  => 'stream-start',
                'stream-stop'   => 'stream-stop',
                'record-start'  => 'record-start',
                'record-stop'   => 'record-stop',
                'record-pause'  => 'record-pause',
                'record-resume' => 'record-resume',
                'refresh-scenes'=> null,
            ];
            if (!array_key_exists($action, $demoMap)) {
                json_out(['ok' => false, 'error' => 'Unknown action'], 400);
            }
            json_out($demoMap[$action] === null ? ['ok' => true] : Demo::apply($demoMap[$action], $body));
        }
        if (Bridge::enabled()) {
            $bridgeMap = [
                'stream-start'   => 'StartStream',
                'stream-stop'    => 'StopStream',
                'record-start'   => 'StartRecord',
                'record-stop'    => 'StopRecord',
                'record-pause'   => 'PauseRecord',
                'record-resume'  => 'ResumeRecord',
            ];
            if ($action === 'refresh-scenes') {
                json_out(['ok' => true]); // the bridge reports scenes every cycle anyway
            }
            if (!isset($bridgeMap[$action])) {
                json_out(['ok' => false, 'error' => 'Unknown action'], 400);
            }
            Bridge::enqueue($bridgeMap[$action]);
            json_out(['ok' => true, 'queued' => true]);
        }
        $map = [
            'stream-start'  => ['StartStream', null],
            'stream-stop'   => ['StopStream', null],
            'record-start'  => ['StartRecord', null],
            'record-stop'   => ['StopRecord', null],
            'record-pause'  => ['PauseRecord', null],
            'record-resume' => ['ResumeRecord', null],
            'refresh-scenes'=> ['GetSceneList', null],
        ];
        if (!isset($map[$action])) {
            json_out(['ok' => false, 'error' => 'Unknown action'], 400);
        }
        [$type, $data] = $map[$action];
        json_out(Monitor::withObs(function (ObsWebSocket $obs) use ($type, $data) {
            $obs->call($type, $data);
            return ['ok' => true];
        }));
        break;

    case $api === '/inputs' && $readonly:
        if (Demo::enabled()) {
            json_out(Demo::inputs());
        }
        json_out(Monitor::withObs(function (ObsWebSocket $obs) {
            $res = $obs->call('GetInputList') ?? [];
            $inputs = [];
            foreach (($res['inputs'] ?? []) as $i) {
                $kind = (string)($i['inputKind'] ?? '');
                $muted = null;
                try {
                    $m = $obs->call('GetInputMute', ['inputName' => (string)($i['inputName'] ?? '')]);
                    $muted = (bool)($m['inputMuted'] ?? false);
                } catch (Throwable) {
                }
                $inputs[] = ['name' => (string)($i['inputName'] ?? ''), 'kind' => $kind, 'muted' => $muted];
            }
            return ['ok' => true, 'inputs' => $inputs];
        }));
        break;

    case $api === '/mute' && $method === 'POST':
        $body = json_in();
        $input = trim((string)($body['input'] ?? ''));
        $mute = (bool)($body['mute'] ?? false);
        if ($input === '') {
            json_out(['ok' => false, 'error' => 'Missing input name'], 400);
        }
        if (Demo::enabled()) {
            json_out(Demo::apply('mute', $body));
        }
        if (Bridge::enabled()) {
            Bridge::enqueue('SetInputMute', ['inputName' => $input, 'inputMuted' => $mute]);
            json_out(['ok' => true, 'queued' => true, 'muted' => $mute]);
        }
        json_out(Monitor::withObs(function (ObsWebSocket $obs) use ($input, $mute) {
            $obs->call('SetInputMute', ['inputName' => $input, 'inputMuted' => $mute]);
            return ['ok' => true, 'muted' => $mute];
        }));
        break;

    case $api === '/wol' && $method === 'POST':
        $settings = Repo::settings()['wol'];
        $mac = WakeOnLan::normalizeMac($settings['mac'] ?? '');
        if (!$mac) {
            json_out(['ok' => false, 'error' => 'No valid MAC address configured — set it in Settings → Wake-on-LAN'], 400);
        }
        try {
            $sent = WakeOnLan::send($mac, (string)$settings['broadcast'], (int)$settings['port']);
        } catch (Throwable $e) {
            json_out(['ok' => false, 'error' => $e->getMessage()], 502);
        }
        $id = Repo::wolStart($mac);
        Repo::wolUpdate($id, ['packets' => $sent]);
        Repo::logEvent('wol', 'info', "Wake-on-LAN: sent $sent magic packet(s) to " . strtoupper($mac) . " via {$settings['broadcast']}:{$settings['port']}");
        json_out(['ok' => true, 'wol' => Monitor::wolTick()]);
        break;

    case $api === '/wol' && $readonly:
        json_out(['ok' => true, 'wol' => Monitor::wolTick()]);
        break;

    case $api === '/demo' && $method === 'POST':
        $body = json_in();
        Demo::setEnabled(!empty($body['enabled']));
        @unlink(Config::cacheDir() . '/status.json');
        json_out(['ok' => true, 'demo' => Demo::enabled()]);
        break;

    case $api === '/bridge/generate' && $method === 'POST':
        $token = Bridge::generateToken();
        $scheme = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https') ? 'https' : 'http';
        $host = $_SERVER['HTTP_HOST'] ?? 'your-panel.example.com';
        Repo::logEvent('bridge', 'info', 'Browser-source bridge link generated');
        json_out(['ok' => true, 'url' => "{$scheme}://{$host}/bridge?token={$token}"]);
        break;

    case $api === '/servers' && $method === 'GET':
        json_out(['ok' => true, 'servers' => Repo::streamServers()]);
        break;

    case $api === '/servers' && $method === 'POST':
        $body = json_in();
        $errors = Repo::saveStreamServers(is_array($body['servers'] ?? null) ? $body['servers'] : []);
        if ($errors) {
            json_out(['ok' => false, 'errors' => $errors], 400);
        }
        @unlink(Config::cacheDir() . '/status.json');
        json_out(['ok' => true, 'servers' => Repo::streamServers()]);
        break;

    case $api === '/switcher/test' && $method === 'POST':
        $b = json_in();
        json_out(Bridge::testStatsUrl((string)($b['type'] ?? 'json'), (string)($b['url'] ?? ''), (string)($b['stream'] ?? '')));
        break;

        $token = Bridge::generateToken();
        $scheme = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https') ? 'https' : 'http';
        $host = $_SERVER['HTTP_HOST'] ?? 'your-panel.example.com';
        Repo::logEvent('bridge', 'info', 'Browser-source bridge link generated');
        json_out(['ok' => true, 'url' => "{$scheme}://{$host}/bridge?token={$token}"]);
        break;

    case $api === '/fix' && $method === 'POST':        $cmd = (string)(Config::get('fix_command') ?? '');
        if (trim($cmd) === '') {
            json_out(['ok' => false, 'error' => 'No fix command is configured on the server (config.php → fix_command).'], 409);
        }
        $out = [];
        $code = 0;
        exec($cmd . ' 2>&1', $out, $code);
        Repo::logEvent('fix', $code === 0 ? 'info' : 'warn', "Fix command executed (exit $code)");
        json_out(['ok' => $code === 0, 'exit_code' => $code, 'output' => implode("\n", array_slice($out, -30))]);
        break;

    case $api === '/connection' && $method === 'POST':
        $body = json_in();
        if (($body['action'] ?? '') === 'refresh') {
            try {
                $snap = Monitor::poll(true);
                json_out(['ok' => true, 'snapshot' => $snap]);
            } catch (Throwable $e) {
                json_out(['ok' => false, 'error' => $e->getMessage()], 502);
            }
        }
        json_out(['ok' => false, 'error' => 'Unknown action'], 400);
        break;

    case $api === '/settings' && $readonly:
        json_out(['ok' => true, 'settings' => Repo::publicSettings(), 'ingests' => Repo::ingests()]);
        break;

    case $api === '/settings' && $method === 'POST':
        $body = json_in();
        $errors = [];

        // -------- validate & patch settings
        $patch = [];
        if (isset($body['settings']) && is_array($body['settings'])) {
            $in = $body['settings'];
            $cur = Repo::settings();

            if (isset($in['obs']) && is_array($in['obs'])) {
                $o = $in['obs'];
                $host = trim((string)($o['host'] ?? $cur['obs']['host']));
                if ($host !== '' && !preg_match('#^(wss?://)?[a-zA-Z0-9.\-]{1,253}$#i', $host)) {
                    $errors[] = 'OBS host must be a hostname/IP, optionally with a ws:// or wss:// prefix.';
                }
                $port = (int)($o['port'] ?? $cur['obs']['port']);
                if ($port < 1 || $port > 65535) {
                    $errors[] = 'OBS port must be 1–65535.';
                }
                $patch['obs'] = ['host' => $host, 'port' => $port, 'password' => $cur['obs']['password']];
                // optional PC-side temp path for SaveSourceScreenshot (OBS 31+)
                $patch['obs']['screenshot_path'] = mb_substr(trim((string)($o['screenshot_path'] ?? $cur['obs']['screenshot_path'] ?? '')), 0, 300);
                if (array_key_exists('password', $o)) {
                    $pw = (string)$o['password'];
                    if ($pw !== '') {
                        $patch['obs']['password'] = $pw;
                    }
                }
                if (!empty($o['clear_password'])) {
                    $patch['obs']['password'] = '';
                }
            }

            if (isset($in['snmp']) && is_array($in['snmp'])) {
                $n = $in['snmp'];
                $snmpHost = trim((string)($n['host'] ?? $cur['snmp']['host']));
                if ($snmpHost !== '' && !preg_match('/^[a-zA-Z0-9.\-]{1,253}$/', $snmpHost)) {
                    $errors[] = 'SNMP host must be a hostname or IP.';
                }
                $community = (string)($n['community'] ?? $cur['snmp']['community']);
                if (mb_strlen($community) > 64) {
                    $errors[] = 'SNMP community is too long.';
                }
                $patch['snmp'] = [
                    'enabled'    => !empty($n['enabled']),
                    'host'       => $snmpHost,
                    'port'       => max(1, min(65535, (int)($n['port'] ?? $cur['snmp']['port']))),
                    'community'  => $community !== '' ? $community : 'public',
                    'timeout_ms' => max(200, min(10000, (int)($n['timeout_ms'] ?? $cur['snmp']['timeout_ms']))),
                ];
            }

            if (isset($in['wol']) && is_array($in['wol'])) {
                $w = $in['wol'];
                $macRaw = trim((string)($w['mac'] ?? $cur['wol']['mac']));
                $mac = $macRaw === '' ? '' : (WakeOnLan::normalizeMac($macRaw) ?? '');
                if ($macRaw !== '' && $mac === '') {
                    $errors[] = 'WoL MAC address must look like AA:BB:CC:DD:EE:FF.';
                }
                $bcast = trim((string)($w['broadcast'] ?? $cur['wol']['broadcast']));
                if ($bcast !== '' && !filter_var($bcast, FILTER_VALIDATE_IP)) {
                    $errors[] = 'WoL broadcast must be an IPv4 address.';
                }
                $checkHost = trim((string)($w['check_host'] ?? $cur['wol']['check_host']));
                if ($checkHost !== '' && !preg_match('/^[a-zA-Z0-9.\-]{1,253}$/', $checkHost)) {
                    $errors[] = 'WoL reachability check host must be a hostname or IP.';
                }
                $patch['wol'] = [
                    'mac'        => $macRaw,
                    'broadcast'  => $bcast !== '' ? $bcast : '255.255.255.255',
                    'port'       => max(1, min(65535, (int)($w['port'] ?? $cur['wol']['port']))),
                    'timeout_ms' => max(10000, min(600000, (int)($w['timeout_ms'] ?? $cur['wol']['timeout_ms']))),
                    'check_host' => $checkHost,
                    'check_port' => max(0, min(65535, (int)($w['check_port'] ?? $cur['wol']['check_port']))),
                ];
            }

            if (isset($in['remote']) && is_array($in['remote'])) {
                $url = trim((string)($in['remote']['url'] ?? ''));
                if ($url !== '' && !filter_var($url, FILTER_VALIDATE_URL)) {
                    $errors[] = 'Remote access URL is not a valid URL.';
                }
                $patch['remote'] = ['url' => $url !== '' ? $url : ''];
            }

            if (isset($in['files']) && is_array($in['files'])) {
                $f = $in['files'];
                $patch['files'] = [
                    'max_upload_mb' => max(1, min(65536, (int)round((float)($f['max_upload_mb'] ?? $cur['files']['max_upload_mb'])))),
                    'public_links'  => !empty($f['public_links']),
                ];
            }

            if (isset($in['demo']) && is_array($in['demo'])) {
                $patch['demo'] = ['enabled' => !empty($in['demo']['enabled'])];
            }

            if (isset($in['connection']) && is_array($in['connection'])) {
                $mode = (string)($in['connection']['mode'] ?? 'direct');
                if (!in_array($mode, ['direct', 'bridge'], true)) {
                    $errors[] = 'Unknown PC connection mode.';
                } else {
                    $patch['connection'] = ['mode' => $mode];
                }
            }

            if (isset($in['switcher']) && is_array($in['switcher'])) {
                $w = $in['switcher'];
                $patch['switcher'] = [
                    'auto_switch' => !empty($w['auto_switch']),
                    'scene_live'  => mb_substr(trim((string)($w['scene_live'] ?? '')), 0, 64),
                    'scene_low'   => mb_substr(trim((string)($w['scene_low'] ?? '')), 0, 64),
                    'scene_brb'   => mb_substr(trim((string)($w['scene_brb'] ?? '')), 0, 64),
                    'hold_sec'    => max(1, min(60, (int)round((float)($w['hold_sec'] ?? 5)))),
                ];
            }
        }

        // -------- ingests
        if (isset($body['ingests']) && is_array($body['ingests'])) {
            $ingErrors = Repo::saveIngests($body['ingests']);
            $errors = array_merge($errors, $ingErrors);
        }

        if ($errors) {
            json_out(['ok' => false, 'errors' => $errors], 400);
        }
        if ($patch) {
            Repo::saveSettings($patch);
            Repo::logEvent('settings', 'info', 'Settings updated');
        }
        // invalidate cache so the next poll uses new settings immediately
        @unlink(Config::cacheDir() . '/status.json');
        json_out(['ok' => true, 'settings' => Repo::publicSettings(), 'ingests' => Repo::ingests()]);
        break;

    case $api === '/test' && $method === 'POST':
        $target = (string)(json_in()['target'] ?? '');
        json_out(match ($target) {
            'obs' => selfTestObs(),
            'snmp' => selfTestSnmp(),
            'rtmp' => selfTestRtmp(),
            'wol' => selfTestWol(),
            'remote' => selfTestRemote(),
            default => ['ok' => false, 'error' => 'Unknown test target'],
        });
        break;

    case $api === '/events' && $readonly:
        json_out(['ok' => true, 'items' => Repo::recentEvents(50)]);
        break;

    case $api === '/files' && $readonly:
        json_out(['ok' => true, 'files' => Repo::files(), 'public_links' => (bool)Repo::settings()['files']['public_links']]);
        break;

    case $api === '/files/upload' && $method === 'POST':
        $settings = Repo::settings()['files'];
        if (empty($_FILES['file'])) {
            json_out(['ok' => false, 'error' => 'Missing file (multipart field "file")'], 400);
        }
        $up = $_FILES['file'];
        if (($up['error'] ?? UPLOAD_ERR_OK) !== UPLOAD_ERR_OK) {
            $msgs = [UPLOAD_ERR_INI_SIZE => 'File exceeds the server upload limit (php.ini upload_max_filesize/post_max_size).', UPLOAD_ERR_PARTIAL => 'Upload was interrupted.'];
            json_out(['ok' => false, 'error' => $msgs[$up['error']] ?? 'Upload failed (code ' . $up['error'] . ')'], 400);
        }
        $maxBytes = ((int)$settings['max_upload_mb']) * 1024 * 1024;
        if ((int)$up['size'] > $maxBytes) {
            json_out(['ok' => false, 'error' => 'File too large (limit ' . (int)$settings['max_upload_mb'] . ' MB)'], 413);
        }
        $orig = basename((string)$up['name']);
        $orig = preg_replace('/[\x00-\x1F\x7F\\\\\/]/u', '_', $orig) ?? 'file';
        if ($orig === '' || $orig === '.') {
            $orig = 'file';
        }
        $stored = bin2hex(random_bytes(16));
        $dest = Config::uploadsDir() . '/' . $stored;
        if (!move_uploaded_file((string)$up['tmp_name'], $dest) && !rename((string)$up['tmp_name'], $dest)) {
            json_out(['ok' => false, 'error' => 'Server failed to store the uploaded file'], 500);
        }
        $mime = (string)($_POST['mime'] ?? '');
        if ($mime === '' || !preg_match('#^[\w.\-]+/[\w.\-+#]+$#', $mime)) {
            $mime = 'application/octet-stream';
        }
        $f = Repo::addFile($orig, $stored, (int)$up['size'], $mime, hash_file('sha256', $dest) ?: '');
        Repo::logEvent('files', 'info', "Uploaded {$f['orig_name']} (" . max(1, (int)round($f['size'] / 1024)) . " KB)");
        json_out(['ok' => true, 'file' => $f]);
        break;

    case $api === '/files/delete' && $method === 'POST':
        $id = (string)(json_in()['id'] ?? '');
        if (!Repo::deleteFile($id)) {
            json_out(['ok' => false, 'error' => 'File not found'], 404);
        }
        json_out(['ok' => true]);
        break;

    case $api === '/files/download' && $readonly:
        $f = Repo::file((string)($_GET['id'] ?? ''));
        if (!$f) {
            http_response_code(404);
            exit('Not found');
        }
        header('Content-Type: application/octet-stream');
        header('Content-Length: ' . (string)$f['size']);
        header('Content-Disposition: attachment; filename="' . rawurlencode($f['orig_name']) . '"');
        readfile(Config::uploadsDir() . '/' . $f['stored_name']);
        exit;

    case $api === '/logout' && $method === 'POST':
        Auth::logout();
        json_out(['ok' => true]);
        break;

    case $api === '/password' && $method === 'POST':
        $b = json_in();
        $errors = Auth::changePassword((string)($b['current'] ?? ''), (string)($b['new'] ?? ''), (string)($b['confirm'] ?? ''));
        if ($errors) {
            json_out(['ok' => false, 'errors' => $errors], 400);
        }
        json_out(['ok' => true]);
        break;

    default:
        json_out(['ok' => false, 'error' => 'Not found'], 404);
}

// ------------------------------------------------------------------ test helpers

function selfTestObs(): array
{
    $s = Repo::settings()['obs'];
    $t0 = microtime(true);
    $obs = new ObsWebSocket();
    try {
        $obs->connect($s['host'], (int)$s['port'], $s['password']);
        $v = $obs->version();
        $obs->close();
        return ['ok' => true, 'version' => $v, 'latency_ms' => (int)round((microtime(true) - $t0) * 1000), 'error' => null];
    } catch (Throwable $e) {
        $obs->close();
        return ['ok' => false, 'error' => $e->getMessage()];
    }
}

function selfTestSnmp(): array
{
    $s = Repo::settings()['snmp'];
    if (!$s['enabled'] || trim((string)$s['host']) === '') {
        return ['ok' => false, 'error' => 'SNMP is disabled or has no host configured.'];
    }
    $t0 = microtime(true);
    try {
        $res = Snmp::get((string)$s['host'], (string)$s['community'], [Snmp::OID_SYS_NAME, Snmp::OID_SYS_UPTIME], (int)$s['port'], (int)$s['timeout_ms']);
        $name = is_string($res[Snmp::OID_SYS_NAME] ?? null) ? $res[Snmp::OID_SYS_NAME] : '?';
        $uptimeTicks = is_int($res[Snmp::OID_SYS_UPTIME] ?? null) ? $res[Snmp::OID_SYS_UPTIME] : 0;
        return [
            'ok' => true,
            'error' => null,
            'hostname' => $name,
            'uptime_sec' => (int)round($uptimeTicks / 100),
            'latency_ms' => (int)round((microtime(true) - $t0) * 1000),
        ];
    } catch (Throwable $e) {
        return ['ok' => false, 'error' => $e->getMessage()];
    }
}

function selfTestRtmp(): array
{
    $ingests = Repo::ingests();
    $url = null;
    foreach ($ingests as $i) {
        if ($i['type'] === 'rtmp' && !empty($i['stats_url'])) {
            $url = (string)$i['stats_url'];
            break;
        }
    }
    if ($url === null) {
        return ['ok' => false, 'error' => 'No ingest with an RTMP stats URL is configured.'];
    }
    $t0 = microtime(true);
    $ctx = stream_context_create(['http' => ['timeout' => 4.0, 'ignore_errors' => true]]);
    $raw = @file_get_contents($url, false, $ctx);
    if ($raw === false) {
        return ['ok' => false, 'error' => 'Endpoint unreachable from this server.'];
    }
    $xml = @simplexml_load_string($raw);
    if ($xml === false) {
        return ['ok' => false, 'error' => 'Endpoint returned malformed XML.'];
    }
    $n = ($xml->xpath('//stream') ?: []);
    return ['ok' => true, 'error' => null, 'streams' => count($n), 'latency_ms' => (int)round((microtime(true) - $t0) * 1000)];
}

function selfTestWol(): array
{
    $s = Repo::settings()['wol'];
    $mac = WakeOnLan::normalizeMac((string)$s['mac']);
    if (!$mac) {
        return ['ok' => false, 'error' => 'MAC address missing or invalid (Settings → Wake-on-LAN).'];
    }
    if (!filter_var((string)$s['broadcast'], FILTER_VALIDATE_IP)) {
        return ['ok' => false, 'error' => 'Broadcast address is not a valid IPv4 address.'];
    }
    return ['ok' => true, 'error' => null, 'mac' => strtoupper($mac), 'note' => 'Broadcast delivery beyond the server\'s own LAN is limited by network design — see documentation.'];
}

function selfTestRemote(): array
{
    $url = trim((string)(Repo::settings()['remote']['url'] ?? ''));
    if ($url === '') {
        return ['ok' => false, 'error' => 'Remote access URL is not configured.'];
    }
    $ctx = stream_context_create(['http' => ['timeout' => 5.0, 'ignore_errors' => true, 'follow_location' => 1]]);
    $headers = @get_headers($url, false, $ctx);
    if ($headers === false) {
        return ['ok' => false, 'error' => 'Remote access server unreachable from this server.'];
    }
    $statusLine = $headers[0] ?? '';
    return ['ok' => true, 'error' => null, 'status' => $statusLine];
}
