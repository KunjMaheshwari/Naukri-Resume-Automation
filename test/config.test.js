"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadConfig, validateConfig, parseScheduleTimes, getSafeConfigSummary } = require("../src/config");

describe("Configuration loading and validation", () => {
  it("loads sane defaults with Asia/Kolkata timezone and 3 daily times", () => {
    const config = loadConfig({ env: {}, loadDotenv: false });
    assert.equal(config.scheduler.timezone, "Asia/Kolkata");
    assert.equal(config.scheduler.times.length, 3);
    assert.deepEqual(
      config.scheduler.times.map((t) => t.raw),
      ["07:00", "12:00", "18:00"],
    );
    assert.deepEqual(
      config.scheduler.times.map((t) => t.cron),
      ["0 7 * * *", "0 12 * * *", "0 18 * * *"],
    );
    assert.equal(config.browser.headless, true);
  });

  it("parses custom schedule times and deduplicates them", () => {
    const times = parseScheduleTimes("08:30, 13:15, 20:45, 08:30");
    assert.equal(times.length, 3);
    assert.deepEqual(
      times.map((t) => t.cron),
      ["30 8 * * *", "15 13 * * *", "45 20 * * *"],
    );
  });

  it("rejects invalid schedule time formats", () => {
    assert.throws(() => parseScheduleTimes("25:00,12:00"), /Invalid time/);
    assert.throws(() => parseScheduleTimes("7:00"), /Invalid time/);
    assert.throws(() => parseScheduleTimes("abc"), /Invalid time/);
  });

  it("rejects invalid timezone", () => {
    assert.throws(
      () => loadConfig({ env: { SCHEDULE_TIMEZONE: "Mars/Olympus" }, loadDotenv: false }),
      /Invalid SCHEDULE_TIMEZONE/,
    );
  });

  it("validates required credentials when requireCredentials is true", () => {
    const config = loadConfig({ env: {}, loadDotenv: false });
    const res = validateConfig(config, { requireCredentials: true });
    assert.equal(res.valid, false);
    assert.equal(res.errors.length, 2);
  });

  it("rejects unsafe low timeouts and invalid log level", () => {
    const config = loadConfig({
      env: {
        NAVIGATION_TIMEOUT_MS: "1000",
        SELECTOR_TIMEOUT_MS: "200",
        LOG_LEVEL: "verbose",
      },
      loadDotenv: false,
    });
    const res = validateConfig(config);
    assert.equal(res.valid, false);
    assert.equal(res.errors.length, 3);
  });

  it("never exposes credentials in getSafeConfigSummary", () => {
    const config = loadConfig({
      env: {
        NAUKRI_USERNAME: "secret@example.com",
        NAUKRI_PASSWORD: "SuperSecretPassword123!",
      },
      loadDotenv: false,
    });
    const summary = getSafeConfigSummary(config);
    const serialized = JSON.stringify(summary);
    assert.equal(serialized.includes("SuperSecretPassword123!"), false);
    assert.equal(serialized.includes("secret@example.com"), false);
    assert.equal(summary.hasUsername, true);
    assert.equal(summary.hasPassword, true);
  });
});
