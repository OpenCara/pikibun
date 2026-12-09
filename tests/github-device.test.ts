import assert from "node:assert/strict";
import test from "node:test";
import { GitHubDeviceSignIns, type DeviceFetch } from "../apps/runner/src/mesh/github-device.js";
import { RunnerError } from "../apps/runner/src/protocol.js";
import { replacedBySignIn, type HostCredential } from "../apps/runner/src/mesh/credentials.js";

function github(answers: { token: () => Record<string, unknown> }) {
  const asked: string[] = [];
  const fetcher: DeviceFetch = async url => {
    const path = new URL(url).pathname;
    asked.push(path);
    if (path === "/login/device/code") return Response.json({ device_code: "dc", user_code: "WXYZ-0000", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 });
    if (path === "/login/oauth/access_token") return Response.json(answers.token());
    if (path === "/user") return Response.json({ login: "ada" });
    return Response.json({}, { status: 404 });
  };
  return { asked, fetcher };
}

test("a granted token stays with its sign-in until the host kept it, so a host that couldn't keep it gets it again", async () => {
  let now = 1_000_000;
  const stub = github({ token: () => ({ access_token: "gho_granted", token_type: "bearer" }) });
  const signIns = new GitHubDeviceSignIns(() => now, stub.fetcher, "client");
  const { id, interval } = await signIns.start();
  assert.equal(interval, 5);
  assert.deepEqual(await signIns.check(id), { status: "pending", interval: 5 }, "GitHub is asked no sooner than its interval");
  now += 5_000;
  assert.deepEqual(await signIns.check(id), { status: "granted", token: "gho_granted", login: "ada" });
  assert.deepEqual(await signIns.check(id), { status: "granted", token: "gho_granted", login: "ada" }, "not kept yet: the same token again");
  assert.equal(stub.asked.filter(path => path === "/login/oauth/access_token").length, 1, "GitHub grants it once");
  signIns.kept(id);
  await assert.rejects(signIns.check(id), (error: unknown) => error instanceof RunnerError && error.status === 404);
});

test("checks of one sign-in that overlap keep its token once, and each learns what keeping it gave (finding 141 of #654)", async () => {
  let now = 1_000_000;
  const stub = github({ token: () => ({ access_token: "gho_granted", token_type: "bearer" }) });
  const signIns = new GitHubDeviceSignIns(() => now, stub.fetcher, "client");
  const { id } = await signIns.start();
  now += 5_000;
  const keeps: string[] = [];
  const release = Promise.withResolvers<void>();
  const keep = async (granted: { token: string; login: string }) => {
    keeps.push(granted.token);
    await release.promise;
    return { status: "connected" as const, kept: keeps.length };
  };
  const first = signIns.finish(id, keep);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(keeps, ["gho_granted"], "the first check is keeping the token");
  const second = signIns.finish(id, keep);
  const third = signIns.finish(id, keep);
  release.resolve();
  assert.deepEqual(await Promise.all([first, second, third]), [{ status: "connected", kept: 1 }, { status: "connected", kept: 1 }, { status: "connected", kept: 1 }]);
  assert.deepEqual(keeps, ["gho_granted"], "kept once, not once per check");
  await assert.rejects(signIns.finish(id, keep), (error: unknown) => error instanceof RunnerError && error.status === 404, "a finished sign-in is gone");

  const again = await signIns.start();
  now += 5_000;
  let fail = true;
  const flaky = async () => { if (fail) throw new Error("the disk is full"); return "kept"; };
  await assert.rejects(signIns.finish(again.id, flaky), /the disk is full/);
  fail = false;
  assert.equal(await signIns.finish(again.id, flaky), "kept", "a sign-in whose token couldn't be kept is tried again, with the same token");
});

test("a sign-in again replaces the account's tokens that aren't limited to repositories, and keeps those that are (finding 141 of #654)", () => {
  const base = { provider: "github" as const, host: "github.com", createdAt: "2026-12-01T00:00:00.000Z" };
  const listed: HostCredential[] = [
    { ...base, id: "0000000000000001", account: "Ada", token: "ghp_wide" },
    { ...base, id: "0000000000000002", account: "ada", token: "github_pat_limited", repositories: ["ada/notes"] },
    { ...base, id: "0000000000000003", account: "bob", token: "ghp_other" },
    { ...base, id: "0000000000000004", provider: "gitlab", host: "gitlab.com", account: "ada", token: "glpat_x" },
  ];
  assert.deepEqual(replacedBySignIn(listed, "ada").map(item => item.id), ["0000000000000001"]);
});

test("a sign-in cancelled on GitHub, or expired, is gone and says so", async () => {
  let now = 0;
  let answer: Record<string, unknown> = { error: "access_denied" };
  const signIns = new GitHubDeviceSignIns(() => now, github({ token: () => answer }).fetcher, "client");
  const denied = await signIns.start();
  now += 5_000;
  await assert.rejects(signIns.check(denied.id), (error: unknown) => error instanceof RunnerError && error.status === 403 && /cancelled on GitHub/.test(error.message));
  await assert.rejects(signIns.check(denied.id), (error: unknown) => error instanceof RunnerError && error.status === 404);
  answer = { error: "authorization_pending" };
  const late = await signIns.start();
  now += 901_000;
  await assert.rejects(signIns.check(late.id), (error: unknown) => error instanceof RunnerError && error.status === 410);
});
