"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { validateResumeFile } = require("../src/validator");

describe("Resume PDF validation", () => {
  let tmpDir;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "naukri-validator-test-"));
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("validates the real repository resume PDF", () => {
    const realPdf = path.resolve(__dirname, "..", "utils", "Kunj_Maheshwari.pdf");
    const result = validateResumeFile(realPdf);
    assert.equal(result.valid, true);
    assert.equal(result.errors.length, 0);
    assert.equal(result.metadata.fileName, "Kunj_Maheshwari.pdf");
    assert.ok(result.metadata.sizeBytes > 0);
  });

  it("fails when resume file does not exist", () => {
    const result = validateResumeFile(path.join(tmpDir, "missing.pdf"));
    assert.equal(result.valid, false);
    assert.match(result.errors[0], /does not exist/);
  });

  it("fails when file is not a .pdf extension", () => {
    const txtPath = path.join(tmpDir, "resume.txt");
    fs.writeFileSync(txtPath, "%PDF-1.7 fake");
    const result = validateResumeFile(txtPath);
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((e) => e.includes(".pdf extension")));
  });

  it("fails when file is empty (0 bytes)", () => {
    const emptyPdf = path.join(tmpDir, "empty.pdf");
    fs.writeFileSync(emptyPdf, "");
    const result = validateResumeFile(emptyPdf);
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((e) => e.includes("empty")));
  });

  it("fails when file has .pdf extension but invalid magic header", () => {
    const badPdf = path.join(tmpDir, "not-a-pdf.pdf");
    fs.writeFileSync(badPdf, "Hello world, not a PDF");
    const result = validateResumeFile(badPdf);
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((e) => e.includes("valid PDF header")));
  });

  it("fails when file exceeds max size limit", () => {
    const bigPdf = path.join(tmpDir, "big.pdf");
    fs.writeFileSync(bigPdf, Buffer.concat([Buffer.from("%PDF-1.5\n"), Buffer.alloc(2048)]));
    const result = validateResumeFile(bigPdf, { maxBytes: 1024 });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((e) => e.includes("exceeds maximum allowed limit")));
  });
});
