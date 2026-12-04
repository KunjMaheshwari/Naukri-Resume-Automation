"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadConfig } = require("../src/config");
const { AUTH_STATUS, RUN_RESULT, ERROR_CATEGORY } = require("../src/constants");
const { NotificationService, formatExecutionMessage } = require("../src/notifier");
const { runAutomation } = require("../src/runner");
const { AutomationScheduler } = require("../src/scheduler");

describe("Telegram NotificationService", () => {
  let tmpDir;
  let validPdfPath;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "naukri-notifier-test-"));
    validPdfPath = path.join(tmpDir, "Resume.pdf");
    fs.writeFileSync(validPdfPath, "%PDF-1.5\nTest PDF");
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function makeConfig(subdir, overrides = {}) {
    const base = path.join(tmpDir, subdir);
    return loadConfig({
      env: {
        NOTIFICATIONS_ENABLED: "true",
        TELEGRAM_BOT_TOKEN: "123456:TEST_BOT_TOKEN_SECRET",
        TELEGRAM_CHAT_ID: "987654321",
        NOTIFICATION_AUTH_COOLDOWN_MIN: "60",
        NOTIFICATION_STATE_FILE: path.join(base, "notification-state.json"),
        RESUME_PATH: validPdfPath,
        LOGS_DIR: path.join(base, "logs"),
        SCREENSHOTS_DIR: path.join(base, "screenshots"),
        DATA_DIR: path.join(base, "data"),
        LOCK_FILE: path.join(base, "data", "automation.lock"),
        HISTORY_FILE: path.join(base, "data", "history.jsonl"),
        BROWSER_PROFILE_DIR: path.join(base, "profile"),
        NAUKRI_USERNAME: "private-user@example.com",
        NAUKRI_PASSWORD: "SuperSecretPassword!99",
        ...overrides,
      },
      loadDotenv: false,
    });
  }

  const sampleHealth = {
    totalUploadRuns: 10,
    successCount: 9,
    failureCount: 1,
    needsManualAuthCount: 0,
    skippedLockedCount: 0,
    successRatePercent: 90,
    consecutiveFailures: 0,
    healthy: true,
  };

  it("sends Telegram notification on successful execution with time, result, duration, upload status, and health", async () => {
    const config = makeConfig("success-msg");
    const calls = [];
    const mockFetch = async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200 };
    };

    const notifier = new NotificationService(config, { fetch: mockFetch });
    const res = await notifier.notifyExecution(
      {
        executionId: "exec_ok_1",
        trigger: "scheduled_07:00",
        startedAt: "2026-12-05T01:30:00.000Z",
        finishedAt: "2026-12-05T01:30:02.150Z",
        durationMs: 2150,
        result: RUN_RESULT.SUCCESS,
        authStatus: AUTH_STATUS.AUTHENTICATED,
        uploadStatus: "VERIFIED",
      },
      sampleHealth,
    );

    assert.equal(res.sent, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.chat_id, "987654321");
    assert.match(calls[0].body.text, /SUCCESS/);
    assert.match(calls[0].body.text, /Asia\/Kolkata/);
    assert.match(calls[0].body.text, /2\.15s/);
    assert.match(calls[0].body.text, /Upload Status: VERIFIED/);
    assert.match(calls[0].body.text, /Health: HEALTHY/);
  });

  it("prevents duplicate notifications for the same executionId", async () => {
    const config = makeConfig("dedupe-exec");
    let count = 0;
    const notifier = new NotificationService(config, {
      fetch: async () => {
        count += 1;
        return { ok: true, status: 200 };
      },
    });

    const summary = {
      executionId: "exec_dup_1",
      result: RUN_RESULT.SUCCESS,
      authStatus: AUTH_STATUS.AUTHENTICATED,
      uploadStatus: "VERIFIED",
      durationMs: 1500,
    };

    const first = await notifier.notifyExecution(summary, sampleHealth);
    const second = await notifier.notifyExecution(summary, sampleHealth);

    assert.equal(first.sent, true);
    assert.equal(second.sent, false);
    assert.equal(second.skipped, true);
    assert.equal(count, 1);
  });

  it("suppresses repeated identical auth-expiry alerts within cooldown and resets after recovery", async () => {
    const config = makeConfig("dedupe-auth");
    let nowMs = 1_700_000_000_000;
    const sentTexts = [];
    const notifier = new NotificationService(config, {
      now: () => nowMs,
      fetch: async (_url, init) => {
        sentTexts.push(JSON.parse(init.body).text);
        return { ok: true, status: 200 };
      },
    });

    // First SESSION_EXPIRED sends immediately
    const r1 = await notifier.notifyExecution(
      {
        executionId: "exec_exp_1",
        result: RUN_RESULT.NEEDS_MANUAL_AUTH,
        authStatus: AUTH_STATUS.SESSION_EXPIRED,
        uploadStatus: "NOT_STARTED",
        durationMs: 1200,
      },
      { ...sampleHealth, healthy: false, consecutiveFailures: 1 },
    );
    assert.equal(r1.sent, true);
    assert.match(sentTexts[0], /Authentication Expired/);
    assert.match(sentTexts[0], /npm run auth:setup/);

    // Second SESSION_EXPIRED 10 minutes later is suppressed (cooldown = 60 min)
    nowMs += 10 * 60 * 1000;
    const r2 = await notifier.notifyExecution(
      {
        executionId: "exec_exp_2",
        result: RUN_RESULT.NEEDS_MANUAL_AUTH,
        authStatus: AUTH_STATUS.SESSION_EXPIRED,
        uploadStatus: "NOT_STARTED",
        durationMs: 1100,
      },
      { ...sampleHealth, healthy: false, consecutiveFailures: 2 },
    );
    assert.equal(r2.sent, false);
    assert.equal(r2.skipped, true);

    // Different verification status (EMAIL_VERIFICATION_REQUIRED) is NOT suppressed
    const r3 = await notifier.notifyExecution(
      {
        executionId: "exec_otp_1",
        result: RUN_RESULT.NEEDS_MANUAL_AUTH,
        authStatus: AUTH_STATUS.EMAIL_VERIFICATION_REQUIRED,
        uploadStatus: "NOT_STARTED",
        durationMs: 1300,
      },
      { ...sampleHealth, healthy: false, consecutiveFailures: 3 },
    );
    assert.equal(r3.sent, true);
    assert.match(sentTexts[1], /Additional Verification Requested/);

    // Recovery SUCCESS resets auth alert cooldown
    const r4 = await notifier.notifyExecution(
      {
        executionId: "exec_ok_2",
        result: RUN_RESULT.SUCCESS,
        authStatus: AUTH_STATUS.AUTHENTICATED,
        uploadStatus: "VERIFIED",
        durationMs: 1900,
      },
      sampleHealth,
    );
    assert.equal(r4.sent, true);

    // Next SESSION_EXPIRED after recovery sends immediately again
    const r5 = await notifier.notifyExecution(
      {
        executionId: "exec_exp_3",
        result: RUN_RESULT.NEEDS_MANUAL_AUTH,
        authStatus: AUTH_STATUS.SESSION_EXPIRED,
        uploadStatus: "NOT_STARTED",
        durationMs: 1200,
      },
      { ...sampleHealth, healthy: false, consecutiveFailures: 1 },
    );
    assert.equal(r5.sent, true);
    assert.equal(sentTexts.length, 4);
  });

  it("never leaks passwords, usernames, bot tokens, cookies, OTPs, or local paths", () => {
    const config = makeConfig("redact-check");
    const msg = formatExecutionMessage(
      {
        executionId: "exec_sec_1",
        result: RUN_RESULT.FAILED,
        authStatus: AUTH_STATUS.UNKNOWN,
        uploadStatus: "FAILED",
        durationMs: 900,
        errorCategory: ERROR_CATEGORY.UPLOAD,
        errorMessage:
          "Failed for private-user@example.com with password=SuperSecretPassword!99 cookie=nauk_rt=xyz otp=482910 at /Users/kunjmaheshwari/Desktop/Kunj_Maheshwari.pdf using 123456:TEST_BOT_TOKEN_SECRET",
      },
      sampleHealth,
      config,
    );

    assert.equal(msg.includes("SuperSecretPassword!99"), false);
    assert.equal(msg.includes("private-user@example.com"), false);
    assert.equal(msg.includes("TEST_BOT_TOKEN_SECRET"), false);
    assert.equal(msg.includes("nauk_rt=xyz"), false);
    assert.equal(msg.includes("482910"), false);
    assert.equal(msg.includes("/Users/kunjmaheshwari"), false);
  });

  it("keeps Telegram API failures completely independent of resume upload success", async () => {
    const config = makeConfig("isolated-failure");
    const failingNotifier = new NotificationService(config, {
      fetch: async () => {
        throw new Error("Telegram network unreachable");
      },
    });

    const summary = await runAutomation(config, {
      silentConsole: true,
      deps: {
        notifier: failingNotifier,
        launchPersistentBrowser: async () => ({ close: async () => {} }),
        getOrCreatePage: async () => ({}),
        ensureAuthenticated: async () => ({
          status: AUTH_STATUS.AUTHENTICATED,
          reusedSession: true,
        }),
        uploadResume: async () => ({
          verified: true,
          method: "http_2xx_and_dom_reflection",
          updatedOn: "Today",
        }),
        captureScreenshot: async () => null,
      },
    });

    assert.equal(summary.result, RUN_RESULT.SUCCESS);
    assert.equal(summary.uploadStatus, "VERIFIED");
  });

  it("sends scheduler failure alert on unexpected failure and avoids retry spam", async () => {
    const config = makeConfig("scheduler-notify", { MAX_RETRIES: "2", RETRY_DELAY_SEC: "0" });
    const execAlerts = [];
    const schedAlerts = [];

    const mockNotifier = {
      notifyExecution: async (sum) => {
        execAlerts.push(sum);
        return { sent: true };
      },
      notifySchedulerFailure: async (err, ctx) => {
        schedAlerts.push({ err, ctx });
        return { sent: true };
      },
    };

    let attempts = 0;
    const scheduler = new AutomationScheduler(config, {
      silentConsole: true,
      delay: async () => {},
      notifier: mockNotifier,
      runAutomation: async () => {
        attempts += 1;
        if (attempts === 1) {
          return {
            executionId: "exec_retry_1",
            result: RUN_RESULT.FAILED,
            authStatus: AUTH_STATUS.NETWORK_FAILURE,
            errorCategory: ERROR_CATEGORY.NETWORK,
          };
        }
        return {
          executionId: "exec_retry_2",
          result: RUN_RESULT.SUCCESS,
          authStatus: AUTH_STATUS.AUTHENTICATED,
          uploadStatus: "VERIFIED",
        };
      },
    });

    await scheduler.executeWithRetry("scheduled_07:00");
    assert.equal(attempts, 2);
    // Only 1 final notification after retry succeeded (no intermediate spam)
    assert.equal(execAlerts.length, 1);
    assert.equal(execAlerts[0].result, RUN_RESULT.SUCCESS);

    // Verify scheduler-level failure notification works directly
    const realNotifier = new NotificationService(config, {
      fetch: async () => ({ ok: true, status: 200 }),
    });
    const f1 = await realNotifier.notifySchedulerFailure(
      new Error("Unexpected cron crash"),
      { slot: "12:00" },
      sampleHealth,
    );
    const f2 = await realNotifier.notifySchedulerFailure(
      new Error("Unexpected cron crash"),
      { slot: "12:00" },
      sampleHealth,
    );
    assert.equal(f1.sent, true);
    assert.equal(f2.skipped, true);
  });
});
