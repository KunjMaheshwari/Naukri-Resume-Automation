# Naukri Authentication Architecture & Unattended Automation Analysis

This document explains how authentication works in `Naukri-Resume-Automation`, what Naukri officially supports, and the exact technical boundaries of unattended ("zero-touch") execution.

---

## 1. Investigation Summary: Does Naukri Support Official Unattended Auth?

| Mechanism | Supported by Naukri for Jobseekers? | Notes |
|---|---|---|
| **Public Jobseeker REST API / OAuth 2.0** | **No** | Info Edge (Naukri) does not offer a public developer portal, OAuth flow, or personal API tokens for jobseekers. Official APIs are restricted to enterprise B2B recruiters and ATS partners. |
| **Programmatic Email OTP / TOTP API** | **No** | Email/SMS OTPs are time-sensitive human verification challenges. Naukri does not provide a supported jobseeker OTP webhook or TOTP integration. Scraping personal email inboxes or circumventing OTP/CAPTCHA violates security best practices and is intentionally not implemented. |
| **Persistent Browser Session Reuse** | **Yes (via standard web session cookies)** | Once authenticated in a real browser profile, Naukri issues long-lived persistent refresh/session cookies (`nauk_rt`, `nauk_sid`, `nauk_otl`, `MYNAUKRI[UNID]`, 1-year expiry) alongside short-lived access cookies (`nauk_at`, `is_login`, ~1-hour expiry). |

**Bottom Line:** Permanent, guaranteed 100% zero-touch authentication is **not** officially provided by Naukri via any API or OAuth token. However, **long-running unattended operation via persistent Chromium profile reuse** is technically viable and empirically verified—requiring manual intervention **only** if Naukri explicitly revokes the long-lived refresh session server-side.

---

## 2. How Naukri's Web Session Persistence Works

Live inspection of the authenticated `browser-profile/` confirms Naukri stores **16 persistent cookies (0 session-only cookies)** in Chromium's on-disk SQLite store (`browser-profile/Default/Cookies`):

- **Short-lived access cookies (~1 hour):** `nauk_at`, `is_login`
- **Long-lived refresh/session cookies (~1 year):** `nauk_rt` (`HttpOnly`, `Secure`), `nauk_sid` (`HttpOnly`, `Secure`), `nauk_otl`, `MYNAUKRI[UNID]`

When the automation launches Chromium with the same `userDataDir` (`browser-profile/`) on a later scheduled run (e.g. 5–13 hours later):
1. Chromium loads all 16 persistent cookies and `localStorage` from disk.
2. Navigating directly to `https://www.naukri.com/mnjuser/profile` triggers Naukri's own frontend/backend session refresh using `nauk_rt` if `nauk_at` has elapsed.
3. No username/password submission occurs, and no new-device login event is generated—avoiding unnecessary email OTP prompts.

---

## 3. Session-First Execution Architecture

```text
Scheduled Trigger (07:00 / 12:00 / 18:00 IST)
  │
  ▼
1. Validate Config & Resume PDF (%PDF- header, size, readability)
  │
  ▼
2. Acquire Atomic Execution Lock (data/automation.lock)
  │
  ▼
3. Profile Integrity & Crash-Lock Check
   ├── Dead-PID SingletonLock? ──► Clean up safely & continue
   ├── Active Chromium lock?   ──► Fail with LOCK_ERROR (no overlap)
   └── Corrupted Local State?  ──► Fail with PROFILE_CORRUPTED (never wipe/reset)
  │
  ▼
4. Launch Headless Chromium with Persistent userDataDir (browser-profile/)
  │
  ▼
5. Navigate Directly to https://www.naukri.com/mnjuser/profile
   └── Allow SPA / refresh-token hydration to settle
  │
  ▼
6. Classify Auth State Strictly (8 states)
   ├── AUTHENTICATED ──► Proceed to #attachCV upload & strict HTTP/DOM verification
   ├── NETWORK_FAILURE ──► Scheduler retries up to MAX_RETRIES (transient)
   └── SESSION_EXPIRED / EMAIL_VERIFICATION_REQUIRED / CAPTCHA_REQUIRED /
       INVALID_CREDENTIALS / ACCOUNT_RESTRICTED
       ──► Stop safely (NEEDS_MANUAL_AUTH), capture screenshot,
           NEVER bypass security, NEVER retry continuously,
           NEVER submit credentials when AUTO_LOGIN_ON_EXPIRE=false
```

---

## 4. Resilience & Recovery Guarantees

- **Browser Shutdown:** Always awaits `browser.close()` in `finally` (never calls `process.exit()` prematurely), ensuring Chromium flushes SQLite cookie journals cleanly to disk.
- **Machine Crash / Reboot Recovery:** `cleanupStaleChromiumLock()` checks `SingletonLock` on startup and removes it **only** if the recorded hostname matches the current host and the PID is no longer alive.
- **Profile Corruption Protection:** `inspectBrowserProfile()` validates `Local State` and `Default/Preferences` JSON before launch and refuses to silently create a fresh profile if corruption is detected.
- **Health Monitoring:** `npm run health` returns a machine-readable JSON report (profile health, success rate, consecutive failures, last upload timestamp) with exit code `0` (healthy) or `1` (attention needed).

---

## 5. When Manual Intervention Is Still Required

Even with persistent session reuse, Naukri may legitimately invalidate your session server-side if:
- You change your Naukri password or click "Logout from all devices".
- Your network/IP changes dramatically (e.g., switching VPN regions or moving to cloud data-center IPs).
- Naukri rotates refresh tokens or enforces a periodic security re-verification policy.
- `browser-profile/` is deleted or moved to a different OS user/machine (Chromium encrypts cookies with the local OS keychain).

When any of these occur, the scheduler stops safely with `NEEDS_MANUAL_AUTH` and `npm run health` exits `1`. Refresh the session in ~30 seconds with:

```bash
npm run auth:setup
```
