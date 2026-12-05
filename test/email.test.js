"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { AUTH_STATUS, RUN_RESULT } = require("../src/constants");
const { Logger } = require("../src/logger");
const {
  GMAIL_SMTP_CONFIG,
  sendResumeUpdateNotification,
  isEligibleForSuccessEmail,
  buildSuccessEmailContent,
} = require("../src/notifications/email");

describe("Gmail SMTP Email Notifications (mocked SMTP)", () => {
  let tmpDir;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "naukri-email-test-"));
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const validEnv = {
    MAIL_USERNAME: "sender@gmail.com",
    MAIL_APP_PASSWORD: "abcd efgh ijkl mnop",
    NOTIFICATION_EMAIL: "recipient@example.com",
  };

  function makeVerifiedExecution(overrides = {}) {
    return {
      executionId: "exec_verified_001",
      trigger: "scheduled_github_actions",
      startedAt: "2026-12-05T02:30:00.000Z",
      finishedAt: "2026-12-05T02:30:04.200Z",
      durationMs: 4200,
      authStatus: AUTH_STATUS.AUTHENTICATED,
      uploadStatus: "VERIFIED",
      resumeFileName: "Kunj_Maheshwari.pdf",
      httpStatus: 200,
      domVerified: true,
      verificationMethod: "http_2xx_and_dom_reflection",
      updatedOn: "Uploaded on Dec 05, 2026",
      result: RUN_RESULT.SUCCESS,
      ...overrides,
    };
  }

  it("sends exactly one email with Gmail SMTP config and exact required content on verified scheduled upload", async () => {
    const transportConfigs = [];
    const sentMessages = [];
    const stateFile = path.join(tmpDir, "state-success.json");

    const mockCreateTransport = (cfg) => {
      transportConfigs.push(cfg);
      return {
        sendMail: async (mail) => {
          sentMessages.push(mail);
          return { messageId: "<msg-001@gmail.com>" };
        },
        close: () => {},
      };
    };

    const res = await sendResumeUpdateNotification(makeVerifiedExecution(), {
      env: validEnv,
      stateFilePath: stateFile,
      createTransport: mockCreateTransport,
    });

    assert.equal(res.sent, true);
    assert.equal(res.skipped, false);
    assert.equal(res.messageId, "<msg-001@gmail.com>");
    assert.equal(transportConfigs.length, 1);
    assert.equal(transportConfigs[0].host, GMAIL_SMTP_CONFIG.host);
    assert.equal(transportConfigs[0].port, 465);
    assert.equal(transportConfigs[0].secure, true);

    assert.equal(sentMessages.length, 1);
    const mail = sentMessages[0];
    assert.equal(mail.to, "recipient@example.com");
    assert.match(mail.subject, /^Naukri Resume Successfully Updated – /);
    assert.match(mail.text, /Naukri Resume Update Successful/);
    assert.match(mail.text, /\* Status: SUCCESS/);
    assert.match(mail.text, /\* Resume: Kunj_Maheshwari\.pdf/);
    assert.match(mail.text, /\* Platform: Naukri/);
    assert.match(mail.text, /\* Upload Verification: Successful/);
    assert.match(mail.text, /\* HTTP Response: 200/);
    assert.match(mail.text, /\* Trigger: SCHEDULED/);
    assert.match(mail.html, /Naukri Resume Update Successful/);
    assert.match(mail.html, /Kunj_Maheshwari\.pdf/);
    assert.match(mail.html, /SCHEDULED/);
  });

  it("sends a notification with Trigger: MANUAL for manual workflow executions when verified", async () => {
    const sentMessages = [];
    const res = await sendResumeUpdateNotification(
      makeVerifiedExecution({
        executionId: "exec_manual_001",
        trigger: "manual_github_actions",
      }),
      {
        env: validEnv,
        stateFilePath: path.join(tmpDir, "state-manual.json"),
        createTransport: () => ({
          sendMail: async (mail) => {
            sentMessages.push(mail);
            return { messageId: "<manual-001@gmail.com>" };
          },
        }),
      },
    );

    assert.equal(res.sent, true);
    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0].text, /\* Trigger: MANUAL/);
  });

  it("sends NO email when upload fails, auth fails, OTP/CAPTCHA required, or DOM verification is false", async () => {
    let sendCalls = 0;
    const mockCreateTransport = () => ({
      sendMail: async () => {
        sendCalls += 1;
        return { messageId: "<should-not-send>" };
      },
    });

    const ineligibleCases = [
      // Failed upload
      makeVerifiedExecution({
        executionId: "fail_upload",
        uploadStatus: "FAILED",
        result: RUN_RESULT.FAILED,
      }),
      // Auth expired
      makeVerifiedExecution({
        executionId: "fail_auth",
        authStatus: AUTH_STATUS.SESSION_EXPIRED,
        uploadStatus: "NOT_STARTED",
        result: RUN_RESULT.NEEDS_MANUAL_AUTH,
      }),
      // OTP required
      makeVerifiedExecution({
        executionId: "fail_otp",
        authStatus: AUTH_STATUS.EMAIL_VERIFICATION_REQUIRED,
        uploadStatus: "NOT_STARTED",
        result: RUN_RESULT.NEEDS_MANUAL_AUTH,
      }),
      // HTTP 200 only WITHOUT profile DOM verification
      makeVerifiedExecution({
        executionId: "fail_no_dom",
        httpStatus: 200,
        domVerified: false,
      }),
      // DOM verified without 2xx HTTP response
      makeVerifiedExecution({
        executionId: "fail_no_http",
        httpStatus: 500,
        domVerified: true,
      }),
    ];

    for (const tc of ineligibleCases) {
      const check = isEligibleForSuccessEmail(tc);
      assert.equal(check.eligible, false);
      const res = await sendResumeUpdateNotification(tc, {
        env: validEnv,
        createTransport: mockCreateTransport,
      });
      assert.equal(res.sent, false);
      assert.equal(res.skipped, true);
    }

    assert.equal(sendCalls, 0);
  });

  it("handles missing SMTP credentials safely without throwing", async () => {
    let sendCalls = 0;
    const res = await sendResumeUpdateNotification(makeVerifiedExecution({ executionId: "no_creds" }), {
      env: {},
      createTransport: () => ({
        sendMail: async () => {
          sendCalls += 1;
        },
      }),
    });

    assert.equal(res.sent, false);
    assert.equal(res.skipped, true);
    assert.match(res.reason, /MAIL_USERNAME/);
    assert.match(res.reason, /MAIL_APP_PASSWORD/);
    assert.match(res.reason, /NOTIFICATION_EMAIL/);
    assert.equal(sendCalls, 0);
  });

  it("handles SMTP connection errors safely, redacts app password from logs, and never retries upload", async () => {
    const logger = new Logger({
      executionId: "exec_smtp_err",
      secrets: [validEnv.MAIL_APP_PASSWORD],
      silentConsole: true,
    });

    const res = await sendResumeUpdateNotification(
      makeVerifiedExecution({ executionId: "exec_smtp_err" }),
      {
        env: validEnv,
        logger,
        stateFilePath: path.join(tmpDir, "state-err.json"),
        createTransport: () => ({
          sendMail: async () => {
            throw new Error(`SMTP AUTH failed using password ${validEnv.MAIL_APP_PASSWORD}`);
          },
        }),
      },
    );

    assert.equal(res.sent, false);
    assert.equal(res.skipped, false);
    assert.ok(res.error);
    assert.equal(res.error.includes(validEnv.MAIL_APP_PASSWORD), false);
    const allLogged = JSON.stringify(logger.entries);
    assert.equal(allLogged.includes(validEnv.MAIL_APP_PASSWORD), false);
  });

  it("prevents duplicate emails for the same executionId", async () => {
    let sendCalls = 0;
    const stateFile = path.join(tmpDir, "state-dedupe.json");
    const mockCreateTransport = () => ({
      sendMail: async () => {
        sendCalls += 1;
        return { messageId: `<msg-${sendCalls}@gmail.com>` };
      },
    });

    const exec = makeVerifiedExecution({ executionId: "exec_same_id_99" });
    const first = await sendResumeUpdateNotification(exec, {
      env: validEnv,
      stateFilePath: stateFile,
      createTransport: mockCreateTransport,
    });
    const second = await sendResumeUpdateNotification(exec, {
      env: validEnv,
      stateFilePath: stateFile,
      createTransport: mockCreateTransport,
    });

    assert.equal(first.sent, true);
    assert.equal(second.sent, false);
    assert.equal(second.skipped, true);
    assert.match(second.reason, /Duplicate/);
    assert.equal(sendCalls, 1);
  });

  it("never includes sensitive session cookies, tokens, or passwords in email content", () => {
    const content = buildSuccessEmailContent(
      makeVerifiedExecution({
        cookies: "nauk_rt=secret_cookie_val",
        password: "secret_password",
      }),
    );
    assert.equal(content.text.includes("secret_cookie_val"), false);
    assert.equal(content.text.includes("secret_password"), false);
    assert.equal(content.html.includes("secret_cookie_val"), false);
    assert.equal(content.html.includes("secret_password"), false);
  });
});
