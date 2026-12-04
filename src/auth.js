"use strict";

const { AUTH_STATUS, URLS, SELECTORS } = require("./constants");
const { delay, findFirstSelector, waitForAnySelector } = require("./browser");
const { hydrateSessionFromEnv, getNaukriCookiesFromPage } = require("./session");

const PATTERNS = {
  networkFailure: [
    /this site can['’]t be reached/i,
    /err_name_not_resolved/i,
    /err_internet_disconnected/i,
    /err_connection_refused/i,
    /err_connection_timed_out/i,
    /err_connection_reset/i,
    /err_timed_out/i,
    /no internet/i,
    /dns_probe_finished/i,
    /502 bad gateway/i,
    /503 service unavailable/i,
    /504 gateway time-?out/i,
  ],
  captcha: [
    /verify you are human/i,
    /i['’]m not a robot/i,
    /recaptcha/i,
    /hcaptcha/i,
    /cloudflare/i,
    /security check/i,
    /complete the captcha/i,
    /enter captcha/i,
    /are you a robot/i,
  ],
  emailVerification: [
    /enter\s+(the\s+)?otp/i,
    /otp\s+(has\s+been\s+)?sent/i,
    /verify\s+your\s+email/i,
    /email\s+verification/i,
    /verification\s+code/i,
    /one[- ]time\s+password/i,
    /check\s+your\s+email/i,
    /confirm\s+your\s+email/i,
    /resend\s+otp/i,
    /enter\s+6[- ]digit/i,
  ],
  accountRestricted: [
    /account\s+(has\s+been\s+)?(temporarily\s+)?(locked|blocked|restricted|suspended)/i,
    /too\s+many\s+(failed\s+)?(login\s+)?attempts/i,
    /unusual\s+activity/i,
    /temporarily\s+disabled/i,
    /access\s+denied/i,
  ],
  invalidCredentials: [
    /invalid\s+details/i,
    /invalid\s+(email|username|password)/i,
    /incorrect\s+(email|username|password)/i,
    /wrong\s+(email|username|password)/i,
    /email\s+id\s+or\s+password\s+is\s+incorrect/i,
    /please\s+check\s+the\s+email\s+id\s+and\s+password/i,
    /user\s+does\s+not\s+exist/i,
  ],
};

function matchesAny(text, regexList) {
  if (!text) return false;
  return regexList.some((re) => re.test(text));
}

function classifyPageSnapshot(snapshot) {
  const url = String(snapshot.url || "");
  const title = String(snapshot.title || "");
  const bodyText = String(snapshot.bodyText || "");
  const combinedText = `${title}\n${bodyText}`;

  // 1. Network failure check
  if (
    url.startsWith("chrome-error://") ||
    url === "about:blank" ||
    matchesAny(combinedText, PATTERNS.networkFailure)
  ) {
    return {
      status: AUTH_STATUS.NETWORK_FAILURE,
      reason: "Browser encountered a network or server availability error.",
    };
  }

  // 2. CAPTCHA / anti-bot challenge check
  if (snapshot.hasCaptchaElement || matchesAny(combinedText, PATTERNS.captcha)) {
    return {
      status: AUTH_STATUS.CAPTCHA_REQUIRED,
      reason: "CAPTCHA or human-verification challenge detected.",
    };
  }

  // 3. Email OTP / additional verification check
  if (snapshot.hasOtpInput || matchesAny(combinedText, PATTERNS.emailVerification)) {
    return {
      status: AUTH_STATUS.EMAIL_VERIFICATION_REQUIRED,
      reason: "Email verification or OTP challenge detected.",
    };
  }

  // 4. Account restricted / locked check
  if (matchesAny(combinedText, PATTERNS.accountRestricted)) {
    return {
      status: AUTH_STATUS.ACCOUNT_RESTRICTED,
      reason: "Account appears temporarily locked or restricted.",
    };
  }

  // 5. Invalid credentials check
  if (matchesAny(combinedText, PATTERNS.invalidCredentials)) {
    return {
      status: AUTH_STATUS.INVALID_CREDENTIALS,
      reason: "Invalid email/username or password reported by Naukri.",
    };
  }

  const isNaukriDomain = /^https?:\/\/([a-z0-9-]+\.)*naukri\.com(\/|$)/i.test(url);
  const isLoginUrl = /\/(nlogin|login|registration)\b/i.test(url);

  // 6. Session expired / logged-out check
  if (!isNaukriDomain) {
    return {
      status: AUTH_STATUS.UNKNOWN,
      reason: `Unexpected non-Naukri URL: ${url}`,
    };
  }

  if (isLoginUrl || snapshot.hasPasswordInput) {
    return {
      status: AUTH_STATUS.SESSION_EXPIRED,
      reason: "Login page or credential form is displayed.",
    };
  }

  // 7. Strict authenticated check (requires genuine logged-in DOM markers and no login button)
  const isProfileOrHomeLoggedInUrl =
    /\/mnjuser\/(profile|homepage)/i.test(url);

  if (
    snapshot.hasAuthenticatedIndicator &&
    !snapshot.hasLoginButton &&
    (isProfileOrHomeLoggedInUrl || !isLoginUrl)
  ) {
    return {
      status: AUTH_STATUS.AUTHENTICATED,
      reason: "Authenticated Naukri session verified.",
    };
  }

  if (snapshot.hasLoginButton) {
    return {
      status: AUTH_STATUS.SESSION_EXPIRED,
      reason: "Logged-out homepage detected (Jobseeker Login control is visible).",
    };
  }

  return {
    status: AUTH_STATUS.UNKNOWN,
    reason: `Unable to conclusively determine authentication state at ${url}.`,
  };
}

async function collectPageSnapshot(page) {
  const url = page.url();
  const title = await page.title().catch(() => "");

  const domInfo = await page
    .evaluate((selectors) => {
      const isVisible = (el) => {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return (
          style &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          style.opacity !== "0" &&
          rect.width > 0 &&
          rect.height > 0
        );
      };

      const hasVisibleSelector = (list) =>
        list.some((sel) => {
          try {
            const el = document.querySelector(sel);
            return el && isVisible(el);
          } catch {
            return false;
          }
        });

      const hasAnySelector = (list) =>
        list.some((sel) => {
          try {
            return Boolean(document.querySelector(sel));
          } catch {
            return false;
          }
        });

      const captchaSelectors = [
        "iframe[src*='recaptcha' i]",
        "iframe[src*='hcaptcha' i]",
        "iframe[src*='turnstile' i]",
        ".g-recaptcha",
        "#captcha",
        "[class*='captcha' i]",
      ];

      const otpSelectors = [
        "input[name*='otp' i]",
        "input[id*='otp' i]",
        "input[placeholder*='otp' i]",
        "input[autocomplete='one-time-code']",
      ];

      return {
        bodyText: document.body ? document.body.innerText.slice(0, 8000) : "",
        hasCaptchaElement: hasVisibleSelector(captchaSelectors),
        hasOtpInput: hasVisibleSelector(otpSelectors),
        hasPasswordInput: hasVisibleSelector(selectors.passwordInput),
        hasLoginButton: hasVisibleSelector(selectors.loginTrigger),
        hasAuthenticatedIndicator:
          hasVisibleSelector(selectors.authenticatedIndicators) ||
          hasAnySelector(["#attachCV", "input[value='Update resume']", "input[value='Upload resume']"]),
      };
    }, SELECTORS)
    .catch(() => ({
      bodyText: "",
      hasCaptchaElement: false,
      hasOtpInput: false,
      hasPasswordInput: false,
      hasLoginButton: false,
      hasAuthenticatedIndicator: false,
    }));

  return {
    url,
    title,
    ...domInfo,
  };
}

async function detectAuthState(page) {
  const snapshot = await collectPageSnapshot(page);
  return {
    ...classifyPageSnapshot(snapshot),
    url: snapshot.url,
    title: snapshot.title,
  };
}

function isNetworkError(err) {
  if (!err) return false;
  const msg = String(err.message || err);
  return /net::ERR_|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION|ERR_TIMED_OUT|Navigation timeout/i.test(
    msg,
  );
}

async function checkExistingSession(page, config, logger) {
  logger?.info("Checking existing Naukri session via profile page");
  try {
    await page.goto(URLS.profile, {
      waitUntil: "domcontentloaded",
      timeout: config.timeouts.navigationMs,
    });
  } catch (err) {
    if (isNetworkError(err)) {
      return {
        status: AUTH_STATUS.NETWORK_FAILURE,
        reason: `Network failure while checking session: ${err.message}`,
        url: page.url(),
      };
    }
    throw err;
  }

  // Wait for either authenticated UI or login form / challenge to render
  const settleSelectors = [
    ...SELECTORS.authenticatedIndicators,
    ...SELECTORS.passwordInput,
    ...SELECTORS.loginTrigger,
  ];
  await waitForAnySelector(page, settleSelectors, Math.min(15000, config.timeouts.selectorMs));

  let state = await detectAuthState(page);

  // If SPA hydration or refresh-token exchange is still in flight, allow brief settling
  if (state.status === AUTH_STATUS.UNKNOWN) {
    const settleDeadline = Date.now() + 5000;
    while (Date.now() < settleDeadline && state.status === AUTH_STATUS.UNKNOWN) {
      await delay(500);
      state = await detectAuthState(page);
    }
  }

  // Log safe non-secret cookie presence metadata for diagnostics
  try {
    const cookies = await getNaukriCookiesFromPage(page);
    if (cookies.length > 0) {
      const names = new Set(cookies.map((c) => c.name));
      logger?.debug("Naukri session cookie metadata", {
        totalCookies: cookies.length,
        persistentCookies: cookies.filter((c) => !c.session).length,
        hasRefreshToken: names.has("nauk_rt"),
        hasAccessToken: names.has("nauk_at"),
        hasSessionId: names.has("nauk_sid"),
      });
    }
  } catch {
    // Ignore if mocked page does not support cookies()
  }

  logger?.info("Session check completed", {
    authStatus: state.status,
    reason: state.reason,
    url: state.url,
  });
  return state;
}

async function performCredentialLogin(page, config, logger) {
  const { username, password } = config.credentials;
  if (!username || !password) {
    return {
      status: AUTH_STATUS.SESSION_EXPIRED,
      reason: "Session expired and credentials are not configured for automated login.",
      url: page.url(),
    };
  }

  logger?.info("Navigating to Naukri login page");
  try {
    await page.goto(URLS.login, {
      waitUntil: "domcontentloaded",
      timeout: config.timeouts.navigationMs,
    });
  } catch (err) {
    if (isNetworkError(err)) {
      return {
        status: AUTH_STATUS.NETWORK_FAILURE,
        reason: `Network failure navigating to login page: ${err.message}`,
        url: page.url(),
      };
    }
    throw err;
  }

  const preState = await detectAuthState(page);
  if (preState.status === AUTH_STATUS.AUTHENTICATED) {
    return preState;
  }
  if (
    preState.status === AUTH_STATUS.CAPTCHA_REQUIRED ||
    preState.status === AUTH_STATUS.ACCOUNT_RESTRICTED ||
    preState.status === AUTH_STATUS.NETWORK_FAILURE
  ) {
    return preState;
  }

  const userField = await waitForAnySelector(
    page,
    SELECTORS.usernameInput,
    config.timeouts.selectorMs,
    { visibleOnly: true },
  );
  if (!userField) {
    return detectAuthState(page);
  }

  const passField = await waitForAnySelector(
    page,
    SELECTORS.passwordInput,
    config.timeouts.selectorMs,
    { visibleOnly: true },
  );
  if (!passField) {
    return detectAuthState(page);
  }

  logger?.info("Submitting Naukri credentials");
  await userField.handle.click({ clickCount: 3 });
  await userField.handle.type(username, { delay: 40 });
  await delay(300);

  await passField.handle.click({ clickCount: 3 });
  await passField.handle.type(password, { delay: 40 });
  await delay(300);

  const submitBtn = await findFirstSelector(page, SELECTORS.loginSubmitButton, {
    visibleOnly: true,
  });
  if (!submitBtn) {
    throw new Error("Login submit button not found on login page.");
  }

  await submitBtn.handle.click();

  // Poll for a decisive post-login state (authenticated, OTP, CAPTCHA, invalid creds, or restricted)
  const deadline = Date.now() + Math.min(30000, config.timeouts.navigationMs);
  let lastState = await detectAuthState(page);

  while (Date.now() < deadline) {
    await delay(1000);
    lastState = await detectAuthState(page);
    if (
      lastState.status === AUTH_STATUS.AUTHENTICATED ||
      lastState.status === AUTH_STATUS.EMAIL_VERIFICATION_REQUIRED ||
      lastState.status === AUTH_STATUS.CAPTCHA_REQUIRED ||
      lastState.status === AUTH_STATUS.INVALID_CREDENTIALS ||
      lastState.status === AUTH_STATUS.ACCOUNT_RESTRICTED ||
      lastState.status === AUTH_STATUS.NETWORK_FAILURE
    ) {
      break;
    }
  }

  logger?.info("Post-login state evaluated", {
    authStatus: lastState.status,
    reason: lastState.reason,
    url: lastState.url,
  });

  return lastState;
}

async function waitForManualVerification(page, config, logger, initialStatus, options = {}) {
  const timeoutSec = options.timeoutSec ?? config.auth.manualVerificationTimeoutSec;
  const pollIntervalMs = options.pollIntervalMs ?? 2000;
  const deadline = Date.now() + timeoutSec * 1000;

  logger?.warn("Manual verification required - pausing automation", {
    authStatus: initialStatus,
    timeoutSec,
  });

  console.log("\n======================================================================");
  console.log(`ACTION REQUIRED: ${initialStatus}`);
  console.log("Please complete the Naukri login / email OTP / CAPTCHA verification");
  console.log("directly in the opened browser window.");
  console.log(`Waiting up to ${timeoutSec} seconds for authenticated session...`);
  console.log("======================================================================\n");

  while (Date.now() < deadline) {
    await delay(pollIntervalMs);
    const state = await detectAuthState(page);
    if (state.status === AUTH_STATUS.AUTHENTICATED) {
      logger?.info("Manual verification completed; authenticated session detected", {
        url: state.url,
      });
      return state;
    }
  }

  const finalState = await detectAuthState(page);
  logger?.error("Timed out waiting for manual verification", {
    authStatus: finalState.status,
    url: finalState.url,
  });
  return {
    ...finalState,
    timedOut: true,
  };
}

async function ensureAuthenticated(page, config, logger, options = {}) {
  const { manualOnly = false, headless = config.browser.headless } = options;
  const canPauseForUser = !headless && config.auth.allowManualIntervention;

  // Step 0: Hydrate session cookies from encrypted CI secret if provided
  if (!manualOnly && config.auth.sessionDataBase64) {
    await hydrateSessionFromEnv(page, config, logger);
  }

  // Step 1: Check persistent / hydrated session first to avoid unnecessary logins
  const sessionState = await checkExistingSession(page, config, logger);
  if (sessionState.status === AUTH_STATUS.AUTHENTICATED) {
    return {
      ...sessionState,
      reusedSession: true,
      manualInterventionUsed: false,
    };
  }

  if (sessionState.status === AUTH_STATUS.NETWORK_FAILURE) {
    return {
      ...sessionState,
      reusedSession: false,
      manualInterventionUsed: false,
    };
  }

  // Step 2: Handle manual-only setup, session-only mode, or missing credentials
  let authState = sessionState;
  const hasCredentials = Boolean(config.credentials.username && config.credentials.password);
  const allowAutoLogin = Boolean(config.auth.autoLoginOnExpire);

  if (manualOnly || !hasCredentials || !allowAutoLogin) {
    if (!canPauseForUser) {
      const hint =
        !manualOnly && hasCredentials && !allowAutoLogin
          ? " Automatic credential login is disabled (AUTO_LOGIN_ON_EXPIRE=false) to avoid triggering OTP/lockouts. Run `npm run auth:setup` to refresh the persistent session."
          : " Run `npm run auth:setup` interactively to establish a persistent session.";
      return {
        ...authState,
        reusedSession: false,
        manualInterventionUsed: false,
        reason: authState.reason + hint,
      };
    }

    if (!/\/nlogin\/login/i.test(page.url())) {
      await page.goto(URLS.login, {
        waitUntil: "domcontentloaded",
        timeout: config.timeouts.navigationMs,
      });
    }

    const manualResult = await waitForManualVerification(page, config, logger, authState.status);
    return {
      ...manualResult,
      reusedSession: false,
      manualInterventionUsed: true,
    };
  }

  // Step 3: Attempt credential login if session expired
  if (
    authState.status === AUTH_STATUS.SESSION_EXPIRED ||
    authState.status === AUTH_STATUS.UNKNOWN
  ) {
    authState = await performCredentialLogin(page, config, logger);
  }

  if (authState.status === AUTH_STATUS.AUTHENTICATED) {
    return {
      ...authState,
      reusedSession: false,
      manualInterventionUsed: false,
    };
  }

  // Step 4: Pause for manual verification on OTP / CAPTCHA if running interactively
  if (
    (authState.status === AUTH_STATUS.EMAIL_VERIFICATION_REQUIRED ||
      authState.status === AUTH_STATUS.CAPTCHA_REQUIRED) &&
    canPauseForUser
  ) {
    const manualResult = await waitForManualVerification(page, config, logger, authState.status);
    return {
      ...manualResult,
      reusedSession: false,
      manualInterventionUsed: true,
    };
  }

  return {
    ...authState,
    reusedSession: false,
    manualInterventionUsed: false,
  };
}

module.exports = {
  classifyPageSnapshot,
  collectPageSnapshot,
  detectAuthState,
  checkExistingSession,
  performCredentialLogin,
  waitForManualVerification,
  ensureAuthenticated,
  isNetworkError,
};
