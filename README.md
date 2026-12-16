<<<<<<< HEAD
# EventIntel — Corporate Event ROI & Delegate Engagement SaaS

**Student:** Hannan Amin — **AF25LHB4571**

## Architecture & Stack

- **Backend:** CodeIgniter 4.7 REST API (`backend/`), PHP **8.2+** (tested on PHP **8.3.36**).
- **Database:** MySQL / MariaDB (`database.sql` canonical 14-table schema).
- **Frontend:** Vanilla JS, Bootstrap 5.3, Chart.js 4.4.1 (Session Attendance Bar Chart, Session Attendance & Engagement Heatmap, Live Poll Chart), FullCalendar 6.1.15, QRCode.js, html5-qrcode, jsPDF 2.5.1, Firebase Realtime Database SDK 9.23.0, and EmailJS v4 (`frontend/`).

## Local Installation

1. **Database Setup**
   - Start MySQL/MariaDB and import `database.sql`:
     ```sql
     CREATE DATABASE IF NOT EXISTS eventintel CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
     ```
     Then import `eventintel/database.sql` via phpMyAdmin or the MySQL CLI.
   - *(Upgrading from v1/v2/v3)*: Back up first, then run `database_v2_migration.sql`, `database_v3_features.sql`, and `database_v4_auth.sql` in order.

2. **Backend Configuration**
   - From `backend/`, run `composer install` if `vendor/` is absent.
   - Copy `backend/env` to `backend/.env` and configure:
     ```ini
     CI_ENVIRONMENT = development
     database.default.hostname = localhost
     database.default.database = eventintel
     database.default.username = root
     database.default.password =
     database.default.DBDriver = MySQLi
     database.default.port = 3306
     CORS_ALLOWED_ORIGINS = http://localhost,http://127.0.0.1,http://localhost:8080
     ```

3. **Frontend Configuration**
   - Edit `frontend/assets/js/config.js` (see `config.example.js` for reference).
   - Set `showDemoCredentials: false` in production (default).

4. **Serving the Application**
   - **Apache (XAMPP):** Serve `eventintel/` under `htdocs/eventintel` and open `http://localhost/eventintel/frontend/`.
   - **PHP Built-in / Spark:**
     - From `eventintel/`, run `php -S localhost:8088` and open `http://localhost:8088/frontend/index.html`.
     - Or run `php spark serve --port 8080` in `backend/` and set `apiBaseUrl` in `frontend/assets/js/config.js` to `http://localhost:8080/index.php/api`.

## Demo Accounts (Local Development)

Seeded by `database.sql` with password `EventIntel@2026` (replace before any shared/production deployment):

| Role | Email |
| --- | --- |
| Organizer | `org@eventintel.pk` |
| Sponsor | `sponsor@eventintel.pk` |
| Speaker | `speaker@eventintel.pk` |
| Delegate | `delegate@eventintel.pk` |

Demo event: **Digital Pakistan Summit 2026** (`DDEMO0001`).

## Firebase Realtime Database Setup

Configure `frontend/assets/js/config.js`:
```js
firebase: {
  apiKey: 'YOUR_FIREBASE_API_KEY',
  authDomain: 'YOUR_PROJECT.firebaseapp.com',
  databaseURL: 'https://YOUR_PROJECT-default-rtdb.firebaseio.com',
  projectId: 'YOUR_PROJECT_ID',
  storageBucket: 'YOUR_PROJECT.appspot.com',
  messagingSenderId: 'YOUR_SENDER_ID',
  appId: 'YOUR_APP_ID'
}
```
Optional backend publishing (recommended for strict RTDB security rules): set `FIREBASE_DATABASE_URL` and `FIREBASE_AUTH_TOKEN` in `backend/.env`.
- Synchronized paths: `events/{eventId}/attendance`, `events/{eventId}/flow`, `events/{eventId}/polls/{pollId}`, `events/{eventId}/networking`, and `events/{eventId}/leads/{sponsorId}`.
- **Fallback:** When Firebase credentials are blank or unavailable, EventIntel automatically operates via REST API live polling.

## EmailJS Setup

Configure `frontend/assets/js/config.js`:
```js
emailjs: {
  publicKey: 'YOUR_EMAILJS_PUBLIC_KEY',
  serviceId: 'YOUR_EMAILJS_SERVICE_ID',
  templateId: 'YOUR_CONFIRMATION_TEMPLATE_ID',
  reminderTemplateId: 'YOUR_REMINDER_TEMPLATE_ID'
}
```
Required EmailJS template variables:
- `to_email`, `to_name`, `pass_code`, `event_name`, `event_date`, `venue`, `company` (confirmation).
- Delivery results (sent/failed) are logged to `email_notifications` via `POST /api/email/log` and `POST /api/reminders/log` and displayed in the **Email Delivery Audit Log** on the Delegate Directory page.

## Features Requiring External Credentials

1. **Firebase Realtime Database** (`frontend/assets/js/config.js` + optional `backend/.env`) — live multi-browser push synchronization (REST polling fallback works without credentials).
2. **EmailJS** (`frontend/assets/js/config.js`) — registration confirmation and event reminder emails (digital passes and CSV/PDF exports work without credentials).
3. **Google Sign-In** (`GOOGLE_CLIENT_ID` in `backend/.env`) — OAuth web client ID.
4. **Email OTP Sign-In** (`OTP_HMAC_KEY` + `SMTP_*` in `backend/.env`) — server-side SMTP delivery.

## Security Notes

- CORS is restricted via `CORS_ALLOWED_ORIGINS` in `backend/.env` (no `*` wildcard).
- Security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Cache-Control: no-store`) are enforced on all API responses.
- Demo credentials are disabled by default in `frontend/assets/js/config.js` (`showDemoCredentials: false`).
- All endpoints enforce Bearer token validation, role-based authorization, and event-workspace membership checks.

## Running Tests

From `backend/`:
```bash
php -d extension=sqlite3 vendor/phpunit/phpunit/phpunit --configuration phpunit.dist.xml
```
=======
# campus
>>>>>>> ee75ea0da392ef96495de19be61497889a3dab52
# campus
