<?php
/**
 * IRLControl configuration — copy this file to config.php and edit it.
 * config.php holds only infrastructure credentials (database + paths).
 * Everything else (OBS WebSocket, SNMP, WoL, …) is configured in the web UI
 * and stored in the database — never in this file.
 */
return [
    'db' => [
        'host'    => '127.0.0.1',
        'port'    => 3306,
        'name'    => 'irlcontrol',
        'user'    => 'irlcontrol',
        'pass'    => 'CHANGE_ME',
        'charset' => 'utf8mb4',
    ],
    // Writable directory for cache, uploaded files and runtime state.
    // Keep it OUTSIDE the document root in production.
    'data_dir' => __DIR__ . '/data',

    // OPTIONAL server-side hook (runs on the HOSTED SERVER, never on the PC):
    // command executed when the dashboard "Fix" button is pressed, e.g.
    //   'ssh pc@yourpc.tailnet.xyz "systemctl restart ingest-restream"'
    // Leave empty to disable the Fix button honestly.
    'fix_command' => '',
];
