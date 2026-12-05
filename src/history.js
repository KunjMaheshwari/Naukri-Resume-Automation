"use strict";

const fs = require("fs");
const path = require("path");

class ExecutionHistory {
  constructor(historyFilePath) {
    this.historyFilePath = historyFilePath;
  }

  record(entry) {
    fs.mkdirSync(path.dirname(this.historyFilePath), { recursive: true });
    const sanitized = {
      executionId: entry.executionId,
      trigger: entry.trigger || "manual",
      startedAt: entry.startedAt,
      finishedAt: entry.finishedAt || new Date().toISOString(),
      durationMs: entry.durationMs ?? 0,
      authStatus: entry.authStatus || "UNKNOWN",
      browserStatus: entry.browserStatus || "NOT_STARTED",
      navigationStatus: entry.navigationStatus || "NOT_STARTED",
      uploadStatus: entry.uploadStatus || "NOT_STARTED",
      resumeFileName: entry.resumeFileName || null,
      httpStatus: entry.httpStatus ?? null,
      domVerified: Boolean(entry.domVerified),
      verificationMethod: entry.verificationMethod || null,
      updatedOn: entry.updatedOn || null,
      result: entry.result,
      errorCategory: entry.errorCategory || null,
      errorMessage: entry.errorMessage || null,
      screenshots: entry.screenshots || [],
    };
    fs.appendFileSync(this.historyFilePath, `${JSON.stringify(sanitized)}\n`, "utf8");
    return sanitized;
  }

  readAll() {
    if (!fs.existsSync(this.historyFilePath)) {
      return [];
    }
    const content = fs.readFileSync(this.historyFilePath, "utf8");
    return content
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  getRecent(limit = 10) {
    const all = this.readAll();
    return all.slice(-limit);
  }

  getMonitoringStats() {
    const all = this.readAll();

    const summarizeBucket = (runs) => {
      const total = runs.length;
      const successCount = runs.filter((e) => e.result === "SUCCESS").length;
      const failureCount = runs.filter((e) => e.result === "FAILED").length;
      const needsManualAuthCount = runs.filter((e) => e.result === "NEEDS_MANUAL_AUTH").length;
      const skippedLockedCount = runs.filter((e) => e.result === "SKIPPED_LOCKED").length;
      const evaluated = total - skippedLockedCount;
      return {
        total,
        successCount,
        failureCount,
        needsManualAuthCount,
        skippedLockedCount,
        successRatePercent:
          evaluated > 0 ? Number(((successCount / evaluated) * 100).toFixed(1)) : null,
      };
    };

    const isAuthSetup = (e) => e.trigger === "auth_setup";
    const isScheduled = (e) => typeof e.trigger === "string" && e.trigger.startsWith("scheduled");

    const authSetupRuns = all.filter(isAuthSetup);
    const uploadRuns = all.filter((e) => !isAuthSetup(e));

    // Operational window starts after the most recent successful auth_setup (excludes pre-setup failures)
    let lastAuthSetupIndex = -1;
    for (let i = all.length - 1; i >= 0; i -= 1) {
      if (isAuthSetup(all[i]) && all[i].result === "SUCCESS") {
        lastAuthSetupIndex = i;
        break;
      }
    }
    const operationalUploads =
      lastAuthSetupIndex >= 0
        ? all.slice(lastAuthSetupIndex + 1).filter((e) => !isAuthSetup(e))
        : uploadRuns;

    const scheduledRuns = operationalUploads.filter(isScheduled);
    const manualRuns = operationalUploads.filter((e) => !isScheduled(e));

    const operationalStats = summarizeBucket(operationalUploads);
    const scheduledStats = summarizeBucket(scheduledRuns);
    const manualStats = summarizeBucket(manualRuns);
    const authSetupStats = summarizeBucket(authSetupRuns);
    const lifetimeUploadStats = summarizeBucket(uploadRuns);

    let consecutiveFailures = 0;
    for (let i = operationalUploads.length - 1; i >= 0; i -= 1) {
      if (operationalUploads[i].result === "SUCCESS") break;
      if (operationalUploads[i].result !== "SKIPPED_LOCKED") {
        consecutiveFailures += 1;
      }
    }

    const lastRun =
      operationalUploads.length > 0 ? operationalUploads[operationalUploads.length - 1] : null;
    const lastSuccess =
      [...operationalUploads].reverse().find((e) => e.result === "SUCCESS") || null;

    return {
      totalUploadRuns: operationalStats.total,
      successCount: operationalStats.successCount,
      failureCount: operationalStats.failureCount,
      needsManualAuthCount: operationalStats.needsManualAuthCount,
      skippedLockedCount: operationalStats.skippedLockedCount,
      successRatePercent: operationalStats.successRatePercent ?? 0,
      scheduledSuccessRatePercent: scheduledStats.successRatePercent,
      consecutiveFailures,
      lastRunAt: lastRun ? lastRun.finishedAt : null,
      lastResult: lastRun ? lastRun.result : null,
      lastAuthStatus: lastRun ? lastRun.authStatus : null,
      lastSuccessAt: lastSuccess ? lastSuccess.finishedAt : null,
      healthy: !lastRun || lastRun.result === "SUCCESS" || lastRun.result === "SKIPPED_LOCKED",
      breakdown: {
        operationalUploads: operationalStats,
        scheduled: scheduledStats,
        manual: manualStats,
        authSetup: authSetupStats,
        lifetimeUploads: lifetimeUploadStats,
      },
    };
  }
}

module.exports = {
  ExecutionHistory,
};
