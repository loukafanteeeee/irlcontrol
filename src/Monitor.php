<?php
declare(strict_types=1);

/**
 * On-demand polling engine.
 *
 * The dashboard polls ?api=status every ~2 s. Each poll:
 *  - serves the cached snapshot when fresh,
 *  - otherwise (under a MySQL advisory lock, so only ONE poll runs at a time)
 *    opens ONE short OBS WebSocket session, does one SNMP round, updates the
 *    cache + history and returns fresh data.
 *
 * No daemons, no cron requirement — everything happens inside ordinary
 * HTTP requests on the hosted PHP server.
 */
final class Monitor
{
    private const CACHE_TTL = 2;
    private const PREVIEW_TTL = 2.5;

    public static function poll(bool $withPreview = false): array
    {
        $cacheFile = Config::cacheDir() . '/status.json';
        $fresh = self::readCache($cacheFile, self::CACHE_TTL);
        if ($fresh !== null && !($withPreview && self::previewStale())) {
            return $fresh;
        }
        if (!Db::lock('irl_poll', 0)) {
            // another request is already polling — serve what we have
            $stale = self::readCache($cacheFile, 30);
            if ($stale !== null) {
                return $stale;
            }
            return self::emptySnapshot('Waiting for the first poll…');
        }
        try {
            // double-check freshness inside the lock
            $fresh = self::readCache($cacheFile, self::CACHE_TTL);
            if ($fresh !== null && !($withPreview && self::previewStale())) {
                return $fresh;
            }

            // ---- Browser-source bridge mode: OBS data comes from the bridge,
            //      not from a direct server→PC connection.
            if (Bridge::enabled()) {
                $snap = self::emptySnapshot();
                $snap['connection'] = ['mode' => 'bridge'];
                $snap['bridge'] = ['enabled' => true];
                $report = Repo::metric('bridge_last');
                $freshReport = is_array($report) && (time() - (int)($report['ts'] ?? 0)) < 20 && is_array($report['obs'] ?? null);

                if ($freshReport) {
                    $snap['obs'] = $report['obs'];
                    $snap['obs']['host'] = 'browser-source (bridge)';
                    if (Repo::metric('obs_status') !== 'connected') {
                        Repo::logEvent('obs', 'info', 'Browser-source bridge connected — OBS data flowing');
                    }
                    Repo::setMetric('obs_status', 'connected');
                } else {
                    $snap['obs']['status'] = 'disconnected';
                    $snap['obs']['error'] = 'Browser source not connected — add the bridge link as a Browser Source in OBS (Settings → PC Connection).';
                    if (Repo::metric('obs_status') === 'connected') {
                        Repo::logEvent('obs', 'warn', 'Browser-source bridge stopped reporting');
                    }
                    Repo::setMetric('obs_status', 'disconnected');
                    Repo::setMetric('obs_bytes', null);
                }

                self::pollSnmp($snap);
                $switcherLast = Repo::metric('switcher_last');
                if (is_array($switcherLast) && (time() - (int)($switcherLast['ts'] ?? 0)) < 20) {
                    $snap['switcher'] = $switcherLast;
                } else {
                    $snap['switcher'] = ['ts' => 0, 'servers' => [], 'auto' => ['state' => 'unknown']];
                }
                $snap['ingests'] = IngestMonitor::sampleAll(Repo::ingests(), $snap['obs'], $snap['pc']['snmp']);
                $snap['events'] = array_slice(Repo::recentEvents(8), 0, 8);
                if ($withPreview) {
                    // the bridge refreshes the preview frame during its sync
                    // when this metric is fresh — nothing to do here.
                }
                $snap['now'] = time();
                file_put_contents($cacheFile, json_encode($snap, JSON_UNESCAPED_SLASHES));
                return $snap;
            }

            // ---- Demo mode: fully simulated snapshot, no real connections
            if (Demo::enabled()) {
                $snap = Demo::snapshot();
                $snap['events'] = array_slice(Repo::recentEvents(8), 0, 8);
                if ($withPreview) {
                    try {
                        Demo::preview();
                        $snap['obs']['preview_ok'] = true;
                    } catch (Throwable $e) {
                        $snap['obs']['preview_error'] = $e->getMessage();
                    }
                }
                $snap['now'] = time();
                file_put_contents($cacheFile, json_encode($snap, JSON_UNESCAPED_SLASHES));
                return $snap;
            }

            $snap = self::emptySnapshot();
            self::pollSnmp($snap);
            self::pollObs($snap, $withPreview);
            $snap['ingests'] = IngestMonitor::sampleAll(Repo::ingests(), $snap['obs'], $snap['pc']['snmp']);

            // events trail (short)
            $snap['events'] = array_slice(Repo::recentEvents(8), 0, 8);
            $snap['now'] = time();

            Repo::setMetric('last_poll', time());
            file_put_contents($cacheFile, json_encode($snap, JSON_UNESCAPED_SLASHES));
            if (random_int(1, 120) === 1) {
                Repo::pruneSamples();
            }
            return $snap;
        } finally {
            Db::unlock('irl_poll');
        }
    }

    /** Serves the cached JPEG preview; returns null when unavailable. */
    public static function preview(): ?string
    {
        $file = Config::cacheDir() . '/preview.jpg';
        if (Bridge::enabled()) {
            // tell the browser source we want a fresh frame, then serve
            // whatever the bridge has delivered so far.
            Repo::setMetric('preview_want', time());
            if (self::previewStale()) {
                return null;
            }
            return is_file($file) && (time() - (int)filemtime($file)) < 60 ? $file : null;
        }
        if (self::previewStale()) {
            self::poll(true); // triggers screenshot refresh if OBS is reachable
        }
        if (is_file($file) && filesize($file) > 0 && (time() - (int)filemtime($file)) < 60) {
            return $file;
        }
        return null;
    }

    private static function previewStale(): bool
    {
        $file = Config::cacheDir() . '/preview.jpg';
        return !is_file($file) || (microtime(true) - filemtime($file)) > self::PREVIEW_TTL;
    }

    private static function readCache(string $file, float $ttl): ?array
    {
        if (!is_file($file)) {
            return null;
        }
        if ((microtime(true) - (float)filemtime($file)) > $ttl) {
            return null;
        }
        $raw = @file_get_contents($file);
        if ($raw === false) {
            return null;
        }
        $data = json_decode($raw, true);
        return is_array($data) ? $data : null;
    }

    // ------------------------------------------------------------- OBS

    private static function pollObs(array &$snap, bool $withPreview): void
    {
        $s = Repo::settings()['obs'];
        $obs = new ObsWebSocket();
        try {
            $obs->connect($s['host'], (int)$s['port'], $s['password']);
            $snap['obs']['status'] = 'connected';
            $snap['obs']['error'] = null;
            $snap['obs']['version'] = $obs->version();
            $snap['obs']['latency_ms'] = $obs->connectLatencyMs();

            $scenes = $obs->call('GetSceneList');
            $sceneNames = [];
            foreach (($scenes['scenes'] ?? []) as $sc) {
                if (!empty($sc['sceneName'])) {
                    $sceneNames[] = (string)$sc['sceneName'];
                }
            }
            $snap['obs']['scenes'] = $sceneNames;
            $snap['obs']['current'] = $scenes['currentProgramSceneName'] ?? ($sceneNames[0] ?? null);

            $stats = $obs->call('GetStats') ?? [];
            $stream = $obs->call('GetStreamStatus') ?? [];
            $record = $obs->call('GetRecordStatus') ?? [];

            // measured output bitrate from byte counters (delta between polls)
            $now = microtime(true);
            $prev = Repo::metric('obs_bytes'); // ['bytes'=>, 'ts'=>, 'skipped'=>, 'ema'=>]
            $bitrateKbps = null;
            $droppedPerSec = null;
            $bytes = (int)($stream['outputBytes'] ?? 0);
            $skipped = (int)($stream['outputSkippedFrames'] ?? ($stats['outputSkippedFrames'] ?? 0));
            if (is_array($prev) && isset($prev['ts']) && $now - (float)$prev['ts'] > 0.8 && $prev['ts'] > 0) {
                $dt = $now - (float)$prev['ts'];
                if ($bytes >= (int)$prev['bytes']) {
                    $instant = (($bytes - (int)$prev['bytes']) * 8 / 1000) / $dt;
                    $ema = isset($prev['ema']) ? $prev['ema'] * 0.55 + $instant * 0.45 : $instant;
                    $bitrateKbps = (int)round($ema);
                    Repo::setMetric('obs_bytes', ['bytes' => $bytes, 'ts' => $now, 'skipped' => $skipped, 'ema' => $ema]);
                } else {
                    Repo::setMetric('obs_bytes', ['bytes' => $bytes, 'ts' => $now, 'skipped' => $skipped, 'ema' => 0]);
                }
                if ($skipped >= (int)($prev['skipped'] ?? 0)) {
                    $droppedPerSec = round(($skipped - (int)$prev['skipped']) / $dt, 1);
                }
            } else {
                Repo::setMetric('obs_bytes', ['bytes' => $bytes, 'ts' => $now, 'skipped' => $skipped, 'ema' => $prev['ema'] ?? null]);
            }

            $durationSec = null;
            if (isset($stream['outputDuration']) && is_numeric($stream['outputDuration'])) {
                $durationSec = (int)round(((float)$stream['outputDuration']) / 1000);
            } elseif (!empty($stream['outputTimecode'])) {
                $durationSec = self::timecodeToSeconds((string)$stream['outputTimecode']);
            }

            $snap['obs']['runtime'] = [
                'bitrate_kbps'        => $bitrateKbps,
                'fps'                 => isset($stats['activeFps']) ? round((float)$stats['activeFps'], 1) : null,
                'cpu'                 => isset($stats['cpuUsage']) ? round((float)$stats['cpuUsage'], 1) : null,
                'mem_mb'              => isset($stats['memoryUsage']) ? (int)round((float)$stats['memoryUsage']) : null,
                'dropped_total'       => $skipped ?: null,
                'dropped_per_sec'     => $droppedPerSec,
                'congestion'          => $stream['outputCongestion'] ?? ($stats['outputCongestion'] ?? null),
                'stream_active'       => (bool)($stream['outputActive'] ?? false),
                'record_active'       => (bool)($record['outputActive'] ?? false),
                'record_paused'       => (bool)($record['outputPaused'] ?? false),
                'stream_timecode'     => $stream['outputTimecode'] ?? null,
                'stream_duration_sec' => $durationSec,
            ];

            // mute states for watched inputs (from ingest configs)
            $mutes = [];
            foreach (Repo::ingests() as $ing) {
                $input = trim((string)($ing['mute_input'] ?? ''));
                if ($input === '' || isset($mutes[$input])) {
                    continue;
                }
                try {
                    $res = $obs->call('GetInputMute', ['inputName' => $input]);
                    $mutes[$input] = (bool)($res['inputMuted'] ?? false);
                } catch (Throwable) {
                    $mutes[$input] = null;
                }
            }
            $snap['obs']['mutes'] = $mutes;

            // transitions → events
            $lastStatus = Repo::metric('obs_status');
            if ($lastStatus !== 'connected') {
                Repo::logEvent('obs', 'info', 'Connected to OBS WebSocket (' . $snap['obs']['version'] . ')');
            }
            Repo::setMetric('obs_status', 'connected');

            if ($withPreview) {
                $scene = $snap['obs']['current'] ?? null;
                if ($scene) {
                    $result = self::captureScreenshot($obs, $scene);
                    if ($result['ok']) {
                        $snap['obs']['preview_ok'] = true;
                    } else {
                        $snap['obs']['preview_error'] = $result['error'];
                    }
                }
            }
        } catch (ObsException $e) {
            self::obsOffline($snap, $e->getMessage());
        } catch (Throwable $e) {
            self::obsOffline($snap, 'OBS error: ' . $e->getMessage());
        } finally {
            $obs->close();
        }
    }

    private static function obsOffline(array &$snap, string $error): void
    {
        $snap['obs']['status'] = 'disconnected';
        $snap['obs']['error'] = $error;
        $snap['obs']['runtime'] = null;
        $snap['obs']['mutes'] = [];
        if (Repo::metric('obs_status') === 'connected') {
            Repo::logEvent('obs', 'warn', 'Lost connection to OBS: ' . $error);
        }
        Repo::setMetric('obs_status', 'disconnected');
        Repo::setMetric('obs_bytes', null);
    }

    // ------------------------------------------------------------- SNMP / PC

    private static function pollSnmp(array &$snap): void
    {
        $cfg = Repo::settings()['snmp'];
        $block = [
            'enabled'   => (bool)$cfg['enabled'],
            'status'    => 'unconfigured',
            'error'     => null,
            'hostname'  => null,
            'uptime_sec'=> null,
            'latency_ms'=> null,
            'ifaces'    => [],
        ];
        if (!$cfg['enabled'] || trim((string)$cfg['host']) === '') {
            $snap['pc']['snmp'] = $block;
            return;
        }
        $t0 = microtime(true);
        try {
            $sys = Snmp::get(
                (string)$cfg['host'],
                (string)$cfg['community'],
                [Snmp::OID_SYS_NAME, Snmp::OID_SYS_UPTIME],
                (int)$cfg['port'],
                (int)$cfg['timeout_ms']
            );
            $block['status'] = 'online';
            $block['hostname'] = is_string($sys[Snmp::OID_SYS_NAME] ?? null) ? $sys[Snmp::OID_SYS_NAME] : null;
            $ticks = is_int($sys[Snmp::OID_SYS_UPTIME] ?? null) ? $sys[Snmp::OID_SYS_UPTIME] : 0;
            $block['uptime_sec'] = (int)round($ticks / 100);
            $block['latency_ms'] = (int)round((microtime(true) - $t0) * 1000);

            $descr = Snmp::walkColumn((string)$cfg['host'], (string)$cfg['community'], Snmp::ROOT_IF_DESCR, (int)$cfg['port'], (int)$cfg['timeout_ms']);
            $oper  = Snmp::walkColumn((string)$cfg['host'], (string)$cfg['community'], Snmp::ROOT_IF_OPER, (int)$cfg['port'], (int)$cfg['timeout_ms']);
            $in    = Snmp::walkColumn((string)$cfg['host'], (string)$cfg['community'], Snmp::ROOT_IF_IN, (int)$cfg['port'], (int)$cfg['timeout_ms']);
            $out   = Snmp::walkColumn((string)$cfg['host'], (string)$cfg['community'], Snmp::ROOT_IF_OUT, (int)$cfg['port'], (int)$cfg['timeout_ms']);
            $speed = [];
            try {
                $speed = Snmp::walkColumn((string)$cfg['host'], (string)$cfg['community'], Snmp::ROOT_IF_SPEED, (int)$cfg['port'], (int)$cfg['timeout_ms']);
            } catch (Throwable) {
            }

            $now = microtime(true);
            $prev = Repo::metric('snmp_counters'); // ['ts'=>, 'in'=>{idx:cnt}, 'out'=>{idx:cnt}]
            $ifaces = [];
            foreach ($descr as $idx => $name) {
                $rx = isset($in[$idx]) && is_int($in[$idx]) ? $in[$idx] : null;
                $tx = isset($out[$idx]) && is_int($out[$idx]) ? $out[$idx] : null;
                $rxBps = null;
                $txBps = null;
                if ($rx !== null && $tx !== null && is_array($prev) && isset($prev['ts']) && $now - (float)$prev['ts'] > 0.8) {
                    $dt = $now - (float)$prev['ts'];
                    $pin = (int)($prev['in'][$idx] ?? -1);
                    $pout = (int)($prev['out'][$idx] ?? -1);
                    if ($pin >= 0 && $rx >= $pin) {
                        $delta = $rx - $pin;
                        // 32-bit counter wrap
                        if ($delta < 0) {
                            $delta += 4294967296;
                        }
                        $rxBps = (int)round($delta / $dt);
                    }
                    if ($pout >= 0 && $tx >= $pout) {
                        $delta = $tx - $pout;
                        if ($delta < 0) {
                            $delta += 4294967296;
                        }
                        $txBps = (int)round($delta / $dt);
                    }
                }
                $ifaces[] = [
                    'index' => (string)$idx,
                    'name'  => (string)$name,
                    'oper'  => is_int($oper[$idx] ?? null) ? ((int)$oper[$idx] === 1 ? 'up' : 'down') : null,
                    'rx_bps'=> $rxBps,
                    'tx_bps'=> $txBps,
                    'mbps'  => is_int($speed[$idx] ?? null) ? (int)$speed[$idx] : null,
                    'rx_bytes_total' => $rx,
                ];
            }
            $block['ifaces'] = $ifaces;
            Repo::setMetric('snmp_counters', ['ts' => $now, 'in' => $in, 'out' => $out]);

            if (Repo::metric('snmp_status') !== 'online') {
                Repo::logEvent('snmp', 'info', "SNMP agent online ({$block['hostname']})");
            }
            Repo::setMetric('snmp_status', 'online');
        } catch (Throwable $e) {
            $block['status'] = 'offline';
            $block['error'] = $e->getMessage();
            if (Repo::metric('snmp_status') === 'online') {
                Repo::logEvent('snmp', 'warn', 'SNMP agent unreachable: ' . $e->getMessage());
            }
            Repo::setMetric('snmp_status', 'offline');
            Repo::setMetric('snmp_counters', null);
        }
        $snap['pc']['snmp'] = $block;
    }

    // ------------------------------------------------------------- misc

    private static function timecodeToSeconds(string $tc): ?int
    {
        if (preg_match('/^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/', $tc, $m)) {
            $h = (int)($m[1] ?? 0);
            $m_ = (int)$m[2];
            $s = (int)round((float)$m[3]);
            return $h * 3600 + $m_ * 60 + $s;
        }
        return null;
    }

    public static function emptySnapshot(string $obsError = null): array
    {
        return [
            'now'     => time(),
            'obs'     => [
                'status' => 'disconnected',
                'error'  => $obsError ?? 'Not polled yet — connect to refresh.',
                'host'   => Repo::settings()['obs']['host'],
                'port'   => Repo::settings()['obs']['port'],
                'version'=> null,
                'scenes' => [],
                'current'=> null,
                'runtime'=> null,
                'mutes'  => [],
            ],
            'pc'      => ['snmp' => ['enabled' => false, 'status' => 'unconfigured', 'hostname' => null, 'uptime_sec' => null, 'latency_ms' => null, 'ifaces' => []]],
            'ingests' => [],
            'events'  => [],
        ];
    }

    // ------------------------------------------------------------- WoL

    /** Advance the honest WoL state machine; called on each ?api=wol poll. */
    public static function wolTick(): array
    {
        $log = Repo::wolLatest();
        if (!$log) {
            return ['status' => 'idle', 'started_at' => null, 'finished_at' => null, 'error' => null, 'packets' => 0, 'target_mac' => null];
        }
        $settings = Repo::settings()['wol'];
        $deadline = (int)$log['started_at'] + ((int)$settings['timeout_ms'] / 1000);
        $state = (string)$log['status'];

        if ($state === 'waiting') {
            $reachable = self::pcReachable();
            if ($reachable) {
                Repo::wolUpdate((int)$log['id'], ['status' => 'reachable']);
                Repo::logEvent('wol', 'info', 'PC is reachable — wake confirmed.');
                $state = 'reachable';
            } elseif (time() >= $deadline) {
                $error = 'The PC did not become reachable within ' . round((int)$settings['timeout_ms'] / 1000)
                    . ' s. The magic packet was sent, but the machine may be powered off, may not support WoL, or is not reachable from this server.';
                Repo::wolUpdate((int)$log['id'], ['status' => 'failed', 'finished_at' => time(), 'error' => $error]);
                Repo::logEvent('wol', 'warn', 'Wake-on-LAN failed — PC never became reachable.');
                $state = 'failed';
            }
        } elseif ($state === 'reachable' && (time() - (int)$log['started_at']) >= 4) {
            Repo::wolUpdate((int)$log['id'], ['status' => 'online', 'finished_at' => time()]);
            $state = 'online';
        }

        $log = Repo::wolLatest() ?? $log;
        return [
            'status'     => $state,
            'started_at' => (int)$log['started_at'],
            'finished_at'=> $log['finished_at'] !== null ? (int)$log['finished_at'] : null,
            'error'      => $log['error'],
            'packets'    => (int)$log['packets'],
            'target_mac' => $log['mac'],
            'deadline'   => $deadline,
        ];
    }

    /**
     * SaveSourceScreenshot with graceful obs-websocket version handling:
     *  - OBS 28–30 accepts the request without imageFilePath,
     *  - OBS 31+ (obs-websocket 5.5) REQUIRES it — a path on the PC where OBS
     *    may write the temp file. We auto-probe known-safe locations and
     *    remember which one worked; the user can override it in Settings
     *    (obs.screenshot_path) at any time.
     *
     * @return array{ok: bool, error: ?string}
     */
    private static function captureScreenshot(ObsWebSocket $obs, string $scene): array
    {
        $userPath = trim((string)(Repo::settings()['obs']['screenshot_path'] ?? ''));
        $remembered = Repo::metric('obs_preview_path'); // 'none' | 'win' | 'tmp' | null

        if ($userPath !== '') {
            $candidates = [$userPath];
        } else {
            $candidates = match ($remembered) {
                'none' => [null],
                'win'  => ['C:/Users/Public/irl-preview.jpg'],
                'tmp'  => ['/tmp/irl-preview.jpg'],
                default => [null, 'C:/Users/Public/irl-preview.jpg', '/tmp/irl-preview.jpg'],
            };
        }

        $lastError = null;
        foreach ($candidates as $path) {
            $req = [
                'sourceName'              => $scene,
                'imageFormat'             => 'jpeg',
                'imageWidth'              => 960,
                'imageHeight'             => 540,
                'imageCompressionQuality' => 70,
            ];
            if ($path !== null) {
                $req['imageFilePath'] = $path;
            }
            try {
                $res = $obs->call('SaveSourceScreenshot', $req, 6.0);
                $dataUri = (string)($res['imageData'] ?? '');
                if (str_starts_with($dataUri, 'data:image/jpeg;base64,')) {
                    file_put_contents(Config::cacheDir() . '/preview.jpg', base64_decode(substr($dataUri, 23)));
                    if ($userPath !== '') {
                        Repo::setMetric('obs_preview_path', 'user');
                    } elseif ($path === null) {
                        Repo::setMetric('obs_preview_path', 'none');
                    } elseif (str_starts_with((string)$path, 'C:/Users/Public')) {
                        Repo::setMetric('obs_preview_path', 'win');
                    } else {
                        Repo::setMetric('obs_preview_path', 'tmp');
                    }
                    return ['ok' => true, 'error' => null];
                }
                // OBS wrote the file PC-side but returned no image data
                $lastError = 'OBS saved the screenshot PC-side' . ($path !== null ? " ($path)" : '')
                    . ' but did not return the image data. Set a writable screenshot path in Settings -> OBS WebSocket.';
            } catch (ObsRequestException $e) {
                $lastError = $e;
                continue; // e.g. "missing the imageFilePath field" — try the next candidate
            } catch (ObsException $e) {
                return ['ok' => false, 'error' => $e->getMessage()];
            } catch (Throwable $e) {
                return ['ok' => false, 'error' => $e->getMessage()];
            }
        }

        $msg = $lastError instanceof Throwable ? $lastError->getMessage() : (string)$lastError;
        if (str_contains($msg, 'imageFilePath')) {
            $msg .= ' — Your obs-websocket version requires a writable temp path on the streaming PC. '
                . 'Set it in Settings -> OBS WebSocket ("Screenshot temp path"), e.g. C:/Users/Public/irl-preview.jpg or /tmp/irl-preview.jpg.';
        }
        return ['ok' => false, 'error' => $msg];
    }

    /** Run a closure inside one short-lived OBS WebSocket session. */
    public static function withObs(callable $fn): array
    {
        $s = Repo::settings()['obs'];
        $obs = new ObsWebSocket();
        try {
            $obs->connect($s['host'], (int)$s['port'], $s['password']);
            $result = $fn($obs);
            return is_array($result) ? $result : ['ok' => true];
        } catch (ObsException $e) {
            return ['ok' => false, 'error' => $e->getMessage()];
        } catch (Throwable $e) {
            return ['ok' => false, 'error' => $e->getMessage()];
        } finally {
            $obs->close();
        }
    }

    private static function pcReachable(): bool
    {
        $settings = Repo::settings();
        $wol = $settings['wol'];
        if ((string)$wol['check_host'] !== '' && (int)$wol['check_port'] > 0) {
            return WakeOnLan::tcpReachable((string)$wol['check_host'], (int)$wol['check_port'], 1.2);
        }
        if ($settings['snmp']['enabled'] && trim((string)$settings['snmp']['host']) !== '') {
            try {
                Snmp::get((string)$settings['snmp']['host'], (string)$settings['snmp']['community'], [Snmp::OID_SYS_NAME], (int)$settings['snmp']['port'], 1200);
                return true;
            } catch (Throwable) {
                return false;
            }
        }
        // fall back to the OBS WebSocket port if configured
        if (trim((string)$settings['obs']['host']) !== '') {
            return WakeOnLan::tcpReachable((string)$settings['obs']['host'], (int)$settings['obs']['port'], 1.2);
        }
        return false;
    }
}
