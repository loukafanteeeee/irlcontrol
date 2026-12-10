<?php
declare(strict_types=1);

final class Config
{
    private static ?array $cfg = null;

    public static function get(string $key): mixed
    {
        if (self::$cfg === null) {
            $path = dirname(__DIR__) . '/config.php';
            $cfg = [];
            if (is_file($path)) {
                $loaded = require $path;
                if (is_array($loaded)) {
                    $cfg = $loaded;
                }
            }
            // Serverless hosts (e.g. Vercel): configuration via environment
            // variables, optional config.php. Env wins over file values.
            if ($key === 'db') {
                $env = static function (string $name, mixed $fallback = null): mixed {
                    $v = getenv($name);
                    return ($v === false || $v === '') ? $fallback : $v;
                };
                $db = $cfg['db'] ?? [];
                foreach ([
                    'host' => 'IRL_DB_HOST',
                    'port' => 'IRL_DB_PORT',
                    'name' => 'IRL_DB_NAME',
                    'user' => 'IRL_DB_USER',
                    'pass' => 'IRL_DB_PASS',
                ] as $field => $envName) {
                    $v = $env($envName);
                    if ($v !== null) {
                        $db[$field] = $field === 'port' ? (int)$v : $v;
                    }
                }
                $db['ssl'] = $env('IRL_DB_SSL', '0') === '1' || ($db['ssl'] ?? false) === true;
                $cfg['db'] = $db;
            }
            self::$cfg = $cfg;
        }
        return self::$cfg[$key] ?? null;
    }

    public static function dataDir(): string
    {
        $env = getenv('IRLCONTROL_DATA_DIR');
        if ($env !== false && $env !== '') {
            $dir = $env;
        } elseif (getenv('VERCEL') !== false) {
            // Vercel functions have a read-only filesystem except /tmp
            $dir = sys_get_temp_dir() . '/irlcontrol-data';
        } else {
            $dir = (string)self::get('data_dir');
        }
        if (!is_dir($dir)) {
            @mkdir($dir, 0775, true);
        }
        return $dir;
    }

    public static function cacheDir(): string
    {
        $dir = self::dataDir() . '/cache';
        if (!is_dir($dir)) {
            @mkdir($dir, 0775, true);
        }
        return $dir;
    }

    public static function uploadsDir(): string
    {
        $dir = self::dataDir() . '/uploads';
        if (!is_dir($dir)) {
            @mkdir($dir, 0775, true);
        }
        return $dir;
    }
}
