import assert from "node:assert/strict";
import test from "node:test";
import { constantTimeEqual, sha256 } from "../packages/shared/src/crypto.js";
import { hasPermission, isSafeRelativePath, normalizePermissions, validateUserEnv } from "../packages/shared/src/policy.js";

test("ticket body digests bind exact payload bytes", async () => {
  assert.notEqual(await sha256('{"owner":"alice"}'), await sha256('{"owner":"bob"}'));
  assert.notEqual(await sha256("{}"), await sha256("{ }"));
  assert.equal(constantTimeEqual("token", "token"), true);
  assert.equal(constantTimeEqual("token", "token\0"), false);
  assert.equal(constantTimeEqual("", "token"), false);
});

test("sharing capabilities do not implicitly escalate", () => {
  assert.equal(hasPermission(["ask"], "read"), true);
  assert.equal(hasPermission(["write"], "read"), true);
  assert.equal(hasPermission(["manage"], "approve"), false);
  assert.equal(hasPermission(["write"], "approve"), false);
  assert.equal(hasPermission(["approve"], "write"), false);
  assert.equal(hasPermission(["read"], "ask"), false);
  assert.equal(hasPermission([], "read"), false);
  assert.deepEqual(normalizePermissions(["write", "write"]), ["read", "write"]);
  assert.throws(() => normalizePermissions(["owner"]));
  assert.throws(() => normalizePermissions([]));
});

test("personal environment cannot replace runtime, git, or secret bindings", () => {
  assert.deepEqual({ ...validateUserEnv({ APP_TEAM: "engineering", APP_THEME: "forest" }) }, { APP_TEAM: "engineering", APP_THEME: "forest" });
  for (const key of ["HOME", "PATH", "GIT_AUTHOR_NAME", "GH_TOKEN", "SSH_AUTH_SOCK", "NODE_OPTIONS", "BASH_ENV", "LD_PRELOAD", "APP_API_KEY", "APP_SECRET"]) assert.throws(() => validateUserEnv({ [key]: "value" }));
  assert.throws(() => validateUserEnv({ APP_VALUE: "a\0b" }));
  assert.throws(() => validateUserEnv({ APP_VALUE: 5 }));
  assert.throws(() => validateUserEnv(null));
});

test("tool paths cannot access home, git configuration, or parent directories", () => {
  for (const path of ["src/index.ts", "notes.txt", "nested/a b.txt"]) assert.equal(isSafeRelativePath(path), true);
  for (const path of ["", "/etc/passwd", "../alice", "x/../../alice", "x/./y", "a//b", "C:\\secret", "a\\..\\b", ".git/config", "foo/.GIT/hooks/run", "a\0b"]) assert.equal(isSafeRelativePath(path), false, path);
});
