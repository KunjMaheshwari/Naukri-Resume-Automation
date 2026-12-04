"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("events");
const { loadConfig } = require("../src/config");
const { ERROR_CATEGORY } = require("../src/constants");
const { navigateToProfile, uploadResume } = require("../src/uploader");

function createMockProfilePage(behavior = {}) {
  const emitter = new EventEmitter();
  let currentUrl = behavior.initialUrl || "https://www.naukri.com/mnjuser/homepage";
  let uploaded = false;
  let uploadedFilePath = null;

  const page = {
    on: (ev, fn) => emitter.on(ev, fn),
    off: (ev, fn) => emitter.off(ev, fn),
    emit: (ev, ...args) => emitter.emit(ev, ...args),
    url: () => currentUrl,
    title: async () => behavior.title || "Profile | Mynaukri",
    goto: async (url) => {
      if (behavior.gotoError) throw behavior.gotoError;
      currentUrl = behavior.redirectUrl || url;
    },
    $: async (selector) => {
      if (behavior.missingFileInput && selector.includes("file")) return null;
      if (selector === "#attachCV" || selector === "input[type='file']") {
        return {
          evaluate: async () => true,
          uploadFile: async (filePath) => {
            uploadedFilePath = filePath;
            uploaded = true;
            if (behavior.emitUploadStatus) {
              emitter.emit("response", {
                url: () => "https://www.naukri.com/cloudgateway-mynaukri/resman-aggregator-services/v0/users/self/attachCV",
                status: () => behavior.emitUploadStatus,
                request: () => ({ method: () => "POST" }),
              });
            }
          },
        };
      }
      return null;
    },
    evaluate: async (fn, arg) => {
      // Distinguish between collectPageSnapshot and readProfileResumeState
      const fnStr = fn.toString();
      if (fnStr.includes("hasCaptchaElement")) {
        return {
          bodyText: behavior.redirectedToLogin ? "Login to Naukri" : "Update resume",
          hasCaptchaElement: false,
          hasOtpInput: false,
          hasPasswordInput: Boolean(behavior.redirectedToLogin),
          hasLoginButton: false,
          hasAuthenticatedIndicator: !behavior.redirectedToLogin,
        };
      }
      if (fnStr.includes("hasSuccessText")) {
        return {
          resumeName: uploaded ? behavior.afterResumeName || "Kunj_Maheshwari.pdf" : "Old.pdf",
          updatedOn: uploaded ? behavior.afterUpdatedOn || "Uploaded on Today" : "Uploaded on Jan 01",
          hasSuccessText: uploaded && Boolean(behavior.showSuccessMessage),
        };
      }
      return null;
    },
    getUploadedFilePath: () => uploadedFilePath,
  };

  return page;
}

describe("Profile navigation and resume upload workflow", () => {
  const baseConfig = loadConfig({
    env: {
      NAVIGATION_TIMEOUT_MS: "5000",
      SELECTOR_TIMEOUT_MS: "1000",
      UPLOAD_VERIFY_TIMEOUT_MS: "1500",
    },
    loadDotenv: false,
  });

  it("navigates to profile page and fails if redirected to login", async () => {
    const page = createMockProfilePage({
      redirectUrl: "https://www.naukri.com/nlogin/login",
      redirectedToLogin: true,
    });

    await assert.rejects(
      () => navigateToProfile(page, baseConfig, null),
      (err) => err.category === ERROR_CATEGORY.AUTH,
    );
  });

  it("verifies resume upload via explicit DOM success message", async () => {
    const page = createMockProfilePage({
      showSuccessMessage: true,
    });

    const result = await uploadResume(page, baseConfig, null, {
      path: "/tmp/Kunj_Maheshwari.pdf",
      fileName: "Kunj_Maheshwari.pdf",
      sizeBytes: 12000,
    });

    assert.equal(result.verified, true);
    assert.equal(result.method, "success_message");
    assert.equal(page.getUploadedFilePath(), "/tmp/Kunj_Maheshwari.pdf");
  });

  it("verifies resume upload via HTTP 200 + profile DOM reflection", async () => {
    const page = createMockProfilePage({
      showSuccessMessage: false,
      emitUploadStatus: 200,
      afterResumeName: "Kunj_Maheshwari.pdf",
      afterUpdatedOn: "Uploaded on Today",
    });

    const result = await uploadResume(page, baseConfig, null, {
      path: "/tmp/Kunj_Maheshwari.pdf",
      fileName: "Kunj_Maheshwari.pdf",
      sizeBytes: 12000,
    });

    assert.equal(result.verified, true);
    assert.equal(result.method, "http_2xx_and_dom_reflection");
    assert.equal(result.responseStatus, 200);
  });

  it("fails strictly (no false positive) when upload cannot be verified", async () => {
    const page = createMockProfilePage({
      showSuccessMessage: false,
      emitUploadStatus: null,
      afterResumeName: "Old.pdf",
      afterUpdatedOn: "Uploaded on Jan 01",
    });

    await assert.rejects(
      () =>
        uploadResume(page, baseConfig, null, {
          path: "/tmp/Kunj_Maheshwari.pdf",
          fileName: "Kunj_Maheshwari.pdf",
          sizeBytes: 12000,
        }),
      (err) => err.category === ERROR_CATEGORY.UPLOAD,
    );
  });

  it("fails immediately when upload endpoint returns HTTP 500", async () => {
    const page = createMockProfilePage({
      showSuccessMessage: false,
      emitUploadStatus: 500,
    });

    await assert.rejects(
      () =>
        uploadResume(page, baseConfig, null, {
          path: "/tmp/Kunj_Maheshwari.pdf",
          fileName: "Kunj_Maheshwari.pdf",
          sizeBytes: 12000,
        }),
      (err) => err.category === ERROR_CATEGORY.UPLOAD && /HTTP 500/.test(err.message),
    );
  });

  it("ignores unrelated POST /profile 204 telemetry responses and does not falsely verify", async () => {
    const page = createMockProfilePage({
      showSuccessMessage: false,
      emitUploadStatus: null,
      afterResumeName: "Kunj_Maheshwari.pdf",
      afterUpdatedOn: "Uploaded on Dec 05, 2026",
    });

    const origDollar = page.$;
    page.$ = async (sel) => {
      const handle = await origDollar(sel);
      if (!handle) return null;
      return {
        ...handle,
        uploadFile: async (fp) => {
          await handle.uploadFile(fp);
          // Emit a misleading POST /profile telemetry 204 response
          page.emit("response", {
            url: () => "https://www.naukri.com/mnjuser/profile/analytics",
            status: () => 204,
            request: () => ({ method: () => "POST" }),
          });
        },
      };
    };

    await assert.rejects(
      () =>
        uploadResume(page, baseConfig, null, {
          path: "/tmp/Kunj_Maheshwari.pdf",
          fileName: "Kunj_Maheshwari.pdf",
          sizeBytes: 12000,
        }),
      (err) => err.category === ERROR_CATEGORY.UPLOAD,
    );
  });
});
