"use strict";

const fs = require("fs");
const path = require("path");
const nodemailer = require("nodemailer");
const { AUTH_STATUS, RUN_RESULT } = require("../constants");
const { redactString } = require("../logger");

const GMAIL_SMTP_CONFIG = Object.freeze({
  host: "smtp.gmail.com",
  port: 465,
  secure: true,
  connectionTimeout: 15000,
  greetingTimeout: 15000,
  socketTimeout: 15000,
});

const MAX_TRACKED_EXECUTION_IDS = 200;

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDateInTimezone(isoString, timezone = "Asia/Kolkata") {
  try {
    const date = isoString ? new Date(isoString) : new Date();
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: timezone,
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(date);
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function formatTimeInTimezone(isoString, timezone = "Asia/Kolkata") {
  try {
    const date = isoString ? new Date(isoString) : new Date();
    const formatted = new Intl.DateTimeFormat("en-IN", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    }).format(date);
    return `${formatted} IST`;
  } catch {
    return isoString || new Date().toISOString();
  }
}

function normalizeTriggerLabel(trigger) {
  const value = String(trigger || "").toLowerCase();
  return value.startsWith("scheduled") ? "SCHEDULED" : "MANUAL";
}

function validateEmailEnv(env = process.env) {
  const mailUsername = (env.MAIL_USERNAME || "").trim();
  const mailAppPassword = (env.MAIL_APP_PASSWORD || "").trim();
  const notificationEmail = (env.NOTIFICATION_EMAIL || "").trim();
  const missing = [];

  if (!mailUsername) missing.push("MAIL_USERNAME");
  if (!mailAppPassword) missing.push("MAIL_APP_PASSWORD");
  if (!notificationEmail) missing.push("NOTIFICATION_EMAIL");

  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const errors = [];
  if (mailUsername && !emailPattern.test(mailUsername)) {
    errors.push("MAIL_USERNAME is not a valid email address.");
  }
  if (notificationEmail && !emailPattern.test(notificationEmail)) {
    errors.push("NOTIFICATION_EMAIL is not a valid email address.");
  }

  return {
    valid: missing.length === 0 && errors.length === 0,
    missing,
    errors,
    config: {
      mailUsername,
      mailAppPassword,
      notificationEmail,
    },
  };
}

/**
 * Enforces all 5 mandatory conditions before sending a success email:
 * 1. Authentication status is AUTHENTICATED
 * 2. Upload status is VERIFIED
 * 3. HTTP response is 2xx
 * 4. Profile DOM verification confirmed the uploaded resume
 * 5. Final execution result is SUCCESS
 */
function isEligibleForSuccessEmail(executionResult) {
  if (!executionResult || typeof executionResult !== "object") {
    return { eligible: false, reason: "Execution result is missing." };
  }

  if (executionResult.authStatus !== AUTH_STATUS.AUTHENTICATED) {
    return {
      eligible: false,
      reason: `Authentication status is "${executionResult.authStatus || "UNKNOWN"}" (expected AUTHENTICATED).`,
    };
  }

  if (executionResult.uploadStatus !== "VERIFIED") {
    return {
      eligible: false,
      reason: `Upload status is "${executionResult.uploadStatus || "NOT_STARTED"}" (expected VERIFIED).`,
    };
  }

  const httpStatus = Number(executionResult.httpStatus);
  if (!Number.isFinite(httpStatus) || httpStatus < 200 || httpStatus >= 300) {
    return {
      eligible: false,
      reason: `HTTP response status is "${executionResult.httpStatus ?? "none"}" (expected 2xx).`,
    };
  }

  if (executionResult.domVerified !== true) {
    return {
      eligible: false,
      reason: "Profile DOM verification did not confirm the uploaded resume.",
    };
  }

  if (executionResult.result !== RUN_RESULT.SUCCESS) {
    return {
      eligible: false,
      reason: `Final execution result is "${executionResult.result || "UNKNOWN"}" (expected SUCCESS).`,
    };
  }

  return { eligible: true, reason: null };
}

function buildSuccessEmailContent(executionResult, options = {}) {
  const timezone = options.timezone || "Asia/Kolkata";
  const timestamp = executionResult.finishedAt || executionResult.startedAt || new Date().toISOString();
  const formattedDate = formatDateInTimezone(timestamp, timezone);
  const formattedTime = formatTimeInTimezone(timestamp, timezone);
  const resumeName = executionResult.resumeFileName || "Kunj_Maheshwari.pdf";
  const httpStatus = executionResult.httpStatus || 200;
  const triggerLabel = normalizeTriggerLabel(executionResult.trigger);

  const subject = `Naukri Resume Successfully Updated – ${formattedDate}`;

  const text = [
    "Naukri Resume Update Successful",
    "",
    "Hello,",
    "",
    "Your resume has been successfully updated on Naukri.",
    "",
    "Execution Details:",
    "",
    "* Status: SUCCESS",
    `* Resume: ${resumeName}`,
    "* Platform: Naukri",
    "* Upload Verification: Successful",
    `* HTTP Response: ${httpStatus}`,
    `* Updated Date: ${formattedDate}`,
    `* Execution Time: ${formattedTime}`,
    `* Trigger: ${triggerLabel}`,
    "",
    "Your latest resume is now reflected in your Naukri profile.",
    "",
    "This is an automated notification from Naukri Resume Automation.",
  ].join("\n");

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8" /></head>
<body style="margin:0;padding:24px;background-color:#f4f6f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2937;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
    <div style="background:#0f766e;color:#ffffff;padding:20px 24px;">
      <h1 style="margin:0;font-size:20px;font-weight:600;">Naukri Resume Update Successful</h1>
    </div>
    <div style="padding:24px;">
      <p style="margin:0 0 12px 0;font-size:15px;line-height:1.5;">Hello,</p>
      <p style="margin:0 0 20px 0;font-size:15px;line-height:1.5;">Your resume has been successfully updated on Naukri.</p>

      <h2 style="margin:0 0 12px 0;font-size:14px;text-transform:uppercase;letter-spacing:0.04em;color:#4b5563;">Execution Details</h2>
      <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:20px;">
        <tr><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;color:#6b7280;width:42%;">Status</td><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;font-weight:600;color:#059669;">SUCCESS</td></tr>
        <tr><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;color:#6b7280;">Resume</td><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;">${escapeHtml(resumeName)}</td></tr>
        <tr><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;color:#6b7280;">Platform</td><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;">Naukri</td></tr>
        <tr><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;color:#6b7280;">Upload Verification</td><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;">Successful</td></tr>
        <tr><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;color:#6b7280;">HTTP Response</td><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;">${escapeHtml(httpStatus)}</td></tr>
        <tr><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;color:#6b7280;">Updated Date</td><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;">${escapeHtml(formattedDate)}</td></tr>
        <tr><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;color:#6b7280;">Execution Time</td><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;">${escapeHtml(formattedTime)}</td></tr>
        <tr><td style="padding:8px 12px;color:#6b7280;">Trigger</td><td style="padding:8px 12px;">${escapeHtml(triggerLabel)}</td></tr>
      </table>

      <p style="margin:0 0 16px 0;font-size:14px;line-height:1.5;">Your latest resume is now reflected in your Naukri profile.</p>
      <p style="margin:0;font-size:12px;color:#6b7280;border-top:1px solid #e5e7eb;padding-top:14px;">This is an automated notification from Naukri Resume Automation.</p>
    </div>
  </div>
</body>
</html>`;

  return { subject, text, html, formattedDate, formattedTime, triggerLabel };
}

function loadSentExecutionIds(stateFilePath) {
  if (!stateFilePath || !fs.existsSync(stateFilePath)) {
    return [];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFilePath, "utf8"));
    return Array.isArray(parsed.sentExecutionIds) ? parsed.sentExecutionIds : [];
  } catch {
    return [];
  }
}

function saveSentExecutionId(stateFilePath, existingIds, executionId) {
  if (!stateFilePath || !executionId) return;
  try {
    fs.mkdirSync(path.dirname(stateFilePath), { recursive: true });
    const next = [...existingIds, executionId].slice(-MAX_TRACKED_EXECUTION_IDS);
    fs.writeFileSync(
      stateFilePath,
      JSON.stringify({ sentExecutionIds: next, updatedAt: new Date().toISOString() }, null, 2),
      "utf8",
    );
  } catch {
    // Non-fatal: do not crash notification flow if state file cannot be persisted
  }
}

async function sendResumeUpdateNotification(executionResult, options = {}) {
  const {
    env = process.env,
    logger = null,
    stateFilePath = null,
    timezone = "Asia/Kolkata",
    createTransport = nodemailer.createTransport.bind(nodemailer),
  } = options;

  const executionId = executionResult?.executionId || null;

  // 1. Strictly enforce all 5 success verification conditions
  const eligibility = isEligibleForSuccessEmail(executionResult);
  if (!eligibility.eligible) {
    logger?.info("Skipping success email notification (conditions not met)", {
      executionId,
      reason: eligibility.reason,
    });
    return {
      sent: false,
      skipped: true,
      executionId,
      reason: eligibility.reason,
    };
  }

  // 2. Prevent duplicate emails for the same executionId
  const sentIds = loadSentExecutionIds(stateFilePath);
  if (executionId && sentIds.includes(executionId)) {
    logger?.info("Skipping duplicate email notification for executionId", { executionId });
    return {
      sent: false,
      skipped: true,
      executionId,
      reason: `Duplicate notification suppressed for executionId ${executionId}.`,
    };
  }

  // 3. Validate SMTP environment variables safely
  const envValidation = validateEmailEnv(env);
  if (!envValidation.valid) {
    const parts = [];
    if (envValidation.missing.length > 0) {
      parts.push(`Missing environment variables: ${envValidation.missing.join(", ")}`);
    }
    if (envValidation.errors.length > 0) {
      parts.push(envValidation.errors.join(" "));
    }
    const reason = parts.join(". ");
    logger?.warn("Skipping email notification due to incomplete SMTP configuration", {
      executionId,
      reason,
    });
    return {
      sent: false,
      skipped: true,
      executionId,
      reason,
    };
  }

  const { mailUsername, mailAppPassword, notificationEmail } = envValidation.config;
  const emailContent = buildSuccessEmailContent(executionResult, { timezone });

  const transporter = createTransport({
    ...GMAIL_SMTP_CONFIG,
    auth: {
      user: mailUsername,
      pass: mailAppPassword,
    },
  });

  try {
    const info = await transporter.sendMail({
      from: `"Naukri Resume Automation" <${mailUsername}>`,
      to: notificationEmail,
      subject: emailContent.subject,
      text: emailContent.text,
      html: emailContent.html,
    });

    saveSentExecutionId(stateFilePath, sentIds, executionId);

    logger?.info("Success email notification delivered", {
      executionId,
      messageId: info?.messageId || null,
    });

    return {
      sent: true,
      skipped: false,
      executionId,
      messageId: info?.messageId || null,
      subject: emailContent.subject,
    };
  } catch (err) {
    const safeError = redactString(err?.message || String(err), [mailAppPassword]);
    logger?.error("Failed to send success email notification (upload status unaffected)", {
      executionId,
      error: safeError,
    });
    return {
      sent: false,
      skipped: false,
      executionId,
      error: safeError,
    };
  } finally {
    if (typeof transporter?.close === "function") {
      try {
        transporter.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

module.exports = {
  GMAIL_SMTP_CONFIG,
  validateEmailEnv,
  isEligibleForSuccessEmail,
  buildSuccessEmailContent,
  sendResumeUpdateNotification,
  normalizeTriggerLabel,
};
