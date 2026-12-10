<?php
declare(strict_types=1);

final class Db
{
    private static ?PDO $pdo = null;

    public static function pdo(): PDO
    {
        if (self::$pdo instanceof PDO) {
            return self::$pdo;
        }
        $cfg = Config::get('db');
        $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=%s', $cfg['host'], (int)$cfg['port'], $cfg['name'], $cfg['charset'] ?? 'utf8mb4');
        $options = [
            PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES   => false,
        ];

        // Build TLS attempt list for managed MySQL endpoints (Aiven, TiDB, …):
        // 1) system CA bundle + verification, 2) TLS without CA, 3) TLS without
        // certificate verification (encrypted only). First successful wins.
        if (!empty($cfg['ssl'])) {
            $caCandidates = array_values(array_filter([
                (string)ini_get('openssl.cafile'),
                (string)ini_get('curl.cainfo'),
                is_file('/etc/ssl/certs/ca-certificates.crt') ? '/etc/ssl/certs/ca-certificates.crt' : '',
                is_file('/etc/pki/tls/certs/ca-bundle.crt') ? '/etc/pki/tls/certs/ca-bundle.crt' : '',
            ], static fn(string $p) => $p !== ''));
            $attempts = [];
            if ($caCandidates) {
                $attempts[] = [PDO::MYSQL_ATTR_SSL_CA => $caCandidates[0]];
            }
            $attempts[] = [];
            if (getenv('IRL_DB_SSL_VERIFY') !== '1') {
                $attempts[] = [PDO::MYSQL_ATTR_SSL_VERIFY_SERVER_CERT => false];
            }
        } else {
            $attempts = [[]];
        }

        $lastError = null;
        foreach ($attempts as $tlsOptions) {
            try {
                self::$pdo = new PDO($dsn, $cfg['user'], $cfg['pass'], $options + $tlsOptions);
                return self::$pdo;
            } catch (PDOException $e) {
                $lastError = $e;
            }
        }
        throw new RuntimeException('Database connection failed: ' . $lastError->getMessage(), 0, $lastError);
    }

    public static function installed(): bool
    {
        try {
            $row = self::pdo()->query("SHOW TABLES LIKE 'users'")->fetch();
            return (bool)$row;
        } catch (Throwable) {
            return false;
        }
    }

    public static function installSchema(): void
    {
        $sql = file_get_contents(dirname(__DIR__) . '/sql/schema.sql');
        if ($sql === false || trim($sql) === '') {
            throw new RuntimeException('sql/schema.sql is missing or empty');
        }
        // Shared MySQL hosts (e.g. InfinityFree) often reject multi-statement
        // exec() calls — split the file into individual statements.
        $sql = preg_replace('/^\s*--.*$/m', '', $sql) ?? $sql; // strip comment lines
        foreach (array_filter(array_map('trim', explode(';', $sql))) as $statement) {
            if ($statement !== '') {
                self::pdo()->exec($statement);
            }
        }
    }

    public static function one(string $sql, array $args = []): ?array
    {
        $st = self::pdo()->prepare($sql);
        $st->execute($args);
        $row = $st->fetch();
        return $row === false ? null : $row;
    }

    public static function all(string $sql, array $args = []): array
    {
        $st = self::pdo()->prepare($sql);
        $st->execute($args);
        return $st->fetchAll();
    }

    public static function run(string $sql, array $args = []): int
    {
        $st = self::pdo()->prepare($sql);
        $st->execute($args);
        return $st->rowCount();
    }

    public static function insert(string $sql, array $args = []): int
    {
        self::run($sql, $args);
        return (int)self::pdo()->lastInsertId();
    }

    /** MySQL advisory lock — prevents concurrent OBS/SNMP poll sessions. */
    public static function lock(string $name, int $timeoutSeconds = 0): bool
    {
        return (bool)self::pdo()->query("SELECT GET_LOCK('" . str_replace("'", '', $name) . "', $timeoutSeconds) AS l")->fetch()['l'];
    }

    public static function unlock(string $name): void
    {
        self::pdo()->query("SELECT RELEASE_LOCK('" . str_replace("'", '', $name) . "')");
    }
}
