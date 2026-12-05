# Naukri Resume Automation

![Node.js](https://img.shields.io/badge/Node.js-22%2B%20%7C%2024%20LTS-339933?logo=node.js&logoColor=white)
![Puppeteer](https://img.shields.io/badge/Puppeteer-v26-40B5A4?logo=puppeteer&logoColor=white)
![GitHub Actions](https://img.shields.io/badge/Scheduler-GitHub%20Actions%20(3x%20IST)-2088FF?logo=githubactions&logoColor=white)
![Tests](https://img.shields.io/badge/Tests-54%20Passing%20(node%3Atest)-brightgreen)
![License](https://img.shields.io/badge/License-ISC-blue)

A production-grade, cloud-scheduled Node.js & Puppeteer automation system that keeps your Naukri.com jobseeker profile refreshed by uploading your latest PDF resume **three times daily (08:00, 12:00, and 21:00 IST)** via **GitHub Actions**—even when your local machine is completely shut down—and sends a confirmation email via Gmail SMTP after every verified upload.

---

## Key Capabilities

- **Cloud-Native 3x Daily Scheduling:** Runs automatically on `ubuntu-latest` GitHub-hosted runners at **08:00 AM**, **12:00 PM**, and **09:00 PM IST** (`Asia/Kolkata`) with concurrency locking and manual `workflow_dispatch` support.
- **Automated Success Email Notifications:** Sends a clean HTML + plain-text confirmation email via Nodemailer and Gmail SMTP (`smtp.gmail.com:465`, TLS) **strictly after** authentication, HTTP `2xx`, and profile DOM verification all succeed—completely isolated so an email error never fails or retries a verified upload.
- **Encrypted Session Hydration (Zero Repeated Logins):** Reuses your authenticated Naukri session via an encrypted GitHub Actions secret (`NAUKRI_SESSION_DATA_B64`) synced directly from your local Chromium profile—avoiding unnecessary credential submissions and minimizing OTP/CAPTCHA prompts.
- **Strict 8-State Authentication Classifier:** Distinguishes `AUTHENTICATED`, `SESSION_EXPIRED`, `EMAIL_VERIFICATION_REQUIRED`, `CAPTCHA_REQUIRED`, `INVALID_CREDENTIALS`, `ACCOUNT_RESTRICTED`, `NETWORK_FAILURE`, and `UNKNOWN`. Never bypasses security challenges and never falsely reports authentication.
- **Verified Resume Uploads (Zero False Positives):** Validates the PDF (`%PDF-` header, size, readability), targets `#attachCV` specifically (excluding profile photo inputs), and marks success **only** after observing Naukri's upload confirmation message or an `HTTP 200`/`201` upload response paired with profile DOM reflection.
- **Observability & Operational Health:** Structured JSONL logs with automatic secret redaction, categorized failure/success screenshots, persistent sanitized execution history across ephemeral CI runs, and operational health reporting (`npm run health`).
- **Crash & Overlap Protection:** Atomic PID-aware execution lock (`data/automation.lock`), stale Chromium `SingletonLock` crash recovery, profile corruption detection, and GitHub Actions workflow concurrency controls.

---

## Architecture Overview

```text
┌──────────────────────────────────────────────────────────────────────────┐
│                        Local Machine (One-Time Setup)                    │
│  1. npm run auth:setup          -> Interactive login / OTP in Chromium   │
│  2. node NaukriResumeScript.js session-sync                              │
│     -> Validates strict Base64 Naukri cookies & uploads to GitHub Secret │
└────────────────────────────────────┬─────────────────────────────────────┘
                                     │ Encrypted Secret: NAUKRI_SESSION_DATA_B64
                                     ▼
┌──────────────────────────────────────────────────────────────────────────┐
│                 GitHub Actions (08:00 / 12:00 / 21:00 IST)               │
│  1. Validate resume PDF & fail fast if secret missing                    │
│  2. Restore sanitized data/execution-history.jsonl cache                 │
│  3. Hydrate *.naukri.com cookies into headless Chromium (Puppeteer v26)  │
│  4. Navigate to /mnjuser/profile & verify live AUTHENTICATED state       │
│  5. Upload PDF via #attachCV & verify HTTP 200/201 + DOM confirmation    │
│  6. Send Gmail SMTP confirmation email (isolated step, deduplicated)     │
│  7. Save history cache & upload sanitized diagnostics on failure         │
└──────────────────────────────────────────────────────────────────────────┘
```

For a deep dive into Naukri's cookie lifecycle, API limitations, and unattended boundaries, see [docs/AUTHENTICATION_ARCHITECTURE.md](docs/AUTHENTICATION_ARCHITECTURE.md).

---

## Project Structure

```text
.
├── .github/workflows/
│   └── naukri-resume-update.yml   # Primary 3x daily IST GitHub Actions workflow
├── docs/
│   └── AUTHENTICATION_ARCHITECTURE.md
├── src/
│   ├── auth.js                    # Session-first auth, 8-state classifier, manual OTP/CAPTCHA pause
│   ├── browser.js                 # Persistent Chromium launcher, profile integrity & lock recovery
│   ├── cli.js                     # CLI router (run, auth-setup, session-export, session-sync, etc.)
│   ├── config.js                  # .env loader, validation, and secret-safe config summary
│   ├── constants.js               # Auth states, error categories, URLs, scoped selectors
│   ├── history.js                 # Execution history (JSONL) & separated operational health metrics
│   ├── lock.js                    # Atomic file lock with stale-PID detection
│   ├── logger.js                  # Structured JSONL + console logger with secret redaction
│   ├── notifications/
│   │   └── email.js               # Nodemailer Gmail SMTP confirmation emailer (strict 5-point gate)
│   ├── runner.js                  # End-to-end execution orchestrator with guaranteed cleanup
│   ├── session.js                 # Strict Base64 Naukri cookie export, validation & CI hydration
│   ├── uploader.js                # Profile navigation, #attachCV upload & strict HTTP/DOM verification
│   └── validator.js               # Resume PDF validation (existence, .pdf, %PDF- header, size)
├── test/                          # 47 automated tests (9 suites) using Node's built-in node:test
├── utils/
│   └── Kunj_Maheshwari.pdf        # Resume PDF uploaded by default
├── Jenkinsfile                    # Retained for optional manual local Jenkins builds (cron disabled)
├── NaukriResumeScript.js          # Backward-compatible CLI entry point
├── .env.example                   # Safe environment variable template
└── package.json
```

**Runtime Directories (gitignored automatically):**
- `browser-profile/` — Local persistent Chromium profile (never committed, cached, or uploaded)
- `data/` — Execution lock (`automation.lock`) and history (`execution-history.jsonl`)
- `logs/` — Structured per-run (`<executionId>.jsonl`) and aggregate (`automation.jsonl`) logs
- `screenshots/` — Categorized screenshots (`success/`, `auth-failure/`, `navigation-failure/`, `upload-failure/`, `unexpected/`)

---

## Prerequisites

- **Node.js:** `22.12+` (recommended **Node.js 24 LTS**)
- **npm:** `10+`
- **GitHub CLI (`gh`):** Authenticated (`gh auth login`) for one-command secret synchronization
- A valid Naukri.com jobseeker account and your resume saved as a `.pdf` file

---

## Quick Start

### 1. Clone & Install

```bash
git clone https://github.com/KunjMaheshwari/Naukri-Resume-Automation.git
cd Naukri-Resume-Automation
npm install
npx puppeteer browsers install chrome
```

### 2. Validate Local Setup

```bash
cp .env.example .env
npm run validate:env
```

### 3. Authenticate Locally (One-Time Setup)

Open a visible Chromium window to sign in to Naukri manually (completing any email OTP or CAPTCHA if prompted):

```bash
npm run auth:setup
```

Once the script prints `Authentication setup completed and session persisted`, your authenticated session is saved in `browser-profile/`.

### 4. Sync Encrypted Session to GitHub Actions

Validate and upload your authenticated Naukri cookies directly into the GitHub Actions encrypted secret `NAUKRI_SESSION_DATA_B64`:

```bash
node NaukriResumeScript.js session-sync
```

> **Note:** Always use `node NaukriResumeScript.js session-sync` (or `node NaukriResumeScript.js session-export | gh secret set NAUKRI_SESSION_DATA_B64`). Never pipe `npm run session:export` directly into `gh secret set`, as `npm run` writes a multi-line script banner to stdout.

### 5. Trigger a Controlled Cloud Verification Run

```bash
gh workflow run naukri-resume-update.yml
```

Monitor the run under **GitHub -> Actions -> Naukri Resume Update** or via `gh run list --workflow=naukri-resume-update.yml`.

---

## GitHub Actions Schedule

Defined in [.github/workflows/naukri-resume-update.yml](.github/workflows/naukri-resume-update.yml) using UTC cron expressions (IST = UTC+05:30):

| Daily Run | IST (`Asia/Kolkata`) | UTC Cron Expression |
|---|---|---|
| Morning | `08:00 AM IST` | `30 2 * * *` |
| Midday | `12:00 PM IST` | `30 6 * * *` |
| Night | `09:00 PM IST` | `30 15 * * *` |

**Workflow Safeguards:**
- **Concurrency control:** `group: naukri-resume-update`, `cancel-in-progress: false` prevents overlapping runs.
- **Timeout:** Hard 15-minute job limit.
- **Sanitized History Cache:** Persists only `data/execution-history.jsonl` across runs via `actions/cache/restore@v4` and `actions/cache/save@v4`.
- **Failure Diagnostics:** Uploads sanitized `logs/**`, `screenshots/**`, and `data/execution-history.jsonl` on failure (14-day retention; `browser-profile/` is never included).

---

## Email Notifications (Gmail SMTP)

After every **verified** resume upload (scheduled or manual `workflow_dispatch`), GitHub Actions sends a confirmation email using Nodemailer over Gmail SMTP (`smtp.gmail.com`, port `465`, `secure: true`).

### Strict Trigger Conditions

An email is sent **only** when all 5 conditions pass:
1. `authStatus === "AUTHENTICATED"`
2. `uploadStatus === "VERIFIED"`
3. HTTP response status is `2xx` (e.g. `200`)
4. Profile DOM verification confirmed the uploaded resume (`domVerified === true`)
5. Final execution result is `SUCCESS`

No email is sent on authentication failures, OTP/CAPTCHA prompts, failed uploads, HTTP-only responses without DOM verification, or cancelled workflows. Duplicate emails for the same `executionId` are suppressed via `data/email-notification-state.json`. Notification failures are isolated (`continue-on-error: true`) and reported separately in the GitHub Actions job summary without failing or retrying the resume upload.

### Gmail App Password Setup

1. Sign in to your Google Account and enable **2-Step Verification** under **Security**.
2. Go to **Google Account -> Security -> App passwords**.
3. Create a new App Password (e.g. name it `Naukri Resume Automation`) and copy the 16-character generated password.
4. **Never** use your regular Google account password and **never** commit the App Password to Git.

### GitHub Repository Secrets Required

Add these three encrypted secrets under **Settings -> Secrets and variables -> Actions** (or via `gh secret set`):

| Secret Name | Purpose |
|---|---|
| `MAIL_USERNAME` | Gmail sender address (e.g. `yourname@gmail.com`) |
| `MAIL_APP_PASSWORD` | 16-character Gmail App Password |
| `NOTIFICATION_EMAIL` | Recipient email address |

```bash
gh secret set MAIL_USERNAME
gh secret set MAIL_APP_PASSWORD
gh secret set NOTIFICATION_EMAIL
```

### Example Success Email

```text
Subject: Naukri Resume Successfully Updated – 05 Dec 2026

Naukri Resume Update Successful

Hello,

Your resume has been successfully updated on Naukri.

Execution Details:

* Status: SUCCESS
* Resume: Kunj_Maheshwari.pdf
* Platform: Naukri
* Upload Verification: Successful
* HTTP Response: 200
* Updated Date: 05 Dec 2026
* Execution Time: 08:00:05 am IST
* Trigger: SCHEDULED

Your latest resume is now reflected in your Naukri profile.

This is an automated notification from Naukri Resume Automation.
```

### Troubleshooting Email Notifications

- **Notification skipped with missing env vars:** Confirm `MAIL_USERNAME`, `MAIL_APP_PASSWORD`, and `NOTIFICATION_EMAIL` are configured in GitHub Actions repository secrets.
- **`Invalid login` / `535-5.7.8` SMTP error:** Ensure 2-Step Verification is active on the Gmail account and that `MAIL_APP_PASSWORD` is a valid Gmail App Password (not your regular password).
- **SMTP timeout:** Transient network issues are isolated from the upload step; verify the upload outcome separately in the GitHub Actions job summary (`Upload step outcome: success`).

---

## CLI & NPM Commands

| Command | Purpose |
|---|---|
| `npm run upload:resume` | Run a single resume upload locally (`npm start` alias) |
| `npm run auth:setup` | Open visible browser for manual Naukri login / OTP setup |
| `node NaukriResumeScript.js session-sync` | Validate local cookies and upload to GitHub secret `NAUKRI_SESSION_DATA_B64` |
| `node NaukriResumeScript.js session-export` | Output pure single-line Base64 Naukri cookies to stdout (diagnostics to stderr) |
| `node NaukriResumeScript.js notify-email` | Send confirmation email for the latest verified execution (never triggers upload) |
| `npm run validate:env` | Validate environment variables and resume PDF integrity |
| `npm run health` | Output JSON operational health report (exits `0` if healthy, `1` if attention needed) |
| `npm run status` | Display persistent profile integrity, schedule, and recent execution history |
| `npm test` | Execute all 47 automated tests (`node:test`) |

---

## Environment Variables

All variables are optional for local session-based runs. Copy `.env.example` to `.env` to customize:

| Variable | Default | Description |
|---|---|---|
| `RESUME_PATH` | `utils/Kunj_Maheshwari.pdf` | Path to your PDF resume (relative or absolute) |
| `NAUKRI_SESSION_DATA_B64` | *(empty)* | Base64-encoded `*.naukri.com` cookies for CI runners (GitHub Secret) |
| `HEADLESS` | `true` | `true` for background execution, `false` for visible debugging |
| `BROWSER_PROFILE_DIR` | `browser-profile` | Persistent local Chromium `userDataDir` |
| `CHROME_EXECUTABLE_PATH` | *(bundled)* | Optional custom Chrome/Chromium binary path |
| `AUTO_LOGIN_ON_EXPIRE` | `false` | Keep `false` to prevent automated credential retries on session expiry |
| `ALLOW_MANUAL_INTERVENTION` | `true` (non-headless) | Pause for manual OTP/CAPTCHA verification in visible mode |
| `MANUAL_VERIFICATION_TIMEOUT_SEC` | `300` | Timeout (seconds) while waiting for manual login/OTP |
| `NAVIGATION_TIMEOUT_MS` | `60000` | Page navigation timeout (ms) |
| `SELECTOR_TIMEOUT_MS` | `20000` | Element wait timeout (ms) |
| `UPLOAD_VERIFY_TIMEOUT_MS` | `30000` | Upload HTTP/DOM verification timeout (ms) |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error` |
| `NAUKRI_USERNAME` / `NAUKRI_PASSWORD` | *(empty)* | Optional; unused in CI (`AUTO_LOGIN_ON_EXPIRE=false`) |

---

## Authentication States & Recovery

| Auth Status | Meaning | Action |
|---|---|---|
| `AUTHENTICATED` | Active session verified on `/mnjuser/profile` | Proceeds to `#attachCV` upload |
| `SESSION_EXPIRED` | Redirected to login or logged-out page | Run `npm run auth:setup` then `node NaukriResumeScript.js session-sync` |
| `EMAIL_VERIFICATION_REQUIRED` | Naukri requested email OTP | Complete OTP via `npm run auth:setup`, then re-sync secret |
| `CAPTCHA_REQUIRED` | Naukri presented human verification | Complete check via `npm run auth:setup`, then re-sync secret |
| `ACCOUNT_RESTRICTED` | Account temporarily locked/restricted | Wait for cooldown and verify access directly on Naukri.com |
| `INVALID_CREDENTIALS` | Credentials rejected | Check `.env` credentials (if using `AUTO_LOGIN_ON_EXPIRE=true`) |
| `NETWORK_FAILURE` | DNS, offline, timeout, or 5xx error | Transient; retry on next scheduled run |

### 30-Second Cloud Session Recovery

If a GitHub Actions run fails with `NEEDS_MANUAL_AUTH` (for example, after a password change or Naukri refresh-token rotation):

```bash
npm run auth:setup
node NaukriResumeScript.js session-sync
gh workflow run naukri-resume-update.yml
```

---

## Security & Compliance

- **Zero Secrets in Git:** `.env*`, `browser-profile/`, `logs/`, `screenshots/`, `data/`, and cookie files are excluded in [.gitignore](.gitignore).
- **Strict Log Redaction:** Passwords, `NAUKRI_SESSION_DATA_B64`, cookies, OTPs, and auth tokens are automatically redacted from console and JSONL log files.
- **Domain & Expiry Enforcement:** `src/session.js` validates strict single-line Base64, strips expired cookies, rejects non-`naukri.com` domains, and requires active `nauk_rt` or `nauk_sid` cookies.
- **No Security Bypasses:** Never uses stealth plugins, CAPTCHA solvers, OTP scraping, or anti-bot evasion. Intended strictly for authorized personal profile maintenance.

---

## Testing

The project uses Node's built-in `node:test` runner (zero test-framework dependencies):

```bash
npm test
```

Test coverage across 9 suites (47 tests):
- Configuration, timezone, and schedule validation (`test/config.test.js`)
- Resume PDF validation (`test/validator.test.js`)
- 8-state auth classification and session-first enforcement (`test/auth.test.js`)
- Persistent Chromium launch, cookie survival, profile corruption detection, and stale `SingletonLock` recovery (`test/browser.test.js`)
- Scoped `#attachCV` upload verification and telemetry false-positive rejection (`test/uploader.test.js`)
- Strict Base64 session export/hydration, banner/expiry/domain rejection, and GitHub Actions YAML validation (`test/session-and-workflow.test.js`)
- Atomic lock concurrency protection (`test/lock.test.js`), structured log redaction (`test/logger.test.js`), and runner/health metric separation (`test/runner.test.js`)

---

## Optional Local Jenkins Usage

[Jenkinsfile](Jenkinsfile) is preserved for optional manual local builds (`Build Now`). Its `triggers { cron(...) }` block is intentionally disabled so **GitHub Actions remains the single automatic scheduler**.

---

## License

ISC
