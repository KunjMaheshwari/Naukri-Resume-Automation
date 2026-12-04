"use strict";

const AUTH_STATUS = Object.freeze({
  AUTHENTICATED: "AUTHENTICATED",
  SESSION_EXPIRED: "SESSION_EXPIRED",
  EMAIL_VERIFICATION_REQUIRED: "EMAIL_VERIFICATION_REQUIRED",
  CAPTCHA_REQUIRED: "CAPTCHA_REQUIRED",
  INVALID_CREDENTIALS: "INVALID_CREDENTIALS",
  ACCOUNT_RESTRICTED: "ACCOUNT_RESTRICTED",
  NETWORK_FAILURE: "NETWORK_FAILURE",
  UNKNOWN: "UNKNOWN",
});

const NON_RETRYABLE_AUTH_STATUSES = new Set([
  AUTH_STATUS.EMAIL_VERIFICATION_REQUIRED,
  AUTH_STATUS.CAPTCHA_REQUIRED,
  AUTH_STATUS.INVALID_CREDENTIALS,
  AUTH_STATUS.ACCOUNT_RESTRICTED,
  AUTH_STATUS.SESSION_EXPIRED,
]);

const RUN_RESULT = Object.freeze({
  SUCCESS: "SUCCESS",
  FAILED: "FAILED",
  SKIPPED_LOCKED: "SKIPPED_LOCKED",
  NEEDS_MANUAL_AUTH: "NEEDS_MANUAL_AUTH",
});

const ERROR_CATEGORY = Object.freeze({
  CONFIG: "CONFIG_ERROR",
  VALIDATION: "VALIDATION_ERROR",
  AUTH: "AUTH_ERROR",
  SECURITY_CHALLENGE: "SECURITY_CHALLENGE",
  NETWORK: "NETWORK_ERROR",
  NAVIGATION: "NAVIGATION_ERROR",
  UPLOAD: "UPLOAD_ERROR",
  BROWSER: "BROWSER_ERROR",
  PROFILE_CORRUPTED: "PROFILE_CORRUPTED",
  LOCK: "LOCK_ERROR",
  UNKNOWN: "UNKNOWN_ERROR",
});

const RECOVERABLE_ERROR_CATEGORIES = new Set([
  ERROR_CATEGORY.NETWORK,
  ERROR_CATEGORY.NAVIGATION,
  ERROR_CATEGORY.BROWSER,
  ERROR_CATEGORY.UPLOAD,
]);

const URLS = Object.freeze({
  home: "https://www.naukri.com/",
  login: "https://www.naukri.com/nlogin/login",
  profile: "https://www.naukri.com/mnjuser/profile",
  homepageLoggedIn: "https://www.naukri.com/mnjuser/homepage",
});

const SELECTORS = Object.freeze({
  // Login controls
  loginTrigger: [
    "a#login_Layer",
    "a[title='Jobseeker Login']",
    "a[href*='nlogin/login']",
  ],
  usernameInput: [
    "input#usernameField",
    "input[placeholder*='Email ID']",
    "input[placeholder*='Username']",
    "input[name='username']",
    "input[type='email']",
  ],
  passwordInput: [
    "input#passwordField",
    "input[placeholder*='password' i]",
    "input[type='password']",
  ],
  loginSubmitButton: [
    "button[type='submit'].blue-btn",
    "button.btn-primary[type='submit']",
    "button[type='submit']",
  ],

  // Authenticated indicators (strictly logged-in UI elements)
  authenticatedIndicators: [
    ".nI-gNb-drawer__icon",
    ".nI-gNb-icon-img",
    "a[href*='/mnjuser/profile']",
    "[data-testid='profile-card']",
    ".user-name",
    "#attachCV",
    "input[value='Update resume']",
    "input[value='Upload resume']",
  ],

  // Profile & Resume Upload controls (scoped first, generic fallback last)
  resumeSection: [
    "#lazyAttachCV",
    ".resumeHeadline",
    ".attachCV",
    "[id*='attachCV' i]",
    "[class*='attachCV' i]",
  ],
  resumeFileInput: [
    "#attachCV",
    "#lazyAttachCV input[type='file']",
    ".attachCV input[type='file']",
    "input[type='file'][accept*='pdf' i]",
    "input[type='file'][id*='cv' i]",
    "input[type='file'][id*='resume' i]",
    "input[type='file']:not([accept*='image' i])",
  ],
  updateResumeButton: [
    "input[value='Update resume']",
    "input[value='Upload resume']",
    "button[title*='Update resume' i]",
    "#lazyAttachCV .dummyUpload",
    ".uploadBtn",
  ],
  resumeNameElement: [
    ".resume-name-inline .truncate",
    ".resume-name-inline",
    ".cvName",
    "#lazyAttachCV .truncate",
    "#lazyAttachCV .file-name",
    ".attachCV .truncate",
  ],
  resumeUpdatedDateElement: [
    ".updateOn",
    "#lazyAttachCV .updateOn",
    ".attachCV .updateOn",
    "[class*='updateOn' i]",
  ],
  uploadSuccessIndicators: [
    ".msgBox.success",
    ".cnt .msg",
    "[class*='success']",
  ],

  // Unexpected popups/modals that may block interaction
  dismissModalButtons: [
    ".crossIcon",
    "button[aria-label='Close']",
    ".modal-close",
    ".ltCont .crossLayer",
    "#close_btn",
  ],
});

// Max resume file size accepted by Naukri (2MB is typical, allow up to 5MB for safety)
const MAX_RESUME_SIZE_BYTES = 5 * 1024 * 1024;

module.exports = {
  AUTH_STATUS,
  NON_RETRYABLE_AUTH_STATUSES,
  RUN_RESULT,
  ERROR_CATEGORY,
  RECOVERABLE_ERROR_CATEGORIES,
  URLS,
  SELECTORS,
  MAX_RESUME_SIZE_BYTES,
};
