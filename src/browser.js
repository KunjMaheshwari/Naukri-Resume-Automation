"use strict";

const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer");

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

async function launchPersistentBrowser(config, logger, overrides = {}) {
  const launchOptions = buildLaunchOptions(config, overrides);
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
};
