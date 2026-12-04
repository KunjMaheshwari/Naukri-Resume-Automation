"use strict";

const fs = require("fs");
const path = require("path");

const DEFAULT_STALE_MS = 30 * 60 * 1000; // 30 minutes

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists, we just don't have permission to signal it
    return err && err.code === "EPERM";
  }
}

class ExecutionLock {
  constructor(lockFilePath, options = {}) {
    this.lockFilePath = lockFilePath;
    this.staleMs = options.staleMs ?? DEFAULT_STALE_MS;
    this.acquired = false;
    this.ownerId = null;
  }

  readLockInfo() {
    try {
      const raw = fs.readFileSync(this.lockFilePath, "utf8");
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  isStale(lockInfo) {
    if (!lockInfo) return true;
    const ageMs = Date.now() - Number(lockInfo.acquiredAt || 0);
    if (ageMs > this.staleMs) {
      return true;
    }
    if (lockInfo.pid && !isProcessAlive(lockInfo.pid)) {
      return true;
    }
    return false;
  }

  acquire(executionId) {
    fs.mkdirSync(path.dirname(this.lockFilePath), { recursive: true });

    const payload = JSON.stringify(
      {
        pid: process.pid,
        executionId,
        acquiredAt: Date.now(),
        acquiredAtIso: new Date().toISOString(),
      },
      null,
      2,
    );

    const tryCreate = () => {
      const fd = fs.openSync(this.lockFilePath, "wx");
      try {
        fs.writeFileSync(fd, payload, "utf8");
      } finally {
        fs.closeSync(fd);
      }
      this.acquired = true;
      this.ownerId = executionId;
      return { acquired: true, owner: executionId };
    };

    try {
      return tryCreate();
    } catch (err) {
      if (err.code !== "EEXIST") {
        throw err;
      }

      const existing = this.readLockInfo();
      if (this.isStale(existing)) {
        try {
          fs.unlinkSync(this.lockFilePath);
        } catch (unlinkErr) {
          if (unlinkErr.code !== "ENOENT") {
            return {
              acquired: false,
              existingLock: existing,
              reason: `Failed to clear stale lock: ${unlinkErr.message}`,
            };
          }
        }
        try {
          return tryCreate();
        } catch (retryErr) {
          if (retryErr.code === "EEXIST") {
            return {
              acquired: false,
              existingLock: this.readLockInfo(),
              reason: "Another process acquired the lock concurrently",
            };
          }
          throw retryErr;
        }
      }

      return {
        acquired: false,
        existingLock: existing,
        reason: `Active execution in progress (PID ${existing?.pid}, executionId ${existing?.executionId})`,
      };
    }
  }

  release() {
    if (!this.acquired) return false;
    try {
      const current = this.readLockInfo();
      if (!current || current.executionId === this.ownerId) {
        fs.unlinkSync(this.lockFilePath);
      }
    } catch (err) {
      if (err.code !== "ENOENT") {
        return false;
      }
    } finally {
      this.acquired = false;
      this.ownerId = null;
    }
    return true;
  }
}

module.exports = {
  ExecutionLock,
  isProcessAlive,
  DEFAULT_STALE_MS,
};
