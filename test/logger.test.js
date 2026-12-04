"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Logger } = require("../src/logger");

describe("Structured Logger and secret redaction", () => {
  let tmpDir;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "naukri-logger-test-"));
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("redacts configured secrets and sensitive object keys in memory and on disk", () => {
    const secretPassword = "MyUltraSecretPassword#2026";
    const logger = new Logger({
      executionId: "exec_test_redact",
      logsDir: tmpDir,
      secrets: [secretPassword],
      silentConsole: true,
    });

    const entry = logger.info(`Login attempted with password=${secretPassword} and otp=123456`, {
      password: secretPassword,
      cookie: "session_abc=xyz",
      authToken: "tok_999",
      authStatus: "EMAIL_VERIFICATION_REQUIRED",
      hasPassword: true,
      nested: { otp: "654321", safeField: "ok" },
    });

    assert.equal(entry.message.includes(secretPassword), false);
    assert.equal(entry.message.includes("123456"), false);
    assert.equal(entry.meta.password, "[REDACTED]");
    assert.equal(entry.meta.cookie, "[REDACTED]");
    assert.equal(entry.meta.authToken, "[REDACTED]");
    assert.equal(entry.meta.authStatus, "EMAIL_VERIFICATION_REQUIRED");
    assert.equal(entry.meta.hasPassword, true);
    assert.equal(entry.meta.nested.otp, "[REDACTED]");
    assert.equal(entry.meta.nested.safeField, "ok");

    const diskContent = fs.readFileSync(logger.logFilePath, "utf8");
    assert.equal(diskContent.includes(secretPassword), false);
    assert.equal(diskContent.includes("session_abc=xyz"), false);
  });
});
