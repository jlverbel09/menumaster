CREATE TABLE IF NOT EXISTS staff_login_attempts (
  ip_hash CHAR(64) NOT NULL,
  window_started_at DATETIME NOT NULL,
  failed_attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  blocked_until DATETIME NULL,
  PRIMARY KEY (ip_hash),
  KEY idx_staff_login_attempts_blocked_until (blocked_until)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
