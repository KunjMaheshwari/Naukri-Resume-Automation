"use strict";

const { RUN_RESULT } = require("./constants");
const { loadConfig, validateConfig, getSafeConfigSummary } = require("./config");
const { validateResumeFile } = require("./validator");
const { hasSavedSessionProfile, inspectBrowserProfile } = require("./browser");
const { ExecutionHistory } = require("./history");
const { NotificationService } = require("./notifier");
const { runAutomation } = require("./runner");
const { AutomationScheduler } = require("./scheduler");

function printUsage() {
  console.log(`
Naukri Resume Automation CLI

Usage:
  node NaukriResumeScript.js [command]

Commands:
  run           Run resume upload automation once (default)
  auth-setup    Launch visible browser for initial manual login / OTP verification
  scheduler     Start the 3x daily scheduler (timezone: Asia/Kolkata)
  validate-env  Validate environment configuration and resume PDF
  status        Show session profile status, schedule, and recent execution history
  health        Output health & monitoring summary (exit 0 if healthy, 1 if attention needed)
  notify-test   Send a test Telegram notification to verify bot configuration
  help          Show this help message
`);
}

async function handleValidateEnv(config) {
  const configResult = validateConfig(config, { requireThreeSchedules: true });
  const resumeResult = validateResumeFile(config.paths.resume);

  console.log("Configuration Summary:");
  console.log(JSON.stringify(getSafeConfigSummary(config), null, 2));

  if (configResult.warnings.length > 0) {
    console.log("\nWarnings:");
    for (const w of configResult.warnings) {
      console.log(`  - ${w}`);
    }
  }

  const allErrors = [...configResult.errors, ...resumeResult.errors];
  if (allErrors.length > 0) {
    console.error("\nValidation Errors:");
    for (const e of allErrors) {
      console.error(`  - ${e}`);
    }
    return 1;
  }

  console.log("\nResume PDF Validation: OK");
  console.log(JSON.stringify(resumeResult.metadata, null, 2));
  console.log("\nAll validations passed.");
  return 0;
}

function handleStatus(config) {
  const history = new ExecutionHistory(config.paths.historyFile);
  const recent = history.getRecent(10);
  const hasProfile = hasSavedSessionProfile(config.paths.browserProfileDir);
  const profileHealth = inspectBrowserProfile(config.paths.browserProfileDir);

  console.log("Naukri Resume Automation Status:");
  console.log(
    JSON.stringify(
      {
        persistentProfilePresent: hasProfile,
        profileHealth,
        scheduleTimezone: config.scheduler.timezone,
        scheduleTimes: config.scheduler.times.map((t) => t.raw),
        autoLoginOnExpire: config.auth.autoLoginOnExpire,
        recentExecutionsCount: recent.length,
        recentExecutions: recent,
      },
      null,
      2,
    ),
  );
  return 0;
}

function handleHealth(config) {
  const history = new ExecutionHistory(config.paths.historyFile);
  const profileHealth = inspectBrowserProfile(config.paths.browserProfileDir);
  const monitoring = history.getMonitoringStats();
  const isHealthy =
    profileHealth.initialized &&
    !profileHealth.corrupted &&
    profileHealth.hasCookiesDb &&
    monitoring.healthy;

  console.log(
    JSON.stringify(
      {
        healthy: isHealthy,
        checkedAt: new Date().toISOString(),
        scheduleTimezone: config.scheduler.timezone,
        scheduleTimes: config.scheduler.times.map((t) => t.raw),
        profileHealth,
        monitoring,
      },
      null,
      2,
    ),
  );
  return isHealthy ? 0 : 1;
}

async function handleNotifyTest(config) {
  const notifier = new NotificationService(config);
  if (!notifier.isConfigured()) {
    console.error(
      "Telegram notifications are not configured. Set NOTIFICATIONS_ENABLED=true, TELEGRAM_BOT_TOKEN, and TELEGRAM_CHAT_ID in .env.",
    );
    return 1;
  }
  const history = new ExecutionHistory(config.paths.historyFile);
  const result = await notifier.sendTestNotification(history.getMonitoringStats());
  if (result.sent) {
    console.log("Test Telegram notification sent successfully.");
    return 0;
  }
  console.error(`Failed to send test notification: ${result.error || result.reason}`);
  return 1;
}

async function handleAuthSetup(config) {
  const interactiveConfig = {
    ...config,
    browser: { ...config.browser, headless: false },
    auth: { ...config.auth, allowManualIntervention: true },
  };

  const summary = await runAutomation(interactiveConfig, {
    trigger: "auth_setup",
    manualAuthOnly: true,
    skipUpload: true,
    headlessOverride: false,
  });

  return summary.result === RUN_RESULT.SUCCESS ? 0 : 1;
}

async function handleRun(config) {
  const summary = await runAutomation(config, {
    trigger: "manual",
  });
  return summary.result === RUN_RESULT.SUCCESS ? 0 : 1;
}

function handleScheduler(config) {
  const configResult = validateConfig(config, { requireThreeSchedules: true });
  if (!configResult.valid) {
    console.error("Invalid configuration:", configResult.errors.join("; "));
    return 1;
  }

  const scheduler = new AutomationScheduler(config);
  scheduler.start();

  const shutdown = (signal) => {
    console.log(`\nReceived ${signal}. Stopping scheduler...`);
    scheduler.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  return null; // Keep process alive
}

async function main(argv = process.argv.slice(2)) {
  const command = (argv[0] || "run").trim().toLowerCase();

  if (command === "help" || command === "--help" || command === "-h") {
    printUsage();
    return 0;
  }

  let config;
  try {
    config = loadConfig();
  } catch (err) {
    console.error(`Configuration error: ${err.message}`);
    return 1;
  }

  switch (command) {
    case "run":
      return handleRun(config);
    case "auth-setup":
      return handleAuthSetup(config);
    case "scheduler":
      return handleScheduler(config);
    case "validate-env":
      return handleValidateEnv(config);
    case "status":
      return handleStatus(config);
    case "health":
      return handleHealth(config);
    case "notify-test":
      return handleNotifyTest(config);
    default:
      console.error(`Unknown command: "${command}"`);
      printUsage();
      return 1;
  }
}

module.exports = {
  main,
};
