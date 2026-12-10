<?php
/**
 * DB connection diagnostic for InfinityFree.
 *
 * Usage:
 *   1. Upload this file as  htdocs/dbdiag.php  (FTP, beside index.php).
 *   2. Open  https://your-subdomain/dbdiag.php  in the browser.
 *   3. Read the output, then DELETE the file from htdocs.
 *
 * It loads the same config.php the app uses (account root, one level above
 * htdocs) and tests the three layers separately, so the failing layer is
 * unambiguous:
 *   DNS  — hostname doesn't exist even on InfinityFree's network => wrong sqlXXX host
 *   TCP  — host resolves but port refuses => wrong server or platform issue
 *   PDO  — TCP fine but login fails => wrong user/password/db name
 * Never prints the password, only its length.
 */
header('Content-Type: text/plain; charset=utf-8');

$cfgFile = dirname(__DIR__) . '/config.php';
if (!is_file($cfgFile)) {
    echo "config.php NOT FOUND at: $cfgFile\n";
    echo "It must sit in the ACCOUNT ROOT (the folder that CONTAINS htdocs/).\n";
    exit;
}
$c    = require $cfgFile;
$db   = $c['db'];
$port = (int)($db['port'] ?? 3306);

printf("config.php   : %s\n", realpath($cfgFile));
printf("host         : %s\n", $db['host']);
printf("database     : %s\n", $db['name']);
printf("user         : %s\n", $db['user']);
printf("password len : %d chars\n\n", strlen((string)$db['pass']));

// 1) DNS — resolves only inside InfinityFree's network, that's expected.
if (filter_var($db['host'], FILTER_VALIDATE_IP)) {
    echo "DNS: skipped — host is already an IP ($db[host])\n";
} else {
    $ip = gethostbyname($db['host']);
    if ($ip === $db['host']) {
        echo "DNS: FAILED — hostname does not resolve. The sqlXXX host is WRONG for this account.\n";
        echo "     Copy the exact host from the control panel: MySQL Databases page.\n\n";
    } else {
        echo "DNS: OK -> $ip\n";
    }
}

// 2) TCP — is anything listening on 3306 on that host?
$err = 0; $msg = '';
$fp  = @fsockopen($db['host'], $port, $err, $msg, 10);
if ($fp) {
    echo "TCP: OK — port $port reachable.\n";
    fclose($fp);
} else {
    echo "TCP: FAILED — ($err) $msg\n";
    echo "     Host resolves but refuses connections: wrong server for this account,\n";
    echo "     or an internal platform problem (contact InfinityFree support).\n";
    echo "     You can also try the cluster alias: same number at byetcluster.com\n";
    echo "     (e.g. sql211.infinityfree.com -> sql211.byetcluster.com).\n\n";
}

// 3) PDO — full login + schema check, exactly like the app does.
try {
    $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=%s',
        $db['host'], $port, $db['name'], $db['charset'] ?? 'utf8mb4');
    $p = new PDO($dsn, $db['user'], $db['pass'], [
        PDO::ATTR_ERRMODE  => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_TIMEOUT  => 10,
    ]);
    echo "PDO: OK — server " . $p->query('SELECT VERSION()')->fetchColumn() . "\n";
    $st = $p->prepare('SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = ?');
    $st->execute([$db['name']]);
    printf("Tables in %s: %d\n", $db['name'], (int)$st->fetchColumn());
    echo "\nALL GOOD — open /setup in the browser and create the admin account.\n";
} catch (Throwable $e) {
    echo "PDO: FAILED — " . $e->getMessage() . "\n";
    if (str_contains($e->getMessage(), '1045') || str_contains($e->getMessage(), 'Access denied')) {
        echo "     => Credentials rejected. Copy the password EXACTLY from the\n";
        echo "        'MySQL Connection Details' page (it can differ from your account\n";
        echo "        password; the copy button sometimes adds a trailing space).\n";
    } elseif (str_contains($e->getMessage(), '1049') || str_contains($e->getMessage(), 'Unknown database')) {
        echo "     => Database name wrong — create it on the MySQL Databases page and\n";
        echo "        use the full name shown there (if0_XXXXXX_suffix).\n";
    }
}

echo "\nPHP " . PHP_VERSION . ' — pdo_mysql: ' . (extension_loaded('pdo_mysql') ? 'yes' : 'MISSING') . "\n";
echo "DELETE this file after use.\n";
