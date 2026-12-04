"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { ExecutionLock } = require("../src/lock");

describe("ExecutionLock (duplicate execution prevention)", () => {
  let tmpDir;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "naukri-lock-test-"));
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("acquires lock and blocks concurrent second acquisition", () => {
    const lockPath = path.join(tmpDir, "run1.lock");
    const lock1 = new ExecutionLock(lockPath);
    const lock2 = new ExecutionLock(lockPath);

    const res1 = lock1.acquire("exec_1");
    assert.equal(res1.acquired, true);

    const res2 = lock2.acquire("exec_2");
    assert.equal(res2.acquired, false);
    assert.equal(res2.existingLock.executionId, "exec_1");

    lock1.release();
    const res3 = lock2.acquire("exec_2");
    assert.equal(res3.acquired, true);
    lock2.release();
  });

  it("clears stale lock from dead PID or expired timestamp", () => {
    const lockPath = path.join(tmpDir, "stale.lock");
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: 99999999,
        executionId: "exec_dead",
        acquiredAt: Date.now() - 1000,
      }),
    );

    const lock = new ExecutionLock(lockPath);
    const res = lock.acquire("exec_fresh");
    assert.equal(res.acquired, true);
    lock.release();
  });
});
