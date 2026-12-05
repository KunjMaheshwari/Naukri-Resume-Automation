"use strict";

const fs = require("fs");
const path = require("path");
const {
  AUTH_STATUS,
  RUN_RESULT,
  ERROR_CATEGORY,
  NON_RETRYABLE_AUTH_STATUSES,
} = require("./constants");
const { validateConfig, getSafeConfigSummary } = require("./config");
const { Logger, generateExecutionId } = require("./logger");
const { ExecutionLock } = require("./lock");
const { ExecutionHistory } = require("./history");
const { validateResumeFile } = require("./validator");
const {
  launchPersistentBrowser,
  getOrCreatePage,
  captureScreenshot,
} = require("./browser");
const { ensureAuthenticated } = require("./auth");
const { uploadResume, AutomationError } = require("./uploader");

function mapAuthStatusToErrorCategory(authStatus) {
  if (
    authStatus === AUTH_STATUS.EMAIL_VERIFICATION_REQUIRED ||
    authStatus === AUTH_STATUS.CAPTCHA_REQUIRED
  ) {
    return ERROR_CATEGORY.SECURITY_CHALLENGE;
  }
  if (authStatus === AUTH_STATUS.NETWORK_FAILURE) {
    return ERROR_CATEGORY.NETWORK;
  }
  return ERROR_CATEGORY.AUTH;
}

async function runAutomation(config, options = {}) {
  const {
    trigger = "manual",
    manualAuthOnly = false,
    skipUpload = false,
    headlessOverride = undefined,
    deps = {},
  } = options;

  const executionId = options.executionId || generateExecutionId();
  const startedAt = new Date().toISOString();
  const startMs = Date.now();

  const logger =
    deps.logger ||
    new Logger({
      executionId,
      logsDir: config.paths.logsDir,
      level: config.logging.level,
      secrets: [
        config.credentials.password,
        config.auth?.sessionDataBase64,
        process.env.MAIL_APP_PASSWORD,
      ],
      silentConsole: Boolean(options.silentConsole),
    });

  const lock = deps.lock || new ExecutionLock(config.paths.lockFile);
  const history = deps.history || new ExecutionHistory(config.paths.historyFile);

  const launchFn = deps.launchPersistentBrowser || launchPersistentBrowser;
  const getPageFn = deps.getOrCreatePage || getOrCreatePage;
  const screenshotFn = deps.captureScreenshot || captureScreenshot;
  const authFn = deps.ensureAuthenticated || ensureAuthenticated;
  const uploadFn = deps.uploadResume || uploadResume;
  const validateResumeFn = deps.validateResumeFile || validateResumeFile;

  const summary = {
    executionId,
    trigger,
    startedAt,
    finishedAt: null,
    durationMs: 0,
    authStatus: AUTH_STATUS.UNKNOWN,
    browserStatus: "NOT_STARTED",
    navigationStatus: "NOT_STARTED",
    uploadStatus: skipUpload ? "SKIPPED" : "NOT_STARTED",
    resumeFileName: null,
    httpStatus: null,
    domVerified: false,
    verificationMethod: null,
    updatedOn: null,
    result: RUN_RESULT.FAILED,
    errorCategory: null,
    errorMessage: null,
    screenshots: [],
    reusedSession: false,
    manualInterventionUsed: false,
  };

  logger.info("Starting Naukri resume automation execution", {
    trigger,
    config: getSafeConfigSummary(config),
  });

  // 1. Validate configuration
  const configValidation = validateConfig(config);
  for (const warning of configValidation.warnings) {
    logger.warn(warning);
  }
  if (!configValidation.valid) {
    summary.errorCategory = ERROR_CATEGORY.CONFIG;
    summary.errorMessage = configValidation.errors.join("; ");
    summary.finishedAt = new Date().toISOString();
    summary.durationMs = Date.now() - startMs;
    logger.error("Configuration validation failed", { errors: configValidation.errors });
    history.record(summary);
    return summary;
  }

  // 2. Validate resume file before opening browser (unless auth-setup only)
  let resumeValidation = null;
  if (!skipUpload) {
    resumeValidation = validateResumeFn(config.paths.resume);
    if (!resumeValidation.valid) {
      summary.errorCategory = ERROR_CATEGORY.VALIDATION;
      summary.errorMessage = resumeValidation.errors.join("; ");
      summary.finishedAt = new Date().toISOString();
      summary.durationMs = Date.now() - startMs;
      logger.error("Resume file validation failed", { errors: resumeValidation.errors });
      history.record(summary);
      return summary;
    }
    logger.info("Resume file validated", {
      fileName: resumeValidation.metadata.fileName,
      sizeBytes: resumeValidation.metadata.sizeBytes,
    });
  }

  // 3. Acquire execution lock to prevent overlapping runs
  const lockResult = lock.acquire(executionId);
  if (!lockResult.acquired) {
    summary.result = RUN_RESULT.SKIPPED_LOCKED;
    summary.errorCategory = ERROR_CATEGORY.LOCK;
    summary.errorMessage = lockResult.reason || "Another execution is already running.";
    summary.finishedAt = new Date().toISOString();
    summary.durationMs = Date.now() - startMs;
    logger.warn("Skipping execution due to active lock", {
      reason: summary.errorMessage,
      existingLock: lockResult.existingLock,
    });
    history.record(summary);
    return summary;
  }

  let browser = null;
  let page = null;

  try {
    // 4. Launch persistent browser
    const effectiveHeadless =
      headlessOverride !== undefined ? headlessOverride : config.browser.headless;
    browser = await launchFn(config, logger, { headless: effectiveHeadless });
    summary.browserStatus = "LAUNCHED";

    page = await getPageFn(browser, config, logger);
    summary.browserStatus = "READY";

    // 5. Ensure authenticated session
    const authResult = await authFn(page, config, logger, {
      manualOnly: manualAuthOnly,
      headless: effectiveHeadless,
    });

    summary.authStatus = authResult.status;
    summary.reusedSession = Boolean(authResult.reusedSession);
    summary.manualInterventionUsed = Boolean(authResult.manualInterventionUsed);

    if (authResult.status !== AUTH_STATUS.AUTHENTICATED) {
      const shot = await screenshotFn(
        page,
        config.paths.screenshotsDir,
        executionId,
        "auth-failure",
        authResult.status.toLowerCase(),
        logger,
      );
      if (shot) summary.screenshots.push(shot);

      summary.errorCategory = mapAuthStatusToErrorCategory(authResult.status);
      summary.errorMessage = authResult.reason || `Authentication failed (${authResult.status})`;
      summary.result = NON_RETRYABLE_AUTH_STATUSES.has(authResult.status)
        ? RUN_RESULT.NEEDS_MANUAL_AUTH
        : RUN_RESULT.FAILED;

      logger.error("Authentication did not succeed", {
        authStatus: authResult.status,
        reason: summary.errorMessage,
      });
      return summary;
    }

    if (skipUpload) {
      const shot = await screenshotFn(
        page,
        config.paths.screenshotsDir,
        executionId,
        "auth-success",
        "session-verified",
        logger,
      );
      if (shot) summary.screenshots.push(shot);
      summary.navigationStatus = "OK";
      summary.result = RUN_RESULT.SUCCESS;
      logger.info("Authentication setup completed and session persisted");
      return summary;
    }

    // 6. Navigate to profile & upload resume
    summary.navigationStatus = "IN_PROGRESS";
    summary.uploadStatus = "IN_PROGRESS";

    const uploadResult = await uploadFn(page, config, logger, resumeValidation.metadata);

    summary.navigationStatus = "OK";
    summary.uploadStatus = "VERIFIED";
    summary.resumeFileName = resumeValidation.metadata.fileName;
    summary.httpStatus = uploadResult.responseStatus ?? null;
    summary.domVerified = Boolean(
      uploadResult.verified &&
        (uploadResult.method === "success_message" ||
          uploadResult.method === "http_2xx_and_dom_reflection"),
    );
    summary.verificationMethod = uploadResult.method || null;
    summary.updatedOn = uploadResult.updatedOn || null;
    summary.result = RUN_RESULT.SUCCESS;

    const successShot = await screenshotFn(
      page,
      config.paths.screenshotsDir,
      executionId,
      "success",
      "resume-uploaded",
      logger,
    );
    if (successShot) summary.screenshots.push(successShot);

    logger.info("Naukri resume update completed and verified", {
      verificationMethod: uploadResult.method,
      updatedOn: uploadResult.updatedOn,
    });

    return summary;
  } catch (err) {
    const category =
      err instanceof AutomationError || (err && err.category)
        ? err.category
        : summary.browserStatus === "NOT_STARTED"
          ? ERROR_CATEGORY.BROWSER
          : ERROR_CATEGORY.UNKNOWN;

    summary.errorCategory = category;
    summary.errorMessage = err.message || String(err);
    summary.result = RUN_RESULT.FAILED;

    if (summary.navigationStatus === "IN_PROGRESS") {
      summary.navigationStatus = "FAILED";
    }
    if (summary.uploadStatus === "IN_PROGRESS") {
      summary.uploadStatus = "FAILED";
    }

    if (page) {
      const shotCategory =
        category === ERROR_CATEGORY.NAVIGATION || category === ERROR_CATEGORY.NETWORK
          ? "navigation-failure"
          : category === ERROR_CATEGORY.UPLOAD
            ? "upload-failure"
            : "unexpected";
      const shot = await screenshotFn(
        page,
        config.paths.screenshotsDir,
        executionId,
        shotCategory,
        "error",
        logger,
      );
      if (shot) summary.screenshots.push(shot);
    }

    logger.error("Automation execution failed", {
      errorCategory: category,
      error: err.message,
    });
    return summary;
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch (closeErr) {
        logger.warn("Failed to close browser cleanly", { error: closeErr.message });
      }
    }
    lock.release();

    summary.finishedAt = new Date().toISOString();
    summary.durationMs = Date.now() - startMs;
    history.record(summary);
    if (config.paths.lastExecutionFile) {
      try {
        fs.mkdirSync(path.dirname(config.paths.lastExecutionFile), { recursive: true });
        fs.writeFileSync(
          config.paths.lastExecutionFile,
          JSON.stringify(summary, null, 2),
          "utf8",
        );
      } catch {
        // Non-fatal: do not alter automation exit status if writing last-execution snapshot fails
      }
    }

    logger.info("Execution finalized", {
      result: summary.result,
      authStatus: summary.authStatus,
      uploadStatus: summary.uploadStatus,
      durationMs: summary.durationMs,
    });
  }
}

module.exports = {
  runAutomation,
  mapAuthStatusToErrorCategory,
};
