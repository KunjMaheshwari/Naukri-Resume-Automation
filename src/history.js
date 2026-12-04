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
    const uploadRuns = all.filter((e) => e.trigger !== "auth_setup");
    const totalRuns = uploadRuns.length;
    const successCount = uploadRuns.filter((e) => e.result === "SUCCESS").length;
    const failureCount = uploadRuns.filter((e) => e.result === "FAILED").length;
    const needsManualAuthCount = uploadRuns.filter((e) => e.result === "NEEDS_MANUAL_AUTH").length;
    const skippedLockedCount = uploadRuns.filter((e) => e.result === "SKIPPED_LOCKED").length;

    let consecutiveFailures = 0;
    for (let i = uploadRuns.length - 1; i >= 0; i -= 1) {
      if (uploadRuns[i].result === "SUCCESS") break;
      if (uploadRuns[i].result !== "SKIPPED_LOCKED") {
        consecutiveFailures += 1;
      }
    }

    const lastRun = uploadRuns.length > 0 ? uploadRuns[uploadRuns.length - 1] : null;
    const lastSuccess = [...uploadRuns].reverse().find((e) => e.result === "SUCCESS") || null;

    return {
      totalUploadRuns: totalRuns,
      successCount,
      failureCount,
      needsManualAuthCount,
      skippedLockedCount,
      successRatePercent: totalRuns > 0 ? Number(((successCount / totalRuns) * 100).toFixed(1)) : 0,
      consecutiveFailures,
      lastRunAt: lastRun ? lastRun.finishedAt : null,
      lastResult: lastRun ? lastRun.result : null,
      lastAuthStatus: lastRun ? lastRun.authStatus : null,
      lastSuccessAt: lastSuccess ? lastSuccess.finishedAt : null,
      healthy: !lastRun || lastRun.result === "SUCCESS" || lastRun.result === "SKIPPED_LOCKED",
    };
  }
}

module.exports = {
  ExecutionHistory,
};
