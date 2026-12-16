CREATE DATABASE IF NOT EXISTS eventintel CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE eventintel;

CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(120) NOT NULL UNIQUE,
  password VARCHAR(255) NULL,
  role ENUM('organizer','sponsor','speaker','delegate') NOT NULL,
  token VARCHAR(64) NULL,
  token_expires_at DATETIME NULL,
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until DATETIME NULL,
  email_verified_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_users_token (token)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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

CREATE TABLE IF NOT EXISTS events (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  event_date DATE NOT NULL,
  venue VARCHAR(150) DEFAULT '',
  description TEXT NULL,
  status ENUM('draft','active','completed') NOT NULL DEFAULT 'active',
  total_revenue DECIMAL(12,2) NOT NULL DEFAULT 0,
  total_cost DECIMAL(12,2) NOT NULL DEFAULT 0,
  created_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_events_date (event_date)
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

CREATE TABLE IF NOT EXISTS sessions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  event_id INT NOT NULL,
  title VARCHAR(150) NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  capacity INT NOT NULL DEFAULT 100,
  speaker_id INT NULL,
  speaker_name VARCHAR(120) DEFAULT '',
  room VARCHAR(80) DEFAULT '',
  track VARCHAR(80) DEFAULT '',
  description TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_sessions_event (event_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (speaker_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delegates (
  id INT AUTO_INCREMENT PRIMARY KEY,
  event_id INT NOT NULL,
  user_id INT NULL,
  pass_code VARCHAR(20) NOT NULL UNIQUE,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(120) NOT NULL,
  company VARCHAR(120) DEFAULT '',
  phone VARCHAR(30) DEFAULT '',
  designation VARCHAR(100) DEFAULT '',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_event_email (event_id, email),
  UNIQUE KEY uniq_event_user (event_id, user_id),
  KEY idx_delegates_event (event_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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

INSERT IGNORE INTO users (id, name, email, password, role) VALUES
(1, 'Organizer Admin', 'org@eventintel.pk', '$2y$10$jpTEniS/sSck.eYUlyqbLOhdplbb7m2EaoHNUfnO/GEOAM5Cx9TDi', 'organizer'),
(2, 'Sponsor Co', 'sponsor@eventintel.pk', '$2y$10$jpTEniS/sSck.eYUlyqbLOhdplbb7m2EaoHNUfnO/GEOAM5Cx9TDi', 'sponsor'),
(3, 'Speaker One', 'speaker@eventintel.pk', '$2y$10$jpTEniS/sSck.eYUlyqbLOhdplbb7m2EaoHNUfnO/GEOAM5Cx9TDi', 'speaker'),
(4, 'Hannan Amin', 'delegate@eventintel.pk', '$2y$10$jpTEniS/sSck.eYUlyqbLOhdplbb7m2EaoHNUfnO/GEOAM5Cx9TDi', 'delegate');

INSERT IGNORE INTO events (id, name, event_date, venue, description, status, total_revenue, total_cost, created_by) VALUES
(1, 'Digital Pakistan Summit 2026', '2026-11-20', 'Expo Centre Lahore', 'Corporate innovation, fintech, AI and networking summit.', 'active', 2500000, 1200000, 1);

INSERT IGNORE INTO event_members (event_id, user_id, role) VALUES
(1, 1, 'organizer'), (1, 2, 'sponsor'), (1, 3, 'speaker'), (1, 4, 'delegate');

INSERT IGNORE INTO sessions (id, event_id, title, start_time, end_time, capacity, speaker_id, speaker_name, room, track) VALUES
(1, 1, 'Keynote: Digital Pakistan', '09:00:00', '10:00:00', 300, 3, 'Speaker One', 'Main Auditorium', 'Keynote'),
(2, 1, 'Fintech Panel', '10:30:00', '11:30:00', 150, 3, 'Speaker One', 'Hall A', 'Fintech'),
(3, 1, 'Hiring Tech Talent', '12:00:00', '13:00:00', 120, NULL, 'HR Expert', 'Hall B', 'Talent'),
(4, 1, 'AI for Enterprise — Practical Guide', '14:00:00', '15:00:00', 180, 3, 'Dr. Sarah Ahmed', 'Main Auditorium', 'AI & Tech'),
(5, 1, 'Networking & Exhibition', '15:30:00', '17:00:00', 500, NULL, '', 'Exhibition Floor', 'Networking');

INSERT IGNORE INTO delegates (id, event_id, user_id, pass_code, name, email, company, phone, designation) VALUES
(1, 1, 4, 'DDEMO0001', 'Hannan Amin', 'delegate@eventintel.pk', 'FAST NUCES', '0300-0000000', 'Software Engineer');

INSERT IGNORE INTO checkins (id, event_id, delegate_id, session_id, checked_at) VALUES
(1, 1, 1, 1, '2026-11-20 09:03:00');

INSERT IGNORE INTO polls (id, event_id, question, options, is_active, created_by) VALUES
(1, 1, 'Which tech trend matters most for Pakistan in 2026-2027?', '["AI & Generative Tools","Fintech & Digital Banking","Cloud Infrastructure & DevOps","Cybersecurity & Data Privacy"]', 1, 1);

INSERT IGNORE INTO poll_votes (poll_id, user_id, selected_option) VALUES
(1, 4, 'AI & Generative Tools'),
(1, 2, 'Fintech & Digital Banking'),
(1, 3, 'AI & Generative Tools');

INSERT IGNORE INTO networking_connections (event_id, requester_id, receiver_id, pair_key, status, note, responded_at) VALUES
(1, 4, 2, '2:4', 'connected', 'Enterprise partnership discussion', '2026-11-20 10:00:00'),
(1, 4, 3, '3:4', 'connected', 'Great keynote presentation', '2026-11-20 10:05:00'),
(1, 3, 2, '2:3', 'connected', 'Connected at Sponsor VIP Lounge', '2026-11-20 11:00:00');

INSERT IGNORE INTO sponsor_packages (event_id, sponsor_id, package_name, investment, value_per_lead) VALUES
(1, 2, 'Corporate Innovation Sponsor', 500000, 5000);
