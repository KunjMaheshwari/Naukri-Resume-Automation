"use strict";

const { AUTH_STATUS, ERROR_CATEGORY, URLS, SELECTORS } = require("./constants");
const { delay, findFirstSelector, waitForAnySelector } = require("./browser");
const { detectAuthState, isNetworkError } = require("./auth");

class AutomationError extends Error {
  constructor(message, category = ERROR_CATEGORY.UNKNOWN, details = {}) {
    super(message);
    this.name = "AutomationError";
    this.category = category;
    this.details = details;
  }
}

async function dismissUnexpectedModals(page, logger) {
  let dismissed = 0;
  for (const selector of SELECTORS.dismissModalButtons) {
    try {
      const found = await findFirstSelector(page, [selector], { visibleOnly: true });
      if (found) {
        await found.handle.click();
        dismissed += 1;
        logger?.debug("Dismissed modal overlay", { selector });
        await delay(300);
      }
    } catch {
      // Ignore modal dismissal errors
    }
  }
  return dismissed;
}

async function readProfileResumeState(page) {
  return page
    .evaluate((selectors) => {
      const getFirstText = (list) => {
        for (const sel of list) {
          try {
            const el = document.querySelector(sel);
            if (el && el.textContent && el.textContent.trim()) {
              return el.textContent.trim();
            }
          } catch {
            // continue
          }
        }
        return "";
      };

      const bodyText = document.body ? document.body.innerText : "";
      return {
        resumeName: getFirstText(selectors.resumeNameElement),
        updatedOn: getFirstText(selectors.resumeUpdatedDateElement),
        hasSuccessText:
          /resume\s+has\s+been\s+successfully\s+uploaded|resume\s+uploaded\s+successfully|successfully\s+uploaded/i.test(
            bodyText,
          ),
      };
    }, SELECTORS)
    .catch(() => ({
      resumeName: "",
      updatedOn: "",
      hasSuccessText: false,
    }));
}

async function navigateToProfile(page, config, logger) {
  const currentUrl = page.url();
  const alreadyOnProfile = /\/mnjuser\/profile/i.test(currentUrl);

  if (!alreadyOnProfile) {
    logger?.info("Navigating to Naukri profile page", { targetUrl: URLS.profile });
    try {
      await page.goto(URLS.profile, {
        waitUntil: "domcontentloaded",
        timeout: config.timeouts.navigationMs,
      });
    } catch (err) {
      if (isNetworkError(err)) {
        throw new AutomationError(
          `Network error navigating to profile page: ${err.message}`,
          ERROR_CATEGORY.NETWORK,
        );
      }
      throw new AutomationError(
        `Failed to navigate to profile page: ${err.message}`,
        ERROR_CATEGORY.NAVIGATION,
      );
    }
  }

  // Wait for resume section or upload controls (or login redirect)
  const expectedSelectors = [
    ...SELECTORS.resumeFileInput,
    ...SELECTORS.updateResumeButton,
    ...SELECTORS.passwordInput,
  ];
  await waitForAnySelector(page, expectedSelectors, config.timeouts.selectorMs);

  const authState = await detectAuthState(page);
  if (authState.status !== AUTH_STATUS.AUTHENTICATED) {
    throw new AutomationError(
      `Profile navigation did not land on an authenticated profile page (${authState.status}): ${authState.reason}`,
      authState.status === AUTH_STATUS.NETWORK_FAILURE
        ? ERROR_CATEGORY.NETWORK
        : ERROR_CATEGORY.AUTH,
      { authStatus: authState.status, url: authState.url },
    );
  }

  await dismissUnexpectedModals(page, logger);
  logger?.info("Profile page ready", { url: page.url() });
  return { url: page.url() };
}

async function locateResumeFileInput(page, config, logger) {
  // First check directly for the resume file input (often hidden behind styled button)
  let found = await waitForAnySelector(
    page,
    SELECTORS.resumeFileInput,
    Math.min(10000, config.timeouts.selectorMs),
    { visibleOnly: false },
  );

  if (!found) {
    // Scroll down slightly in case resume widget is lazy-loaded
    await page.evaluate(() => window.scrollBy(0, 400)).catch(() => null);
    await delay(500);
    found = await waitForAnySelector(
      page,
      SELECTORS.resumeFileInput,
      Math.min(10000, config.timeouts.selectorMs),
      { visibleOnly: false },
    );
  }

  if (!found) {
    throw new AutomationError(
      "Could not locate resume file input on Naukri profile page.",
      ERROR_CATEGORY.UPLOAD,
      { url: page.url() },
    );
  }

  logger?.info("Located resume file input", { selector: found.selector });
  return found;
}

function isUploadResponse(response) {
  try {
    const url = response.url().toLowerCase();
    const method = response.request().method().toUpperCase();
    if (method !== "POST" && method !== "PUT") return false;
    // Match actual resume/CV upload endpoints without matching generic "/profile" URLs
    return /attachcv|uploadcv|resume[-_]?upload|\/resumes?(\/|$|\?)|\/files?(\/|$|\?)|fileupload/i.test(
      url,
    );
  } catch {
    return false;
  }
}

async function waitForUploadVerification(page, options) {
  const {
    timeoutMs,
    expectedFileName,
    beforeState,
    getUploadResponse,
    pollIntervalMs = 500,
  } = options;

  const deadline = Date.now() + timeoutMs;
  const expectedBase = expectedFileName.toLowerCase();

  while (Date.now() < deadline) {
    const current = await readProfileResumeState(page);
    const uploadResp = getUploadResponse();

    // Strong signal 1: Explicit Naukri upload success message in DOM
    if (current.hasSuccessText) {
      return {
        verified: true,
        method: "success_message",
        resumeName: current.resumeName || expectedFileName,
        updatedOn: current.updatedOn,
        responseStatus: uploadResp?.status || null,
      };
    }

    // Strong signal 2: Upload HTTP 200/201 response + profile DOM reflects the resume
    if (uploadResp && (uploadResp.status === 200 || uploadResp.status === 201)) {
      const nameMatches =
        current.resumeName &&
        (current.resumeName.toLowerCase().includes(expectedBase) ||
          expectedBase.includes(current.resumeName.toLowerCase()));
      const updatedChanged =
        current.updatedOn && current.updatedOn !== beforeState.updatedOn;
      const updatedToday = /today/i.test(current.updatedOn || "");

      if (nameMatches || updatedChanged || updatedToday) {
        return {
          verified: true,
          method: "http_2xx_and_dom_reflection",
          resumeName: current.resumeName || expectedFileName,
          updatedOn: current.updatedOn,
          responseStatus: uploadResp.status,
        };
      }
    }

    // Check if upload HTTP response explicitly failed (4xx/5xx)
    if (uploadResp && uploadResp.status >= 400) {
      return {
        verified: false,
        method: "http_error",
        resumeName: current.resumeName,
        updatedOn: current.updatedOn,
        responseStatus: uploadResp.status,
        reason: `Resume upload endpoint returned HTTP ${uploadResp.status}.`,
      };
    }

    await delay(Math.min(pollIntervalMs, Math.max(100, deadline - Date.now())));
  }

  const finalState = await readProfileResumeState(page);
  const uploadResp = getUploadResponse();
  return {
    verified: false,
    method: "timeout",
    resumeName: finalState.resumeName,
    updatedOn: finalState.updatedOn,
    responseStatus: uploadResp?.status || null,
    reason: "Timed out waiting for confirmed resume upload completion in profile DOM.",
  };
}

async function uploadResume(page, config, logger, resumeMetadata) {
  await navigateToProfile(page, config, logger);

  const beforeState = await readProfileResumeState(page);
  logger?.debug("Captured pre-upload profile resume state", {
    hasExistingResumeName: Boolean(beforeState.resumeName),
    updatedOn: beforeState.updatedOn,
  });

  const fileInputMatch = await locateResumeFileInput(page, config, logger);

  let capturedUploadResponse = null;
  const responseListener = (response) => {
    if (isUploadResponse(response)) {
      capturedUploadResponse = {
        status: response.status(),
        url: response.url().split("?")[0],
      };
      logger?.debug("Observed resume upload network response", capturedUploadResponse);
    }
  };

  if (typeof page.on === "function") {
    page.on("response", responseListener);
  }

  try {
    logger?.info("Uploading resume PDF", {
      fileName: resumeMetadata.fileName,
      sizeBytes: resumeMetadata.sizeBytes,
    });

    await fileInputMatch.handle.uploadFile(resumeMetadata.path);

    const verification = await waitForUploadVerification(page, {
      timeoutMs: config.timeouts.uploadVerifyMs,
      expectedFileName: resumeMetadata.fileName,
      beforeState,
      getUploadResponse: () => capturedUploadResponse,
    });

    if (!verification.verified) {
      throw new AutomationError(
        verification.reason || "Resume upload could not be verified on profile page.",
        ERROR_CATEGORY.UPLOAD,
        verification,
      );
    }

    logger?.info("Resume upload verified", {
      verificationMethod: verification.method,
      updatedOn: verification.updatedOn,
      responseStatus: verification.responseStatus,
    });

    return verification;
  } finally {
    if (typeof page.off === "function") {
      page.off("response", responseListener);
    } else if (typeof page.removeListener === "function") {
      page.removeListener("response", responseListener);
    }
  }
}

module.exports = {
  AutomationError,
  dismissUnexpectedModals,
  readProfileResumeState,
  navigateToProfile,
  locateResumeFileInput,
  waitForUploadVerification,
  uploadResume,
};
