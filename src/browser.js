"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const puppeteer = require("puppeteer");
const { ERROR_CATEGORY } = require("./constants");
const { isProcessAlive } = require("./lock");

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildLaunchOptions(config, overrides = {}) {
  const headless =
    overrides.headless !== undefined ? overrides.headless : config.browser.headless;
  const userDataDir =
    overrides.userDataDir !== undefined
      ? overrides.userDataDir
      : config.paths.browserProfileDir;

  if (userDataDir) {
    fs.mkdirSync(userDataDir, { recursive: true });
  }

  const args = [
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-notifications",
    "--disable-blink-features=AutomationControlled",
    `--window-size=${config.browser.viewport.width},${config.browser.viewport.height}`,
  ];

  // Sandbox flags are needed on Linux CI/container environments
  if (process.platform === "linux" || config.isCI) {
    args.push("--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage");
  }

  const launchOptions = {
    headless: headless ? true : false,
    userDataDir: userDataDir || undefined,
    executablePath: config.browser.executablePath || undefined,
    protocolTimeout: config.browser.protocolTimeoutMs,
    defaultViewport: headless ? config.browser.viewport : null,
    args,
  };

  return launchOptions;
}

function inspectBrowserProfile(profileDir) {
  const result = {
    profileDir,
    exists: false,
    initialized: false,
    corrupted: false,
    hasCookiesDb: false,
    hasSingletonLock: false,
    issues: [],
  };

  if (!profileDir || !fs.existsSync(profileDir)) {
    return result;
  }

  result.exists = true;

  let entries;
  try {
    entries = fs.readdirSync(profileDir);
  } catch (err) {
    result.corrupted = true;
    result.issues.push(`Unable to read browser profile directory: ${err.message}`);
    return result;
  }

  const localStatePath = path.join(profileDir, "Local State");
  const defaultDir = path.join(profileDir, "Default");
  const prefsPath = path.join(defaultDir, "Preferences");
  const cookiesCandidates = [
    path.join(defaultDir, "Cookies"),
    path.join(defaultDir, "Network", "Cookies"),
  ];
  const singletonLockPath = path.join(profileDir, "SingletonLock");

  try {
    fs.lstatSync(singletonLockPath);
    result.hasSingletonLock = true;
  } catch {
    result.hasSingletonLock = false;
  }

  result.initialized = entries.includes("Default") || entries.includes("Local State");
  if (!result.initialized) {
    return result;
  }

  // Validate Local State JSON integrity
  if (fs.existsSync(localStatePath)) {
    try {
      const raw = fs.readFileSync(localStatePath, "utf8");
      if (!raw.trim()) {
        result.corrupted = true;
        result.issues.push("Profile Local State file is empty.");
      } else {
        JSON.parse(raw);
      }
    } catch (err) {
      result.corrupted = true;
      result.issues.push(`Profile Local State JSON is corrupted: ${err.message}`);
    }
  } else {
    result.corrupted = true;
    result.issues.push("Profile directory is missing Local State file.");
  }

  // Validate Default/Preferences JSON integrity if present
  if (fs.existsSync(prefsPath)) {
    try {
      const raw = fs.readFileSync(prefsPath, "utf8");
      if (!raw.trim()) {
        result.corrupted = true;
        result.issues.push("Profile Default/Preferences file is empty.");
      } else {
        JSON.parse(raw);
      }
    } catch (err) {
      result.corrupted = true;
      result.issues.push(`Profile Default/Preferences JSON is corrupted: ${err.message}`);
    }
  }

  // Check for Chromium Cookies SQLite database
  for (const candidate of cookiesCandidates) {
    if (fs.existsSync(candidate)) {
      try {
        const st = fs.statSync(candidate);
        if (st.isFile() && st.size > 0) {
          result.hasCookiesDb = true;
          break;
        }
      } catch {
        // continue
      }
    }
  }

  return result;
}

function cleanupStaleChromiumLock(profileDir, logger) {
  const lockPath = path.join(profileDir, "SingletonLock");
  let target;
  try {
    target = fs.readlinkSync(lockPath);
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "EINVAL") {
      return { hadLock: false, cleared: false };
    }
    return { hadLock: true, cleared: false, reason: err.message };
  }

  const lastDash = target.lastIndexOf("-");
  if (lastDash === -1) {
    return { hadLock: true, cleared: false, reason: `Unrecognized SingletonLock target: ${target}` };
  }

  const lockHost = target.slice(0, lastDash);
  const lockPid = Number.parseInt(target.slice(lastDash + 1), 10);
  const currentHost = os.hostname();

  if (lockHost === currentHost && Number.isInteger(lockPid) && !isProcessAlive(lockPid)) {
    for (const file of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
      try {
        fs.unlinkSync(path.join(profileDir, file));
      } catch (err) {
        if (err.code !== "ENOENT") {
          logger?.warn("Failed to remove stale Chromium lock artifact", { file, error: err.message });
        }
      }
    }
    logger?.warn("Cleared stale Chromium SingletonLock from dead process", {
      profileDir,
      deadPid: lockPid,
      host: lockHost,
    });
    return { hadLock: true, cleared: true, deadPid: lockPid };
  }

  return {
    hadLock: true,
    cleared: false,
    activePid: lockPid,
    host: lockHost,
    reason: `Profile is actively locked by Chromium process (host=${lockHost}, pid=${lockPid})`,
  };
}

async function launchPersistentBrowser(config, logger, overrides = {}) {
  const launchOptions = buildLaunchOptions(config, overrides);
  if (launchOptions.userDataDir) {
    const lockCheck = cleanupStaleChromiumLock(launchOptions.userDataDir, logger);
    if (lockCheck.hadLock && !lockCheck.cleared) {
      const err = new Error(lockCheck.reason || "Browser profile is currently locked by another Chromium process.");
      err.category = ERROR_CATEGORY.LOCK;
      throw err;
    }

    const profileHealth = inspectBrowserProfile(launchOptions.userDataDir);
    if (profileHealth.corrupted) {
      const err = new Error(
        `Browser profile appears corrupted (${profileHealth.issues.join("; ")}). Refusing to silently create a fresh profile; inspect or back up ${launchOptions.userDataDir} before re-running auth:setup.`,
      );
      err.category = ERROR_CATEGORY.PROFILE_CORRUPTED;
      throw err;
    }
    logger?.info("Browser profile integrity verified", {
      profileDir: launchOptions.userDataDir,
      initialized: profileHealth.initialized,
      hasCookiesDb: profileHealth.hasCookiesDb,
      hasSingletonLock: profileHealth.hasSingletonLock,
    });
  }

  logger?.info("Launching browser with persistent profile", {
    headless: launchOptions.headless,
    profileDir: launchOptions.userDataDir,
    hasCustomExecutable: Boolean(launchOptions.executablePath),
  });

  const browser = await puppeteer.launch(launchOptions);
  return browser;
}

async function configurePage(page, config, logger) {
  if (config.browser.headless && config.browser.viewport) {
    await page.setViewport(config.browser.viewport);
  }

  // Normalize HeadlessChrome token to standard Chrome while preserving exact OS & version
  if (typeof page.browser === "function" && typeof page.setUserAgent === "function") {
    try {
      const currentUa = await page.browser().userAgent();
      if (currentUa && currentUa.includes("HeadlessChrome")) {
        await page.setUserAgent(currentUa.replace(/HeadlessChrome/g, "Chrome"));
      }
    } catch {
      // Ignore if mocked page does not support browser().userAgent()
    }
  }

  await page.setExtraHTTPHeaders({
    "accept-language": "en-US,en;q=0.9",
  });

  page.setDefaultTimeout(config.timeouts.selectorMs);
  page.setDefaultNavigationTimeout(config.timeouts.navigationMs);

  // Automatically dismiss unexpected native JS dialogs so automation never hangs
  page.on("dialog", async (dialog) => {
    logger?.warn("Dismissing unexpected browser dialog", {
      type: dialog.type(),
      message: dialog.message(),
    });
    try {
      await dialog.dismiss();
    } catch {
      // Ignore if dialog was already handled
    }
  });

  return page;
}

async function getOrCreatePage(browser, config, logger) {
  const existingPages = await browser.pages();
  const page = existingPages.length > 0 ? existingPages[0] : await browser.newPage();
  await configurePage(page, config, logger);
  return page;
}

async function captureScreenshot(page, screenshotsDir, executionId, category, label, logger) {
  if (!page || !screenshotsDir) return null;
  try {
    const safeCategory = String(category || "general").replace(/[^a-zA-Z0-9_-]/g, "_");
    const safeLabel = String(label || "capture").replace(/[^a-zA-Z0-9_-]/g, "_");
    const targetDir = path.join(screenshotsDir, safeCategory);
    fs.mkdirSync(targetDir, { recursive: true });

    const filePath = path.join(targetDir, `${executionId}_${safeLabel}.png`);
    await page.screenshot({ path: filePath, fullPage: true });
    logger?.info("Captured screenshot", { category: safeCategory, label: safeLabel, filePath });
    return filePath;
  } catch (err) {
    logger?.warn("Failed to capture screenshot", {
      category,
      label,
      error: err.message,
    });
    return null;
  }
}

async function findFirstSelector(page, selectors, options = {}) {
  const { visibleOnly = false } = options;
  for (const selector of selectors) {
    try {
      const handle = await page.$(selector);
      if (!handle) continue;
      if (!visibleOnly) {
        return { selector, handle };
      }
      const isVisible = await handle.evaluate((el) => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return (
          style &&
          style.visibility !== "hidden" &&
          style.display !== "none" &&
          style.opacity !== "0" &&
          rect.width > 0 &&
          rect.height > 0
        );
      });
      if (isVisible) {
        return { selector, handle };
      }
    } catch {
      // Try next selector
    }
  }
  return null;
}

async function waitForAnySelector(page, selectors, timeoutMs = 15000, options = {}) {
  const { visibleOnly = false, pollIntervalMs = 250 } = options;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const found = await findFirstSelector(page, selectors, { visibleOnly });
    if (found) return found;
    await delay(Math.min(pollIntervalMs, Math.max(50, deadline - Date.now())));
  }

  return null;
}

function hasSavedSessionProfile(profileDir) {
  if (!profileDir || !fs.existsSync(profileDir)) return false;
  try {
    const entries = fs.readdirSync(profileDir);
    return entries.includes("Default") || entries.includes("Local State");
  } catch {
    return false;
  }
}

module.exports = {
  delay,
  buildLaunchOptions,
  launchPersistentBrowser,
  configurePage,
  getOrCreatePage,
  captureScreenshot,
  findFirstSelector,
  waitForAnySelector,
  hasSavedSessionProfile,
  inspectBrowserProfile,
  cleanupStaleChromiumLock,
};
