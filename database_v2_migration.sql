-- ============================================================
-- EventIntel legacy v1 -> v2 schema migration
--
-- BACK UP THE DATABASE FIRST. This is a best-effort upgrade for the
-- original single-event v1 layout, not a converter for arbitrary or
-- partially migrated schemas. Prefer a fresh database.sql import when
-- the existing schema is incompatible.
--
-- Run database_v3_features.sql after this file. The scripts add the
-- canonical event-membership, authentication, session, check-in and
-- lead fields. They do not drop tables, delete rows or remove columns.
-- Ambiguous/orphaned data stops the migration with an error so it can
-- be reviewed instead of being silently discarded.
--
-- Temporary stored-procedure helpers require appropriate stored-routine privileges.
-- They are removed at the end; DELIMITER is supported by phpMyAdmin and
-- the MariaDB/MySQL command-line clients.
-- ============================================================

USE eventintel;

DELIMITER $$

DROP PROCEDURE IF EXISTS _ei_mig_add_column;
DROP PROCEDURE IF EXISTS _ei_mig_add_index;
DROP PROCEDURE IF EXISTS _ei_mig_add_fk;
DROP PROCEDURE IF EXISTS _ei_mig_drop_pair_unique;
DROP PROCEDURE IF EXISTS _ei_mig_drop_column_fks;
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

-- Remove only obsolete two-column unique indexes. Rows are retained;
-- the canonical event-scoped unique index is added afterwards.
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

CREATE PROCEDURE _ei_mig_drop_column_fks(
  IN p_table VARCHAR(64),
  IN p_column VARCHAR(64)
)
BEGIN
  DECLARE v_done INT DEFAULT 0;
  DECLARE v_constraint VARCHAR(64);
  DECLARE column_fks CURSOR FOR
    SELECT kcu.CONSTRAINT_NAME
    FROM information_schema.KEY_COLUMN_USAGE kcu
    JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
      ON rc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
      AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
    WHERE kcu.CONSTRAINT_SCHEMA = DATABASE()
      AND kcu.TABLE_NAME = p_table
      AND kcu.COLUMN_NAME = p_column
    GROUP BY kcu.CONSTRAINT_NAME;
  DECLARE CONTINUE HANDLER FOR NOT FOUND SET v_done = 1;

  OPEN column_fks;
  read_fks: LOOP
    FETCH column_fks INTO v_constraint;
    IF v_done THEN
      LEAVE read_fks;
    END IF;
    SET @ei_sql = CONCAT('ALTER TABLE `', p_table, '` DROP FOREIGN KEY `', v_constraint, '`');
    PREPARE ei_stmt FROM @ei_sql;
    EXECUTE ei_stmt;
    DEALLOCATE PREPARE ei_stmt;
  END LOOP;
  CLOSE column_fks;
END$$

CREATE PROCEDURE _ei_mig_require(IN p_count BIGINT, IN p_message VARCHAR(255))
BEGIN
  IF p_count > 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = p_message;
  END IF;
END$$

DELIMITER ;

-- ── Authentication: expiring bearer tokens and login throttling ──
CALL _ei_mig_add_column('users', 'token', 'VARCHAR(64) NULL');
CALL _ei_mig_add_column('users', 'token_expires_at', 'DATETIME NULL');
CALL _ei_mig_add_column('users', 'failed_attempts', 'INT NOT NULL DEFAULT 0');
CALL _ei_mig_add_column('users', 'locked_until', 'DATETIME NULL');
CALL _ei_mig_add_index('users', 'idx_users_token', 'INDEX idx_users_token (token)');

-- Seed missing demo accounts without overwriting existing credentials.
INSERT IGNORE INTO users (id, name, email, password, role) VALUES
(1, 'Organizer Admin', 'org@eventintel.pk', '$2y$10$jpTEniS/sSck.eYUlyqbLOhdplbb7m2EaoHNUfnO/GEOAM5Cx9TDi', 'organizer'),
(2, 'Sponsor Co', 'sponsor@eventintel.pk', '$2y$10$jpTEniS/sSck.eYUlyqbLOhdplbb7m2EaoHNUfnO/GEOAM5Cx9TDi', 'sponsor'),
(3, 'Speaker One', 'speaker@eventintel.pk', '$2y$10$jpTEniS/sSck.eYUlyqbLOhdplbb7m2EaoHNUfnO/GEOAM5Cx9TDi', 'speaker'),
(4, 'Hannan Amin', 'delegate@eventintel.pk', '$2y$10$jpTEniS/sSck.eYUlyqbLOhdplbb7m2EaoHNUfnO/GEOAM5Cx9TDi', 'delegate');

-- Replace only known legacy demo hashes. Passwords changed by users are
-- never reset. The canonical hash verifies EventIntel@2026.
UPDATE users
SET password = '$2y$10$jpTEniS/sSck.eYUlyqbLOhdplbb7m2EaoHNUfnO/GEOAM5Cx9TDi'
WHERE email IN ('org@eventintel.pk', 'sponsor@eventintel.pk', 'speaker@eventintel.pk', 'delegate@eventintel.pk')
  AND password IN (
    '$2y$10$aN62bNa5h8BsJJqbU46ARuNaFfYcxuplK/KQSlVijbalNsQkYRXMq',
    '$2y$10$5hI6R.LzQvhiDO/FNW5v4OaxeOEsGQWzb0fBIwkJCfBHk4G0CXh.a'
  );

-- ── Event workspaces and membership ─────────────────────────────
SELECT EXISTS (
  SELECT 1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_members'
) INTO @ei_had_members;

CREATE TABLE IF NOT EXISTS event_members (
  id INT AUTO_INCREMENT PRIMARY KEY,
  event_id INT NOT NULL,
  user_id INT NOT NULL,
  role ENUM('organizer','sponsor','speaker','delegate') NOT NULL,
  status ENUM('active','disabled') NOT NULL DEFAULT 'active',
  joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_event_user (event_id, user_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- v1 was single-event. Only perform its all-user backfill when this
-- migration creates event_members, so reruns cannot grant new accounts.
INSERT IGNORE INTO event_members (event_id, user_id, role)
SELECT 1, u.id, u.role
FROM users u
WHERE NOT @ei_had_members
  AND EXISTS (SELECT 1 FROM events e WHERE e.id = 1);

INSERT IGNORE INTO event_members (event_id, user_id, role)
SELECT e.id, u.id, u.role
FROM events e
JOIN users u ON u.email IN ('org@eventintel.pk', 'sponsor@eventintel.pk', 'speaker@eventintel.pk', 'delegate@eventintel.pk')
WHERE e.id = 1;

-- ── Delegate and session fields ─────────────────────────────────
CALL _ei_mig_add_column('delegates', 'phone', CONCAT('VARCHAR(30) DEFAULT ', CHAR(39), CHAR(39)));
CALL _ei_mig_add_column('delegates', 'designation', CONCAT('VARCHAR(100) DEFAULT ', CHAR(39), CHAR(39)));
CALL _ei_mig_add_column('sessions', 'speaker_name', CONCAT('VARCHAR(120) DEFAULT ', CHAR(39), CHAR(39)));
CALL _ei_mig_add_column('sessions', 'room', CONCAT('VARCHAR(80) DEFAULT ', CHAR(39), CHAR(39)));
CALL _ei_mig_add_column('sessions', 'track', CONCAT('VARCHAR(80) DEFAULT ', CHAR(39), CHAR(39)));
CALL _ei_mig_add_column('sessions', 'speaker_id', 'INT NULL');
CALL _ei_mig_add_index('sessions', 'idx_sessions_event', 'INDEX idx_sessions_event (event_id)');
CALL _ei_mig_add_fk('sessions', 'sessions_speaker_id_fk', 'speaker_id', 'users', 'id', 'SET NULL');

-- Fill only missing legacy speaker labels, then resolve names to active
-- speaker memberships in the same event.
UPDATE sessions SET speaker_name = 'Speaker One'
WHERE (speaker_name IS NULL OR speaker_name = '') AND (title LIKE '%Keynote%' OR title LIKE '%Fintech%');
UPDATE sessions SET speaker_name = 'HR Expert'
WHERE (speaker_name IS NULL OR speaker_name = '') AND (title LIKE '%Hiring%' OR title LIKE '%Talent%');

UPDATE sessions s
SET s.speaker_id = (
  SELECT u.id
  FROM users u
  JOIN event_members em ON em.user_id = u.id AND em.event_id = s.event_id AND em.role = 'speaker'
  WHERE u.role = 'speaker' AND u.name = s.speaker_name
  ORDER BY u.id
  LIMIT 1
)
WHERE s.speaker_id IS NULL AND s.speaker_name <> '';

INSERT IGNORE INTO delegates (event_id, user_id, pass_code, name, email, company, phone, designation)
SELECT e.id, u.id, 'DDEMO0001', u.name, u.email, 'FAST NUCES', '0300-0000000', 'Software Engineer'
FROM events e
JOIN users u ON u.email = 'delegate@eventintel.pk'
WHERE e.id = 1
  AND NOT EXISTS (SELECT 1 FROM delegates d WHERE d.pass_code = 'DDEMO0001');

UPDATE delegates
SET phone = CASE WHEN phone IS NULL OR phone = '' THEN '0300-0000000' ELSE phone END,
    designation = CASE WHEN designation IS NULL OR designation = '' THEN 'Software Engineer' ELSE designation END
WHERE pass_code = 'DDEMO0001';

INSERT INTO sessions (event_id, title, start_time, end_time, capacity, speaker_id, speaker_name, room, track)
SELECT e.id, 'AI for Enterprise — Practical Guide', '14:00:00', '15:00:00', 180,
       su.id, 'Dr. Sarah Ahmed', 'Main Auditorium', 'AI & Tech'
FROM events e
LEFT JOIN users su ON su.email = 'speaker@eventintel.pk' AND su.role = 'speaker'
WHERE e.id = 1
  AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.event_id = e.id AND s.title = 'AI for Enterprise — Practical Guide');

INSERT INTO sessions (event_id, title, start_time, end_time, capacity, speaker_id, speaker_name, room, track)
SELECT e.id, 'Networking & Exhibition', '15:30:00', '17:00:00', 500,
       NULL, '', 'Exhibition Floor', 'Networking'
FROM events e
WHERE e.id = 1
  AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.event_id = e.id AND s.title = 'Networking & Exhibition');

-- ── Event-scoped check-ins ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS checkins (
  id INT AUTO_INCREMENT PRIMARY KEY,
  event_id INT NOT NULL,
  delegate_id INT NOT NULL,
  session_id INT NOT NULL,
  checked_at DATETIME NOT NULL,
  UNIQUE KEY uniq_checkin (delegate_id, session_id),
  KEY idx_checkins_event (event_id),
  KEY idx_checkins_session (session_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (delegate_id) REFERENCES delegates(id) ON DELETE CASCADE,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CALL _ei_mig_add_column('checkins', 'event_id', 'INT NULL');

SELECT COUNT(*) INTO @ei_bad_rows
FROM checkins c
LEFT JOIN sessions s ON s.id = c.session_id
LEFT JOIN delegates d ON d.id = c.delegate_id
WHERE s.id IS NULL OR d.id IS NULL OR s.event_id <> d.event_id
   OR (c.event_id IS NOT NULL AND c.event_id <> s.event_id);

CALL _ei_mig_require(@ei_bad_rows, 'Migration stopped: check-ins contain orphaned or cross-event references; review them before retrying.');

UPDATE checkins c
JOIN sessions s ON s.id = c.session_id
SET c.event_id = s.event_id
WHERE c.event_id IS NULL;

CALL _ei_mig_drop_column_fks('checkins', 'event_id');
ALTER TABLE checkins MODIFY event_id INT NOT NULL;

SELECT COUNT(*) INTO @ei_bad_rows
FROM (
  SELECT delegate_id, session_id
  FROM checkins
  GROUP BY delegate_id, session_id
  HAVING COUNT(*) > 1
) AS duplicate_checkins;

CALL _ei_mig_require(@ei_bad_rows, 'Migration stopped: duplicate delegate/session check-ins exist; no rows were deleted.');

CALL _ei_mig_add_index('checkins', 'uniq_checkin', 'UNIQUE KEY uniq_checkin (delegate_id, session_id)');
CALL _ei_mig_add_index('checkins', 'idx_checkins_event', 'INDEX idx_checkins_event (event_id)');
CALL _ei_mig_add_index('checkins', 'idx_checkins_session', 'INDEX idx_checkins_session (session_id)');
CALL _ei_mig_add_fk('checkins', 'checkins_event_id_fk', 'event_id', 'events', 'id', 'CASCADE');
CALL _ei_mig_add_fk('checkins', 'checkins_delegate_id_fk', 'delegate_id', 'delegates', 'id', 'CASCADE');
CALL _ei_mig_add_fk('checkins', 'checkins_session_id_fk', 'session_id', 'sessions', 'id', 'CASCADE');

-- ── Event-scoped sponsor leads ─────────────────────────────────
CREATE TABLE IF NOT EXISTS leads (
  id INT AUTO_INCREMENT PRIMARY KEY,
  event_id INT NOT NULL,
  delegate_id INT NOT NULL,
  sponsor_id INT NOT NULL,
  notes TEXT DEFAULT '',
  captured_at DATETIME NOT NULL,
  UNIQUE KEY uniq_lead (event_id, delegate_id, sponsor_id),
  KEY idx_leads_event (event_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (delegate_id) REFERENCES delegates(id) ON DELETE CASCADE,
  FOREIGN KEY (sponsor_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CALL _ei_mig_add_column('leads', 'event_id', 'INT NULL');
CALL _ei_mig_add_column('leads', 'notes', CONCAT('TEXT DEFAULT ', CHAR(39), CHAR(39)));

SELECT COUNT(*) INTO @ei_bad_rows
FROM leads l
LEFT JOIN delegates d ON d.id = l.delegate_id
LEFT JOIN users u ON u.id = l.sponsor_id
WHERE d.id IS NULL OR u.id IS NULL
   OR (l.event_id IS NOT NULL AND l.event_id <> d.event_id);

CALL _ei_mig_require(@ei_bad_rows, 'Migration stopped: leads contain orphaned or cross-event references; review them before retrying.');

UPDATE leads l
JOIN delegates d ON d.id = l.delegate_id
SET l.event_id = d.event_id
WHERE l.event_id IS NULL;

CALL _ei_mig_drop_column_fks('leads', 'event_id');
ALTER TABLE leads MODIFY event_id INT NOT NULL;

SELECT COUNT(*) INTO @ei_bad_rows
FROM (
  SELECT event_id, delegate_id, sponsor_id
  FROM leads
  GROUP BY event_id, delegate_id, sponsor_id
  HAVING COUNT(*) > 1
) AS duplicate_leads;

CALL _ei_mig_require(@ei_bad_rows, 'Migration stopped: duplicate event/delegate/sponsor leads exist; no rows were deleted.');

-- Keep explicit foreign-key support indexes before retiring the old
-- global unique key; InnoDB may otherwise use that key for the FKs.
CALL _ei_mig_add_index('leads', 'delegate_id', 'INDEX delegate_id (delegate_id)');
CALL _ei_mig_add_index('leads', 'sponsor_id', 'INDEX sponsor_id (sponsor_id)');
CALL _ei_mig_drop_pair_unique('leads', 'delegate_id', 'sponsor_id');
CALL _ei_mig_add_index('leads', 'uniq_lead', 'UNIQUE KEY uniq_lead (event_id, delegate_id, sponsor_id)');
CALL _ei_mig_add_index('leads', 'idx_leads_event', 'INDEX idx_leads_event (event_id)');
CALL _ei_mig_add_fk('leads', 'leads_event_id_fk', 'event_id', 'events', 'id', 'CASCADE');
CALL _ei_mig_add_fk('leads', 'leads_delegate_id_fk', 'delegate_id', 'delegates', 'id', 'CASCADE');
CALL _ei_mig_add_fk('leads', 'leads_sponsor_id_fk', 'sponsor_id', 'users', 'id', 'CASCADE');

DROP PROCEDURE IF EXISTS _ei_mig_add_column;
DROP PROCEDURE IF EXISTS _ei_mig_add_index;
DROP PROCEDURE IF EXISTS _ei_mig_add_fk;
DROP PROCEDURE IF EXISTS _ei_mig_drop_pair_unique;
DROP PROCEDURE IF EXISTS _ei_mig_drop_column_fks;
DROP PROCEDURE IF EXISTS _ei_mig_require;

-- Review event_members roles/status before enabling multi-event use.
