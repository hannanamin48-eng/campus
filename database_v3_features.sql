-- ============================================================
-- EventIntel legacy v2 -> v3 feature migration
--
-- BACK UP FIRST and run database_v2_migration.sql before this file.
-- This is a best-effort upgrade for EventIntel's legacy layout, not a
-- converter for arbitrary schemas. Prefer a fresh database.sql import
-- when the existing installation is incompatible.
--
-- The migration adds the canonical polls, networking, sponsor-package
-- and email-notification structures. It does not drop tables, delete
-- rows or remove columns. Duplicate/ambiguous networking data stops the
-- migration for manual review rather than being silently discarded.
--
-- Temporary stored-procedure helpers require appropriate stored-routine privileges.
-- ============================================================

USE eventintel;

DELIMITER $$

DROP PROCEDURE IF EXISTS _ei_mig_add_column;
DROP PROCEDURE IF EXISTS _ei_mig_add_index;
DROP PROCEDURE IF EXISTS _ei_mig_add_fk;
DROP PROCEDURE IF EXISTS _ei_mig_drop_pair_unique;
DROP PROCEDURE IF EXISTS _ei_mig_copy_network_response;
DROP PROCEDURE IF EXISTS _ei_mig_require;

CREATE PROCEDURE _ei_mig_add_column(
  IN p_table VARCHAR(64),
  IN p_column VARCHAR(64),
  IN p_definition VARCHAR(255)
)
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND COLUMN_NAME = p_column
  ) THEN
    SET @ei_sql = CONCAT('ALTER TABLE `', p_table, '` ADD COLUMN `', p_column, '` ', p_definition);
    PREPARE ei_stmt FROM @ei_sql;
    EXECUTE ei_stmt;
    DEALLOCATE PREPARE ei_stmt;
  END IF;
END$$

CREATE PROCEDURE _ei_mig_add_index(
  IN p_table VARCHAR(64),
  IN p_index VARCHAR(64),
  IN p_definition VARCHAR(255)
)
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND INDEX_NAME = p_index
  ) THEN
    SET @ei_sql = CONCAT('ALTER TABLE `', p_table, '` ADD ', p_definition);
    PREPARE ei_stmt FROM @ei_sql;
    EXECUTE ei_stmt;
    DEALLOCATE PREPARE ei_stmt;
  END IF;
END$$

CREATE PROCEDURE _ei_mig_add_fk(
  IN p_table VARCHAR(64),
  IN p_constraint VARCHAR(64),
  IN p_column VARCHAR(64),
  IN p_ref_table VARCHAR(64),
  IN p_ref_column VARCHAR(64),
  IN p_on_delete VARCHAR(16)
)
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.KEY_COLUMN_USAGE kcu
    JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
      ON rc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
    WHERE kcu.CONSTRAINT_SCHEMA = DATABASE() AND kcu.TABLE_NAME = p_table
      AND kcu.COLUMN_NAME = p_column AND kcu.REFERENCED_TABLE_NAME = p_ref_table
      AND kcu.REFERENCED_COLUMN_NAME = p_ref_column
  ) THEN
    SET @ei_sql = CONCAT(
      'ALTER TABLE `', p_table, '` ADD CONSTRAINT `', p_constraint,
      '` FOREIGN KEY (`', p_column, '`) REFERENCES `', p_ref_table,
      '` (`', p_ref_column, '`) ON DELETE ', p_on_delete
    );
    PREPARE ei_stmt FROM @ei_sql;
    EXECUTE ei_stmt;
    DEALLOCATE PREPARE ei_stmt;
  END IF;
END$$

CREATE PROCEDURE _ei_mig_drop_pair_unique(
  IN p_table VARCHAR(64),
  IN p_first VARCHAR(64),
  IN p_second VARCHAR(64)
)
BEGIN
  DECLARE v_done INT DEFAULT 0;
  DECLARE v_index VARCHAR(64);
  DECLARE pair_indexes CURSOR FOR
    SELECT INDEX_NAME
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table
      AND NON_UNIQUE = 0 AND INDEX_NAME <> 'PRIMARY'
    GROUP BY INDEX_NAME
    HAVING COUNT(*) = 2 AND COUNT(DISTINCT COLUMN_NAME) = 2
      AND MAX(CASE WHEN COLUMN_NAME IN (p_first, p_second) THEN 1 ELSE 0 END) = 1;
  DECLARE CONTINUE HANDLER FOR NOT FOUND SET v_done = 1;

  OPEN pair_indexes;
  read_pair: LOOP
    FETCH pair_indexes INTO v_index;
    IF v_done THEN
      LEAVE read_pair;
    END IF;
    SET @ei_sql = CONCAT('ALTER TABLE `', p_table, '` DROP INDEX `', v_index, '`');
    PREPARE ei_stmt FROM @ei_sql;
    EXECUTE ei_stmt;
    DEALLOCATE PREPARE ei_stmt;
  END LOOP;
  CLOSE pair_indexes;
END$$

-- Preserve legacy response timestamps when that column exists. The
-- old connected_at column is retained for audit rather than dropped.
CREATE PROCEDURE _ei_mig_copy_network_response()
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'networking_connections'
      AND COLUMN_NAME = 'connected_at'
  ) THEN
    UPDATE networking_connections
    SET responded_at = connected_at
    WHERE responded_at IS NULL AND status IN ('connected', 'declined');
  END IF;
END$$

CREATE PROCEDURE _ei_mig_require(IN p_count BIGINT, IN p_message VARCHAR(255))
BEGIN
  IF p_count > 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = p_message;
  END IF;
END$$

DELIMITER ;

-- ── Session details ─────────────────────────────────────────────
CALL _ei_mig_add_column('sessions', 'description', 'TEXT NULL');

-- ── Event metadata and organizer ownership ─────────────────────
CALL _ei_mig_add_column('events', 'description', 'TEXT NULL');
CALL _ei_mig_add_column('events', 'status', 'ENUM(''draft'',''active'',''completed'') NOT NULL DEFAULT ''active''');
CALL _ei_mig_add_column('events', 'total_revenue', 'DECIMAL(12,2) NOT NULL DEFAULT 0');
CALL _ei_mig_add_column('events', 'total_cost', 'DECIMAL(12,2) NOT NULL DEFAULT 0');
CALL _ei_mig_add_column('events', 'created_by', 'INT NULL');

UPDATE events SET status = 'active' WHERE status IS NULL OR status = '';
UPDATE events SET total_revenue = 0 WHERE total_revenue IS NULL;
UPDATE events SET total_cost = 0 WHERE total_cost IS NULL;

SELECT COUNT(*) INTO @ei_bad_rows
FROM events
WHERE status NOT IN ('draft', 'active', 'completed');

CALL _ei_mig_require(@ei_bad_rows, 'Migration stopped: events contain an unsupported status; review it before retrying.');

ALTER TABLE events
  MODIFY description TEXT NULL,
  MODIFY status ENUM('draft','active','completed') NOT NULL DEFAULT 'active',
  MODIFY total_revenue DECIMAL(12,2) NOT NULL DEFAULT 0,
  MODIFY total_cost DECIMAL(12,2) NOT NULL DEFAULT 0,
  MODIFY created_by INT NULL;

UPDATE events e
JOIN (
  SELECT event_id, MIN(user_id) AS organizer_id
  FROM event_members
  WHERE role = 'organizer'
  GROUP BY event_id
) AS owners ON owners.event_id = e.id
SET e.created_by = owners.organizer_id
WHERE e.created_by IS NULL;

CALL _ei_mig_add_index('events', 'idx_events_date', 'INDEX idx_events_date (event_date)');

-- Seed the canonical demo event only when event 1 is absent.
INSERT IGNORE INTO events (id, name, event_date, venue, description, status, total_revenue, total_cost, created_by)
SELECT 1, 'Digital Pakistan Summit 2026', '2026-12-15', 'Expo Centre Lahore',
       'Corporate innovation, fintech, AI and networking summit.', 'active', 2500000, 1200000, u.id
FROM users u
WHERE u.email = 'org@eventintel.pk'
  AND NOT EXISTS (SELECT 1 FROM events e WHERE e.id = 1);

INSERT IGNORE INTO event_members (event_id, user_id, role)
SELECT e.id, u.id, u.role
FROM events e
JOIN users u ON u.email IN ('org@eventintel.pk', 'sponsor@eventintel.pk', 'speaker@eventintel.pk', 'delegate@eventintel.pk')
WHERE e.id = 1 AND e.name = 'Digital Pakistan Summit 2026';

-- ── Polls and one vote per account ─────────────────────────────
CREATE TABLE IF NOT EXISTS polls (
  id INT AUTO_INCREMENT PRIMARY KEY,
  event_id INT NOT NULL,
  question VARCHAR(255) NOT NULL,
  options JSON NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_polls_event (event_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CALL _ei_mig_add_column('polls', 'created_by', 'INT NULL');
UPDATE polls SET is_active = 1 WHERE is_active IS NULL;
ALTER TABLE polls MODIFY is_active TINYINT(1) NOT NULL DEFAULT 1;

UPDATE polls p
JOIN (
  SELECT event_id, MIN(user_id) AS organizer_id
  FROM event_members
  WHERE role = 'organizer'
  GROUP BY event_id
) AS owners ON owners.event_id = p.event_id
SET p.created_by = owners.organizer_id
WHERE p.created_by IS NULL;

CALL _ei_mig_add_index('polls', 'idx_polls_event', 'INDEX idx_polls_event (event_id)');
CALL _ei_mig_add_fk('polls', 'polls_event_id_fk', 'event_id', 'events', 'id', 'CASCADE');
CALL _ei_mig_add_fk('polls', 'polls_created_by_fk', 'created_by', 'users', 'id', 'SET NULL');

CREATE TABLE IF NOT EXISTS poll_votes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  poll_id INT NOT NULL,
  user_id INT NOT NULL,
  selected_option VARCHAR(150) NOT NULL,
  voted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_poll_user (poll_id, user_id),
  FOREIGN KEY (poll_id) REFERENCES polls(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO polls (event_id, question, options, is_active, created_by)
SELECT e.id, 'Which tech trend matters most for Pakistan in 2026-2027?',
       '["AI & Generative Tools","Fintech & Digital Banking","Cloud Infrastructure & DevOps","Cybersecurity & Data Privacy"]',
       1, u.id
FROM events e
JOIN users u ON u.email = 'org@eventintel.pk'
WHERE e.id = 1
  AND NOT EXISTS (
    SELECT 1 FROM polls p
    WHERE p.event_id = e.id AND p.question = 'Which tech trend matters most for Pakistan in 2026-2027?'
  );

INSERT IGNORE INTO poll_votes (poll_id, user_id, selected_option)
SELECT p.id, u.id, v.selected_option
FROM polls p
JOIN users u ON u.email IN ('delegate@eventintel.pk', 'sponsor@eventintel.pk', 'speaker@eventintel.pk')
JOIN (
  SELECT 'delegate@eventintel.pk' AS email, 'AI & Generative Tools' AS selected_option
  UNION ALL
  SELECT 'sponsor@eventintel.pk', 'Fintech & Digital Banking'
  UNION ALL
  SELECT 'speaker@eventintel.pk', 'AI & Generative Tools'
) AS v ON v.email = u.email
WHERE p.event_id = 1
  AND p.question = 'Which tech trend matters most for Pakistan in 2026-2027?';

-- ── Canonical event-scoped networking ──────────────────────────
CREATE TABLE IF NOT EXISTS networking_connections (
  id INT AUTO_INCREMENT PRIMARY KEY,
  event_id INT NOT NULL,
  requester_id INT NOT NULL,
  receiver_id INT NOT NULL,
  pair_key VARCHAR(64) NOT NULL,
  status ENUM('pending','connected','declined') NOT NULL DEFAULT 'pending',
  note VARCHAR(255) DEFAULT '',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  responded_at DATETIME NULL,
  UNIQUE KEY uniq_connection_pair (event_id, pair_key),
  KEY idx_network_event (event_id),
  KEY idx_network_receiver (receiver_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (requester_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CALL _ei_mig_add_column('networking_connections', 'pair_key', 'VARCHAR(64) NULL');
CALL _ei_mig_add_column('networking_connections', 'responded_at', 'DATETIME NULL');
CALL _ei_mig_add_column('networking_connections', 'note', CONCAT('VARCHAR(255) DEFAULT ', CHAR(39), CHAR(39)));
CALL _ei_mig_add_column('networking_connections', 'created_at', 'TIMESTAMP DEFAULT CURRENT_TIMESTAMP');

CALL _ei_mig_copy_network_response();

UPDATE networking_connections SET status = 'pending' WHERE status IS NULL OR status = '';

SELECT COUNT(*) INTO @ei_bad_rows
FROM networking_connections
WHERE status NOT IN ('pending', 'connected', 'declined');

CALL _ei_mig_require(@ei_bad_rows, 'Migration stopped: networking contains an unsupported status; review it before retrying.');

UPDATE networking_connections
SET pair_key = CONCAT(LEAST(requester_id, receiver_id), ':', GREATEST(requester_id, receiver_id))
WHERE pair_key IS NULL OR pair_key = ''
   OR pair_key <> CONCAT(LEAST(requester_id, receiver_id), ':', GREATEST(requester_id, receiver_id));

SELECT COUNT(*) INTO @ei_bad_rows
FROM networking_connections
WHERE event_id IS NULL OR requester_id IS NULL OR receiver_id IS NULL
   OR requester_id = receiver_id OR pair_key IS NULL;

CALL _ei_mig_require(@ei_bad_rows, 'Migration stopped: networking contains invalid participant references; no rows were deleted.');

SELECT COUNT(*) INTO @ei_bad_rows
FROM (
  SELECT event_id, pair_key
  FROM networking_connections
  GROUP BY event_id, pair_key
  HAVING COUNT(*) > 1
) AS duplicate_pairs;

CALL _ei_mig_require(@ei_bad_rows, 'Migration stopped: reciprocal/duplicate networking pairs exist; merge them manually before retrying.');

ALTER TABLE networking_connections
  MODIFY pair_key VARCHAR(64) NOT NULL,
  MODIFY status ENUM('pending','connected','declined') NOT NULL DEFAULT 'pending';

-- The legacy global (requester_id, receiver_id) unique key prevented
-- the same people connecting at multiple events. Drop that index only;
-- the event-scoped canonical key below preserves every row.
CALL _ei_mig_add_index('networking_connections', 'requester_id', 'INDEX requester_id (requester_id)');
CALL _ei_mig_drop_pair_unique('networking_connections', 'requester_id', 'receiver_id');
CALL _ei_mig_add_index('networking_connections', 'uniq_connection_pair', 'UNIQUE KEY uniq_connection_pair (event_id, pair_key)');
CALL _ei_mig_add_index('networking_connections', 'idx_network_event', 'INDEX idx_network_event (event_id)');
CALL _ei_mig_add_index('networking_connections', 'idx_network_receiver', 'INDEX idx_network_receiver (receiver_id)');
CALL _ei_mig_add_fk('networking_connections', 'networking_connections_event_id_fk', 'event_id', 'events', 'id', 'CASCADE');
CALL _ei_mig_add_fk('networking_connections', 'networking_connections_requester_id_fk', 'requester_id', 'users', 'id', 'CASCADE');
CALL _ei_mig_add_fk('networking_connections', 'networking_connections_receiver_id_fk', 'receiver_id', 'users', 'id', 'CASCADE');

INSERT IGNORE INTO networking_connections (event_id, requester_id, receiver_id, pair_key, status, note, responded_at)
SELECT 1, ru.id, rv.id, CONCAT(LEAST(ru.id, rv.id), ':', GREATEST(ru.id, rv.id)),
       'connected', s.note, s.responded_at
FROM (
  SELECT 'delegate@eventintel.pk' AS requester_email, 'sponsor@eventintel.pk' AS receiver_email,
         'Enterprise partnership discussion' AS note, '2026-12-15 10:00:00' AS responded_at
  UNION ALL
  SELECT 'delegate@eventintel.pk', 'speaker@eventintel.pk', 'Great keynote presentation', '2026-12-15 10:05:00'
  UNION ALL
  SELECT 'speaker@eventintel.pk', 'sponsor@eventintel.pk', 'Connected at Sponsor VIP Lounge', '2026-12-15 11:00:00'
) AS s
JOIN users ru ON ru.email = s.requester_email
JOIN users rv ON rv.email = s.receiver_email
WHERE EXISTS (SELECT 1 FROM events e WHERE e.id = 1)
  AND NOT EXISTS (
    SELECT 1 FROM networking_connections n
    WHERE n.event_id = 1 AND n.pair_key = CONCAT(LEAST(ru.id, rv.id), ':', GREATEST(ru.id, rv.id))
  );

-- ── Sponsor ROI package assumptions ────────────────────────────
CREATE TABLE IF NOT EXISTS sponsor_packages (
  id INT AUTO_INCREMENT PRIMARY KEY,
  event_id INT NOT NULL,
  sponsor_id INT NOT NULL,
  package_name VARCHAR(120) DEFAULT 'Corporate Sponsor',
  investment DECIMAL(12,2) NOT NULL DEFAULT 0,
  value_per_lead DECIMAL(12,2) NOT NULL DEFAULT 0,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_sponsor_event (event_id, sponsor_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (sponsor_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO sponsor_packages (event_id, sponsor_id, package_name, investment, value_per_lead)
SELECT e.id, u.id, 'Corporate Innovation Sponsor', 500000, 5000
FROM events e
JOIN users u ON u.email = 'sponsor@eventintel.pk' AND u.role = 'sponsor'
JOIN event_members em ON em.event_id = e.id AND em.user_id = u.id AND em.role = 'sponsor' AND em.status = 'active'
WHERE e.id = 1;

-- ── Email delivery summaries ───────────────────────────────────
CREATE TABLE IF NOT EXISTS email_notifications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  event_id INT NOT NULL,
  delegate_id INT NULL,
  type ENUM('confirmation','reminder') NOT NULL,
  recipient VARCHAR(120) NOT NULL,
  status ENUM('sent','failed','summary') NOT NULL DEFAULT 'sent',
  sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (delegate_id) REFERENCES delegates(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP PROCEDURE IF EXISTS _ei_mig_copy_network_response;
DROP PROCEDURE IF EXISTS _ei_mig_drop_pair_unique;
DROP PROCEDURE IF EXISTS _ei_mig_add_fk;
DROP PROCEDURE IF EXISTS _ei_mig_add_index;
DROP PROCEDURE IF EXISTS _ei_mig_add_column;
DROP PROCEDURE IF EXISTS _ei_mig_require;

-- Legacy connected_at, if present, is intentionally retained. The API
-- uses responded_at; a fresh database.sql import has the exact schema.
