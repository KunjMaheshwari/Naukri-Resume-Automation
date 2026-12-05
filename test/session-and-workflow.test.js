"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { loadConfig } = require("../src/config");
const { AUTH_STATUS } = require("../src/constants");
const { Logger } = require("../src/logger");
const { resolveRunTrigger } = require("../src/cli");
const {
  STRICT_BASE64_REGEX,
  isNaukriDomain,
  serializeSessionPayload,
  parseSessionPayload,
  hydrateSessionFromEnv,
} = require("../src/session");
const { ensureAuthenticated } = require("../src/auth");

const PROJECT_ROOT = path.resolve(__dirname, "..");

describe("Encrypted session hydration & GitHub Actions configuration", () => {
  it("serializes and parses only valid *.naukri.com cookies", () => {
    const b64 = serializeSessionPayload([
      {
        name: "nauk_rt",
        value: "secret_refresh_token",
        domain: ".naukri.com",
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
        expires: 1800000000,
      },
      {
        name: "evil_cookie",
        value: "should_be_dropped",
        domain: ".evil-site.com",
        path: "/",
      },
    ]);

    const parsed = parseSessionPayload(b64);
    assert.equal(parsed.valid, true);
    assert.equal(parsed.cookies.length, 1);
    assert.equal(parsed.cookies[0].name, "nauk_rt");
    assert.equal(isNaukriDomain(".naukri.com"), true);
    assert.equal(isNaukriDomain("www.naukri.com"), true);
    assert.equal(isNaukriDomain("notnaukri.com"), false);
  });

  it("rejects empty, banner-contaminated, non-JSON, expired, and non-auth session payloads", () => {
    const validB64 = serializeSessionPayload([
      {
        name: "nauk_rt",
        value: "valid_token",
        domain: ".naukri.com",
        path: "/",
        expires: Math.floor(Date.now() / 1000) + 3600,
      },
    ]);
    assert.match(validB64, STRICT_BASE64_REGEX);

    // Reject empty & malformed Base64
    assert.equal(parseSessionPayload("").valid, false);
    assert.equal(parseSessionPayload("not-valid-base64!!!").valid, false);

    // Reject npm run banner contamination
    const contaminated = `\n> naukari_resume-automation@2.0.0 session:export\n> node NaukriResumeScript.js session-export\n\n${validB64}`;
    const contamRes = parseSessionPayload(contaminated);
    assert.equal(contamRes.valid, false);
    assert.match(contamRes.error, /strict Base64/);

    // Reject valid Base64 containing invalid JSON
    const badJsonB64 = Buffer.from("{not-json", "utf8").toString("base64");
    assert.equal(parseSessionPayload(badJsonB64).valid, false);

    // Reject empty cookies array
    const emptyCookiesB64 = Buffer.from(JSON.stringify({ version: 1, cookies: [] })).toString("base64");
    assert.equal(parseSessionPayload(emptyCookiesB64).valid, false);

    // Reject expired nauk_rt cookie
    const expiredPayload = Buffer.from(
      JSON.stringify({
        version: 1,
        cookies: [
          {
            name: "nauk_rt",
            value: "expired_token",
            domain: ".naukri.com",
            path: "/",
            expires: Math.floor(Date.now() / 1000) - 60,
          },
        ],
      }),
    ).toString("base64");
    const expRes = parseSessionPayload(expiredPayload);
    assert.equal(expRes.valid, false);
    assert.match(expRes.error, /expired/);

    // Reject Naukri cookies that lack nauk_rt / nauk_sid
    const nonAuthB64 = serializeSessionPayload([
      { name: "J", value: "1", domain: ".naukri.com", path: "/" },
    ]);
    const nonAuthRes = parseSessionPayload(nonAuthB64);
    assert.equal(nonAuthRes.valid, false);
    assert.match(nonAuthRes.error, /nauk_rt/);
  });

  it("redacts NAUKRI_SESSION_DATA_B64 from structured logs", () => {
    const fakeSecret = Buffer.from(JSON.stringify({ version: 1, cookies: [] })).toString("base64");
    const logger = new Logger({
      executionId: "exec_secret_check",
      secrets: [fakeSecret],
      silentConsole: true,
    });
    const entry = logger.info(`Loaded secret ${fakeSecret}`, { raw: fakeSecret });
    assert.equal(entry.message.includes(fakeSecret), false);
    assert.equal(entry.meta.raw.includes(fakeSecret), false);
  });

  it("hydrates session cookies from NAUKRI_SESSION_DATA_B64 and verifies auth state on CI", async () => {
    const b64 = serializeSessionPayload([
      {
        name: "nauk_rt",
        value: "rt_token_val",
        domain: ".naukri.com",
        path: "/",
        httpOnly: true,
        secure: true,
      },
    ]);

    const injected = [];
    const mockPage = {
      browser: () => ({
        setCookie: async (...cookies) => injected.push(...cookies),
        cookies: async () => injected,
      }),
      goto: async () => {},
      url: () => "https://www.naukri.com/mnjuser/profile",
      title: async () => "Profile | Mynaukri",
      $: async (sel) => (sel === "#attachCV" ? { evaluate: async () => true } : null),
      evaluate: async () => ({
        bodyText: "Update resume",
        hasCaptchaElement: false,
        hasOtpInput: false,
        hasPasswordInput: false,
        hasLoginButton: false,
        hasAuthenticatedIndicator: true,
      }),
    };

    const config = loadConfig({
      env: { CI: "true", HEADLESS: "true", NAUKRI_SESSION_DATA_B64: b64 },
      loadDotenv: false,
    });

    const hydrateRes = await hydrateSessionFromEnv(mockPage, config, null);
    assert.equal(hydrateRes.hydrated, true);
    assert.equal(hydrateRes.cookieCount, 1);
    assert.equal(injected.length, 1);

    const authRes = await ensureAuthenticated(mockPage, config, null);
    assert.equal(authRes.status, AUTH_STATUS.AUTHENTICATED);
    assert.equal(authRes.reusedSession, true);
  });

  it("fails safely with SESSION_EXPIRED when hydrated CI session is revoked by Naukri", async () => {
    const b64 = serializeSessionPayload([
      { name: "nauk_rt", value: "revoked_token", domain: ".naukri.com", path: "/" },
    ]);

    const mockPage = {
      browser: () => ({
        setCookie: async () => {},
        cookies: async () => [],
      }),
      goto: async () => {},
      url: () => "https://www.naukri.com/nlogin/login",
      title: async () => "Jobseeker's Login",
      $: async (sel) => (sel.includes("password") ? { evaluate: async () => true } : null),
      evaluate: async () => ({
        bodyText: "Login to Naukri",
        hasCaptchaElement: false,
        hasOtpInput: false,
        hasPasswordInput: true,
        hasLoginButton: false,
        hasAuthenticatedIndicator: false,
      }),
    };

    const config = loadConfig({
      env: { CI: "true", HEADLESS: "true", NAUKRI_SESSION_DATA_B64: b64 },
      loadDotenv: false,
    });

    const authRes = await ensureAuthenticated(mockPage, config, null);
    assert.equal(authRes.status, AUTH_STATUS.SESSION_EXPIRED);
    assert.equal(authRes.reusedSession, false);
  });

  it("classifies run triggers accurately for GitHub Actions, Jenkins, and local manual runs", () => {
    assert.equal(
      resolveRunTrigger({ GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "schedule" }),
      "scheduled_github_actions",
    );
    assert.equal(
      resolveRunTrigger({ GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "workflow_dispatch" }),
      "manual_github_actions",
    );
    assert.equal(resolveRunTrigger({ JENKINS_URL: "http://localhost:8080/" }), "scheduled_jenkins");
    assert.equal(resolveRunTrigger({}), "manual");
  });

  it("validates GitHub Actions workflow schedule, concurrency, artifact safety, and disabled Jenkins cron", () => {
    const workflowPath = path.join(PROJECT_ROOT, ".github", "workflows", "naukri-resume-update.yml");
    assert.equal(fs.existsSync(workflowPath), true, "Expected naukri-resume-update.yml to exist");

    const yaml = fs.readFileSync(workflowPath, "utf8");
    // Exact 3 daily UTC crons mapping to 08:00, 12:00, 21:00 IST
    assert.match(yaml, /cron:\s*["']30 2 \* \* \*["']/);
    assert.match(yaml, /cron:\s*["']30 6 \* \* \*["']/);
    assert.match(yaml, /cron:\s*["']30 15 \* \* \*["']/);
    assert.match(yaml, /workflow_dispatch:/);
    // Concurrency protection
    assert.match(yaml, /concurrency:\s*\n\s*group:\s*naukri-resume-update\s*\n\s*cancel-in-progress:\s*false/);
    // Never uploads browser-profile as artifact or cache
    assert.equal(yaml.includes("browser-profile"), false);
    // Uses encrypted secret for session hydration and omits unused username/password secrets
    assert.match(yaml, /NAUKRI_SESSION_DATA_B64:\s*\$\{\{\s*secrets\.NAUKRI_SESSION_DATA_B64\s*\}\}/);
    assert.equal(yaml.includes("NAUKRI_USERNAME"), false);
    assert.equal(yaml.includes("NAUKRI_PASSWORD"), false);
    // Email notification step runs only after verified upload success and is isolated
    assert.match(yaml, /if:\s*steps\.upload\.outcome == 'success'/);
    assert.match(yaml, /MAIL_USERNAME:\s*\$\{\{\s*secrets\.MAIL_USERNAME\s*\}\}/);
    assert.match(yaml, /MAIL_APP_PASSWORD:\s*\$\{\{\s*secrets\.MAIL_APP_PASSWORD\s*\}\}/);
    assert.match(yaml, /NOTIFICATION_EMAIL:\s*\$\{\{\s*secrets\.NOTIFICATION_EMAIL\s*\}\}/);

    // Ensure old superseded workflow was removed
    const oldWorkflowPath = path.join(PROJECT_ROOT, ".github", "workflows", "naukri-resume-upload.yml");
    assert.equal(fs.existsSync(oldWorkflowPath), false);

    // Ensure Jenkinsfile cron trigger is disabled to prevent duplicate automatic runs
    const jenkinsfile = fs.readFileSync(path.join(PROJECT_ROOT, "Jenkinsfile"), "utf8");
    const activeCronLine = jenkinsfile
      .split("\n")
      .some((line) => /^\s*cron\(/.test(line));
    assert.equal(activeCronLine, false, "Jenkinsfile cron trigger must be disabled");
  });
});
