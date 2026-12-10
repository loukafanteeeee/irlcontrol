<?php
declare(strict_types=1);

/**
 * Database-backed session storage + authentication.
 * All state lives on the hosted MySQL server — nothing on the streaming PC.
 */
final class Auth
{
    public static function boot(): void
    {
        if (session_status() === PHP_SESSION_ACTIVE) {
            return;
        }
        ini_set('session.use_strict_mode', '1');
        ini_set('session.use_only_cookies', '1');
        session_set_save_handler(new AuthSessionHandler(), true);
        session_name('IRLSESS');
        session_set_cookie_params([
            'lifetime' => 7 * 24 * 3600,
            'path'     => '/',
            'httponly' => true,
            'samesite' => 'Strict',
            'secure'   => (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
                || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https'),
        ]);
        session_start();
    }

    public static function usersExist(): bool
    {
        try {
            return (int)Db::one('SELECT COUNT(*) AS c FROM users')['c'] > 0;
        } catch (Throwable) {
            return false; // schema not installed yet → setup flow handles it
        }
    }

    /** @return string[] list of validation errors (empty = success) */
    public static function setup(string $username, string $password, string $confirm): array
    {
        $errors = [];
        if (self::usersExist()) {
            $errors[] = 'Setup already completed — please sign in.';
        }
        if (!preg_match('/^[a-zA-Z0-9_.-]{3,32}$/', $username)) {
            $errors[] = 'Username must be 3–32 characters (letters, digits, . _ -).';
        }
        if (strlen($password) < 8) {
            $errors[] = 'Password must be at least 8 characters.';
        }
        if ($password !== $confirm) {
            $errors[] = 'Passwords do not match.';
        }
        if ($errors) {
            return $errors;
        }
        Db::insert(
            'INSERT INTO users (username, password_hash, created_at) VALUES (?,?,?)',
            [$username, password_hash($password, PASSWORD_DEFAULT), time()]
        );
        self::logEvent('auth', 'info', 'Admin account created');
        return [];
    }

    public static function login(string $username, string $password): bool
    {
        $user = Db::one('SELECT * FROM users WHERE username = ?', [$username]);
        if (!$user || !password_verify($password, $user['password_hash'])) {
            return false;
        }
        session_regenerate_id(true);
        $_SESSION['uid'] = (int)$user['id'];
        $_SESSION['username'] = $user['username'];
        self::logEvent('auth', 'info', 'Login: ' . $user['username']);
        return true;
    }

    public static function logout(): void
    {
        $_SESSION = [];
        session_destroy();
    }

    public static function user(): ?array
    {
        if (empty($_SESSION['uid'])) {
            return null;
        }
        return ['id' => (int)$_SESSION['uid'], 'username' => (string)($_SESSION['username'] ?? 'admin')];
    }

    public static function changePassword(string $current, string $new, string $confirm): array
    {
        $u = self::user();
        if (!$u) {
            return ['Not signed in.'];
        }
        $row = Db::one('SELECT * FROM users WHERE id = ?', [$u['id']]);
        if (!$row || !password_verify($current, $row['password_hash'])) {
            return ['Current password is wrong.'];
        }
        if (strlen($new) < 8) {
            return ['New password must be at least 8 characters.'];
        }
        if ($new !== $confirm) {
            return ['Passwords do not match.'];
        }
        Db::run('UPDATE users SET password_hash = ? WHERE id = ?', [password_hash($new, PASSWORD_DEFAULT), $u['id']]);
        self::logEvent('auth', 'info', 'Password changed');
        return [];
    }

    public static function csrfToken(): string
    {
        if (empty($_SESSION['csrf'])) {
            $_SESSION['csrf'] = bin2hex(random_bytes(24));
        }
        return $_SESSION['csrf'];
    }

    public static function checkCsrf(?string $token): bool
    {
        return is_string($token) && !empty($_SESSION['csrf']) && hash_equals($_SESSION['csrf'], $token);
    }

    public static function loginRateLimited(string $ip): bool
    {
        $since = time() - 600;
        Db::run('DELETE FROM login_attempts WHERE ts < ?', [$since - 3600]);
        $count = (int)Db::one('SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ? AND ts > ?', [$ip, $since])['c'];
        return $count >= 8;
    }

    public static function recordAttempt(string $ip): void
    {
        Db::run('INSERT INTO login_attempts (ip, ts) VALUES (?,?)', [$ip, time()]);
    }

    public static function logEvent(string $kind, string $level, string $message): void
    {
        try {
            Db::insert('INSERT INTO events (ts, kind, level, message) VALUES (?,?,?,?)', [time(), $kind, $level, mb_substr($message, 0, 480)]);
        } catch (Throwable) {
            /* never break a request because of logging */
        }
    }
}

/**
 * MySQL session store (satisfies the "database hosted remotely" requirement).
 */
final class AuthSessionHandler implements SessionHandlerInterface
{
    public function open(string $path, string $name): bool { return true; }
    public function close(): bool { return true; }

    public function read(string $id): string|false
    {
        try {
            $row = Db::one('SELECT data FROM sessions WHERE id = ?', [$id]);
            return $row ? (string)$row['data'] : '';
        } catch (Throwable) {
            return '';
        }
    }

    public function write(string $id, string $data): bool
    {
        try {
            $uid = $_SESSION['uid'] ?? null;
            Db::run(
                'INSERT INTO sessions (id, user_id, data, updated_at) VALUES (?,?,?,?)
                 ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), data = VALUES(data), updated_at = VALUES(updated_at)',
                [$id, $uid !== null ? (int)$uid : null, $data, time()]
            );
            return true;
        } catch (Throwable) {
            return false;
        }
    }

    public function destroy(string $id): bool
    {
        try {
            Db::run('DELETE FROM sessions WHERE id = ?', [$id]);
            return true;
        } catch (Throwable) {
            return false;
        }
    }

    public function gc(int $max_lifetime): int|false
    {
        try {
            return Db::run('DELETE FROM sessions WHERE updated_at < ?', [time() - $max_lifetime]);
        } catch (Throwable) {
            return false;
        }
    }
}
