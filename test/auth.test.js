"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { AUTH_STATUS } = require("../src/constants");
const { classifyPageSnapshot, ensureAuthenticated } = require("../src/auth");
const { loadConfig } = require("../src/config");

describe("Authentication state classification", () => {
  it("detects AUTHENTICATED state strictly on logged-in profile page", () => {
    const res = classifyPageSnapshot({
      url: "https://www.naukri.com/mnjuser/profile",
      title: "Profile | Mynaukri",
      bodyText: "Resume Update resume",
      hasAuthenticatedIndicator: true,
      hasLoginButton: false,
      hasPasswordInput: false,
      hasOtpInput: false,
      hasCaptchaElement: false,
    });
    assert.equal(res.status, AUTH_STATUS.AUTHENTICATED);
  });

  it("never falsely reports AUTHENTICATED on logged-out homepage containing word 'Profile'", () => {
    const res = classifyPageSnapshot({
      url: "https://www.naukri.com/",
      title: "Jobs - Recruitment - Naukri.com",
      bodyText: "Create your Profile on Naukri. Jobseeker Login",
      hasAuthenticatedIndicator: false,
      hasLoginButton: true,
      hasPasswordInput: false,
      hasOtpInput: false,
      hasCaptchaElement: false,
    });
    assert.equal(res.status, AUTH_STATUS.SESSION_EXPIRED);
  });

  it("detects SESSION_EXPIRED when redirected to /nlogin/login", () => {
    const res = classifyPageSnapshot({
      url: "https://www.naukri.com/nlogin/login",
      title: "Jobseeker's Login",
      bodyText: "Login to Naukri",
      hasAuthenticatedIndicator: false,
      hasLoginButton: false,
      hasPasswordInput: true,
      hasOtpInput: false,
      hasCaptchaElement: false,
    });
    assert.equal(res.status, AUTH_STATUS.SESSION_EXPIRED);
  });

  it("detects EMAIL_VERIFICATION_REQUIRED on OTP prompt", () => {
    const res = classifyPageSnapshot({
      url: "https://www.naukri.com/nlogin/login",
      title: "Verify Email",
      bodyText: "An OTP has been sent to your registered email. Please enter OTP to continue.",
      hasAuthenticatedIndicator: false,
      hasLoginButton: false,
      hasPasswordInput: false,
      hasOtpInput: true,
      hasCaptchaElement: false,
    });
    assert.equal(res.status, AUTH_STATUS.EMAIL_VERIFICATION_REQUIRED);
  });

  it("detects CAPTCHA_REQUIRED on CAPTCHA challenge", () => {
    const res = classifyPageSnapshot({
      url: "https://www.naukri.com/nlogin/login",
      title: "Security Check",
      bodyText: "Please verify you are human",
      hasAuthenticatedIndicator: false,
      hasLoginButton: false,
      hasPasswordInput: false,
      hasOtpInput: false,
      hasCaptchaElement: true,
    });
    assert.equal(res.status, AUTH_STATUS.CAPTCHA_REQUIRED);
  });

  it("detects INVALID_CREDENTIALS on wrong password message", () => {
    const res = classifyPageSnapshot({
      url: "https://www.naukri.com/nlogin/login",
      title: "Login",
      bodyText: "Invalid details. Please check the Email ID and Password.",
      hasAuthenticatedIndicator: false,
      hasLoginButton: false,
      hasPasswordInput: true,
      hasOtpInput: false,
      hasCaptchaElement: false,
    });
    assert.equal(res.status, AUTH_STATUS.INVALID_CREDENTIALS);
  });

  it("detects ACCOUNT_RESTRICTED on account lock message", () => {
    const res = classifyPageSnapshot({
      url: "https://www.naukri.com/nlogin/login",
      title: "Login",
      bodyText: "Your account has been temporarily locked due to too many failed attempts.",
      hasAuthenticatedIndicator: false,
      hasLoginButton: false,
      hasPasswordInput: true,
      hasOtpInput: false,
      hasCaptchaElement: false,
    });
    assert.equal(res.status, AUTH_STATUS.ACCOUNT_RESTRICTED);
  });

  it("detects NETWORK_FAILURE on Chrome error page", () => {
    const res = classifyPageSnapshot({
      url: "chrome-error://chromewebdata/",
      title: "www.naukri.com",
      bodyText: "This site can’t be reached ERR_NAME_NOT_RESOLVED",
      hasAuthenticatedIndicator: false,
      hasLoginButton: false,
      hasPasswordInput: false,
      hasOtpInput: false,
      hasCaptchaElement: false,
    });
    assert.equal(res.status, AUTH_STATUS.NETWORK_FAILURE);
  });

  it("reuses existing authenticated session without navigating to login page", async () => {
    const visitedUrls = [];
    const mockPage = {
      goto: async (url) => {
        visitedUrls.push(url);
      },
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

    const config = loadConfig({ env: { HEADLESS: "true" }, loadDotenv: false });
    const res = await ensureAuthenticated(mockPage, config, null);
    assert.equal(res.status, AUTH_STATUS.AUTHENTICATED);
    assert.equal(res.reusedSession, true);
    assert.deepEqual(visitedUrls, ["https://www.naukri.com/mnjuser/profile"]);
  });

  it("never submits credentials when AUTO_LOGIN_ON_EXPIRE is false (default)", async () => {
    const visitedUrls = [];
    const mockPage = {
      goto: async (url) => {
        visitedUrls.push(url);
      },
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
      env: {
        HEADLESS: "true",
        NAUKRI_USERNAME: "user@example.com",
        NAUKRI_PASSWORD: "secret-password",
      },
      loadDotenv: false,
    });
    const res = await ensureAuthenticated(mockPage, config, null);
    assert.equal(res.status, AUTH_STATUS.SESSION_EXPIRED);
    assert.equal(res.reusedSession, false);
    assert.match(res.reason, /AUTO_LOGIN_ON_EXPIRE=false/);
    assert.deepEqual(visitedUrls, ["https://www.naukri.com/mnjuser/profile"]);
  });
});
