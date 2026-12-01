import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { app } from "../apps/server/src/index.js";
import type { Env } from "../apps/server/src/types.js";
import { testDatabase } from "./helpers/accounts.js";

const origin = "http://localhost:8787";
const testSecret = "github-signup-test-secret-not-for-deployment";

async function fixture(t: TestContext, overrides: Partial<Env> = {}) {
  const { db, sqlite } = await testDatabase();
  t.after(() => db.close());
  const env: Env = { DB: db, APP_ORIGIN: origin, TEST_AUTH_ENABLED: "true", TEST_AUTH_SECRET: testSecret,
    TEST_AUTH_EXPIRES_AT: new Date(Date.now() + 3600000).toISOString(),
    GITHUB_CLIENT_ID: "client", GITHUB_CLIENT_SECRET: "secret", ...overrides };
  let account = { id: 1001, login: "newcomer" };
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "https://github.com/login/oauth/access_token") return Response.json({ access_token: `gho_${account.id}`, token_type: "bearer" });
    if (url === "https://api.github.com/user") return Response.json({ id: account.id, login: account.login, name: account.login });
    if (url === "https://api.github.com/user/emails?per_page=100") return Response.json([{ email: `${account.login}@example.test`, verified: true, primary: true }]);
    throw new Error(`Unexpected request ${url}`);
  });
  const request = (method: string, path: string, init: { headers?: Record<string, string>; body?: unknown } = {}) =>
    app.request(path, { method, headers: { ...(init.body === undefined ? {} : { "Content-Type": "application/json" }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body) }, env);
  const cookieOf = (response: Response, name: string) => (response.headers.get("set-cookie") ?? "").split(/,(?=\s*[\w-]+=)/)
    .map(part => part.trim().split(";")[0]!).find(part => part.startsWith(`${name}=`) && part.length > name.length + 1);
  async function finish(start: Response | { url: string; cookie: string }) {
    const location = start instanceof Response ? start.headers.get("location")! : start.url;
    const cookie = start instanceof Response ? cookieOf(start, "test-oauth-state")! : start.cookie;
    const state = new URL(location).searchParams.get("state")!;
    return request("GET", `/api/auth/github/callback?code=github-code&state=${state}`, { headers: { Cookie: cookie } });
  }
  const signIn = async (as: { id: number; login: string }) => { account = as; return finish(await request("GET", "/api/auth/github")); };
  async function browser(cookie: string) {
    const csrf = await (await request("GET", "/api/auth/csrf", { headers: { Cookie: cookie } })).json() as { csrfToken: string };
    return { Cookie: cookie, Origin: origin, "X-CSRF-Token": csrf.csrfToken };
  }
  const users = () => sqlite.prepare("SELECT id FROM users ORDER BY id").all().map(row => row.id);
  const answerAs = (as: { id: number; login: string }) => { account = as; };
  return { env, sqlite, request, cookieOf, signIn, browser, users, answerAs };
}

function refusal(response: Response): string {
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get("location")!);
  assert.equal(location.origin + location.pathname, `${origin}/`);
  assert.doesNotMatch(response.headers.get("set-cookie") ?? "", /test-auth=[A-Za-z0-9_-]{43}/);
  return location.searchParams.get("error")!;
}

test("unset, SIGNUP leaves GitHub sign-up open as it was, and says so", async t => {
  const f = await fixture(t);
  const health = await (await f.request("GET", "/api/health")).json() as { githubSignup: string; passwordSignup?: string };
  assert.equal(health.githubSignup, "open");
  assert.equal(health.passwordSignup, undefined);
  const response = await f.signIn({ id: 1001, login: "newcomer" });
  assert.equal(response.headers.get("location"), `${origin}/`);
  assert.deepEqual(f.users(), ["github:1001"]);
});

test("with SIGNUP=off nobody new signs up with GitHub, except an administrator ADMIN_USER_IDS lists", async t => {
  const f = await fixture(t, { ADMIN_USER_IDS: "github:1" });
  assert.equal((await f.signIn({ id: 1, login: "owner" })).headers.get("location"), `${origin}/`);
  f.env.SIGNUP = "off";
  assert.equal((await (await f.request("GET", "/api/health")).json() as { githubSignup: string }).githubSignup, "off");
  assert.match(refusal(await f.signIn({ id: 1001, login: "newcomer" })), /doesn't take new accounts/);
  f.env.ADMIN_USER_IDS = "github:1,github:2";
  const admin = await f.signIn({ id: 2, login: "operator" });
  assert.equal(admin.headers.get("location"), `${origin}/`);
  assert.deepEqual(f.users(), ["github:1", "github:2"]);
  assert.equal((await f.signIn({ id: 1, login: "owner" })).headers.get("location"), `${origin}/`);
});

