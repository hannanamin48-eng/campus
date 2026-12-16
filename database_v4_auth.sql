ALTER TABLE users MODIFY COLUMN password VARCHAR(255) NULL;

SET @schema_name = DATABASE();
SET @sql = IF(
  EXISTS(
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @schema_name AND TABLE_NAME = 'users' AND COLUMN_NAME = 'email_verified_at'
  ),
  'SELECT 1',
  'ALTER TABLE users ADD COLUMN email_verified_at DATETIME NULL'
);
PREPARE auth_stmt FROM @sql;
EXECUTE auth_stmt;
DEALLOCATE PREPARE auth_stmt;

CREATE TABLE IF NOT EXISTS user_identities (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  provider ENUM('google') NOT NULL,
  provider_user_id VARCHAR(255) NOT NULL,
  email VARCHAR(120) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_provider_subject (provider, provider_user_id),
  UNIQUE KEY uniq_user_provider (user_id, provider),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS email_otp_challenges (
  id CHAR(36) NOT NULL PRIMARY KEY,
  email VARCHAR(120) NOT NULL,
  purpose ENUM('login','register') NOT NULL,
  user_id INT NULL,
  event_id INT NULL,
  registration_json JSON NULL,
  code_hash CHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  consumed_at DATETIME NULL,
  ip_hash CHAR(64) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_otp_email_created (email, created_at),
  KEY idx_otp_ip_created (ip_hash, created_at),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
