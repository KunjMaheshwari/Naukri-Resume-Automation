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
}

module.exports = {
  ExecutionHistory,
};
