"use strict";

const { RUN_RESULT } = require("./constants");
const { loadConfig, validateConfig, getSafeConfigSummary } = require("./config");
const { validateResumeFile } = require("./validator");
const { hasSavedSessionProfile, inspectBrowserProfile } = require("./browser");
const { ExecutionHistory } = require("./history");
const { exportSessionFromProfile } = require("./session");
const { runAutomation } = require("./runner");

function printUsage() {
  console.log(`
Naukri Resume Automation CLI

Usage:
  node NaukriResumeScript.js [command]

Commands:
  run             Run resume upload automation once (default)
  auth-setup      Launch visible browser for initial manual login / OTP verification
  session-export  Export local authenticated Naukri cookies as base64 for GitHub Secret
  validate-env    Validate environment configuration and resume PDF
  status          Show session profile status, schedule, and recent execution history
  health          Output health & monitoring summary (exit 0 if healthy, 1 if attention needed)
  help            Show this help message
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

function resolveRunTrigger(env = process.env) {
  if (env.GITHUB_ACTIONS === "true") {
    return env.GITHUB_EVENT_NAME === "schedule"
      ? "scheduled_github_actions"
      : "manual_github_actions";
  }
  if (env.JENKINS_URL) {
    return "scheduled_jenkins";
  }
  return "manual";
}

async function handleRun(config) {
  const trigger = resolveRunTrigger(process.env);
  const summary = await runAutomation(config, {
    trigger,
  });
  return summary.result === RUN_RESULT.SUCCESS ? 0 : 1;
}

async function handleSessionExport(config) {
  try {
    const exported = await exportSessionFromProfile(config, null);
    console.error(
      `Exported ${exported.cookieCount} Naukri cookies (refreshToken=${exported.hasRefreshToken}, expires=${exported.refreshExpiresAt || "unknown"}).`,
    );
    console.error(
      "Store the base64 output below in GitHub Actions secret NAUKRI_SESSION_DATA_B64 (never commit it):",
    );
    console.log(exported.base64);
    return 0;
  } catch (err) {
    console.error(`Session export failed: ${err.message}`);
    return 1;
  }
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
    case "session-export":
      return handleSessionExport(config);
    case "validate-env":
      return handleValidateEnv(config);
    case "status":
      return handleStatus(config);
    case "health":
      return handleHealth(config);
    default:
      console.error(`Unknown command: "${command}"`);
      printUsage();
      return 1;
  }
}

module.exports = {
  main,
  resolveRunTrigger,
};
