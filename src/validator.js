"use strict";

const fs = require("fs");
const path = require("path");
const { MAX_RESUME_SIZE_BYTES } = require("./constants");

const PDF_MAGIC_HEADER = Buffer.from("%PDF-", "ascii");

function validateResumeFile(filePath, options = {}) {
  const maxBytes = options.maxBytes ?? MAX_RESUME_SIZE_BYTES;
  const errors = [];

  if (!filePath || typeof filePath !== "string") {
    return {
      valid: false,
      errors: ["Resume file path is not configured."],
      metadata: null,
    };
  }

  const resolvedPath = path.resolve(filePath);

  if (!fs.existsSync(resolvedPath)) {
    return {
      valid: false,
      errors: [`Resume file does not exist: ${resolvedPath}`],
      metadata: null,
    };
  }

  let stats;
  try {
    stats = fs.statSync(resolvedPath);
  } catch (err) {
    return {
      valid: false,
      errors: [`Unable to stat resume file: ${err.message}`],
      metadata: null,
    };
  }

  if (!stats.isFile()) {
    errors.push(`Resume path is not a regular file: ${resolvedPath}`);
  }

  const ext = path.extname(resolvedPath).toLowerCase();
  if (ext !== ".pdf") {
    errors.push(`Resume file must have a .pdf extension (found "${ext || "none"}").`);
  }

  if (stats.size === 0) {
    errors.push("Resume file is empty (0 bytes).");
  } else if (stats.size > maxBytes) {
    errors.push(
      `Resume file size (${stats.size} bytes) exceeds maximum allowed limit (${maxBytes} bytes).`,
    );
  }

  try {
    fs.accessSync(resolvedPath, fs.constants.R_OK);
  } catch {
    errors.push(`Resume file is not readable: ${resolvedPath}`);
  }

  if (errors.length === 0) {
    let fd;
    try {
      fd = fs.openSync(resolvedPath, "r");
      const header = Buffer.alloc(5);
      const bytesRead = fs.readSync(fd, header, 0, 5, 0);
      if (bytesRead < 5 || !header.equals(PDF_MAGIC_HEADER)) {
        errors.push("Resume file does not have a valid PDF header (%PDF-).");
      }
    } catch (err) {
      errors.push(`Failed to read resume file header: ${err.message}`);
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    metadata: {
      path: resolvedPath,
      fileName: path.basename(resolvedPath),
      sizeBytes: stats.size,
      modifiedAt: stats.mtime.toISOString(),
    },
  };
}

module.exports = {
  validateResumeFile,
};
