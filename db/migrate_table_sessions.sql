CREATE TABLE IF NOT EXISTS table_sessions (
  session_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  restaurant_id BIGINT UNSIGNED NOT NULL,
  table_id BIGINT UNSIGNED NOT NULL,
  pin_hash VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  closed_at DATETIME NULL,
  PRIMARY KEY (session_id),
  KEY idx_table_sessions_active (restaurant_id, table_id, closed_at, expires_at),
  CONSTRAINT fk_table_sessions_table
    FOREIGN KEY (restaurant_id, table_id)
    REFERENCES restaurant_tables (restaurant_id, table_id)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS table_session_tokens (
  token_hash CHAR(64) NOT NULL,
  session_id BIGINT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  PRIMARY KEY (token_hash),
  KEY idx_table_session_tokens_session (session_id, expires_at),
  CONSTRAINT fk_table_session_tokens_session
    FOREIGN KEY (session_id) REFERENCES table_sessions (session_id)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS table_session_pin_attempts (
  session_id BIGINT UNSIGNED NOT NULL,
  ip_hash CHAR(64) NOT NULL,
  window_started_at DATETIME NOT NULL,
  failed_attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  blocked_until DATETIME NULL,
  PRIMARY KEY (session_id, ip_hash),
  CONSTRAINT fk_table_session_pin_attempts_session
    FOREIGN KEY (session_id) REFERENCES table_sessions (session_id)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
