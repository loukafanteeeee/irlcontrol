<?php
declare(strict_types=1);

/**
 * Per-ingest sampling with honest classification.
 * Sources:
 *  - 'interface': SNMP interface counters from the streaming PC (agent-free)
 *  - 'obs'      : OBS output measurements via obs-websocket
 *  - 'rtmp'     : HTTP stats endpoint (e.g. nginx-rtmp /stat) — only works if
 *                 reachable from this server; stated honestly when it is not.
 * Every value is either measured or explicitly shown as unavailable (null).
 */
final class IngestMonitor
{
    /** @return array<int, array> */
    public static function sampleAll(array $ingests, array $obs, array $snmp): array
    {
        $out = [];
        foreach ($ingests as $ing) {
            $id = (int)$ing['id'];
            $warn = (int)$ing['warn_kbps'];
            $off = (int)$ing['offline_kbps'];
            $sample = [
                'id'         => $id,
                'name'       => (string)$ing['name'],
                'type'       => (string)$ing['type'],
                'status'     => 'unavailable',
                'error'      => null,
                'bitrate_kbps' => null,
                'rx_kbps'    => null,
                'tx_kbps'    => null,
                'uptime_sec' => null,
                'last_activity' => Repo::metric('ingest_activity_' . $id),
                'detail'     => [],
                'mute_input' => (string)($ing['mute_input'] ?? ''),
                'thresholds' => ['warn' => $warn, 'offline' => $off],
                'history'    => [],
            ];

            switch ($ing['type']) {
                case 'obs':
                    self::sampleObs($sample, $obs, $warn, $off);
                    break;
                case 'interface':
                    self::sampleInterface($sample, $snmp, $warn, $off, (string)($ing['iface'] ?? ''));
                    break;
                case 'rtmp':
                    self::sampleRtmp($sample, (string)($ing['stats_url'] ?? ''), (string)($ing['stream_name'] ?? ''), $warn, $off);
                    break;
            }

            if ($sample['bitrate_kbps'] !== null && $sample['bitrate_kbps'] >= max(50, $off)) {
                Repo::setMetric('ingest_activity_' . $id, time());
                $sample['last_activity'] = time();
            }
            Repo::addSample($id, $sample['bitrate_kbps'] ?? 0, $sample['rx_kbps'], $sample['tx_kbps'], $sample['status']);
            $sample['history'] = self::history($id, 60);
            $out[] = $sample;
        }
        return $out;
    }

    private static function sampleObs(array &$s, array $obs, int $warn, int $off): void
    {
        if ($obs['status'] !== 'connected' || !is_array($obs['runtime'] ?? null)) {
            $s['error'] = 'OBS is ' . ($obs['status'] ?? 'disconnected') . ($obs['error'] ? ' — ' . $obs['error'] : '');
            return;
        }
        $rt = $obs['runtime'];
        $s['detail'] = [
            'fps'        => $rt['fps'],
            'congestion' => $rt['congestion'] !== null ? round((float)$rt['congestion'] * 100) . ' %' : null,
        ];
        if (empty($rt['stream_active'])) {
            $s['status'] = 'idle';
            return;
        }
        $s['bitrate_kbps'] = $rt['bitrate_kbps'];
        $s['uptime_sec'] = $rt['stream_duration_sec'];
        $s['status'] = self::classify($s['bitrate_kbps'], $warn, $off, treatBelowOfflineAs: 'offline');
    }

    private static function sampleInterface(array &$s, array $snmp, int $warn, int $off, string $ifaceFilter): void
    {
        if (empty($snmp['enabled'])) {
            $s['error'] = 'SNMP monitoring is disabled — enable it in Settings (agent-free, uses the OS SNMP service).';
            return;
        }
        if (($snmp['status'] ?? '') !== 'online') {
            $s['error'] = 'SNMP agent offline' . (!empty($snmp['error']) ? ' — ' . $snmp['error'] : '');
            return;
        }
        $ifaces = $snmp['ifaces'] ?? [];
        $chosen = null;
        $wantedName = strtolower(trim($ifaceFilter));
        foreach ($ifaces as $if) {
            $n = strtolower((string)$if['name']);
            if ($wantedName !== '' && ($n === $wantedName || str_contains($n, $wantedName) || str_contains($wantedName, $n))) {
                $chosen = $if;
                break;
            }
        }
        if ($chosen === null && $wantedName === '') {
            // no filter configured: pick the interface with the most incoming traffic
            $withRates = array_values(array_filter($ifaces, static fn($i) => ($i['rx_bps'] ?? null) !== null));
            if ($withRates) {
                usort($withRates, static fn($a, $b) => ($b['rx_bps'] ?? 0) <=> ($a['rx_bps'] ?? 0));
                $chosen = $withRates[0];
            } else {
                $up = array_values(array_filter($ifaces, static fn($i) => ($i['oper'] ?? '') === 'up'));
                $chosen = $up[0] ?? ($ifaces[0] ?? null);
            }
        }
        if ($chosen === null) {
            $s['status'] = 'offline';
            $s['error'] = "Interface '{$wantedName}' not found in SNMP interface table.";
            $s['detail']['available'] = implode(', ', array_column($ifaces, 'name')) ?: '—';
            return;
        }
        $s['detail'] = [
            'interface' => $chosen['name'],
            'link'      => $chosen['oper'] ?? '—',
            'total_rx'  => $chosen['rx_bytes_total'],
        ];
        $s['rx_kbps'] = $chosen['rx_bps'] !== null ? (int)round($chosen['rx_bps'] * 8 / 1000) : null;
        $s['tx_kbps'] = $chosen['tx_bps'] !== null ? (int)round($chosen['tx_bps'] * 8 / 1000) : null;
        $s['bitrate_kbps'] = $s['rx_kbps'];
        $s['status'] = self::classify($s['bitrate_kbps'], $warn, $off, treatBelowOfflineAs: 'idle');
    }

    private static function sampleRtmp(array &$s, string $statsUrl, string $streamName, int $warn, int $off): void
    {
        if ($statsUrl === '') {
            $s['error'] = 'No RTMP stats URL configured for this ingest.';
            return;
        }
        $ctx = stream_context_create(['http' => ['timeout' => 3.0, 'ignore_errors' => true]]);
        $xmlRaw = @file_get_contents($statsUrl, false, $ctx);
        if ($xmlRaw === false) {
            $s['error'] = 'Stats endpoint unreachable from the IRLControl server (NAT/firewall?) — values cannot be measured.';
            return;
        }
        $xml = @simplexml_load_string($xmlRaw);
        if ($xml === false) {
            $s['error'] = 'Stats endpoint returned malformed XML.';
            return;
        }
        $streams = [];
        foreach ($xml->xpath('//stream') ?: [] as $st) {
            $streams[] = [
                'app'    => (string)($st->xpath('ancestor::application/name')[0] ?? ''),
                'name'   => (string)$st->name,
                'active' => (string)$st->active === '1',
                'bw_in'  => is_numeric((string)$st->bw_in) ? (int)(string)$st->bw_in : null,
                'time_ms'=> is_numeric((string)$st->time) ? (int)(string)$st->time : null,
                'clients'=> is_numeric((string)$st->nclients) ? (int)(string)$st->nclients : null,
            ];
        }
        if (!$streams) {
            $s['status'] = 'offline';
            $s['error'] = 'RTMP server reports no streams.';
            return;
        }
        $chosen = null;
        if ($streamName !== '') {
            foreach ($streams as $st) {
                if ($st['name'] === $streamName || ($st['app'] . '/' . $st['name']) === $streamName) {
                    $chosen = $st;
                    break;
                }
            }
        }
        if ($chosen === null) {
            foreach ($streams as $st) {
                if ($st['active']) {
                    $chosen = $st;
                    break;
                }
            }
            $chosen = $chosen ?? $streams[0];
        }
        $s['detail'] = ['app' => $chosen['app'], 'stream' => $chosen['name'], 'clients' => $chosen['clients']];
        if (!$chosen['active']) {
            $s['status'] = 'idle';
            return;
        }
        $s['bitrate_kbps'] = $chosen['bw_in'] !== null ? (int)round($chosen['bw_in'] * 8 / 1000) : null;
        $s['uptime_sec'] = $chosen['time_ms'] !== null ? (int)round($chosen['time_ms'] / 1000) : null;
        $s['status'] = self::classify($s['bitrate_kbps'], $warn, $off, treatBelowOfflineAs: 'offline');
    }

    public static function classify(?int $kbps, int $warn, int $off, string $treatBelowOfflineAs): string
    {
        if ($kbps === null) {
            return 'unavailable';
        }
        if ($kbps >= $warn) {
            return 'online';
        }
        if ($kbps > $off) {
            return 'low';
        }
        return $treatBelowOfflineAs; // 'idle' (interface up, no stream) or 'offline' (stream stalled)
    }

    private static function history(int $ingestId, int $limit): array
    {
        $rows = Repo::recentSamples($ingestId, $limit);
        $hist = [];
        foreach ($rows as $r) {
            $hist[] = ['t' => (int)$r['ts'], 'v' => (int)$r['bitrate'], 's' => (string)$r['status']];
        }
        return $hist;
    }
}
