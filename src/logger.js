"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const LEVELS = Object.freeze({
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
});

const SENSITIVE_KEY_PATTERN =
  /^(pass(word|wd)?|secret|token|authToken|accessToken|refreshToken|cookie|cookies|set-cookie|otp|authorization|authHeader|session[_-]?id|credential|credentials|api[_-]?key)$/i;

function generateExecutionId() {
  const ts = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex");
  return `exec_${ts}_${rand}`;
}

function redactString(input, secrets = []) {
  if (typeof input !== "string") return input;
  let result = input;
  for (const secret of secrets) {
    if (secret && typeof secret === "string" && secret.length >= 3) {
      result = result.split(secret).join("[REDACTED]");
    }
  }
  // Redact inline key=value patterns for sensitive fields
  result = result.replace(
    /((?:password|passwd|otp|token|cookie|secret|authorization)\s*[:=]\s*)([^\s,;]+)/gi,
    "$1[REDACTED]",
  );
  return result;
}

function sanitizeValue(value, secrets = [], seen = new WeakSet()) {
  if (value === null || value === undefined) return value;

  if (typeof value === "string") {
    return redactString(value, secrets);
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message || "", secrets),
      code: value.code,
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, secrets, seen));
  }

  if (typeof value === "object") {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeValue(v, secrets, seen);
      }
    }
    return out;
  }

  return String(value);
}

class Logger {
  constructor(options = {}) {
    this.executionId = options.executionId || generateExecutionId();
    this.logsDir = options.logsDir || null;
    this.level = LEVELS[options.level] ? options.level : "info";
    this.secrets = (options.secrets || []).filter((s) => typeof s === "string" && s.length >= 3);
    this.silentConsole = Boolean(options.silentConsole);
    this.entries = [];

    if (this.logsDir) {
      fs.mkdirSync(this.logsDir, { recursive: true });
      this.logFilePath = path.join(this.logsDir, `${this.executionId}.jsonl`);
      this.aggregateLogPath = path.join(this.logsDir, "automation.jsonl");
    } else {
      this.logFilePath = null;
      this.aggregateLogPath = null;
    }
  }

  shouldLog(level) {
    return (LEVELS[level] || LEVELS.info) >= (LEVELS[this.level] || LEVELS.info);
  }

  log(level, message, meta = {}) {
    if (!this.shouldLog(level)) return null;

    const entry = {
      timestamp: new Date().toISOString(),
      level,
      executionId: this.executionId,
      message: redactString(String(message), this.secrets),
      ...(meta && Object.keys(meta).length > 0 ? { meta: sanitizeValue(meta, this.secrets) } : {}),
    };

    this.entries.push(entry);

    const line = JSON.stringify(entry);
    if (this.logFilePath) {
      try {
        fs.appendFileSync(this.logFilePath, `${line}\n`, "utf8");
        fs.appendFileSync(this.aggregateLogPath, `${line}\n`, "utf8");
      } catch {
        // Avoid crashing automation if disk logging fails
      }
    }

    if (!this.silentConsole) {
      const prefix = `[${entry.timestamp}] [${level.toUpperCase()}] [${this.executionId}]`;
      const metaSuffix = entry.meta ? ` ${JSON.stringify(entry.meta)}` : "";
      if (level === "error") {
        console.error(`${prefix} ${entry.message}${metaSuffix}`);
      } else if (level === "warn") {
        console.warn(`${prefix} ${entry.message}${metaSuffix}`);
      } else {
        console.log(`${prefix} ${entry.message}${metaSuffix}`);
      }
    }

    return entry;
  }

  debug(message, meta) {
    return this.log("debug", message, meta);
  }

  info(message, meta) {
    return this.log("info", message, meta);
  }

  warn(message, meta) {
    return this.log("warn", message, meta);
  }

  error(message, meta) {
    return this.log("error", message, meta);
  }
}

module.exports = {
  Logger,
  generateExecutionId,
  redactString,
  sanitizeValue,
};
