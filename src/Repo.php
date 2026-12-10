<?php
declare(strict_types=1);

/** Settings, ingests, events, metrics, samples, files, WoL log — all in MySQL. */
final class Repo
{
    // ------------------------------------------------------------ settings

    public static function defaultSettings(): array
    {
        return [
            'demo' => ['enabled' => false],
            'connection' => ['mode' => 'direct'],
            'bridge' => ['token' => ''],
            'switcher' => [
                'auto_switch' => true,
                'scene_live'  => '',
                'scene_low'   => '',
                'scene_brb'   => '',
                'hold_sec'    => 5,
            ],
            'obs'  => ['host' => '', 'port' => 4455, 'password' => '', 'screenshot_path' => ''],
            'snmp' => ['enabled' => false, 'host' => '', 'port' => 161, 'community' => 'public', 'timeout_ms' => 1200],
            'wol'  => ['mac' => '', 'broadcast' => '255.255.255.255', 'port' => 9, 'timeout_ms' => 120000, 'check_host' => '', 'check_port' => 0],
            'remote' => ['url' => ''],
            'files'  => ['max_upload_mb' => 2048, 'public_links' => true],
        ];
    }

    public static function settings(): array
    {
        $row = Db::one("SELECT svalue FROM settings WHERE skey = 'app'");
        $stored = $row ? json_decode($row['svalue'], true) : [];
        if (!is_array($stored)) {
            $stored = [];
        }
        return array_replace_recursive(self::defaultSettings(), $stored);
    }

    public static function saveSettings(array $patch): array
    {
        $merged = array_replace_recursive(self::settings(), $patch);
        Db::run(
            "INSERT INTO settings (skey, svalue) VALUES ('app', ?) ON DUPLICATE KEY UPDATE svalue = VALUES(svalue)",
            [json_encode($merged, JSON_UNESCAPED_SLASHES)]
        );
        return $merged;
    }

    /** Effective per-file limit imposed by PHP itself (upload_max_filesize / post_max_size). */
    public static function iniUploadMaxMb(): int
    {
        $toBytes = static function (string $v): int {
            $v = trim($v);
            $n = (float)$v;
            $last = strtolower(substr($v, -1));
            $mult = $last === 'g' ? 1073741824 : ($last === 'm' ? 1048576 : ($last === 'k' ? 1024 : 1));
            return (int)floor($n * $mult);
        };
        $p = (string)ini_get('post_max_size');
        $u = (string)ini_get('upload_max_filesize');
        $bytes = min($toBytes($p !== '' ? $p : '2M'), $toBytes($u !== '' ? $u : '2M'));
        return max(1, (int)floor($bytes / 1048576));
    }

    /** Public (masked) settings — secrets never leave the server. */
    public static function streamServers(): array
    {
        return Db::all('SELECT * FROM stream_servers ORDER BY position, id');
    }

    /** @return string[] errors */
    public static function saveStreamServers(array $servers): array
    {
        if (count($servers) < 1 || count($servers) > 6) {
            return ['Provide between 1 and 6 stream servers.'];
        }
        $errors = [];
        $clean = [];
        $pos = 0;
        foreach ($servers as $raw) {
            $pos++;
            $name = trim((string)($raw['name'] ?? ''));
            $type = (string)($raw['type'] ?? '');
            $url  = trim((string)($raw['url'] ?? ''));
            if ($name === '' || mb_strlen($name) > 64) {
                $errors[] = "Stream server #$pos: name must be 1–64 characters.";
                continue;
            }
            if (!in_array($type, ['belabox', 'sls', 'nginx', 'mediamtx', 'json'], true)) {
                $errors[] = "Stream server #$pos: unknown stats type.";
                continue;
            }
            if ($url === '') {
                $errors[] = "Stream server #$pos: stats URL is required.";
                continue;
            }
            if (!preg_match('#^https?://#i', $url)) {
                $errors[] = "Stream server #$pos: stats URL must start with http:// or https://";
                continue;
            }
            $warn = max(50, min(100000, (int)round((float)($raw['warn_kbps'] ?? 1500))));
            $off  = max(10, min($warn, (int)round((float)($raw['offline_kbps'] ?? 300))));
            $clean[] = [
                'position'     => $pos - 1,
                'name'         => $name,
                'type'         => $type,
                'url'          => $url,
                'stream_name'  => trim((string)($raw['stream_name'] ?? '')) !== '' ? mb_substr(trim((string)$raw['stream_name']), 0, 120) : null,
                'warn_kbps'    => $warn,
                'offline_kbps' => $off,
            ];
        }
        if ($errors) {
            return $errors;
        }
        $pdo = Db::pdo();
        $pdo->beginTransaction();
        try {
            Db::run('DELETE FROM stream_servers');
            $st = $pdo->prepare('INSERT INTO stream_servers (position, name, type, url, stream_name, warn_kbps, offline_kbps) VALUES (?,?,?,?,?,?,?)');
            foreach ($clean as $c) {
                $st->execute([$c['position'], $c['name'], $c['type'], $c['url'], $c['stream_name'], $c['warn_kbps'], $c['offline_kbps']]);
            }
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
        return [];
    }

    public static function addServerSample(int $serverId, int $ts, ?int $kbps, string $status): void
    {
        Db::run('INSERT INTO server_samples (server_id, ts, kbps, status) VALUES (?,?,?,?)', [$serverId, $ts, $kbps, $status]);
    }

    public static function recentServerSamples(int $serverId, int $limit = 60): array
    {
        $rows = Db::all('SELECT ts, kbps, status FROM server_samples WHERE server_id = ? ORDER BY ts DESC, id DESC LIMIT ' . max(1, $limit), [$serverId]);
        return array_reverse($rows);
    }

    public static function pruneServerSamples(int $olderThanHours = 24): void
    {
        Db::run('DELETE FROM server_samples WHERE ts < ?', [time() - $olderThanHours * 3600]);
    }

    public static function publicSettings(): array
    {
        $s = self::settings();
        $scheme = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https') ? 'https' : 'http';
        $hostHeader = $_SERVER['HTTP_HOST'] ?? 'your-panel.example.com';
        return [
            'demo'   => ['enabled' => !empty($s['demo']['enabled'])],
            'connection' => ['mode' => $s['connection']['mode'] ?? 'direct'],
            'switcher' => [
                'auto_switch' => !empty($s['switcher']['auto_switch']),
                'scene_live'  => $s['switcher']['scene_live']  ?? '',
                'scene_low'   => $s['switcher']['scene_low']   ?? '',
                'scene_brb'   => $s['switcher']['scene_brb']   ?? '',
                'hold_sec'    => (int)($s['switcher']['hold_sec'] ?? 5),
            ],
            'bridge' => [
                'token' => (string)($s['bridge']['token'] ?? ''),
                'url'   => (string)($s['bridge']['token'] ?? '') !== ''
                    ? "{$scheme}://{$hostHeader}/bridge?token=" . $s['bridge']['token']
                    : '',
            ],
            'obs'    => ['host' => $s['obs']['host'], 'port' => $s['obs']['port'], 'password_set' => $s['obs']['password'] !== '', 'screenshot_path' => $s['obs']['screenshot_path'] ?? ''],
            'snmp'   => [
                'enabled' => (bool)$s['snmp']['enabled'], 'host' => $s['snmp']['host'], 'port' => $s['snmp']['port'],
                'community' => $s['snmp']['community'], 'timeout_ms' => $s['snmp']['timeout_ms'],
            ],
            'wol'    => $s['wol'],
            'remote' => $s['remote'],
            'files'  => ['max_upload_mb' => $s['files']['max_upload_mb'], 'public_links' => (bool)$s['files']['public_links'], 'server_max_upload_mb' => self::iniUploadMaxMb(), 'serverless' => getenv('VERCEL') !== false],
        ];
    }

    // ------------------------------------------------------------ ingests

    public static function ingests(): array
    {
        return Db::all('SELECT * FROM ingests ORDER BY position, id');
    }

    /** @return string[] errors */
    public static function saveIngests(array $ingests): array
    {
        if (count($ingests) < 1 || count($ingests) > 4) {
            return ['Provide between 1 and 4 ingests.'];
        }
        $errors = [];
        $clean = [];
        $pos = 0;
        foreach ($ingests as $raw) {
            $pos++;
            $name = trim((string)($raw['name'] ?? ''));
            $type = (string)($raw['type'] ?? '');
            if ($name === '' || mb_strlen($name) > 64) {
                $errors[] = "Ingest #$pos: name must be 1–64 characters.";
                continue;
            }
            if (!in_array($type, ['obs', 'interface', 'rtmp'], true)) {
                $errors[] = "Ingest #$pos: unknown type.";
                continue;
            }
            $warn = max(50, min(100000, (int)round((float)($raw['warn_kbps'] ?? 1500))));
            $off  = max(10, min($warn, (int)round((float)($raw['offline_kbps'] ?? 300))));
            $row = [
                'position' => $pos - 1,
                'name' => $name,
                'type' => $type,
                'iface' => null,
                'stats_url' => null,
                'stream_name' => null,
                'warn_kbps' => $warn,
                'offline_kbps' => $off,
                'mute_input' => null,
            ];
            if ($type === 'interface') {
                $iface = trim((string)($raw['iface'] ?? ''));
                $row['iface'] = $iface !== '' ? mb_substr($iface, 0, 120) : null;
            } elseif ($type === 'rtmp') {
                $url = trim((string)($raw['stats_url'] ?? ''));
                if ($url !== '' && !filter_var($url, FILTER_VALIDATE_URL)) {
                    $errors[] = "Ingest #$pos: stats URL is not a valid http(s) URL.";
                    continue;
                }
                if ($url !== '') {
                    $scheme = strtolower((string)parse_url($url, PHP_URL_SCHEME));
                    if (!in_array($scheme, ['http', 'https'], true)) {
                        $errors[] = "Ingest #$pos: stats URL must be http(s).";
                        continue;
                    }
                }
                $row['stats_url'] = $url !== '' ? $url : null;
                $sn = trim((string)($raw['stream_name'] ?? ''));
                $row['stream_name'] = $sn !== '' ? mb_substr($sn, 0, 120) : null;
            }
            $mi = trim((string)($raw['mute_input'] ?? ''));
            $row['mute_input'] = $mi !== '' ? mb_substr($mi, 0, 120) : null;
            $clean[] = $row;
        }
        if ($errors) {
            return $errors;
        }
        $pdo = Db::pdo();
        $pdo->beginTransaction();
        try {
            Db::run('DELETE FROM ingests');
            $st = $pdo->prepare('INSERT INTO ingests (position, name, type, iface, stats_url, stream_name, warn_kbps, offline_kbps, mute_input)
                                 VALUES (?,?,?,?,?,?,?,?,?)');
            foreach ($clean as $c) {
                $st->execute([$c['position'], $c['name'], $c['type'], $c['iface'], $c['stats_url'], $c['stream_name'], $c['warn_kbps'], $c['offline_kbps'], $c['mute_input']]);
            }
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
        // mute inputs changed → refresh watched set next poll
        self::setMetric('obs_mutes', null);
        return [];
    }

    // ------------------------------------------------------------ events

    public static function logEvent(string $kind, string $level, string $message): void
    {
        Auth::logEvent($kind, $level, $message);
    }

    public static function recentEvents(int $limit = 40): array
    {
        return array_reverse(Db::all('SELECT ts, kind, level, message FROM events ORDER BY id DESC LIMIT ' . max(1, min(200, $limit))));
    }

    // ------------------------------------------------------------ kv metrics

    public static function metric(string $key, mixed $default = null): mixed
    {
        $row = Db::one('SELECT mvalue FROM metrics WHERE mkey = ?', [$key]);
        if (!$row) {
            return $default;
        }
        return json_decode((string)$row['mvalue'], true);
    }

    public static function setMetric(string $key, mixed $value): void
    {
        if ($value === null) {
            Db::run('DELETE FROM metrics WHERE mkey = ?', [$key]);
            return;
        }
        Db::run(
            'INSERT INTO metrics (mkey, mvalue) VALUES (?,?) ON DUPLICATE KEY UPDATE mvalue = VALUES(mvalue)',
            [$key, json_encode($value, JSON_UNESCAPED_SLASHES)]
        );
    }

    // ------------------------------------------------------------ samples

    public static function addSample(int $ingestId, int $bitrate, ?int $rx, ?int $tx, string $status): void
    {
        Db::run('INSERT INTO ingest_samples (ingest_id, ts, bitrate, rx, tx, status) VALUES (?,?,?,?,?,?)', [$ingestId, time(), $bitrate, $rx, $tx, $status]);
    }

    public static function recentSamples(int $ingestId, int $limit = 60): array
    {
        $rows = Db::all('SELECT ts, bitrate, rx, tx, status FROM ingest_samples WHERE ingest_id = ? ORDER BY ts DESC, id DESC LIMIT ' . max(1, $limit), [$ingestId]);
        return array_reverse($rows);
    }

    public static function pruneSamples(int $olderThanHours = 24): void
    {
        Db::run('DELETE FROM ingest_samples WHERE ts < ?', [time() - $olderThanHours * 3600]);
        Db::run('DELETE FROM wol_log WHERE started_at < ?', [time() - 7 * 24 * 3600]);
        Db::run('DELETE FROM events WHERE ts < ?', [time() - 7 * 24 * 3600]);
    }

    // ------------------------------------------------------------ wake-on-lan log

    public static function wolStart(string $mac): int
    {
        return Db::insert('INSERT INTO wol_log (started_at, mac, packets, status) VALUES (?,?,0,?)', [time(), $mac, 'waiting']);
    }

    public static function wolUpdate(int $id, array $patch): void
    {
        $allowed = ['finished_at', 'packets', 'status', 'error'];
        $row = Db::one('SELECT * FROM wol_log WHERE id = ?', [$id]);
        if (!$row) {
            return;
        }
        $sets = [];
        $args = [];
        foreach ($allowed as $col) {
            if (array_key_exists($col, $patch)) {
                $sets[] = "$col = ?";
                $args[] = $patch[$col];
            }
        }
        if (!$sets) {
            return;
        }
        $args[] = $id;
        Db::run('UPDATE wol_log SET ' . implode(', ', $sets) . ' WHERE id = ?', $args);
    }

    public static function wolLatest(): ?array
    {
        return Db::one('SELECT * FROM wol_log ORDER BY id DESC LIMIT 1');
    }

    // ------------------------------------------------------------ files

    public static function addFile(string $origName, string $storedName, int $size, string $mime, string $sha256): array
    {
        $id = self::randomId();
        Db::insert('INSERT INTO files (id, orig_name, stored_name, size, mime, sha256, uploaded_at) VALUES (?,?,?,?,?,?,?)', [$id, $origName, $storedName, $size, $mime, $sha256, time()]);
        return Db::one('SELECT * FROM files WHERE id = ?', [$id]);
    }

    public static function files(): array
    {
        return Db::all('SELECT id, orig_name, size, mime, sha256, uploaded_at FROM files ORDER BY uploaded_at DESC');
    }

    public static function file(string $id): ?array
    {
        return Db::one('SELECT * FROM files WHERE id = ?', [$id]);
    }

    public static function deleteFile(string $id): bool
    {
        $f = self::file($id);
        if (!$f) {
            return false;
        }
        @unlink(Config::uploadsDir() . '/' . $f['stored_name']);
        Db::run('DELETE FROM files WHERE id = ?', [$id]);
        return true;
    }

    public static function randomId(): string
    {
        return substr(bin2hex(random_bytes(8)), 0, 16);
    }
}
