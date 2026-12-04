"use strict";

const { launchPersistentBrowser, getOrCreatePage } = require("./browser");

function isNaukriDomain(domain) {
  if (!domain || typeof domain !== "string") return false;
  const normalized = domain.trim().toLowerCase().replace(/^\./, "");
  return normalized === "naukri.com" || normalized.endsWith(".naukri.com");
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

function serializeSessionPayload(cookies) {
  if (!Array.isArray(cookies)) {
    throw new Error("Cookies must be an array.");
  }

  const naukriCookies = cookies
    .filter((c) => c && typeof c.name === "string" && typeof c.value === "string" && isNaukriDomain(c.domain))
    .map(sanitizeCookieForExport);

  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    cookies: naukriCookies,
  };

  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

function parseSessionPayload(base64String) {
  if (!base64String || typeof base64String !== "string" || !base64String.trim()) {
    return { valid: false, cookies: [], error: "Session payload is empty." };
  }

  try {
    const decoded = Buffer.from(base64String.trim(), "base64").toString("utf8");
    const parsed = JSON.parse(decoded);

    if (!parsed || !Array.isArray(parsed.cookies)) {
      return { valid: false, cookies: [], error: "Session payload is missing a valid cookies array." };
    }

    const cookies = parsed.cookies
      .filter((c) => c && typeof c.name === "string" && typeof c.value === "string" && isNaukriDomain(c.domain))
      .map(sanitizeCookieForExport);

    if (cookies.length === 0) {
      return { valid: false, cookies: [], error: "Session payload contains no valid Naukri cookies." };
    }

    return {
      valid: true,
      cookies,
      exportedAt: parsed.exportedAt || null,
      error: null,
    };
  } catch {
    return {
      valid: false,
      cookies: [],
      error: "Session payload is not valid base64-encoded JSON.",
    };
  }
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
  const names = new Set(parsed.cookies.map((c) => c.name));

  logger?.info("Hydrated Naukri session cookies from encrypted environment secret", {
    cookieCount: parsed.cookies.length,
    hasRefreshToken: names.has("nauk_rt"),
    hasSessionId: names.has("nauk_sid"),
    exportedAt: parsed.exportedAt,
  });

  return {
    hydrated: true,
    cookieCount: parsed.cookies.length,
    hasRefreshToken: names.has("nauk_rt"),
    hasSessionId: names.has("nauk_sid"),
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
    const names = new Set(cookies.map((c) => c.name));

    if (!names.has("nauk_rt") && !names.has("nauk_sid")) {
      throw new Error(
        "No authenticated Naukri session cookies (nauk_rt / nauk_sid) found in browser-profile. Run `npm run auth:setup` first.",
      );
    }

    const base64 = serializeSessionPayload(cookies);
    const rtCookie = cookies.find((c) => c.name === "nauk_rt");
    const refreshExpiresAt =
      rtCookie && rtCookie.expires > 0 ? new Date(rtCookie.expires * 1000).toISOString() : null;

    return {
      base64,
      cookieCount: cookies.length,
      hasRefreshToken: names.has("nauk_rt"),
      hasSessionId: names.has("nauk_sid"),
      refreshExpiresAt,
    };
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

module.exports = {
  isNaukriDomain,
  serializeSessionPayload,
  parseSessionPayload,
  hydrateSessionFromEnv,
  exportSessionFromProfile,
  getNaukriCookiesFromPage,
};
