<?php
declare(strict_types=1);

/**
 * Stream-server stats parsers — mirror of the browser-side bridge parsers.
 * Each parser returns ['kbps' => int|null, 'detail' => array].
 *
 * Supported stats endpoints (same set as NOALBS):
 *  - belabox : BELABOX Cloud /status JSON ({ "bitrate": N } in bps)
 *  - sls     : SRT Live Server /api/v1/stats JSON
 *  - mediamtx: MediaMTX /v3/stats JSON (trackBitrates)
 *  - nginx   : NGINX-RTMP /stat XML (bw_in)
 *  - json    : any JSON endpoint with a bitrate number field
 */
final class StatsParser
{
    /** @return array{kbps: ?int, detail: array} */
    public static function parse(string $type, string $body, string $streamName = ''): array
    {
        return match ($type) {
            'nginx'    => self::nginx($body, $streamName),
            'sls'      => self::sls($body, $streamName),
            'mediamtx' => self::mediamtx($body, $streamName),
            'belabox'  => self::belabox($body),
            'json'     => self::genericJson($body),
            default    => ['kbps' => null, 'detail' => []],
        };
    }

    private static function nginx(string $body, string $streamName): array
    {
        $xml = @simplexml_load_string($body);
        if ($xml === false) {
            return ['kbps' => null, 'detail' => ['error' => 'malformed XML']];
        }
        $best = null;
        $bestName = null;
        foreach ($xml->xpath('//stream') ?: [] as $st) {
            $active = ((string)$st->active === '1') || ((string)$st->active === '');
            $bw = is_numeric((string)$st->bw_in) ? (int)(string)$st->bw_in : null;
            if ($bw === null) continue;
            $name = (string)$st->name;
            $match = $streamName !== '' && ($name === $streamName || str_contains($name, $streamName));
            if ($match) { $best = $bw; $bestName = $name; break; }
            if ($active && ($best === null || $bw > $best)) { $best = $bw; $bestName = $name; }
        }
        if ($best === null) {
            return ['kbps' => null, 'detail' => ['error' => 'no active stream in stats']];
        }
        return ['kbps' => (int)round($best * 8 / 1000), 'detail' => ['stream' => $bestName]];
    }

    private static function sls(string $body, string $streamName): array
    {
        $j = json_decode($body, true);
        $streams = $j['servers'][0]['streams'] ?? ($j['streams'] ?? null);
        if (!is_array($streams)) {
            return ['kbps' => null, 'detail' => ['error' => 'unexpected SLS stats shape']];
        }
        $best = null; $bestName = null; $bestKbps = null;
        foreach ($streams as $s) {
            if (!is_array($s)) continue;
            $name = (string)($s['name'] ?? '');
            $kbps = isset($s['kbps']) && is_numeric($s['kbps']) ? (int)$s['kbps'] : null;
            if ($kbps === null && isset($s['bitrate']) && is_numeric($s['bitrate'])) {
                $kbps = (int)round(((float)$s['bitrate']) * 8 / 1000); // SLS reports bps in some builds
            }
            $clients = (int)($s['clients'] ?? 0);
            if ($clients < 1 && $kbps === 0) continue;
            $match = $streamName !== '' && str_contains($name, $streamName);
            if ($match) { $best = $clients; $bestName = $name; $bestKbps = $kbps; break; }
            if ($kbps !== null && ($bestKbps === null || $kbps > $bestKbps)) { $best = $clients; $bestName = $name; $bestKbps = $kbps; }
        }
        if ($bestKbps === null) {
            return ['kbps' => null, 'detail' => ['error' => 'no stream with bitrate in SLS stats']];
        }
        return ['kbps' => $bestKbps, 'detail' => ['stream' => $bestName, 'clients' => $best]];
    }

    private static function mediamtx(string $body, string $streamName): array
    {
        $j = json_decode($body, true);
        $sources = $j['sources'] ?? null;
        if (!is_array($sources)) {
            return ['kbps' => null, 'detail' => ['error' => 'unexpected MediaMTX stats shape']];
        }
        $best = null; $bestName = null;
        foreach ($sources as $path => $info) {
            if (!is_array($info)) continue;
            $kbps = 0;
            foreach ((($info['trackBitrates'] ?? []) ?: []) as $tb) {
                if (is_numeric($tb)) $kbps += (int)round((float)$tb / 1000);
            }
            if (isset($info['bitrate']) && is_numeric($info['bitrate'])) {
                $kbps = max($kbps, (int)round(((float)$info['bitrate']) / 1000));
            }
            $match = $streamName !== '' && str_contains((string)$path, $streamName);
            if ($match) { $best = [$kbps, (string)$path]; break; }
            if ($kbps > 0 && ($best === null || $kbps > $best[0])) { $best = [$kbps, (string)$path]; }
        }
        if ($best === null) {
            return ['kbps' => null, 'detail' => ['error' => 'no active source in MediaMTX stats']];
        }
        return ['kbps' => $best[0], 'detail' => ['source' => $best[1]]];
    }

    private static function belabox(string $body): array
    {
        $trim = trim($body);
        if (is_numeric($trim)) {
            return ['kbps' => (int)round((float)$trim / 1000), 'detail' => []];
        }
        $j = json_decode($body, true);
        if (is_array($j)) {
            foreach (['bitrate', 'bitrate_in', 'kbps', 'bitrate_bps'] as $k) {
                if (isset($j[$k]) && is_numeric($j[$k])) {
                    $v = (int)$j[$k];
                    return ['kbps' => $k === 'bitrate_bps' ? (int)round($v * 8 / 1000) : $v, 'detail' => []];
                }
            }
        }
        return ['kbps' => null, 'detail' => ['error' => 'unrecognized BELABOX stats payload']];
    }

    private static function genericJson(string $body): array
    {
        $j = json_decode($body, true);
        if (!is_array($j)) {
            return ['kbps' => null, 'detail' => ['error' => 'endpoint did not return JSON']];
        }
        foreach (['bitrate_kbps', 'kbps', 'bitrate', 'bitrate_in', 'bitrate_bps'] as $k) {
            if (isset($j[$k]) && is_numeric($j[$k])) {
                $v = (int)$j[$k];
                return ['kbps' => $k === 'bitrate_bps' ? (int)round($v * 8 / 1000) : ($k === 'bitrate' || $k === 'bitrate_in' ? (int)round($v * 8 / 1000) : $v), 'detail' => []];
            }
        }
        return ['kbps' => null, 'detail' => ['error' => 'no bitrate field found in JSON']];
    }
}
