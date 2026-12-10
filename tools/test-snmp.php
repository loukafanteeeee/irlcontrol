<?php
/** CLI probe: read MIB-II data from a device via the pure-PHP SNMP client.
 *  Usage: php tools/test-snmp.php <host> [community] [port]
 */
declare(strict_types=1);
require dirname(__DIR__) . '/src/bootstrap.php';

$host = $argv[1] ?? '';
$community = $argv[2] ?? 'public';
$port = (int)($argv[3] ?? 161);

if ($host === '') {
    fwrite(STDERR, "Usage: php tools/test-snmp.php <host> [community] [port]\n");
    exit(1);
}

try {
    $t0 = microtime(true);
    $sys = Snmp::get($host, $community, [Snmp::OID_SYS_DESCR, Snmp::OID_SYS_NAME, Snmp::OID_SYS_UPTIME], $port, 1500);
    $ms = (int)round((microtime(true) - $t0) * 1000);
    echo "sysName:   " . ($sys[Snmp::OID_SYS_NAME] ?? '?') . "\n";
    echo "sysDescr:  " . ($sys[Snmp::OID_SYS_DESCR] ?? '?') . "\n";
    echo "sysUpTime: " . ($sys[Snmp::OID_SYS_UPTIME] ?? 0) . " ticks (" . round(((int)$sys[Snmp::OID_SYS_UPTIME] ?? 0) / 100) . " s)\n";
    echo "RTT: {$ms} ms\n";

    $descr = Snmp::walkColumn($host, $community, Snmp::ROOT_IF_DESCR, $port, 1500);
    $oper  = Snmp::walkColumn($host, $community, Snmp::ROOT_IF_OPER, $port, 1500);
    $in    = Snmp::walkColumn($host, $community, Snmp::ROOT_IF_IN, $port, 1500);
    $out   = Snmp::walkColumn($host, $community, Snmp::ROOT_IF_OUT, $port, 1500);
    echo "Interfaces (" . count($descr) . "):\n";
    foreach ($descr as $idx => $name) {
        printf(
            "  #%-3s %-28s oper=%-5s in=%s out=%s\n",
            (string)$idx,
            (string)$name,
            ((int)($oper[$idx] ?? 2) === 1 ? 'up' : 'down'),
            (string)($in[$idx] ?? '?'),
            (string)($out[$idx] ?? '?')
        );
    }
} catch (Throwable $e) {
    fwrite(STDERR, 'FAILED: ' . $e->getMessage() . "\n");
    exit(1);
}
