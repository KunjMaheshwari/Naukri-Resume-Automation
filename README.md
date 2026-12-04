# Naukri Resume Automation

A reliable, production-hardened Node.js automation system that keeps your Naukri.com profile updated by re-uploading your latest PDF resume three times every day (`Asia/Kolkata` timezone) using a persistent authenticated browser profile.

---

## Project Architecture

The application is structured into focused, testable modules:

```text
.
├── .github/workflows/
│   └── naukri-resume-update.yml # Primary 3x daily IST GitHub Actions workflow
├── Jenkinsfile                  # Retained for optional manual local Jenkins builds (cron disabled)
├── NaukriResumeScript.js        # CLI entry point (backward-compatible)
├── src/
│   ├── cli.js                   # Commands: run, auth-setup, session-export, validate-env, status, health
│   ├── config.js                # .env loading, defaults, and startup validation
│   ├── constants.js             # Auth statuses, error categories, URLs, robust selectors
│   ├── logger.js                # Structured JSONL + console logging with secret redaction
│   ├── lock.js                  # Atomic file lock with stale-PID cleanup (prevents overlaps)
│   ├── history.js               # Persistent execution history (data/execution-history.jsonl)
│   ├── session.js               # Encrypted session cookie export & CI hydration
│   ├── validator.js             # Resume PDF validation (existence, .pdf, %PDF- header, size)
│   ├── browser.js               # Persistent Chromium launcher, dialog handling, screenshots
│   ├── auth.js                  # Session reuse, auth state classifier, manual OTP/CAPTCHA pause
│   ├── uploader.js              # Profile navigation, resume upload, and strict DOM/HTTP verification
│   └── runner.js                # Single-run orchestrator (validation, lock, browser, history)
├── test/                        # Automated unit and integration tests (node:test)
├── utils/
│   └── Kunj_Maheshwari.pdf      # Default resume PDF
├── .env.example                 # Safe environment variable template
└── package.json                 # NPM scripts and dependencies
```

Runtime directories (automatically created and excluded from Git):

- `browser-profile/` — Persistent Chromium user data directory storing your authenticated session
- `logs/` — Structured JSONL logs per execution (`<executionId>.jsonl`) and aggregate log (`automation.jsonl`)
- `screenshots/` — Categorized screenshots (`success/`, `auth-failure/`, `navigation-failure/`, `upload-failure/`, `unexpected/`)
- `data/` — Execution lock (`automation.lock`) and execution history (`execution-history.jsonl`)

---

## Prerequisites

- **OS:** macOS, Linux, or Windows
- **Node.js:** 18+ (recommended Node.js 20+ or 24+)
- **npm:** 9+
- A valid personal Naukri.com jobseeker account
- Your latest resume saved as a valid PDF file

---

## Installation

1. Clone the repository:

```bash
git clone https://github.com/KunjMaheshwari/Naukri-Resume-Automation.git
cd Naukri-Resume-Automation
```

2. Install dependencies:

```bash
npm install
```

3. Create your local environment file from the template:

```bash
cp .env.example .env
```

4. Validate your configuration and resume PDF:

```bash
npm run validate:env
```

---

## Environment Configuration

Edit `.env` in the project root (never commit `.env` to Git):

| Variable | Required | Default | Description |
|---|---|---|---|
| `NAUKRI_USERNAME` | Optional* | *(empty)* | Naukri email/username (used only if `AUTO_LOGIN_ON_EXPIRE=true`) |
| `NAUKRI_PASSWORD` | Optional* | *(empty)* | Naukri password (used only if `AUTO_LOGIN_ON_EXPIRE=true`) |
| `NAUKRI_SESSION_DATA_B64` | Required for CI | *(empty)* | Base64-encoded Naukri session cookies exported via `npm run session:export` (stored as GitHub Actions encrypted secret) |
| `RESUME_PATH` | No | `utils/Kunj_Maheshwari.pdf` | Path to your PDF resume |
| `HEADLESS` | No | `true` | `true` for background runs, `false` for visible browser |
| `BROWSER_PROFILE_DIR` | No | `browser-profile` | Local persistent Chromium profile directory |
| `CHROME_EXECUTABLE_PATH` | No | *(bundled)* | Optional custom Chrome/Chromium binary path |
| `ALLOW_MANUAL_INTERVENTION` | No | `true` (when non-headless) | Pause and allow manual OTP/CAPTCHA verification |
| `AUTO_LOGIN_ON_EXPIRE` | No | `false` | Keep `false` to rely strictly on persistent session reuse without repeated credential logins |
| `MANUAL_VERIFICATION_TIMEOUT_SEC` | No | `300` | Seconds to wait for manual verification before timing out |
| `SCHEDULE_TIMEZONE` | No | `Asia/Kolkata` | IANA timezone for scheduled runs |
| `SCHEDULE_TIMES` | No | `07:00,12:00,18:00` | Comma-separated 24-hour `HH:MM` daily execution times |
| `MAX_RETRIES` | No | `2` | Retries for recoverable errors (network/navigation/transient) |
| `RETRY_DELAY_SEC` | No | `60` | Seconds to wait between retries |
| `NAVIGATION_TIMEOUT_MS` | No | `60000` | Page navigation timeout in milliseconds |
| `SELECTOR_TIMEOUT_MS` | No | `20000` | Element wait timeout in milliseconds |
| `UPLOAD_VERIFY_TIMEOUT_MS` | No | `30000` | Upload completion verification timeout in milliseconds |
| `LOG_LEVEL` | No | `info` | Logging verbosity (`debug`, `info`, `warn`, `error`) |

*\*Credentials are optional if you authenticate via `npm run auth:setup` and rely on the persistent browser session.*

---

## Initial Authentication Setup

Because Naukri frequently triggers email OTP or CAPTCHA challenges on fresh logins, you should establish a persistent authenticated browser profile once:

```bash
npm run auth:setup
```

What happens:
1. A visible Chromium window opens using the dedicated `browser-profile/` directory.
2. Complete your Naukri login manually (including any email OTP or CAPTCHA verification if prompted).
3. The script automatically detects once your authenticated Naukri session is active, saves a verification screenshot, and exits cleanly.
4. Your authenticated session is now persisted locally in `browser-profile/`.

---

## Session Persistence Mechanism

For a full technical breakdown of Naukri's cookie/token lifecycle, API availability, and unattended boundaries, see [docs/AUTHENTICATION_ARCHITECTURE.md](docs/AUTHENTICATION_ARCHITECTURE.md).

- Chromium is launched with `userDataDir` pointing to `BROWSER_PROFILE_DIR` (`browser-profile/` by default).
- On every subsequent run, the automation navigates directly to `https://www.naukri.com/mnjuser/profile` **first** to check if the session is still valid.
- If the session is active (`AUTHENTICATED`), it proceeds straight to resume upload **without attempting a login**—dramatically reducing email OTP and CAPTCHA challenges.
- If the session has expired (`SESSION_EXPIRED`), it detects this accurately. In interactive mode (`HEADLESS=false`), it pauses for manual OTP/CAPTCHA verification if prompted. In headless/scheduled mode, it stops cleanly with `NEEDS_MANUAL_AUTH` and **never attempts to bypass** security checks or retry continuously.

---

## Manual Execution

Run a single resume update anytime:

```bash
npm run upload:resume
# or
npm start
```

Run visibly for debugging or interactive OTP handling:

```bash
HEADLESS=false npm run upload:resume
```

Check current session status, schedule configuration, and recent execution history:

```bash
npm run status
```

---

## GitHub Actions Automation (Primary 3x Daily IST Cloud Scheduler)

GitHub Actions (`.github/workflows/naukri-resume-update.yml`) is the single automatic scheduler so resume updates run reliably even when your MacBook is shut down. The local `Jenkinsfile` cron trigger is disabled to prevent duplicate uploads.

### Schedule (UTC -> Asia/Kolkata)

| IST Time | UTC Cron Expression |
|---|---|
| `07:00 AM IST` | `30 1 * * *` |
| `12:00 PM IST` | `30 6 * * *` |
| `06:00 PM IST` | `30 12 * * *` |

Manual execution is also supported via **Actions -> Naukri Resume Update -> Run workflow** (`workflow_dispatch`).

### Setup & Session Secret Sync

1. Authenticate once locally to create your persistent browser session:
   ```bash
   npm run auth:setup
   ```
2. Synchronize the authenticated Naukri cookies directly into the GitHub Actions encrypted secret `NAUKRI_SESSION_DATA_B64` (never pipe `npm run` into `gh secret set` because `npm run` prints a banner to stdout):
   ```bash
   node NaukriResumeScript.js session-sync
   ```
3. Run a controlled manual workflow dispatch in GitHub Actions to verify cloud execution.

### Cloud Safety & Persistence Guarantees

- **No committed secrets or profiles:** `browser-profile/` is never committed, cached, or uploaded as an artifact.
- **Per-run session validation:** Every run hydrates `NAUKRI_SESSION_DATA_B64` into an isolated Chromium context and validates the session live against Naukri before attempting upload.
- **No security bypasses:** If Naukri requires OTP, CAPTCHA, or re-authentication from cloud IPs, the run stops safely with `NEEDS_MANUAL_AUTH` and uploads sanitized failure diagnostics (`logs/**`, `screenshots/**`, `data/execution-history.jsonl`).
- **Execution history retention:** Only sanitized `data/execution-history.jsonl` is persisted across ephemeral runs via `actions/cache/restore` and `actions/cache/save`.
- **Concurrency control:** `concurrency: { group: naukri-resume-update, cancel-in-progress: false }` prevents overlapping runs.

### Manual Recovery Procedure (If Cloud Session Expires)

1. Run `npm run auth:setup` locally and complete login / OTP in the visible browser window.
2. Refresh the GitHub Actions secret:
   ```bash
   node NaukriResumeScript.js session-sync
   ```
3. Trigger a manual run via **Actions -> Naukri Resume Update -> Run workflow** to confirm recovery.

---

## Local Jenkins (Optional Manual Use Only)

Jenkins is the primary scheduler and execution manager for unattended 3x daily resume updates (`07:00`, `12:00`, and `18:00` `Asia/Kolkata`). Both `node-cron` and GitHub Actions scheduled triggers have been removed so there are never conflicting schedulers.

### Prerequisites

- **Jenkins LTS** installed and running locally under the **same macOS user account** that owns `browser-profile/` (e.g. `brew services start jenkins-lts` running as your user via `~/Library/LaunchAgents/homebrew.mxcl.jenkins-lts.plist`).
- Required Jenkins plugins: **Pipeline (`workflow-aggregator` / `pipeline-model-definition`)**, **Git**, **Timestamper**, **Build Timeout**.
- Node.js 18+ and npm available in `/opt/homebrew/bin` or `/usr/local/bin` (the `Jenkinsfile` explicitly prepends both to `PATH`).
- Initial persistent session created once via `npm run auth:setup`.

### Jenkins Job Configuration

1. Open Jenkins (`http://localhost:8080`) and click **New Item**.
2. Enter name: `Naukri-Resume-Automation`, select **Pipeline**, and click **OK**.
3. Under **Pipeline**:
   - **Definition:** `Pipeline script from SCM`
   - **SCM:** `Git`
   - **Repository URL:** `https://github.com/KunjMaheshwari/Naukri-Resume-Automation.git`
   - **Branch Specifier:** `*/main`
   - **Script Path:** `Jenkinsfile`
4. Click **Save**, then click **Build Now** to verify the first manual build end-to-end.

### How the Jenkins Pipeline Protects Your Session

- **Stable External Profile Path:** `Jenkinsfile` points `BROWSER_PROFILE_DIR`, `DATA_DIR`, `LOCK_FILE`, and `HISTORY_FILE` to your stable local directory outside the Jenkins workspace (`/Users/kunjmaheshwari/Desktop/Naukri-Resume-Automation/browser-profile` and `.../data`), so Jenkins workspace cleanups never wipe cookies or history.
- **No Overlapping Builds:** `disableConcurrentBuilds()` in Jenkins + atomic `data/automation.lock` in Node.js prevent concurrent Chromium runs against the same profile.
- **Per-Build Artifacts:** Each build writes logs and screenshots to `${WORKSPACE}/logs` and `${WORKSPACE}/screenshots` and archives them in Jenkins build history (never archiving `browser-profile/`).
- **Strict Build Status:** Jenkins marks a build `SUCCESS` **only** when `npm run upload:resume` exits `0` (verified HTTP `200`/`201` + profile DOM confirmation) and `npm run health` passes.
- **Scheduled Triggers (`Asia/Kolkata`):**
  ```groovy
  triggers {
      cron('''TZ=Asia/Kolkata
  0 7 * * *
  0 12 * * *
  0 18 * * *''')
  }
  ```

### Jenkins Troubleshooting & Authentication Recovery

- **Build fails with `NEEDS_MANUAL_AUTH` (`SESSION_EXPIRED`, `EMAIL_VERIFICATION_REQUIRED`, or `CAPTCHA_REQUIRED`):**
  1. Inspect the archived failure screenshot under the failed Jenkins build's **Build Artifacts** (`screenshots/auth-failure/`).
  2. Run `npm run auth:setup` in your local terminal and complete login / OTP in the visible browser window.
  3. Trigger **Build Now** in Jenkins to confirm recovery.
- **Build fails with `node: command not found`:** Confirm your Node.js binary path (`which node`) is included in `Jenkinsfile` `environment { PATH = ... }`.
- **Build fails with permission / Keychain error:** Confirm Jenkins is running under your interactive macOS user (`brew services list` should show `jenkins-lts started <your-username>`).

---

## Common Authentication Errors

The authentication state classifier distinguishes every state explicitly:

| Auth Status | Meaning | Recommended Action |
|---|---|---|
| `AUTHENTICATED` | Active session verified on Naukri | Proceeds to resume upload |
| `SESSION_EXPIRED` | Redirected to login or logged-out homepage | Run `npm run auth:setup` to refresh persistent session |
| `EMAIL_VERIFICATION_REQUIRED` | Naukri requested email OTP / verification code | Run `npm run auth:setup` and enter the OTP manually in the browser |
| `CAPTCHA_REQUIRED` | Naukri presented a CAPTCHA / human verification check | Run `npm run auth:setup` and solve the check manually |
| `INVALID_CREDENTIALS` | Naukri rejected email/username or password | Update `NAUKRI_USERNAME` and `NAUKRI_PASSWORD` in `.env` |
| `ACCOUNT_RESTRICTED` | Account temporarily locked/blocked | Wait for cooldown and verify account access directly on Naukri |
| `NETWORK_FAILURE` | DNS, offline, timeout, or 5xx error | Automatically retried by scheduler; check internet connectivity |

---

## Troubleshooting

- **Resume upload fails verification:** Inspect the latest screenshot in `screenshots/upload-failure/` and logs in `logs/`. The automation intentionally fails instead of reporting a false positive if neither the Naukri confirmation message nor HTTP 2xx + DOM update is observed.
- **Execution skipped with `SKIPPED_LOCKED`:** Another run is active. If a previous process crashed unexpectedly, stale locks (dead PID or older than 30 minutes) are cleared automatically on the next run.
- **Browser fails to launch:** Run `npm install` or set `CHROME_EXECUTABLE_PATH` in `.env` to your local Chrome binary (e.g., `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` on macOS).
- **GitHub Actions CI note:** GitHub Actions runners are ephemeral and headless; if Naukri requires email OTP on cloud IP addresses, run the local persistent scheduler (`npm run scheduler`) on your own machine instead.

---

## Security Considerations

- **Never commit `.env`** or credentials to Git.
- **Never commit `browser-profile/`**, cookies, or session artifacts (all excluded via `.gitignore`).
- **Log redaction:** Passwords, OTPs, cookies, and auth tokens are automatically redacted from console output and JSONL log files.
- **Personal data:** Resume files and screenshots may contain personal details; `logs/`, `screenshots/`, and `data/` are excluded from Git.
- **Historical Git note:** Earlier commits prior to the refactor contained hardcoded credentials in deleted Python scripts. If those credentials are still in use, rotate your Naukri password immediately.

---

## Testing

Run the full automated test suite (uses Node's built-in `node:test` runner):

```bash
npm test
```

The test suite covers:
- Configuration loading, timezone, and schedule validation
- Resume PDF validation (existence, extension, empty file, `%PDF-` magic header, size limit)
- Authentication state detection for all 8 states and session reuse
- Persistent browser initialization and cookie persistence across Chromium restarts
- Profile navigation and resume upload verification (DOM success, HTTP 2xx + DOM reflection, strict failure on unverified upload)
- Structured logging and secret redaction
- File lock acquisition, overlap blocking, and stale-lock recovery
- Scheduler 3x daily IST cron registration, smart retry policy, and overlap prevention

---

## NPM Scripts

| Script | Command | Purpose |
|---|---|---|
| `upload:resume` | `node NaukriResumeScript.js run` | Run resume update once |
| `start` | `npm run upload:resume` | Alias for single run |
| `auth:setup` | `node NaukriResumeScript.js auth-setup` | Interactive initial login & session persistence |
| `session:export` | `node NaukriResumeScript.js session-export` | Export authenticated Naukri cookies as base64 for GitHub Secret |
| `status` | `node NaukriResumeScript.js status` | View session profile status & execution history |
| `health` | `node NaukriResumeScript.js health` | Output JSON health & monitoring summary (exit 0/1) |
| `validate:env` | `node NaukriResumeScript.js validate-env` | Validate environment config and resume PDF |
| `test` | `node --test test/*.test.js` | Run automated test suite |

---

## License

ISC
