"use strict";

const fs = require("fs");
const path = require("path");
const { AUTH_STATUS, RUN_RESULT, NON_RETRYABLE_AUTH_STATUSES } = require("./constants");
const { redactString } = require("./logger");

const MAX_TRACKED_EXECUTION_IDS = 100;
const SCHEDULER_ERROR_COOLDOWN_MS = 15 * 60 * 1000;

function formatTimestampInTimezone(isoString, timezone = "Asia/Kolkata") {
  try {
    const date = isoString ? new Date(isoString) : new Date();
    const formatted = new Intl.DateTimeFormat("en-IN", {
      timeZone: timezone,
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(date);
    return `${formatted} (${timezone})`;
  } catch {
    return isoString || new Date().toISOString();
  }
}

function formatDuration(durationMs) {
  const ms = Number(durationMs || 0);
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function sanitizeNotificationText(text, secrets = []) {
  if (!text) return "";
  let safe = redactString(String(text), secrets);
  // Strip local absolute file paths that might reveal personal usernames or resume filenames
  safe = safe.replace(/(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[^\s,;"')]+/gi, "[PATH_REDACTED]");
  // Strip any 4-8 digit OTP-like values following otp/code keywords
  safe = safe.replace(/\b((?:otp|verification\s+code|code)\s*(?:is|:|=)?\s*)\d{4,8}\b/gi, "$1[REDACTED]");
  return safe;
}

function resolveExecutionHeadline(summary) {
  if (summary.result === RUN_RESULT.SUCCESS) {
    return "✅ Naukri Resume Update: SUCCESS";
  }
  if (summary.authStatus === AUTH_STATUS.SESSION_EXPIRED) {
    return "🔐 ACTION REQUIRED: Naukri Authentication Expired";
  }
  if (
    summary.authStatus === AUTH_STATUS.EMAIL_VERIFICATION_REQUIRED ||
    summary.authStatus === AUTH_STATUS.CAPTCHA_REQUIRED ||
    summary.authStatus === AUTH_STATUS.ACCOUNT_RESTRICTED
  ) {
    return "⚠️ ACTION REQUIRED: Naukri Additional Verification Requested";
  }
  if (summary.authStatus === AUTH_STATUS.INVALID_CREDENTIALS) {
    return "🔐 ACTION REQUIRED: Naukri Invalid Credentials";
  }
  if (summary.result === RUN_RESULT.SKIPPED_LOCKED) {
    return "⏭️ Naukri Resume Update: SKIPPED (Active Lock)";
  }
  return "❌ Naukri Resume Upload Failed";
}

function formatExecutionMessage(summary, healthStats, config) {
  const timezone = config?.scheduler?.timezone || "Asia/Kolkata";
  const secrets = [
    config?.credentials?.password,
    config?.credentials?.username,
    config?.notifications?.telegramBotToken,
  ].filter(Boolean);

  const lines = [
    resolveExecutionHeadline(summary),
    "",
    `Time: ${formatTimestampInTimezone(summary.finishedAt || summary.startedAt, timezone)}`,
    `Execution ID: ${summary.executionId}`,
    `Trigger: ${summary.trigger || "manual"}`,
    `Result: ${summary.result}`,
    `Auth Status: ${summary.authStatus || "UNKNOWN"}`,
    `Upload Status: ${summary.uploadStatus || "NOT_STARTED"}`,
    `Duration: ${formatDuration(summary.durationMs)}`,
  ];

  if (summary.errorCategory || summary.errorMessage) {
    const cleanErr = sanitizeNotificationText(
      summary.errorMessage || summary.errorCategory,
      secrets,
    ).slice(0, 280);
    lines.push(`Details: ${summary.errorCategory ? `[${summary.errorCategory}] ` : ""}${cleanErr}`);
  }

  if (healthStats) {
    const healthLabel = healthStats.healthy ? "HEALTHY" : "NEEDS ATTENTION";
    lines.push(
      `Health: ${healthLabel} (${healthStats.successCount}/${healthStats.totalUploadRuns} succeeded, ${healthStats.successRatePercent}%, consecutive failures: ${healthStats.consecutiveFailures})`,
    );
  }

  if (NON_RETRYABLE_AUTH_STATUSES.has(summary.authStatus)) {
    lines.push("");
    lines.push("Next Step: Run `npm run auth:setup` locally to refresh your persistent Naukri session.");
  }

  return sanitizeNotificationText(lines.join("\n"), secrets);
}

function formatSchedulerFailureMessage(error, context, healthStats, config) {
  const timezone = config?.scheduler?.timezone || "Asia/Kolkata";
  const secrets = [
    config?.credentials?.password,
    config?.credentials?.username,
    config?.notifications?.telegramBotToken,
  ].filter(Boolean);

  const errMsg = sanitizeNotificationText(
    error instanceof Error ? error.message : String(error || "Unknown scheduler error"),
    secrets,
  ).slice(0, 300);

  const lines = [
    "🚨 Naukri Scheduler Unexpected Failure",
    "",
    `Time: ${formatTimestampInTimezone(new Date().toISOString(), timezone)}`,
    `Slot: ${context?.slot || "unknown"}`,
    `Error: ${errMsg}`,
  ];

  if (healthStats) {
    const healthLabel = healthStats.healthy ? "HEALTHY" : "NEEDS ATTENTION";
    lines.push(
      `Health: ${healthLabel} (${healthStats.successCount}/${healthStats.totalUploadRuns} succeeded, consecutive failures: ${healthStats.consecutiveFailures})`,
    );
  }

  return sanitizeNotificationText(lines.join("\n"), secrets);
}

class NotificationService {
  constructor(config, options = {}) {
    this.config = config;
    this.logger = options.logger || null;
    this.fetchFn = options.fetch || global.fetch;
    this.nowFn = options.now || (() => Date.now());
    this.stateFilePath =
      options.stateFilePath || config?.paths?.notificationStateFile || null;
    this.memoryState = {
      notifiedExecutionIds: [],
      lastAuthAlert: null,
      lastSchedulerError: null,
    };
  }

  isConfigured() {
    const n = this.config?.notifications;
    return Boolean(n && n.enabled && n.telegramBotToken && n.telegramChatId);
  }

  loadState() {
    if (!this.stateFilePath) {
      return { ...this.memoryState };
    }
    try {
      if (!fs.existsSync(this.stateFilePath)) {
        return { ...this.memoryState };
      }
      const parsed = JSON.parse(fs.readFileSync(this.stateFilePath, "utf8"));
      return {
        notifiedExecutionIds: Array.isArray(parsed.notifiedExecutionIds)
          ? parsed.notifiedExecutionIds
          : [],
        lastAuthAlert: parsed.lastAuthAlert || null,
        lastSchedulerError: parsed.lastSchedulerError || null,
      };
    } catch {
      return { ...this.memoryState };
    }
  }

  saveState(state) {
    const trimmed = {
      notifiedExecutionIds: (state.notifiedExecutionIds || []).slice(-MAX_TRACKED_EXECUTION_IDS),
      lastAuthAlert: state.lastAuthAlert || null,
      lastSchedulerError: state.lastSchedulerError || null,
    };
    this.memoryState = trimmed;
    if (!this.stateFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.stateFilePath), { recursive: true });
      fs.writeFileSync(this.stateFilePath, JSON.stringify(trimmed, null, 2), "utf8");
    } catch (err) {
      this.logger?.warn("Failed to persist notification deduplication state", {
        error: err.message,
      });
    }
  }

  async sendTelegramMessage(text) {
    if (!this.isConfigured()) {
      return { sent: false, skipped: true, reason: "Telegram notifications are disabled or not configured." };
    }

    if (typeof this.fetchFn !== "function") {
      return { sent: false, skipped: false, error: "Global fetch is unavailable in this Node runtime." };
    }

    const { telegramBotToken, telegramChatId, timeoutMs } = this.config.notifications;
    const endpoint = `https://api.telegram.org/bot${telegramBotToken}/sendMessage`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs || 10000);

    try {
      const response = await this.fetchFn(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: telegramChatId,
          text,
          disable_web_page_preview: true,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const status = response.status;
        this.logger?.warn("Telegram API returned non-OK status", { status });
        return { sent: false, skipped: false, error: `Telegram API HTTP ${status}` };
      }

      this.logger?.info("Telegram notification sent successfully");
      return { sent: true, skipped: false };
    } catch (err) {
      const safeErr = redactString(err.message || String(err), [telegramBotToken]);
      this.logger?.warn("Failed to deliver Telegram notification", { error: safeErr });
      return { sent: false, skipped: false, error: safeErr };
    } finally {
      clearTimeout(timer);
    }
  }

  async notifyExecution(summary, healthStats = null) {
    try {
      if (!this.isConfigured()) {
        return { sent: false, skipped: true, reason: "Notifications disabled or unconfigured." };
      }

      const state = this.loadState();
      const now = this.nowFn();

      // 1. Prevent duplicate notification for the exact same executionId
      if (summary.executionId && state.notifiedExecutionIds.includes(summary.executionId)) {
        this.logger?.debug("Skipping duplicate notification for executionId", {
          executionId: summary.executionId,
        });
        return { sent: false, skipped: true, reason: "Duplicate executionId suppressed." };
      }

      // 2. Prevent repeated spam for identical unresolved auth-expiry / verification alerts
      const isAuthAlert = NON_RETRYABLE_AUTH_STATUSES.has(summary.authStatus);
      const cooldownMs = (this.config.notifications.authCooldownMin ?? 360) * 60 * 1000;

      if (
        isAuthAlert &&
        state.lastAuthAlert &&
        state.lastAuthAlert.authStatus === summary.authStatus &&
        now - state.lastAuthAlert.sentAtMs < cooldownMs
      ) {
        this.logger?.info("Suppressing duplicate auth alert within cooldown window", {
          authStatus: summary.authStatus,
          cooldownMin: this.config.notifications.authCooldownMin,
        });
        return {
          sent: false,
          skipped: true,
          reason: `Duplicate ${summary.authStatus} alert suppressed within cooldown window.`,
        };
      }

      const message = formatExecutionMessage(summary, healthStats, this.config);
      const delivery = await this.sendTelegramMessage(message);

      if (delivery.sent) {
        if (summary.executionId) {
          state.notifiedExecutionIds.push(summary.executionId);
        }
        if (summary.result === RUN_RESULT.SUCCESS) {
          // Reset auth alert cooldown after recovery
          state.lastAuthAlert = null;
        } else if (isAuthAlert) {
          state.lastAuthAlert = {
            authStatus: summary.authStatus,
            sentAtMs: now,
          };
        }
        this.saveState(state);
      }

      return delivery;
    } catch (err) {
      this.logger?.warn("Unexpected error inside notifyExecution (isolated)", {
        error: err.message,
      });
      return { sent: false, skipped: false, error: err.message };
    }
  }

  async notifySchedulerFailure(error, context = {}, healthStats = null) {
    try {
      if (!this.isConfigured()) {
        return { sent: false, skipped: true, reason: "Notifications disabled or unconfigured." };
      }

      const state = this.loadState();
      const now = this.nowFn();
      const errMessage = error instanceof Error ? error.message : String(error || "");
      const fingerprint = `${context.slot || "scheduler"}:${errMessage.slice(0, 120)}`;

      if (
        state.lastSchedulerError &&
        state.lastSchedulerError.fingerprint === fingerprint &&
        now - state.lastSchedulerError.sentAtMs < SCHEDULER_ERROR_COOLDOWN_MS
      ) {
        return {
          sent: false,
          skipped: true,
          reason: "Duplicate scheduler failure alert suppressed within cooldown window.",
        };
      }

      const message = formatSchedulerFailureMessage(error, context, healthStats, this.config);
      const delivery = await this.sendTelegramMessage(message);

      if (delivery.sent) {
        state.lastSchedulerError = { fingerprint, sentAtMs: now };
        this.saveState(state);
      }

      return delivery;
    } catch (err) {
      this.logger?.warn("Unexpected error inside notifySchedulerFailure (isolated)", {
        error: err.message,
      });
      return { sent: false, skipped: false, error: err.message };
    }
  }

  async sendTestNotification(healthStats = null) {
    const timezone = this.config?.scheduler?.timezone || "Asia/Kolkata";
    const lines = [
      "🔔 Naukri Resume Automation: Test Notification",
      "",
      `Time: ${formatTimestampInTimezone(new Date().toISOString(), timezone)}`,
      `Schedule: ${(this.config?.scheduler?.times || []).map((t) => t.raw).join(", ")} (${timezone})`,
    ];
    if (healthStats) {
      lines.push(
        `Health: ${healthStats.healthy ? "HEALTHY" : "NEEDS ATTENTION"} (${healthStats.successCount}/${healthStats.totalUploadRuns} succeeded)`,
      );
    }
    return this.sendTelegramMessage(lines.join("\n"));
  }
}

module.exports = {
  NotificationService,
  formatExecutionMessage,
  formatSchedulerFailureMessage,
  formatTimestampInTimezone,
  sanitizeNotificationText,
};
