# EventIntel — Functional & Security Testing Report

**Student:** Hannan Amin (`AF25LHB4571`)  
**Report Updated:** 2026-12-08  
**Project:** EventIntel — Corporate Event ROI & Delegate Engagement SaaS  
**Environment:** PHP 8.3.36, CodeIgniter 4.7.6, MySQL/MariaDB (`eventintel` database)

---

## 1. Automated Unit & Framework Tests (PHPUnit)

**Command:**

```bash
php -d extension=sqlite3 vendor/phpunit/phpunit/phpunit --configuration phpunit.dist.xml
```

**Result:** 8 / 8 tests passed (12 assertions) — `OK`.

All recorded PHPUnit tests completed successfully.

## 2. End-to-End Functional & Security Testing

Executed against the CodeIgniter API and MySQL `eventintel` database.

**Result: 37 / 37 checks passed, 0 failed.**

| Category | Verified Test Cases | Status |
|---|---|---|
| Authentication | Organizer, Sponsor, Speaker and Delegate login; invalid password rejection (`401`); logout token revocation | PASS |
| CORS & Security | Trusted origin allowed; untrusted origin blocked; no hardcoded demo credentials in production `config.js` | PASS |
| Role-Based Access (RBAC) | Unauthorized event, session and sponsor lead operations rejected (`403`) | PASS |
| Event Workspaces | Create, update, add sponsor and speaker members, and delete test workspace | PASS |
| Registration & QR Pass | Public delegate registration, unique pass generation and `GET /api/my-pass` | PASS |
| Sessions & Check-in | Session creation, session details, speaker QR check-in and duplicate check-in rejection (`409`) | PASS |
| Attendance Heatmap | API returns database-backed heatmap and hourly check-in information | PASS |
| Live Audience Polls | Poll creation, delegate voting, duplicate vote rejection (`409`) and poll closure | PASS |
| Networking | Send, receive and accept connection requests; unauthorized cross-event access rejected (`404`) | PASS |
| Sponsor Leads & ROI | Lead capture, sponsor package saving and ROI calculations | PASS |
| EmailJS Audit & Reminders | Reminder retrieval and email log API operations | PASS |

## 3. Frontend Integrity Checks

The following frontend checks were completed successfully:

- `node --check frontend/assets/js/app.js` — **PASS**
- `node --check frontend/assets/js/config.js` — **PASS**
- DOM ID consistency check between `frontend/index.html` and `frontend/assets/js/app.js` — **231 DOM IDs verified, 0 missing**.

## 4. Manual Browser Testing — Four User Roles

The application was opened in a browser and tested using the four role-based accounts.

| Role | Account | Verified Functionality | Status |
|---|---|---|---|
| Organizer | `org@eventintel.pk` | Login, dashboard, event workspace and ROI Report | PASS |
| Sponsor | `sponsor@eventintel.pk` | Login, Scan Leads page, booth status and manual lead capture | PASS |
| Speaker | `speaker@eventintel.pk` | Login, Session Check-in page, session list and terminal scan log | PASS |
| Delegate | `delegate@eventintel.pk` | Login, Conference Schedule, Digital Pass, Live Poll and Networking | PASS |

### 4.1 Organizer Dashboard & ROI

- Organizer login completed successfully.
- Dashboard and ROI Report opened correctly.
- Event attendance, networking, poll and sponsor lead metrics were displayed.
- ROI report generated for Digital Pakistan Summit 2026.

**Status: PASS**

### 4.2 Sponsor Dashboard & Lead Capture

- Sponsor login completed successfully.
- Scan Leads page opened.
- Booth status displayed as active.
- Manual lead capture was tested.
- Captured Leads Directory displayed the saved lead.

**Observed lead information:**
- Delegate: Hannan Amin
- Organization: FAST NUCES
- Captured leads: 1
- Pipeline value: PKR 5,000

**Status: PASS**

### 4.3 Speaker Session Check-in

- Speaker login completed successfully.
- Session Check-in page loaded.
- Session list and terminal scan log displayed.
- Existing check-in records for Ahmed Test and Hannan Amin were visible.
- Session title encoding was corrected and verified.

Correctly displayed session title:

`AI for Enterprise — Practical Guide`

**Status: PASS**

### 4.4 Delegate Dashboard

- Delegate login completed successfully.
- Conference Schedule displayed five sessions.
- Digital Pass loaded successfully.
- Delegate name, organization, pass code and attendance information were displayed.

**Observed pass information:**
- Delegate: Hannan Amin
- Organization: FAST NUCES
- Pass code: `DDEMO0001`
- Recorded attendance: Keynote: Digital Pakistan at 09:03 AM

**Status: PASS**

## 5. Live Engagement & Networking Verification

### 5.1 Live Audience Poll

The Live Poll page was tested using the Delegate account.

**Observed results:**

| Poll Option | Votes | Percentage |
|---|---:|---:|
| AI & Generative Tools | 2 | 50% |
| Fintech & Digital Banking | 1 | 25% |
| Cloud Infrastructure & DevOps | 1 | 25% |
| Cybersecurity & Data Privacy | 0 | 0% |
| **Total** | **4** | **100%** |

- Existing vote was displayed correctly.
- Poll results were visible.
- One-vote-per-account behavior was displayed.

**Status: PASS**

### 5.2 Delegate & Speaker Networking

Networking was tested across Delegate, Speaker, Sponsor and Organizer accounts.

Verified operations:

- Participant directory loading.
- Sending connection invitations.
- Receiving invitations in another account.
- Accepting connection requests.
- Rejecting connection requests.
- Cross-account connection synchronization.
- Connection status updates.

The Delegate interface displayed connected participants, including Ahmed Test, Organizer Admin, Speaker One and Sponsor Co.

**Status: PASS**

## 6. Live Organizer ROI Report

**Event:** Digital Pakistan Summit 2026  
**Location:** Expo Centre Lahore

The following values were observed in the Organizer ROI Report:

| Metric | Observed Value |
|---|---:|
| Registered Delegates | 2 |
| Attended Delegates | 2 |
| Verified Check-ins | 2 |
| Attendance Rate | 100% |
| Networking Connections | 8 |
| Poll Votes | 4 |
| Event Revenue | PKR 2,500,000 |
| Event Cost | PKR 1,200,000 |
| Net Return | PKR 1,300,000 |
| Sponsor Investment | PKR 10,000 |
| Qualified Sponsor Leads | 2 |
| Investment per Lead | PKR 5,000 |
| Event ROI | 108.3% |

**ROI calculation:**

\[
ROI = \frac{Revenue-Cost}{Cost}\times100
\]

\[
ROI = \frac{2,500,000-1,200,000}{1,200,000}\times100
=108.3\%
\]

**Status: PASS**

*Note: The automated test suite reported 150.0% ROI using its test dataset. The live Organizer report displayed 108.3% using the event's recorded revenue and cost. These are separate test contexts.*

## 7. API Connectivity & Database Verification

- Frontend successfully connected to the CodeIgniter API.
- Public events endpoint returned valid event data.
- CORS configuration was corrected and tested.
- Backend API restarted successfully.
- Database session title encoding issue was identified and corrected.
- Correct session title was verified in both Delegate and Speaker interfaces.

**Status: PASS**

## 8. External Integrations Requiring Credentials

The following integrations require external credentials or additional live configuration before their external delivery can be fully verified.

1. **Firebase Realtime Database**
   - Requires Firebase web configuration in `frontend/assets/js/config.js` and/or backend Firebase environment variables.
   - REST polling fallback was verified active.

2. **EmailJS**
   - Requires `publicKey`, `serviceId`, `templateId` and `reminderTemplateId` in frontend configuration.
   - Live external email delivery remains subject to valid credentials.

3. **Google Sign-In**
   - Requires a valid `GOOGLE_CLIENT_ID` in backend configuration.

4. **Email OTP / SMTP**
   - Requires valid `SMTP_*` settings in `backend/.env`.
   - Live email OTP delivery requires SMTP configuration.

5. **Live Chrome DevTools Walkthrough**
   - A separate Chrome remote-debugging walkthrough was not completed during the automated testing phase.

These items are configuration-dependent and should not be considered fully verified for live external delivery.

## 9. Final Testing Summary

| Testing Area | Result |
|---|---|
| PHPUnit Automated Tests | 8/8 Passed |
| API & Security Suite | 37/37 Passed |
| Frontend JavaScript Checks | Passed |
| DOM ID Consistency | 231 Verified, 0 Missing |
| Organizer Browser Testing | Passed |
| Sponsor Browser Testing | Passed |
| Speaker Browser Testing | Passed |
| Delegate Browser Testing | Passed |
| Live Audience Poll | Passed |
| Networking | Passed |
| Sponsor Lead Capture | Passed |
| Organizer ROI Report | Passed |
| API Connectivity & CORS | Passed |
| Database Session Title Encoding | Corrected and Verified |

### Overall Conclusion

The EventIntel application successfully passed the recorded automated PHPUnit tests, API and security checks, frontend integrity checks, and manual browser verification of its four main user roles.

Core application workflows, including event management, delegate passes, session check-in, live polls, networking, sponsor lead capture and Organizer ROI reporting, were successfully verified.

Firebase push delivery, EmailJS live email delivery, Google Sign-In and SMTP-based Email OTP still require external credentials and live configuration.

**Final Assessment:** Core functional and security testing passed. External integrations remain subject to configuration and additional live verification.

---

**End of Report**