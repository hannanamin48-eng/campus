
SET @schema_name = DATABASE();

SET @sql = IF(
  EXISTS(
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @schema_name
      AND TABLE_NAME = 'email_notifications'
      AND COLUMN_NAME = 'delegate_id'
  ),
  'SELECT 1',
  'ALTER TABLE email_notifications ADD COLUMN delegate_id INT NULL AFTER event_id'
);
PREPARE auth_stmt FROM @sql;
EXECUTE auth_stmt;
DEALLOCATE PREPARE auth_stmt;

SET @sql = IF(
  EXISTS(
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = @schema_name
      AND TABLE_NAME = 'email_notifications'
      AND INDEX_NAME = 'idx_email_notifications_delegate'
  ),
  'SELECT 1',
  'ALTER TABLE email_notifications ADD INDEX idx_email_notifications_delegate (delegate_id)'
);
PREPARE auth_stmt FROM @sql;
EXECUTE auth_stmt;
DEALLOCATE PREPARE auth_stmt;

SET @sql = IF(
  EXISTS(
    SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA = @schema_name
      AND TABLE_NAME = 'email_notifications'
      AND CONSTRAINT_NAME = 'fk_email_notifications_delegate'
      AND CONSTRAINT_TYPE = 'FOREIGN KEY'
  ),
  'SELECT 1',
  'ALTER TABLE email_notifications ADD CONSTRAINT fk_email_notifications_delegate FOREIGN KEY (delegate_id) REFERENCES delegates(id) ON DELETE SET NULL'
);
PREPARE auth_stmt FROM @sql;
EXECUTE auth_stmt;
DEALLOCATE PREPARE auth_stmt;

SET @sql = IF(
  EXISTS(
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @schema_name
      AND TABLE_NAME = 'email_notifications'
      AND COLUMN_NAME = 'type'
  ),
  'SELECT 1',
  "ALTER TABLE email_notifications ADD COLUMN type ENUM('confirmation','reminder') NOT NULL DEFAULT 'confirmation' AFTER delegate_id"
);
PREPARE auth_stmt FROM @sql;
EXECUTE auth_stmt;
DEALLOCATE PREPARE auth_stmt;

UPDATE email_notifications
SET type = 'reminder'
WHERE type = 'confirmation'
  AND (
    LOWER(COALESCE(template, '')) LIKE '%reminder%'
    OR LOWER(COALESCE(subject, '')) LIKE '%reminder%'
  );

ALTER TABLE email_notifications
  MODIFY COLUMN type ENUM('confirmation','reminder') NOT NULL DEFAULT 'confirmation';

SET @sql = IF(
  EXISTS(
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @schema_name
      AND TABLE_NAME = 'email_notifications'
      AND COLUMN_NAME = 'sent_at'
  ),
  'SELECT 1',
  'ALTER TABLE email_notifications ADD COLUMN sent_at TIMESTAMP NULL AFTER status'
);
PREPARE auth_stmt FROM @sql;
EXECUTE auth_stmt;
DEALLOCATE PREPARE auth_stmt;

UPDATE email_notifications
SET sent_at = created_at
WHERE sent_at IS NULL
  AND created_at IS NOT NULL;

ALTER TABLE email_notifications
  MODIFY COLUMN sent_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  MODIFY COLUMN subject VARCHAR(190) NULL DEFAULT NULL,
  MODIFY COLUMN driver VARCHAR(20) NULL DEFAULT NULL,
  MODIFY COLUMN created_at DATETIME NULL DEFAULT CURRENT_TIMESTAMP;
