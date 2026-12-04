"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadConfig } = require("../src/config");
const { AUTH_STATUS, RUN_RESULT, ERROR_CATEGORY } = require("../src/constants");
const { ExecutionLock } = require("../src/lock");
const { ExecutionHistory } = require("../src/history");
const { runAutomation } = require("../src/runner");

describe("Runner orchestration, error handling, and history", () => {
  let tmpDir;
  let validPdfPath;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "naukri-runner-test-"));
    validPdfPath = path.join(tmpDir, "Resume.pdf");
    fs.writeFileSync(validPdfPath, "%PDF-1.5\nFake PDF body");
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function makeConfig(subdir) {
    const base = path.join(tmpDir, subdir);
    return loadConfig({
      env: {
        RESUME_PATH: validPdfPath,
        LOGS_DIR: path.join(base, "logs"),
        SCREENSHOTS_DIR: path.join(base, "screenshots"),
        DATA_DIR: path.join(base, "data"),
        LOCK_FILE: path.join(base, "data", "automation.lock"),
        HISTORY_FILE: path.join(base, "data", "history.jsonl"),
        BROWSER_PROFILE_DIR: path.join(base, "profile"),
      },
      loadDotenv: false,
    });
  }

  it("completes successfully, closes browser, releases lock, and records history", async () => {
    const config = makeConfig("success-case");
    let browserClosed = false;

    const summary = await runAutomation(config, {
      silentConsole: true,
      deps: {
        launchPersistentBrowser: async () => ({
          close: async () => {
            browserClosed = true;
          },
        }),
        getOrCreatePage: async () => ({}),
        ensureAuthenticated: async () => ({
          status: AUTH_STATUS.AUTHENTICATED,
          reusedSession: true,
          manualInterventionUsed: false,
        }),
        uploadResume: async () => ({
          verified: true,
          method: "success_message",
          updatedOn: "Today",
        }),
        captureScreenshot: async (_p, _d, _id, cat) => `/mock/${cat}.png`,
      },
    });

    assert.equal(summary.result, RUN_RESULT.SUCCESS);
    assert.equal(summary.authStatus, AUTH_STATUS.AUTHENTICATED);
    assert.equal(summary.uploadStatus, "VERIFIED");
    assert.equal(browserClosed, true);
    assert.equal(fs.existsSync(config.paths.lockFile), false);

    const historyObj = new ExecutionHistory(config.paths.historyFile);
    const history = historyObj.readAll();
    assert.equal(history.length, 1);
    assert.equal(history[0].result, RUN_RESULT.SUCCESS);

    const stats = historyObj.getMonitoringStats();
    assert.equal(stats.totalUploadRuns, 1);
    assert.equal(stats.successCount, 1);
    assert.equal(stats.successRatePercent, 100);
    assert.equal(stats.consecutiveFailures, 0);
    assert.equal(stats.healthy, true);
  });

  it("returns NEEDS_MANUAL_AUTH and captures screenshot when email OTP is required", async () => {
    const config = makeConfig("otp-case");
    const shots = [];

    const summary = await runAutomation(config, {
      silentConsole: true,
      deps: {
        launchPersistentBrowser: async () => ({ close: async () => {} }),
        getOrCreatePage: async () => ({}),
        ensureAuthenticated: async () => ({
          status: AUTH_STATUS.EMAIL_VERIFICATION_REQUIRED,
          reason: "OTP required",
        }),
        captureScreenshot: async (_p, _d, _id, cat, label) => {
          const p = `/mock/${cat}/${label}.png`;
          shots.push(p);
          return p;
        },
      },
    });

    assert.equal(summary.result, RUN_RESULT.NEEDS_MANUAL_AUTH);
    assert.equal(summary.authStatus, AUTH_STATUS.EMAIL_VERIFICATION_REQUIRED);
    assert.equal(summary.errorCategory, ERROR_CATEGORY.SECURITY_CHALLENGE);
    assert.equal(shots.length, 1);
    assert.match(shots[0], /auth-failure/);
  });

  it("skips execution cleanly if lock is already held", async () => {
    const config = makeConfig("locked-case");
    const existingLock = new ExecutionLock(config.paths.lockFile);
    existingLock.acquire("exec_active");

    try {
      const summary = await runAutomation(config, { silentConsole: true });
      assert.equal(summary.result, RUN_RESULT.SKIPPED_LOCKED);
      assert.equal(summary.errorCategory, ERROR_CATEGORY.LOCK);
    } finally {
      existingLock.release();
    }
  });

  it("separates auth_setup, scheduled, and manual metrics and ignores pre-setup failures in operational health", () => {
    const historyFile = path.join(tmpDir, "metrics-separation.jsonl");
    const history = new ExecutionHistory(historyFile);

    // Pre-setup failure (before auth_setup)
    history.record({
      executionId: "pre_1",
      trigger: "manual",
      startedAt: "2026-12-04T18:00:00.000Z",
      result: RUN_RESULT.NEEDS_MANUAL_AUTH,
      authStatus: AUTH_STATUS.SESSION_EXPIRED,
    });
    // Initial auth_setup succeeds
    history.record({
      executionId: "setup_1",
      trigger: "auth_setup",
      startedAt: "2026-12-04T18:05:00.000Z",
      result: RUN_RESULT.SUCCESS,
      authStatus: AUTH_STATUS.AUTHENTICATED,
    });
    // Two scheduled successes + one manual success
    history.record({
      executionId: "sched_1",
      trigger: "scheduled_07:00",
      startedAt: "2026-12-05T01:30:00.000Z",
      result: RUN_RESULT.SUCCESS,
      authStatus: AUTH_STATUS.AUTHENTICATED,
    });
    history.record({
      executionId: "sched_2",
      trigger: "scheduled_12:00",
      startedAt: "2026-12-05T06:30:00.000Z",
      result: RUN_RESULT.SUCCESS,
      authStatus: AUTH_STATUS.AUTHENTICATED,
    });
    history.record({
      executionId: "man_1",
      trigger: "manual",
      startedAt: "2026-12-05T07:00:00.000Z",
      result: RUN_RESULT.SUCCESS,
      authStatus: AUTH_STATUS.AUTHENTICATED,
    });

    const stats = history.getMonitoringStats();
    assert.equal(stats.healthy, true);
    assert.equal(stats.successRatePercent, 100);
    assert.equal(stats.scheduledSuccessRatePercent, 100);
    assert.equal(stats.breakdown.operationalUploads.total, 3);
    assert.equal(stats.breakdown.scheduled.total, 2);
    assert.equal(stats.breakdown.manual.total, 1);
    assert.equal(stats.breakdown.authSetup.total, 1);
    assert.equal(stats.breakdown.lifetimeUploads.total, 4);
    assert.equal(stats.breakdown.lifetimeUploads.needsManualAuthCount, 1);
  });
});
