"use strict";

const { launchPersistentBrowser, getOrCreatePage } = require("./browser");

const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

function isNaukriDomain(domain) {
  if (!domain || typeof domain !== "string") return false;
  const normalized = domain.trim().toLowerCase().replace(/^\./, "");
  return normalized === "naukri.com" || normalized.endsWith(".naukri.com");
}

function isCookieExpired(cookie, nowSec = Math.floor(Date.now() / 1000)) {
  return (
    typeof cookie.expires === "number" &&
    Number.isFinite(cookie.expires) &&
    cookie.expires > 0 &&
    cookie.expires <= nowSec
  );
}

function sanitizeCookieForExport(cookie) {
  const out = {
    name: String(cookie.name),
    value: String(cookie.value),
    domain: String(cookie.domain),
    path: cookie.path || "/",
    httpOnly: Boolean(cookie.httpOnly),
    secure: Boolean(cookie.secure),
  };

  if (typeof cookie.expires === "number" && Number.isFinite(cookie.expires) && cookie.expires > 0) {
    out.expires = cookie.expires;
  }

  if (cookie.sameSite && ["Strict", "Lax", "None"].includes(cookie.sameSite)) {
    out.sameSite = cookie.sameSite;
  }

  return out;
}

function serializeSessionPayload(cookies, options = {}) {
  if (!Array.isArray(cookies)) {
    throw new Error("Cookies must be an array.");
  }

  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const naukriCookies = cookies
    .filter(
      (c) =>
        c &&
        typeof c.name === "string" &&
        c.name.length > 0 &&
        typeof c.value === "string" &&
        isNaukriDomain(c.domain) &&
        !isCookieExpired(c, nowSec),
    )
    .map(sanitizeCookieForExport);

  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    cookies: naukriCookies,
  };

  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

function parseSessionPayload(base64String, options = {}) {
  if (!base64String || typeof base64String !== "string") {
    return { valid: false, cookies: [], error: "Session payload is empty." };
  }

  const trimmed = base64String.trim();
  if (!trimmed) {
    return { valid: false, cookies: [], error: "Session payload is empty." };
  }

  // Strict single-line Base64 validation (rejects npm banners, newlines, or stray shell output)
  if (trimmed.length % 4 !== 0 || !STRICT_BASE64_REGEX.test(trimmed)) {
    return {
      valid: false,
      cookies: [],
      error: "Session payload is not valid strict Base64 (check for shell or npm output contamination).",
    };
  }

  let parsed;
  try {
    const decoded = Buffer.from(trimmed, "base64").toString("utf8");
    parsed = JSON.parse(decoded);
  } catch {
    return {
      valid: false,
      cookies: [],
      error: "Session payload is not valid base64-encoded JSON.",
    };
  }

  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.cookies)) {
    return { valid: false, cookies: [], error: "Session payload is missing a valid cookies array." };
  }

  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const domainValidCookies = parsed.cookies
    .filter(
      (c) =>
        c &&
        typeof c.name === "string" &&
        c.name.length > 0 &&
        typeof c.value === "string" &&
        isNaukriDomain(c.domain),
    )
    .map(sanitizeCookieForExport);

  if (domainValidCookies.length === 0) {
    return { valid: false, cookies: [], error: "Session payload contains no valid Naukri cookies." };
  }

  const activeCookies = domainValidCookies.filter((c) => !isCookieExpired(c, nowSec));
  if (activeCookies.length === 0) {
    return { valid: false, cookies: [], error: "All Naukri cookies in session payload are expired." };
  }

  const activeNames = new Set(activeCookies.map((c) => c.name));
  const requireAuthCookies = options.requireAuthCookies !== false;
  if (requireAuthCookies && !activeNames.has("nauk_rt") && !activeNames.has("nauk_sid")) {
    return {
      valid: false,
      cookies: [],
      error: "Session payload is missing active Naukri auth cookies (nauk_rt / nauk_sid).",
    };
  }

  return {
    valid: true,
    cookies: activeCookies,
    exportedAt: parsed.exportedAt || null,
    hasRefreshToken: activeNames.has("nauk_rt"),
    hasSessionId: activeNames.has("nauk_sid"),
    error: null,
  };
}

async function setCookiesOnPage(page, cookies) {
  if (typeof page.browser === "function") {
    const browser = page.browser();
    if (browser && typeof browser.setCookie === "function") {
      await browser.setCookie(...cookies);
      return;
    }
  }
  if (typeof page.setCookie === "function") {
    await page.setCookie(...cookies);
    return;
  }
  throw new Error("Neither browser.setCookie nor page.setCookie is available.");
}

async function getNaukriCookiesFromPage(page) {
  if (typeof page.browser === "function") {
    const browser = page.browser();
    if (browser && typeof browser.cookies === "function") {
      const all = await browser.cookies();
      return all.filter((c) => isNaukriDomain(c.domain));
    }
  }
  if (typeof page.cookies === "function") {
    return page.cookies("https://www.naukri.com");
  }
  return [];
}

async function hydrateSessionFromEnv(page, config, logger) {
  const raw = config?.auth?.sessionDataBase64;
  if (!raw) {
    return { hydrated: false, cookieCount: 0, reason: "NAUKRI_SESSION_DATA_B64 not set." };
  }

  const parsed = parseSessionPayload(raw);
  if (!parsed.valid) {
    logger?.warn("Skipping session hydration from NAUKRI_SESSION_DATA_B64 due to invalid payload", {
      error: parsed.error,
    });
    return { hydrated: false, cookieCount: 0, error: parsed.error };
  }

  await setCookiesOnPage(page, parsed.cookies);

  logger?.info("Hydrated Naukri session cookies from encrypted environment secret", {
    cookieCount: parsed.cookies.length,
    hasRefreshToken: parsed.hasRefreshToken,
    hasSessionId: parsed.hasSessionId,
    exportedAt: parsed.exportedAt,
  });

  return {
    hydrated: true,
    cookieCount: parsed.cookies.length,
    hasRefreshToken: parsed.hasRefreshToken,
    hasSessionId: parsed.hasSessionId,
  };
}

async function exportSessionFromProfile(config, logger) {
  let browser;
  try {
    browser = await launchPersistentBrowser(config, logger, { headless: true });
    const page = await getOrCreatePage(browser, config, logger);
    // Navigate so Chromium's Network Service loads the on-disk cookie store
    await page.goto("https://www.naukri.com/mnjuser/profile", {
      waitUntil: "domcontentloaded",
      timeout: config.timeouts.navigationMs,
    });
    const cookies = await getNaukriCookiesFromPage(page);
    const base64 = serializeSessionPayload(cookies);
    const validation = parseSessionPayload(base64);

    if (!validation.valid) {
      throw new Error(
        `Exported session failed validation: ${validation.error} Run \`npm run auth:setup\` first.`,
      );
    }

    const rtCookie = validation.cookies.find((c) => c.name === "nauk_rt");
    const refreshExpiresAt =
      rtCookie && rtCookie.expires > 0 ? new Date(rtCookie.expires * 1000).toISOString() : null;

    return {
      base64,
      cookieCount: validation.cookies.length,
      hasRefreshToken: validation.hasRefreshToken,
      hasSessionId: validation.hasSessionId,
      refreshExpiresAt,
    };
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

module.exports = {
  STRICT_BASE64_REGEX,
  isNaukriDomain,
  isCookieExpired,
  serializeSessionPayload,
  parseSessionPayload,
  hydrateSessionFromEnv,
  exportSessionFromProfile,
  getNaukriCookiesFromPage,
};
