-- IRLControl — one-shot install for InfinityFree phpMyAdmin.
-- 1. Client area → Hosting → phpMyAdmin → select database if0_43542952_irlcontrol
-- 2. SQL tab → paste this whole file → Go
-- Admin login:  admin / IRL-27d082b732   (change the password in Settings afterwards!)

-- IRLControl — MySQL schema (MariaDB/MySQL 8 compatible)
-- Imported automatically on first-run setup, or manually:
--   mysql -u irlcontrol -p irlcontrol < sql/schema.sql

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
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS login_attempts (
  ip VARCHAR(45)  NOT NULL,
  ts INT UNSIGNED NOT NULL,
  KEY k_attempts (ip, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO users (username, password_hash, created_at)
VALUES ('admin', '$2y$12$uzxXy6wP6t60tLDhj.yR0e2o6H726hZhyr9CJ6pbUk3N23rl3EqTe', UNIX_TIMESTAMP());
