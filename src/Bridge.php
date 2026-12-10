<?php
declare(strict_types=1);

/**
 * Browser-source bridge — NOALBS-Cloud-style outbound connectivity.
 *
 * A browser source inside OBS loads /bridge?token=… from this panel. That page
 * connects to OBS's own WebSocket server on the PC (localhost) AND out to this
 * panel, relaying snapshots and commands. Nothing on the PC needs to be
 * reachable from the internet; the obs-websocket password/port stay in the
 * browser source on the PC and are never stored in the panel database.
 */
final class Bridge
{
    public static function enabled(): bool
    {
        return (Repo::settings()['connection']['mode'] ?? 'direct') === 'bridge';
    }

    public static function testStatsUrl(string $type, string $url, string $streamName = ''): array
    {
        if (!preg_match('#^https?://#i', $url)) {
            return ['ok' => false, 'error' => 'URL must start with http:// or https://'];
        }
        $ctx = stream_context_create(['http' => ['timeout' => 6.0, 'ignore_errors' => true, 'header' => "Accept: application/json, text/xml\r\n"]]);
        $t0 = microtime(true);
        $body = @file_get_contents($url, false, $ctx);
        $latency = (int)round((microtime(true) - $t0) * 1000);
        if ($body === false) {
            return ['ok' => false, 'error' => 'Stats endpoint unreachable from this server (check the URL / firewall)'];
        }
        $parsed = StatsParser::parse($type, $body, $streamName);
        if ($parsed['kbps'] === null) {
            return ['ok' => false, 'error' => $parsed['detail']['error'] ?? 'could not parse stats'];
        }
        return ['ok' => true, 'kbps' => $parsed['kbps'], 'latency_ms' => $latency, 'detail' => $parsed['detail']];
    }

    public static function tokenValid(?string $token): bool
    {
        $expected = (string)(Repo::settings()['bridge']['token'] ?? '');
        return $expected !== '' && is_string($token) && $token !== '' && hash_equals($expected, $token);
    }

    public static function generateToken(): string
    {
        $token = bin2hex(random_bytes(16));
        Repo::saveSettings(['bridge' => ['token' => $token]]);
        return $token;
    }

    /** Queue one obs-websocket request for the browser source to execute. */
    public static function enqueue(string $requestType, ?array $requestData = null): int
    {
        return Db::insert(
            'INSERT INTO bridge_commands (created_at, type, payload, status) VALUES (?,?,?,?)',
            [time(), $requestType, json_encode($requestData ?? new stdClass(), JSON_UNESCAPED_SLASHES), 'pending']
        );
    }

    /**
     * One bridge round trip: the browser source posts what it observed on the
     * PC (OBS snapshot, preview frame, results of earlier commands) and gets
     * back the next batch of commands.
     */
    public static function sync(array $body): array
    {
        $obs = $body['obs'] ?? null;
        if (!is_array($obs)) {
            return ['ok' => false, 'error' => 'missing obs data'];
        }
        Repo::setMetric('bridge_last', ['ts' => time(), 'obs' => $obs]);

        // switcher readings + auto state (reported by the bridge's engine)
        $servers = $body['servers'] ?? null;
        if (is_array($servers)) {
            Repo::setMetric('switcher_servers', ['ts' => time(), 'servers' => $servers]);
        }
        $auto = $body['auto'] ?? null;
        if (is_array($auto) && isset($auto['state'])) {
            $prev = Repo::metric('auto_state');
            $prevState = is_array($prev) ? (string)($prev['state'] ?? '') : '';
            $newState = (string)$auto['state'];
            Repo::setMetric('auto_state', ['ts' => time(), 'state' => $newState, 'since' => (int)($auto['since'] ?? time()), 'scene' => $auto['scene'] ?? null]);
            if ($newState !== $prevState && in_array($newState, ['live', 'low', 'brb', 'offline'], true)) {
                Repo::logEvent('switcher', $newState === 'live' ? 'info' : 'warn', 'Auto switcher: ' . strtoupper($newState));
            }
        }

        // preview frame (jpeg data-uri)
        $preview = (string)($body['preview'] ?? '');
        if (str_starts_with($preview, 'data:image/jpeg;base64,')) {
            file_put_contents(Config::cacheDir() . '/preview.jpg', base64_decode(substr($preview, 23)));
        }

        // store results of previously dispatched commands
        foreach (($body['results'] ?? []) as $r) {
            $id = (int)($r['id'] ?? 0);
            if ($id > 0) {
                Db::run(
                    "UPDATE bridge_commands SET status='done', done_at=?, result=? WHERE id=? AND status IN ('pending','claimed')",
                    [time(), json_encode(['ok' => (bool)($r['ok'] ?? false), 'data' => $r['data'] ?? null]), $id]
                );
            }
        }

        // re-queue commands the bridge never completed (it died mid-cycle)
        Db::run(
            "UPDATE bridge_commands SET status='pending', claimed_at=NULL WHERE status='claimed' AND claimed_at < ?",
            [time() - 20]
        );

        // hand out the next batch
        $commands = [];
        foreach (Db::all("SELECT id, type, payload FROM bridge_commands WHERE status='pending' ORDER BY id LIMIT 5") as $c) {
            Db::run("UPDATE bridge_commands SET status='claimed', claimed_at=? WHERE id=?", [time(), (int)$c['id']]);
            $commands[] = [
                'id'          => (int)$c['id'],
                'requestType' => (string)$c['type'],
                'requestData' => json_decode((string)$c['payload'], true),
            ];
        }

        // only ask for screenshots while someone is watching the preview
        $wantPreview = (time() - (int)Repo::metric('preview_want', 0)) < 8;

        // inputs the dashboard's mute buttons control (from ingest config)
        $muteInputs = [];
        foreach (Repo::ingests() as $ing) {
            $mi = trim((string)($ing['mute_input'] ?? ''));
            if ($mi !== '' && !in_array($mi, $muteInputs, true)) {
                $muteInputs[] = $mi;
            }
        }

        // switcher: auto scene switching config for the bridge engine
        $sw = Repo::settings()['switcher'];
        $switcher = [
            'enabled' => !empty($sw['auto_switch']),
            'holdSec' => max(1, min(60, (int)($sw['hold_sec'] ?? 5))),
            'scenes'  => [
                'live' => (string)($sw['scene_live'] ?? ''),
                'low'  => (string)($sw['scene_low'] ?? ''),
                'brb'  => (string)($sw['scene_brb'] ?? ''),
            ],
            'servers' => array_map(static fn($sv) => [
                'name'    => (string)$sv['name'],
                'type'    => (string)$sv['type'],
                'url'     => (string)$sv['url'],
                'stream'  => (string)($sv['stream_name'] ?? ''),
                'warn'    => (int)$sv['warn_kbps'],
                'offline' => (int)$sv['offline_kbps'],
            ], Repo::streamServers()),
        ];

        return [
            'ok'         => true,
            'commands'   => $commands,
            'wantPreview'=> $wantPreview,
            'muteInputs' => $muteInputs,
            'switcher'   => $switcher,
        ];
    }

    /** Fresh bridge snapshot as an obs block, or null when stale. */
    public static function latestObs(): ?array
    {
        $report = Repo::metric('bridge_last');
        if (!is_array($report) || (time() - (int)($report['ts'] ?? 0)) > 20 || !is_array($report['obs'] ?? null)) {
            return null;
        }
        return $report['obs'];
    }
}
