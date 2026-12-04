# Naukri Resume Automation

A reliable, production-hardened Node.js automation system that keeps your Naukri.com profile updated by re-uploading your latest PDF resume three times every day (`Asia/Kolkata` timezone) using a persistent authenticated browser profile.

---

## Project Architecture

The application is structured into focused, testable modules:

```text
.
├── NaukriResumeScript.js        # CLI entry point (backward-compatible)
├── src/
│   ├── cli.js                   # Commands: run, auth-setup, scheduler, validate-env, status
│   ├── config.js                # .env loading, defaults, and startup validation
│   ├── constants.js             # Auth statuses, error categories, URLs, robust selectors
│   ├── logger.js                # Structured JSONL + console logging with secret redaction
│   ├── lock.js                  # Atomic file lock with stale-PID cleanup (prevents overlaps)
│   ├── history.js               # Persistent execution history (data/execution-history.jsonl)
│   ├── validator.js             # Resume PDF validation (existence, .pdf, %PDF- header, size)
│   ├── browser.js               # Persistent Chromium launcher, dialog handling, screenshots
│   ├── auth.js                  # Session reuse, auth state classifier, manual OTP/CAPTCHA pause
│   ├── uploader.js              # Profile navigation, resume upload, and strict DOM/HTTP verification
│   ├── runner.js                # Single-run orchestrator (validation, lock, browser, history)
│   ├── scheduler.js             # 3x daily Asia/Kolkata cron scheduler with smart retry policy
│   └── notifier.js              # Telegram Bot API notifications with deduplication & redaction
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
| `NAUKRI_USERNAME` | Optional* | *(empty)* | Naukri email/username (used only if persistent session expires) |
| `NAUKRI_PASSWORD` | Optional* | *(empty)* | Naukri password (used only if persistent session expires) |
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
| `NOTIFICATIONS_ENABLED` | No | `false` (or `true` if Telegram vars set) | Enable Telegram Bot API notifications |
| `TELEGRAM_BOT_TOKEN` | If enabled | *(empty)* | Bot token from `@BotFather` |
| `TELEGRAM_CHAT_ID` | If enabled | *(empty)* | Your Telegram chat/user ID |
| `NOTIFICATION_TIMEOUT_MS` | No | `10000` | HTTP timeout for Telegram API calls (ms) |
| `NOTIFICATION_AUTH_COOLDOWN_MIN` | No | `360` | Cooldown (minutes) to suppress duplicate identical auth-expired/OTP alerts |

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

## Three-Times-Daily Scheduling Setup

Start the built-in scheduler (defaults to `07:00`, `12:00`, and `18:00` in `Asia/Kolkata`):

```bash
npm run scheduler
```

Customize execution times in `.env`:

```env
SCHEDULE_TIMEZONE=Asia/Kolkata
SCHEDULE_TIMES=08:00,13:30,19:00
```

Scheduler guarantees:
- **Overlap prevention:** Both in-memory guard and atomic file lock (`data/automation.lock`) prevent simultaneous runs.
- **Smart retries:** Retries recoverable failures (network/navigation/transient upload errors) up to `MAX_RETRIES`.
- **No auth retry loops:** Immediately stops retrying if `EMAIL_VERIFICATION_REQUIRED`, `CAPTCHA_REQUIRED`, `INVALID_CREDENTIALS`, `ACCOUNT_RESTRICTED`, or `SESSION_EXPIRED` occurs.
- **Execution history:** Every run is logged to `data/execution-history.jsonl` with execution ID, timestamps, auth status, upload verification status, duration, and error details.

For keeping the scheduler running across terminal sessions on macOS/Linux, you can run it under `pm2`, `launchd`, or `systemd`:

```bash
# Example with pm2
pm2 start "npm run scheduler" --name naukri-resume-scheduler
pm2 save
```

---

## Telegram Notifications & Monitoring

Built-in zero-dependency notifications using Node's native `fetch` and the Telegram Bot API.

### Setup

1. Open Telegram and message `@BotFather` to create a bot (`/newbot`) and copy the bot token.
2. Start a chat with your new bot, then retrieve your numeric chat ID (for example via `@userinfobot` or `https://api.telegram.org/bot<TOKEN>/getUpdates`).
3. Add these variables to `.env`:

```env
NOTIFICATIONS_ENABLED=true
TELEGRAM_BOT_TOKEN=your_bot_token
TELEGRAM_CHAT_ID=your_chat_id
NOTIFICATION_TIMEOUT_MS=10000
NOTIFICATION_AUTH_COOLDOWN_MIN=360
```

4. Send a test notification:

```bash
npm run notify:test
```

### Notification Behavior & Safety

- **Triggers:** Sent after every execution (success, upload failure, lock skip), immediately when authentication expires (`SESSION_EXPIRED`) or Naukri requests additional verification (`EMAIL_VERIFICATION_REQUIRED`, `CAPTCHA_REQUIRED`, `ACCOUNT_RESTRICTED`), and on unexpected scheduler failures.
- **Included Fields:** Execution time (`Asia/Kolkata`), execution ID, trigger, result, auth status, upload verification status, duration, and latest health summary (success rate and consecutive failures).
- **Duplicate Prevention:** Tracks notified `executionId`s in `data/notification-state.json` (never notifies the same execution twice), suppresses repeated identical unresolved auth-expiry alerts within `NOTIFICATION_AUTH_COOLDOWN_MIN` (auto-resetting after a successful run), and avoids intermediate retry spam in the scheduler.
- **Failure Isolation:** All Telegram API calls are timeout-bounded and isolated; notification failures are logged as warnings and never cause a resume upload run to fail.
- **Privacy & Secret Protection:** Passwords, usernames, `TELEGRAM_BOT_TOKEN`, cookies, OTP codes, and local filesystem paths are automatically redacted before any message is sent.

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
| `scheduler` | `node NaukriResumeScript.js scheduler` | Start 3x daily `Asia/Kolkata` scheduler |
| `status` | `node NaukriResumeScript.js status` | View session profile status & execution history |
| `health` | `node NaukriResumeScript.js health` | Output JSON health & monitoring summary (exit 0/1) |
| `notify:test` | `node NaukriResumeScript.js notify-test` | Send a test Telegram notification to verify config |
| `validate:env` | `node NaukriResumeScript.js validate-env` | Validate environment config and resume PDF |
| `test` | `node --test test/*.test.js` | Run automated test suite |

---

## License

ISC
