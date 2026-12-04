"use strict";

const path = require("path");
const dotenv = require("dotenv");

const PROJECT_ROOT = path.resolve(__dirname, "..");

function parseBoolean(value, defaultValue) {
  if (value === undefined || value === null || value === "") {
    return defaultValue;
  }
  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  return defaultValue;
}

function parsePositiveInt(value, defaultValue, name) {
  if (value === undefined || value === null || value === "") {
    return defaultValue;
  }
  const parsed = Number.parseInt(String(value).trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid numeric configuration for ${name}: "${value}"`);
  }
  return parsed;
}

function parseScheduleTimes(raw) {
  const value = (raw || "07:00,12:00,18:00").trim();
  const parts = value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    throw new Error("SCHEDULE_TIMES must contain at least one HH:MM time entry");
  }

  const timePattern = /^([01]\d|2[0-3]):([0-5]\d)$/;
  const normalized = [];
  const seen = new Set();

  for (const part of parts) {
    const match = part.match(timePattern);
    if (!match) {
      throw new Error(
        `Invalid time "${part}" in SCHEDULE_TIMES. Expected 24-hour HH:MM format (e.g. 07:00,12:00,18:00).`,
      );
    }
    if (!seen.has(part)) {
      seen.add(part);
      normalized.push({
        raw: part,
        hour: Number.parseInt(match[1], 10),
        minute: Number.parseInt(match[2], 10),
        cron: `${Number.parseInt(match[2], 10)} ${Number.parseInt(match[1], 10)} * * *`,
      });
    }
  }

  return normalized;
}

function validateTimezone(tz) {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function resolveProjectPath(inputPath, fallbackRelative) {
  const target = (inputPath && String(inputPath).trim()) || fallbackRelative;
  return path.isAbsolute(target) ? target : path.resolve(PROJECT_ROOT, target);
}

function loadConfig(options = {}) {
  const { env = null, envFilePath = path.join(PROJECT_ROOT, ".env"), loadDotenv = true } = options;

  let sourceEnv = env;
  if (!sourceEnv) {
    if (loadDotenv) {
      dotenv.config({ path: envFilePath });
    }
    sourceEnv = process.env;
  }

  const isCI = parseBoolean(sourceEnv.CI, false);
  const headless = parseBoolean(sourceEnv.HEADLESS, true);
  const allowManualIntervention = parseBoolean(
    sourceEnv.ALLOW_MANUAL_INTERVENTION,
    !isCI && !headless,
  );

  const timezone = (sourceEnv.SCHEDULE_TIMEZONE || "Asia/Kolkata").trim();
  if (!validateTimezone(timezone)) {
    throw new Error(`Invalid SCHEDULE_TIMEZONE: "${timezone}"`);
  }

  const scheduleTimes = parseScheduleTimes(sourceEnv.SCHEDULE_TIMES);

  const config = {
    projectRoot: PROJECT_ROOT,
    isCI,
    credentials: {
      username: (sourceEnv.NAUKRI_USERNAME || "").trim(),
      password: sourceEnv.NAUKRI_PASSWORD || "",
    },
    paths: {
      resume: resolveProjectPath(sourceEnv.RESUME_PATH, path.join("utils", "Kunj_Maheshwari.pdf")),
      browserProfileDir: resolveProjectPath(sourceEnv.BROWSER_PROFILE_DIR, "browser-profile"),
      logsDir: resolveProjectPath(sourceEnv.LOGS_DIR, "logs"),
      screenshotsDir: resolveProjectPath(sourceEnv.SCREENSHOTS_DIR, "screenshots"),
      dataDir: resolveProjectPath(sourceEnv.DATA_DIR, "data"),
      lockFile: resolveProjectPath(sourceEnv.LOCK_FILE, path.join("data", "automation.lock")),
      historyFile: resolveProjectPath(
        sourceEnv.HISTORY_FILE,
        path.join("data", "execution-history.jsonl"),
      ),
      notificationStateFile: resolveProjectPath(
        sourceEnv.NOTIFICATION_STATE_FILE,
        path.join("data", "notification-state.json"),
      ),
    },
    browser: {
      headless,
      executablePath: (sourceEnv.CHROME_EXECUTABLE_PATH || "").trim() || undefined,
      viewport: {
        width: parsePositiveInt(sourceEnv.VIEWPORT_WIDTH, 1366, "VIEWPORT_WIDTH"),
        height: parsePositiveInt(sourceEnv.VIEWPORT_HEIGHT, 768, "VIEWPORT_HEIGHT"),
      },
      protocolTimeoutMs: parsePositiveInt(
        sourceEnv.PROTOCOL_TIMEOUT_MS,
        120000,
        "PROTOCOL_TIMEOUT_MS",
      ),
    },
    auth: {
      allowManualIntervention,
      autoLoginOnExpire: parseBoolean(sourceEnv.AUTO_LOGIN_ON_EXPIRE, false),
      manualVerificationTimeoutSec: parsePositiveInt(
        sourceEnv.MANUAL_VERIFICATION_TIMEOUT_SEC,
        300,
        "MANUAL_VERIFICATION_TIMEOUT_SEC",
      ),
    },
    timeouts: {
      navigationMs: parsePositiveInt(
        sourceEnv.NAVIGATION_TIMEOUT_MS,
        60000,
        "NAVIGATION_TIMEOUT_MS",
      ),
      selectorMs: parsePositiveInt(sourceEnv.SELECTOR_TIMEOUT_MS, 20000, "SELECTOR_TIMEOUT_MS"),
      uploadVerifyMs: parsePositiveInt(
        sourceEnv.UPLOAD_VERIFY_TIMEOUT_MS,
        30000,
        "UPLOAD_VERIFY_TIMEOUT_MS",
      ),
    },
    scheduler: {
      timezone,
      times: scheduleTimes,
      maxRetries: parsePositiveInt(sourceEnv.MAX_RETRIES, 2, "MAX_RETRIES"),
      retryDelaySec: parsePositiveInt(sourceEnv.RETRY_DELAY_SEC, 60, "RETRY_DELAY_SEC"),
    },
    logging: {
      level: (sourceEnv.LOG_LEVEL || "info").trim().toLowerCase(),
    },
    notifications: {
      enabled: parseBoolean(
        sourceEnv.NOTIFICATIONS_ENABLED,
        Boolean((sourceEnv.TELEGRAM_BOT_TOKEN || "").trim() && (sourceEnv.TELEGRAM_CHAT_ID || "").trim()),
      ),
      telegramBotToken: (sourceEnv.TELEGRAM_BOT_TOKEN || "").trim(),
      telegramChatId: (sourceEnv.TELEGRAM_CHAT_ID || "").trim(),
      timeoutMs: parsePositiveInt(
        sourceEnv.NOTIFICATION_TIMEOUT_MS,
        10000,
        "NOTIFICATION_TIMEOUT_MS",
      ),
      authCooldownMin: parsePositiveInt(
        sourceEnv.NOTIFICATION_AUTH_COOLDOWN_MIN,
        360,
        "NOTIFICATION_AUTH_COOLDOWN_MIN",
      ),
    },
  };

  return config;
}

function validateConfig(config, options = {}) {
  const { requireCredentials = false, requireThreeSchedules = false } = options;
  const errors = [];
  const warnings = [];

  if (requireCredentials) {
    if (!config.credentials.username) {
      errors.push("NAUKRI_USERNAME is required but not set.");
    }
    if (!config.credentials.password) {
      errors.push("NAUKRI_PASSWORD is required but not set.");
    }
  } else if (!config.credentials.username || !config.credentials.password) {
    warnings.push(
      "NAUKRI_USERNAME or NAUKRI_PASSWORD is not set; relying on persistent browser session or manual login.",
    );
  }

  if (config.credentials.username && !config.credentials.password) {
    warnings.push("NAUKRI_USERNAME is set without NAUKRI_PASSWORD.");
  }

  if (requireThreeSchedules && config.scheduler.times.length !== 3) {
    warnings.push(
      `Expected 3 daily schedule times, found ${config.scheduler.times.length} (${config.scheduler.times.map((t) => t.raw).join(", ")}).`,
    );
  }

  if (config.timeouts.navigationMs < 5000) {
    errors.push("NAVIGATION_TIMEOUT_MS must be at least 5000ms.");
  }

  if (config.timeouts.selectorMs < 1000) {
    errors.push("SELECTOR_TIMEOUT_MS must be at least 1000ms.");
  }

  const validLevels = new Set(["debug", "info", "warn", "error"]);
  if (!validLevels.has(config.logging.level)) {
    errors.push(`Invalid LOG_LEVEL "${config.logging.level}". Must be one of: debug, info, warn, error.`);
  }

  if (config.notifications.enabled) {
    if (!config.notifications.telegramBotToken || !config.notifications.telegramChatId) {
      warnings.push(
        "NOTIFICATIONS_ENABLED is true, but TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is missing; Telegram notifications will be skipped.",
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

function getSafeConfigSummary(config) {
  return {
    isCI: config.isCI,
    hasUsername: Boolean(config.credentials.username),
    hasPassword: Boolean(config.credentials.password),
    headless: config.browser.headless,
    allowManualIntervention: config.auth.allowManualIntervention,
    autoLoginOnExpire: config.auth.autoLoginOnExpire,
    resumePath: config.paths.resume,
    browserProfileDir: config.paths.browserProfileDir,
    timezone: config.scheduler.timezone,
    scheduleTimes: config.scheduler.times.map((t) => t.raw),
    maxRetries: config.scheduler.maxRetries,
    retryDelaySec: config.scheduler.retryDelaySec,
    notificationsEnabled: config.notifications.enabled,
    hasTelegramConfig: Boolean(
      config.notifications.telegramBotToken && config.notifications.telegramChatId,
    ),
  };
}

module.exports = {
  PROJECT_ROOT,
  loadConfig,
  validateConfig,
  getSafeConfigSummary,
  parseScheduleTimes,
  parseBoolean,
  validateTimezone,
};
