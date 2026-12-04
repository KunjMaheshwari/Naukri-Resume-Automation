"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadConfig } = require("../src/config");
const { AUTH_STATUS, RUN_RESULT, ERROR_CATEGORY } = require("../src/constants");
const { AutomationScheduler, isRetryableResult } = require("../src/scheduler");

describe("AutomationScheduler (3x daily Asia/Kolkata + smart retries)", () => {
  const baseConfig = loadConfig({
    env: {
      SCHEDULE_TIMEZONE: "Asia/Kolkata",
      SCHEDULE_TIMES: "07:00,12:00,18:00",
      MAX_RETRIES: "2",
      RETRY_DELAY_SEC: "1",
    },
    loadDotenv: false,
  });

  it("schedules 3 daily cron jobs in Asia/Kolkata timezone", () => {
    const scheduledCalls = [];
    const fakeCron = {
      schedule: (expr, handler, opts) => {
        scheduledCalls.push({ expr, handler, opts });
        return { stop: () => {} };
      },
    };

    const scheduler = new AutomationScheduler(baseConfig, {
      cron: fakeCron,
      silentConsole: true,
    });
    scheduler.start();

    assert.equal(scheduledCalls.length, 3);
    assert.deepEqual(
      scheduledCalls.map((c) => c.expr),
      ["0 7 * * *", "0 12 * * *", "0 18 * * *"],
    );
    for (const c of scheduledCalls) {
      assert.equal(c.opts.timezone, "Asia/Kolkata");
    }
    scheduler.stop();
  });

  it("retries recoverable network failures and succeeds on retry", async () => {
    let attempts = 0;
    const scheduler = new AutomationScheduler(baseConfig, {
      silentConsole: true,
      delay: async () => {},
      runAutomation: async () => {
        attempts += 1;
        if (attempts === 1) {
          return {
            executionId: "exec_1",
            result: RUN_RESULT.FAILED,
            authStatus: AUTH_STATUS.NETWORK_FAILURE,
            errorCategory: ERROR_CATEGORY.NETWORK,
          };
        }
        return {
          executionId: "exec_2",
          result: RUN_RESULT.SUCCESS,
          authStatus: AUTH_STATUS.AUTHENTICATED,
        };
      },
    });

    const result = await scheduler.executeWithRetry("scheduled_07:00");
    assert.equal(attempts, 2);
    assert.equal(result.result, RUN_RESULT.SUCCESS);
  });

  it("does NOT retry when email verification or CAPTCHA is required", async () => {
    let attempts = 0;
    const scheduler = new AutomationScheduler(baseConfig, {
      silentConsole: true,
      delay: async () => {},
      runAutomation: async () => {
        attempts += 1;
        return {
          executionId: "exec_otp",
          result: RUN_RESULT.NEEDS_MANUAL_AUTH,
          authStatus: AUTH_STATUS.EMAIL_VERIFICATION_REQUIRED,
          errorCategory: ERROR_CATEGORY.SECURITY_CHALLENGE,
        };
      },
    });

    const result = await scheduler.executeWithRetry("scheduled_12:00");
    assert.equal(attempts, 1);
    assert.equal(result.result, RUN_RESULT.NEEDS_MANUAL_AUTH);
  });

  it("prevents overlapping simultaneous executions in scheduler", async () => {
    let releaseFirst;
    const firstBlocked = new Promise((resolve) => {
      releaseFirst = resolve;
    });

    const scheduler = new AutomationScheduler(baseConfig, {
      silentConsole: true,
      delay: async () => {},
      runAutomation: async () => {
        await firstBlocked;
        return {
          executionId: "exec_slow",
          result: RUN_RESULT.SUCCESS,
          authStatus: AUTH_STATUS.AUTHENTICATED,
        };
      },
    });

    const p1 = scheduler.executeWithRetry("scheduled_07:00");
    const p2 = scheduler.executeWithRetry("scheduled_07:00_dup");

    const res2 = await p2;
    assert.equal(res2.result, RUN_RESULT.SKIPPED_LOCKED);

    releaseFirst();
    const res1 = await p1;
    assert.equal(res1.result, RUN_RESULT.SUCCESS);
  });

  it("classifies retryable vs non-retryable results accurately", () => {
    assert.equal(
      isRetryableResult({
        result: RUN_RESULT.FAILED,
        authStatus: AUTH_STATUS.NETWORK_FAILURE,
        errorCategory: ERROR_CATEGORY.NETWORK,
      }),
      true,
    );
    assert.equal(
      isRetryableResult({
        result: RUN_RESULT.FAILED,
        authStatus: AUTH_STATUS.INVALID_CREDENTIALS,
        errorCategory: ERROR_CATEGORY.AUTH,
      }),
      false,
    );
    assert.equal(
      isRetryableResult({
        result: RUN_RESULT.NEEDS_MANUAL_AUTH,
        authStatus: AUTH_STATUS.CAPTCHA_REQUIRED,
        errorCategory: ERROR_CATEGORY.SECURITY_CHALLENGE,
      }),
      false,
    );
  });
});
