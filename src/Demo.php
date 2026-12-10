<?php
declare(strict_types=1);

/**
 * Demo Mode — a built-in simulated OBS + streaming PC so the panel can be
 * explored without any real hardware. Enabled from Settings (or the dashboard
 * button). Everything generated here is clearly labelled as simulated; the
 * real configuration is never touched and resumes as soon as demo mode ends.
 */
final class Demo
{
    public const INGEST_A = 900001;
    public const INGEST_B = 900002;

    private const SCENES = ['Ingest', 'Ingest Low-bitrate', 'Ingest Offline', 'Second Ingest', 'BRB', 'Starting Soon'];
    private const INPUTS = ['Mic Main', 'Mic Second', 'Desktop Audio'];

    public static function enabled(): bool
    {
        return !empty(Repo::settings()['demo']['enabled']);
    }

    public static function setEnabled(bool $on): void
    {
        Repo::saveSettings(['demo' => ['enabled' => $on]]);
        Repo::logEvent('demo', 'info', $on ? 'Demo mode enabled — panel is showing simulated data' : 'Demo mode disabled — back to real connections');
        @unlink(Config::cacheDir() . '/status.json');
        if (!$on) {
            // clear demo ingest history so a later demo starts fresh
            Db::run('DELETE FROM ingest_samples WHERE ingest_id IN (?,?)', [self::INGEST_A, self::INGEST_B]);
            Repo::setMetric('demo_state', null);
        }
    }

    // ------------------------------------------------------------ state

    public static function state(): array
    {
        $st = Repo::metric('demo_state');
        if (is_array($st) && !empty($st['seeded'])) {
            return $st;
        }
        $now = time();
        $st = [
            'seeded'            => true,
            'scene'             => 'Ingest',
            'stream_active'     => true,
            'record_active'     => false,
            'record_paused'     => false,
            'stream_started_at' => $now - 754,
            'record_started_at' => null,
            'mutes'             => ['Mic Main' => false, 'Mic Second' => true, 'Desktop Audio' => false],
            'bitrate_a'         => 3400,
            'bitrate_b'         => 1150,
            'bytes'             => random_int(2_100_000_000, 2_400_000_000),
            'b_up_since'        => $now - 400,
            'uptime_base'       => 3 * 86400 + 4721, // demo PC uptime base (s)
            'last_tick'         => $now,
        ];
        Repo::setMetric('demo_state', $st);
        self::seedHistory($now);
        return $st;
    }

    private static function seedHistory(int $now): void
    {
        $a = 3400;
        $b = 1150;
        for ($i = 60; $i >= 1; $i--) {
            $ts = $now - $i * 2;
            $a = self::walk($a, 2800, 4300, 0.06, [1200, 2400]);
            $b = self::walk($b, 900, 1400, 0.05, [80, 300]);
            Repo::addSample(self::INGEST_A, $a, $a + random_int(-30, 30), 60 + random_int(-20, 20), $a > 300 ? 'online' : 'low');
            Repo::addSample(self::INGEST_B, $b, $b + random_int(-20, 20), 40 + random_int(-15, 15), $b > 100 ? 'online' : 'low');
        }
    }

    /** random walk with clamping and occasional dips (for "low/offline" states) */
    private static function walk(int $v, int $min, int $max, float $dipChance, array $dipRange): int
    {
        if (mt_rand() / mt_getrandmax() < $dipChance) {
            return random_int($dipRange[0], $dipRange[1]);
        }
        $v += random_int(-140, 140);
        return max($min, min($max, $v));
    }

    /** advance the simulation one poll (~2 s) */
    private static function tick(array $st): array
    {
        $now = time();
        $dt = max(1, $now - (int)($st['last_tick'] ?? $now - 2));
        if (empty($st['stream_active'])) {
            $st['last_tick'] = $now;
            Repo::setMetric('demo_state', $st);
            return $st;
        }
        $st['bitrate_a'] = self::walk((int)$st['bitrate_a'], 2800, 4300, 0.06, [1200, 2400]);
        $st['bitrate_b'] = self::walk((int)$st['bitrate_b'], 900, 1400, 0.05, [80, 300]);
        $st['bytes'] = (int)$st['bytes'] + (int)round($st['bitrate_a'] * 1000 / 8 * $dt);
        $st['last_tick'] = $now;

        if ($st['bitrate_b'] > 300) {
            if (empty($st['b_up_since'])) {
                $st['b_up_since'] = $now;
            }
        } else {
            $st['b_up_since'] = null;
        }
        Repo::setMetric('demo_state', $st);

        // record samples (history)
        Repo::addSample(self::INGEST_A, (int)$st['bitrate_a'], (int)$st['bitrate_a'] + random_int(-30, 30), 60, (int)$st['bitrate_a'] > 300 ? 'online' : 'low');
        Repo::addSample(self::INGEST_B, (int)$st['bitrate_b'], (int)$st['bitrate_b'] + random_int(-20, 20), 40, (int)$st['bitrate_b'] > 100 ? 'online' : 'low');
        if ($st['bitrate_a'] >= 300) {
            Repo::setMetric('ingest_activity_' . self::INGEST_A, $now);
        }
        if ($st['bitrate_b'] >= 100) {
            Repo::setMetric('ingest_activity_' . self::INGEST_B, $now);
        }
        return $st;
    }

    // ------------------------------------------------------------ snapshot

    public static function snapshot(): array
    {
        $st = self::tick(self::state());
        $now = time();
        $duration = !empty($st['stream_active']) ? $now - (int)$st['stream_started_at'] : null;
        $a = (int)$st['bitrate_a'];
        $b = (int)$st['bitrate_b'];

        return [
            'demo'   => true,
            'now'    => $now,
            'obs'    => [
                'status'  => 'connected',
                'error'   => null,
                'host'    => 'demo.local (simulated)',
                'port'    => 4455,
                'version' => 'demo 31.0.2 (simulated)',
                'scenes'  => self::SCENES,
                'current' => $st['scene'],
                'runtime' => [
                    'bitrate_kbps'        => !empty($st['stream_active']) ? $a : null,
                    'fps'                 => !empty($st['stream_active']) ? 60.0 : 0.0,
                    'cpu'                 => 14 + random_int(0, 60) / 10,
                    'mem_mb'              => 860 + random_int(0, 40),
                    'dropped_total'       => 12,
                    'dropped_per_sec'     => 0.0,
                    'congestion'          => 0.01,
                    'stream_active'       => (bool)$st['stream_active'],
                    'record_active'       => (bool)$st['record_active'],
                    'record_paused'       => (bool)$st['record_paused'],
                    'stream_timecode'     => $duration !== null ? self::timecode($duration) : null,
                    'stream_duration_sec' => $duration,
                ],
                'mutes'  => $st['mutes'],
            ],
            'pc'     => [
                'snmp' => [
                    'enabled'    => true,
                    'status'     => 'online',
                    'error'      => null,
                    'hostname'   => 'demo-pc (simulated)',
                    'uptime_sec' => (int)$st['uptime_base'] + ($now - (int)($st['last_tick'] ?? $now)),
                    'latency_ms' => 12 + random_int(0, 8),
                    'load'       => [round(0.6 + mt_rand() / mt_getrandmax() * 0.9, 2), 1.02, 0.94],
                    'mem_used_pct' => 41 + random_int(0, 6),
                    'ifaces'     => [
                        ['index' => '1', 'name' => 'eth0 (demo)', 'oper' => 'up', 'rx_bps' => (int)($a * 1000 / 8), 'tx_bps' => 90000, 'mbps' => 1000, 'rx_bytes_total' => $st['bytes']],
                        ['index' => '2', 'name' => 'wlan0 (demo)', 'oper' => 'up', 'rx_bps' => (int)($b * 1000 / 8), 'tx_bps' => 40000, 'mbps' => 300, 'rx_bytes_total' => $st['bytes'] / 3],
                    ],
                ],
            ],
            'ingests' => [
                self::sample(self::INGEST_A, 'Main Ingest', 'obs', $a, $a, 60, $duration, $a, 300),
                self::sample(self::INGEST_B, 'Second Ingest', 'interface', $b, $b, 40, !empty($st['b_up_since']) ? $now - (int)$st['b_up_since'] : null, $b, 100),
            ],
        ];
    }

    private static function sample(int $id, string $name, string $type, ?int $bitrate, ?int $rx, ?int $tx, ?int $uptime, int $value, int $off): array
    {
        $warnMap = [self::INGEST_A => 1500, self::INGEST_B => 800];
        $warn = $warnMap[$id] ?? 1500;
        $status = IngestMonitor::classify($bitrate, $warn, $off, 'offline');
        if ($bitrate !== null && $bitrate >= $off) {
            Repo::setMetric('ingest_activity_' . $id, time());
        }
        return [
            'id'            => $id,
            'name'          => $name . ' (demo)',
            'type'          => $type,
            'status'        => $status,
            'error'         => null,
            'bitrate_kbps'  => $bitrate,
            'rx_kbps'       => $rx,
            'tx_kbps'       => $tx,
            'uptime_sec'    => $uptime,
            'last_activity' => time(),
            'detail'        => $type === 'obs' ? ['fps' => 60, 'congestion' => '1 %'] : ['interface' => 'wlan0 (demo)', 'link' => 'up'],
            'mute_input'    => $id === self::INGEST_A ? 'Mic Main' : 'Mic Second',
            'thresholds'    => ['warn' => $warn, 'offline' => $off],
            'history'       => self::history($id),
        ];
    }

    private static function history(int $id): array
    {
        $hist = [];
        foreach (Repo::recentSamples($id, 60) as $r) {
            $hist[] = ['t' => (int)$r['ts'], 'v' => (int)$r['bitrate'], 's' => (string)$r['status']];
        }
        return $hist;
    }

    // ------------------------------------------------------------ actions

    /** @param array $body decoded request body */
    public static function apply(string $action, array $body): array
    {
        $st = self::state();
        switch ($action) {
            case 'scene':
                $scene = trim((string)($body['scene'] ?? ''));
                if (in_array($scene, self::SCENES, true)) {
                    $st['scene'] = $scene;
                }
                break;
            case 'stream-start':
                if (empty($st['stream_active'])) {
                    $st['stream_active'] = true;
                    $st['stream_started_at'] = time();
                    $st['bytes'] = 0;
                }
                break;
            case 'stream-stop':
                $st['stream_active'] = false;
                break;
            case 'record-start':
                $st['record_active'] = true;
                $st['record_paused'] = false;
                $st['record_started_at'] = time();
                break;
            case 'record-stop':
                $st['record_active'] = false;
                $st['record_paused'] = false;
                break;
            case 'record-pause':
                $st['record_paused'] = true;
                break;
            case 'record-resume':
                $st['record_paused'] = false;
                break;
            case 'mute':
                $input = trim((string)($body['input'] ?? ''));
                if (array_key_exists($input, $st['mutes'])) {
                    $st['mutes'][$input] = (bool)($body['mute'] ?? false);
                }
                break;
            default:
                return ['ok' => false, 'error' => 'Unknown demo action'];
        }
        Repo::setMetric('demo_state', $st);
        return ['ok' => true];
    }

    public static function inputs(): array
    {
        $st = self::state();
        $out = [];
        foreach (self::INPUTS as $i => $name) {
            $out[] = ['name' => $name, 'kind' => $i < 2 ? 'pulse_input_capture (demo)' : 'pulse_output_capture (demo)', 'muted' => (bool)($st['mutes'][$name] ?? false)];
        }
        return ['ok' => true, 'inputs' => $out];
    }

    public static function sceneItems(string $scene): array
    {
        $items = [
            'Ingest' => [['name' => 'USB Capture (demo)', 'type' => 'input', 'kind' => 'dshow_input', 'visible' => true], ['name' => 'Mic Main (demo)', 'type' => 'input', 'kind' => 'pulse_input_capture', 'visible' => true], ['name' => 'Overlay (demo)', 'type' => 'input', 'kind' => 'browser_source', 'visible' => true]],
            'BRB' => [['name' => 'BRB image (demo)', 'type' => 'input', 'kind' => 'image_source', 'visible' => true], ['name' => 'Music (demo)', 'type' => 'input', 'kind' => 'pulse_output_capture', 'visible' => true]],
        ];
        return ['ok' => true, 'items' => $items[$scene] ?? [['name' => 'Color source (demo)', 'type' => 'input', 'kind' => 'color_source_v2', 'visible' => true]]];
    }

    // ------------------------------------------------------------ preview image

    /** Renders a live-looking demo frame; returns the JPEG file path. */
    public static function preview(): string
    {
        $file = Config::cacheDir() . '/preview.jpg';
        if (!function_exists('imagecreatetruecolor')) {
            // GD not installed on this host — 1×1 placeholder keeps the
            // endpoint valid; the UI shows the offline state honestly.
            file_put_contents($file, base64_decode('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDs0NDX/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABmX/9k='));
            return $file;
        }
        $st = self::state();
        $W = 960;
        $H = 540;
        $img = imagecreatetruecolor($W, $H);

        // vertical gradient background
        $top = imagecolorallocate($img, 22, 27, 32);
        for ($y = 0; $y < $H; $y++) {
            $t = $y / $H;
            $c = imagecolorallocate(
                $img,
                (int)(22 + 20 * $t),
                (int)(27 + 24 * $t),
                (int)(32 + 26 * $t)
            );
            imageline($img, 0, $y, $W, $y, $c);
        }
        unset($top);

        if (empty($st['stream_active'])) {
            self::badge($img, $W / 2 - 120, $H / 2 - 90, 240, 110, '#a93737');
            self::bigText($img, $W, $H / 2 - 52, 'IRL', 64, '#ffffff');
            self::bigText($img, $W, $H / 2 + 46, 'Stream Offline (demo)', 26, '#8d969c');
        } else {
            $t = microtime(true) / 1000;
            // animated waves
            $cyan = imagecolorallocate($img, 43, 127, 212);
            $cyan2 = imagecolorallocate($img, 96, 190, 255);
            for ($x = 0; $x < $W; $x += 2) {
                $y1 = (int)(300 + sin($x / 90 + $t * 2) * 46 + sin($x / 37 + $t * 3.3) * 12);
                imageline($img, $x, $y1, $x + 2, $y1, $cyan);
                $y2 = (int)(360 + sin($x / 60 + $t * 2.6 + 2) * 30);
                imageline($img, $x, $y2, $x + 2, $y2, $cyan2);
            }
            // occasional "packet" dots
            for ($i = 0; $i < 26; $i++) {
                $x = (int)(($t * 220 + $i * 137) % $W);
                $y = (int)(120 + fmod($t * 60 + $i * 53, 340));
                imagefilledellipse($img, $x, $y, 3, 3, imagecolorallocate($img, 255, 255, 255));
            }
            // IRL badge
            self::badge($img, $W / 2 - 110, 90, 220, 100, '#e05252');
            self::bigText($img, $W, 106, 'IRL', 60, '#ffffff');
            // LIVE pill
            imagefilledrectangle($img, 18, 16, 78, 38, imagecolorallocate($img, 201, 67, 67));
            self::text($img, 27, 21, 'LIVE', 11, '#ffffff', 'arial.ttf');
            // bottom info
            imagefilledrectangle($img, 18, $H - 46, 320, $H - 16, imagecolorallocate($img, 0, 0, 0));
            self::text($img, 28, $H - 40, 'Scene: ' . $st['scene'], 13, '#e8eaec', 'arialbd.ttf');
            $kbps = (int)$st['bitrate_a'];
            $info = sprintf('%s kbit/s · REC %s · SIMULATED FEED', number_format($kbps), $st['record_active'] ? 'on' : 'off');
            $box = imagefilledrectangle($img, $W - 460, $H - 46, $W - 18, $H - 16, imagecolorallocate($img, 0, 0, 0));
            self::text($img, $W - 450, $H - 40, $info, 12, '#9aa1a6', 'arial.ttf');
            self::text($img, 18, 52, 'DEMO', 12, '#e8a33d', 'arialbd.ttf');
        }

        imagejpeg($img, $file, 82);
        imagedestroy($img);
        return $file;
    }

    private static function badge($img, float $x, int $y, int $w, int $h, string $hex): void
    {
        $c = sscanf($hex, '#%02x%02x%02x');
        imagefilledrectangle($img, (int)$x, $y, (int)($x + $w), $y + $h, imagecolorallocate($img, $c[0], $c[1], $c[2]));
    }

    /** Locate a bold TTF font across platforms (Windows / Linux shared hosts). */
    private static function fontPath(): ?string
    {
        static $cached = null;
        if ($cached !== null) {
            return $cached === '' ? null : $cached;
        }
        $candidates = [
            'C:\\Windows\\Fonts\\arialbd.ttf',
            'C:\\Windows\\Fonts\\arial.ttf',
            '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
            '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
            '/usr/share/fonts/truetype/freefont/FreeSansBold.ttf',
            '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
            '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf',
        ];
        foreach ($candidates as $c) {
            if (is_file($c)) {
                $cached = $c;
                return $c;
            }
        }
        $cached = '';
        return null;
    }

    private static function bigText($img, int $centerX, int $y, string $text, int $size, string $hex): void
    {
        $c = sscanf($hex, '#%02x%02x%02x');
        $col = imagecolorallocate($img, $c[0], $c[1], $c[2]);
        $font = self::fontPath();
        if ($font !== null) {
            $bbox = imagettfbbox($size, 0, $font, $text);
            $tw = abs($bbox[4] - $bbox[0]);
            imagettftext($img, $size, 0, (int)($centerX - $tw / 2), (int)$y + $size, $col, $font, $text);
        } else {
            // no TTF available (rare) — draw the text with GD's built-in bitmap font
            $w = imagefontwidth(5) * strlen($text);
            imagestring($img, 5, (int)($centerX - $w / 2), (int)$y + 8, $text, $col);
        }
    }

    private static function text($img, int $x, int $y, string $text, int $size, string $hex, string $font): void
    {
        $c = sscanf($hex, '#%02x%02x%02x');
        $col = imagecolorallocate($img, $c[0], $c[1], $c[2]);
        $fontFile = self::fontPath();
        if ($fontFile !== null) {
            imagettftext($img, $size, 0, $x, $y + $size, $col, $fontFile, $text);
        } else {
            imagestring($img, 5, $x, $y, $text, $col);
        }
    }

    private static function timecode(int $sec): string
    {
        return sprintf('%02d:%02d:%02d', intdiv($sec, 3600), intdiv($sec % 3600, 60), $sec % 60);
    }
}
