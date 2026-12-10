/**
 * MySQL layer — mysql2 pool + the thin Db helpers the PHP original had.
 * The schema is inlined as a string so the serverless bundle has no runtime
 * file dependencies. Same tables as the PHP app, with one addition:
 * files.content (LONGBLOB) — uploaded files live IN the database because the
 * Vercel filesystem is ephemeral.
 */
import mysql from 'mysql2/promise';
import config from './config.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  username      VARCHAR(64)  NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  created_at    INT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sessions (
  id         CHAR(64)     NOT NULL,
  user_id    INT UNSIGNED NULL,
  data       MEDIUMBLOB   NOT NULL,
  updated_at INT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY k_sessions_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS settings (
  skey   VARCHAR(64) NOT NULL,
  svalue LONGTEXT    NOT NULL,
  PRIMARY KEY (skey)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ingests (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  position     INT UNSIGNED NOT NULL DEFAULT 0,
  name         VARCHAR(64)  NOT NULL,
  type         ENUM('obs','interface','rtmp') NOT NULL DEFAULT 'obs',
  iface        VARCHAR(120) NULL,
  stats_url    VARCHAR(500) NULL,
  stream_name  VARCHAR(120) NULL,
  warn_kbps    INT UNSIGNED NOT NULL DEFAULT 1500,
  offline_kbps INT UNSIGNED NOT NULL DEFAULT 300,
  mute_input   VARCHAR(120) NULL,
  PRIMARY KEY (id),
  KEY k_ingests_pos (position)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ingest_samples (
  id        BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ingest_id INT UNSIGNED    NOT NULL,
  ts        INT UNSIGNED    NOT NULL,
  bitrate   INT NULL,
  rx        INT NULL,
  tx        INT NULL,
  status    VARCHAR(16)     NOT NULL,
  PRIMARY KEY (id),
  KEY k_samples_ingest (ingest_id, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS metrics (
  mkey   VARCHAR(64) NOT NULL,
  mvalue LONGTEXT    NOT NULL,
  PRIMARY KEY (mkey)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS events (
  id      BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ts      INT UNSIGNED    NOT NULL,
  kind    VARCHAR(24)     NOT NULL,
  level   ENUM('info','warn','error') NOT NULL DEFAULT 'info',
  message VARCHAR(500)    NOT NULL,
  PRIMARY KEY (id),
  KEY k_events_ts (ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS wol_log (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  started_at INT UNSIGNED    NOT NULL,
  finished_at INT NULL,
  mac        VARCHAR(32)     NOT NULL,
  packets    INT UNSIGNED    NOT NULL DEFAULT 0,
  status     VARCHAR(16)     NOT NULL DEFAULT 'waiting',
  error      VARCHAR(500)    NULL,
  PRIMARY KEY (id),
  KEY k_wol_started (started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS files (
  id          CHAR(16)     NOT NULL,
  orig_name   VARCHAR(255) NOT NULL,
  stored_name VARCHAR(64)  NOT NULL,
  size        BIGINT UNSIGNED NOT NULL,
  mime        VARCHAR(120) NOT NULL,
  sha256      CHAR(64)     NOT NULL,
  uploaded_at INT UNSIGNED NOT NULL,
  content     LONGBLOB     NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
`;

const g = globalThis;

export function getPool() {
    if (!g.__irlPool) {
        const { host, port, name, user, pass, charset } = config.db;
        g.__irlPool = mysql.createPool({
            host,
            port,
            user,
            password: pass,
            database: name,
            charset,
            connectionLimit: 5,
            waitForConnections: true,
            enableKeepAlive: true,
            keepAliveInitialDelay: 10000,
        });
    }
    return g.__irlPool;
}

export async function one(sql, args = []) {
    const [rows] = await getPool().query(sql, args);
    return rows.length ? rows[0] : null;
}

export async function all(sql, args = []) {
    const [rows] = await getPool().query(sql, args);
    return rows;
}

export async function run(sql, args = []) {
    const [result] = await getPool().query(sql, args);
    return result.affectedRows;
}

export async function insert(sql, args = []) {
    const [result] = await getPool().query(sql, args);
    return Number(result.insertId);
}

/**
 * Run `fn(connection)` on ONE dedicated pooled connection — required for
 * transactions and GET_LOCK advisory locks (lock ownership is per-connection).
 */
export async function withConnection(fn) {
    const conn = await getPool().getConnection();
    try {
        return await fn(conn);
    } finally {
        conn.release();
    }
}

/** MySQL advisory lock — prevents concurrent OBS/SNMP poll sessions.
 * GET_LOCK ownership is per-connection, so the dedicated connection is held
 * until unlock() releases both the lock and the connection. */
export async function lock(name, timeoutSeconds = 0) {
    const conn = await getPool().getConnection();
    try {
        const [rows] = await conn.query('SELECT GET_LOCK(?, ?) AS l', [name, timeoutSeconds]);
        if (Number(rows[0].l) === 1) {
            g.__irlLockConn = conn;
            return true;
        }
        conn.release();
        return false;
    } catch (e) {
        conn.release();
        throw e;
    }
}

export async function unlock(name) {
    const conn = g.__irlLockConn;
    if (!conn) return;
    g.__irlLockConn = null;
    try {
        await conn.query("SELECT RELEASE_LOCK('" + String(name).replace(/'/g, '') + "')");
    } catch {
        /* ignore */
    } finally {
        conn.release();
    }
}

/** Ensures the schema exists exactly once per instance — self-healing on
 * serverless cold starts. Errors are swallowed; the setup wizard surfaces
 * real connection problems with honest messages. */
export function ensureSchema() {
    if (!g.__irlSchemaPromise) {
        g.__irlSchemaPromise = installSchema().catch(() => {});
    }
    return g.__irlSchemaPromise;
}

/** First-run table creation (idempotent). Split into statements — shared
 * MySQL hosts often reject multi-statement exec calls. Also adds the
 * files.content column for databases created by the PHP original. */
export async function installSchema() {
    const sql = SCHEMA
        .split('\n')
        .filter((line) => !/^\s*--/.test(line))
        .join('\n');
    await withConnection(async (conn) => {
        for (const statement of sql
            .split(';')
            .map((s) => s.trim())
            .filter(Boolean)) {
            await conn.query(statement);
        }
        // migration: PHP-era installs have no files.content (BLOB storage is
        // how the Node version keeps files without a persistent disk)
        try {
            await conn.query('ALTER TABLE files ADD COLUMN content LONGBLOB NULL');
        } catch (e) {
            if (e?.errno !== 1060) throw e; // 1060 = duplicate column → already migrated
        }
    });
}
