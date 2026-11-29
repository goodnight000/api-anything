import assert from "node:assert/strict";
import { test } from "node:test";
import { isProfileLockError } from "../src/browser.js";

test("a named singleton lock is a profile lock on every platform", () => {
  assert.equal(isProfileLockError("SingletonLock exists", "linux"), true);
  assert.equal(isProfileLockError("Profile directory is already in use", "darwin"), true);
});

test("Windows reports a locked profile as a closed target", () => {
  const message = "Target page, context or browser has been closed";
  assert.equal(isProfileLockError(message, "win32"), true);
  assert.equal(isProfileLockError(message, "linux"), false);
});

test("other launch failures are not profile locks", () => {
  assert.equal(isProfileLockError("Executable doesn't exist", "win32"), false);
});
