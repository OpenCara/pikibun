import assert from "node:assert/strict";
import test from "node:test";
import { GitHubDeviceSignIns, type DeviceFetch } from "../apps/runner/src/mesh/github-device.js";
import { RunnerError } from "../apps/runner/src/protocol.js";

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
