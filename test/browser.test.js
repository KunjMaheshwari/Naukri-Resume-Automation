"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadConfig } = require("../src/config");
const {
  buildLaunchOptions,
  launchPersistentBrowser,
  getOrCreatePage,
  hasSavedSessionProfile,
  inspectBrowserProfile,
  cleanupStaleChromiumLock,
} = require("../src/browser");

describe("Browser initialization and persistent session profile", () => {
  let tmpDir;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "naukri-browser-test-"));
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("builds launch options with userDataDir and configured headless mode", () => {
    const profileDir = path.join(tmpDir, "profile-opts");
    const config = loadConfig({
      env: { HEADLESS: "false", BROWSER_PROFILE_DIR: profileDir },
      loadDotenv: false,
    });
    const opts = buildLaunchOptions(config);
    assert.equal(opts.headless, false);
    assert.equal(opts.userDataDir, profileDir);
    assert.equal(fs.existsSync(profileDir), true);
  });

  it("launches persistent Chromium and preserves session cookies across restarts", async () => {
    const profileDir = path.join(tmpDir, "persistent-profile");
    const config = loadConfig({
      env: { HEADLESS: "true", BROWSER_PROFILE_DIR: profileDir },
      loadDotenv: false,
    });

    assert.equal(hasSavedSessionProfile(profileDir), false);

    // First launch: set a persistent cookie in the profile
    let browser1;
    try {
      browser1 = await launchPersistentBrowser(config, null, { headless: true });
      const page1 = await getOrCreatePage(browser1, config, null);
      await page1.setCookie({
        name: "naukri_session_test",
        value: "persisted_value_123",
        domain: "example.com",
        path: "/",
        expires: Math.floor(Date.now() / 1000) + 3600,
      });
    } finally {
      if (browser1) await browser1.close();
    }

    assert.equal(hasSavedSessionProfile(profileDir), true);

    // Second launch: verify the cookie persisted in the same userDataDir
    let browser2;
    try {
      browser2 = await launchPersistentBrowser(config, null, { headless: true });
      const page2 = await getOrCreatePage(browser2, config, null);
      const cookies = await page2.cookies("https://example.com");
      const found = cookies.find((c) => c.name === "naukri_session_test");
      assert.ok(found, "Expected persisted cookie to survive browser restart");
      assert.equal(found.value, "persisted_value_123");
    } finally {
      if (browser2) await browser2.close();
    }
  });

  it("detects corrupted browser profile and refuses to launch silently", async () => {
    const badProfileDir = path.join(tmpDir, "corrupted-profile");
    fs.mkdirSync(path.join(badProfileDir, "Default"), { recursive: true });
    fs.writeFileSync(path.join(badProfileDir, "Local State"), "{not-valid-json");

    const health = inspectBrowserProfile(badProfileDir);
    assert.equal(health.initialized, true);
    assert.equal(health.corrupted, true);
    assert.ok(health.issues.some((i) => i.includes("Local State JSON is corrupted")));

    const config = loadConfig({
      env: { HEADLESS: "true", BROWSER_PROFILE_DIR: badProfileDir },
      loadDotenv: false,
    });

    await assert.rejects(
      () => launchPersistentBrowser(config, null, { headless: true }),
      (err) => err.category === "PROFILE_CORRUPTED",
    );
  });

  it("clears stale SingletonLock from dead PID but never clears active PID lock", () => {
    const staleDir = path.join(tmpDir, "stale-singleton");
    fs.mkdirSync(staleDir, { recursive: true });
    const lockPath = path.join(staleDir, "SingletonLock");
    fs.symlinkSync(`${os.hostname()}-99999999`, lockPath);

    const staleRes = cleanupStaleChromiumLock(staleDir, null);
    assert.equal(staleRes.hadLock, true);
    assert.equal(staleRes.cleared, true);
    assert.equal(fs.existsSync(lockPath), false);

    // Active PID lock must NOT be cleared
    fs.symlinkSync(`${os.hostname()}-${process.pid}`, lockPath);
    const activeRes = cleanupStaleChromiumLock(staleDir, null);
    assert.equal(activeRes.hadLock, true);
    assert.equal(activeRes.cleared, false);
    assert.equal(activeRes.activePid, process.pid);
    fs.unlinkSync(lockPath);
  });
});
