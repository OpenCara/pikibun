import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app } from "../apps/server/src/index.js";
import { ACCOUNT_BACKUP_BYTES } from "../apps/server/src/authority/index.js";
import type { Env } from "../apps/server/src/types.js";
import { setTimeout as delay } from "node:timers/promises";
import { backupKeyId, HostBackups } from "../apps/runner/src/mesh/backups.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { decodeMeshCode } from "../packages/shared/src/mesh.js";
import { trustedHostKey, trustedHosts } from "../packages/shared/src/mesh-trust.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import { AccountBackups, accountCodeLink, accountOrigin, codeSignIn, githubSignInFinish, githubSignInStart, passwordSignIn, type AccountFetch } from "../packages/shared/src/mesh-account.js";
import { backupLimits, openBackup, sealBackup, type PersonBackup } from "../packages/shared/src/mesh-backup.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { newRecoveryCode } from "../packages/shared/src/mesh-keys.js";
import type { AppSignInCode } from "../packages/shared/src/types.js";
import { testDatabase } from "./helpers/accounts.js";

const origin = "http://localhost:8787";
const password = "correct horse battery";
const PASSPHRASE = "a passphrase that isn't the password";
const bounded = { timeout: 120_000 };

setTimeout(() => { process.stderr.write("tests/mesh-account.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-account.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

const refused = (status: number, text?: RegExp) => (error: unknown) => error instanceof MeshError && error.status === status && (!text || text.test(error.message));

async function service(t: TestContext) {
  const { db, sqlite } = await testDatabase();
  t.after(() => db.close());
  const env: Env = { DB: db, APP_ORIGIN: origin, TEST_AUTH_ENABLED: "true", TEST_AUTH_SECRET: "mesh-account-test-secret-not-for-deployment",
    TEST_AUTH_EXPIRES_AT: new Date(Date.now() + 3600000).toISOString(), GITHUB_CLIENT_ID: "client", GITHUB_CLIENT_SECRET: "secret", PASSWORD_AUTH: "true", SIGNUP: "open" };
  const fetcher: AccountFetch = async (url, init) => app.request(url, init, env);
  const request = (method: string, path: string, init: { headers?: Record<string, string>; body?: unknown } = {}) =>
    app.request(path, { method, headers: { ...(init.body === undefined ? {} : { "Content-Type": "application/json" }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body) }, env);
  const signUp = async (username: string) => assert.equal((await request("POST", "/api/auth/password/signup", { headers: { Origin: origin }, body: { username, password } })).status, 201);
  return { env, sqlite, fetcher, request, signUp };
}

async function directory(t: TestContext): Promise<string> {
  const made = await realpath(await mkdtemp(join(tmpdir(), "mesh-account-")));
  await chmod(made, 0o700);
  t.after(() => rm(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return made;
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, attempts = 400): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function fabricated(): PersonBackup {
  const person = "P".repeat(43);
  return { person, recoveryCode: newRecoveryCode(), madeAt: "2026-12-03T00:00:00.000Z", madeBy: "D".repeat(43), logs: [{ log: person, kind: "user", entries: [{ any: "thing" }] }] };
}

test("an account keeps one sealed backup, which only its own sign-ins read, replace and delete", bounded, async t => {
  const s = await service(t);
  assert.equal((await (await s.request("GET", "/api/health")).json() as { backups?: boolean }).backups, true);
  await s.signUp("fay");
  await s.signUp("cyril");
  const fay = new AccountBackups(await passwordSignIn(origin, "fay", password, "Fay's laptop", s.fetcher), s.fetcher);
  const cy = new AccountBackups(await passwordSignIn(origin, "cyril", password, "Cy's box", s.fetcher), s.fetcher);
  await assert.rejects(passwordSignIn(origin, "fay", "not the password at all", "x", s.fetcher), refused(401));
  assert.equal((await fay.who()).id, "password:fay");

  assert.equal(await fay.get(), undefined);
  const sealed = await sealBackup(fabricated(), PASSPHRASE, { iterations: backupLimits.iterations.fewest });
  const saved = await fay.save(sealed);
  assert.equal(saved.size, sealed.length);
  const kept = await fay.get();
  assert.deepEqual(kept, { sealed, size: sealed.length, savedAt: saved.savedAt });
  assert.deepEqual(await fay.summary(), { size: sealed.length, savedAt: saved.savedAt }, "its size and time, without the file");
  assert.equal(await cy.summary(), undefined);
  const older: AccountFetch = async (url, init) => (url.endsWith("/api/me/backup/summary") ? Response.json({ error: "API route not found.", code: "not_found" }, { status: 404 }) : s.fetcher(url, init));
  assert.deepEqual(await new AccountBackups(fay.session, older).summary(), { size: sealed.length, savedAt: saved.savedAt }, "a service without the summary is asked for the backup itself, and its 404 is never taken for none");
  const broken: AccountFetch = async (url, init) => (url.includes("/api/me/backup") ? Response.json({ error: "Gone somewhere.", code: "not_found" }, { status: 404 }) : s.fetcher(url, init));
  await assert.rejects(new AccountBackups(fay.session, broken).summary(), refused(404, /Gone somewhere/));
  assert.equal(await cy.get(), undefined, "another account sees nothing of it");
  const second = await sealBackup(fabricated(), PASSPHRASE, { iterations: backupLimits.iterations.fewest });
  await fay.save(second);
  assert.equal((await fay.get())?.sealed, second, "a backup replaces the one before");
  assert.equal(s.sqlite.prepare("SELECT COUNT(*) AS n FROM identity_backups").get()!.n, 1);

  const put = (headers: Record<string, string>, body: unknown) => s.request("PUT", "/api/me/backup", { headers, body });
  const bearer = { Authorization: `Bearer ${fay.session.token}` };
  assert.equal((await put(bearer, { sealed: "nonsense" })).status, 400, "the service reads a backup's header, and takes nothing else");
  assert.equal((await put(bearer, { sealed: JSON.stringify({ format: "pikibun-backup", version: 2 }) })).status, 400);
  assert.equal((await put(bearer, { sealed, more: 1 })).status, 400);
  assert.equal((await put(bearer, { sealed: `${sealed}${" ".repeat(ACCOUNT_BACKUP_BYTES)}` })).status, 413);
  assert.equal((await put({}, { sealed })).status, 401);
  assert.equal((await s.request("GET", "/api/me/backup")).status, 401);
  const browser = await s.request("POST", "/api/auth/password/login", { headers: { Origin: origin }, body: { username: "fay", password } });
  const cookie = browser.headers.get("set-cookie")!.split(";")[0]!;
  assert.equal((await put({ Cookie: cookie, Origin: origin }, { sealed })).status, 403, "a browser's sign-in needs its CSRF token to change it");
  assert.equal((await s.request("GET", "/api/me/backup", { headers: { Cookie: cookie } })).status, 200);

  assert.equal(await fay.remove(), true);
  assert.equal(await fay.remove(), false);
  assert.equal(await fay.get(), undefined);
  const actions = s.sqlite.prepare("SELECT action FROM audit WHERE actor_id = 'password:fay' AND action LIKE 'account.backup.%' ORDER BY created_at").all().map(row => row.action);
  assert.deepEqual(actions.sort(), ["account.backup.deleted", "account.backup.saved", "account.backup.saved"]);
  await fay.signOut();
  await assert.rejects(fay.get(), refused(401));
});

test("a host signs in with GitHub through a page that shows a code only it can use, or with a code made where the person is signed in", bounded, async t => {
  const s = await service(t);
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "https://github.com/login/oauth/access_token") return Response.json({ access_token: "gho_1", token_type: "bearer" });
    if (url === "https://api.github.com/user") return Response.json({ id: 4242, login: "Fay", name: "Fay" });
    if (url === "https://api.github.com/user/emails?per_page=100") return Response.json([{ email: "fay@example.test", verified: true, primary: true }]);
    throw new Error(`Unexpected request ${url}`);
  });
  const started = await githubSignInStart(origin);
  const start = await s.fetcher(started.url, { method: "GET" });
  assert.equal(start.status, 302);
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const stateCookie = start.headers.get("set-cookie")!.split(";")[0]!;
  const callback = await s.request("GET", `/api/auth/github/callback?code=github-code&state=${state}`, { headers: { Cookie: stateCookie } });
  const page = new URL(callback.headers.get("location")!);
  assert.equal(page.pathname, "/api/auth/native/done");
  const html = await (await s.request("GET", `${page.pathname}${page.search}`)).text();
  const code = page.searchParams.get("code")!;
  assert.ok(html.includes(code), "the page shows the code");
  assert.ok(!(await (await s.request("GET", "/api/auth/native/done?code=%3Cscript%3E")).text()).includes("<script>"), "and nothing else it is given");
  await assert.rejects(githubSignInFinish(origin, code, "the-wrong-verifier-of-at-least-forty-three-characters", "Laptop", s.fetcher), refused(400));
  const again = await githubSignInStart(origin);
  const start2 = await s.fetcher(again.url, { method: "GET" });
  const state2 = new URL(start2.headers.get("location")!).searchParams.get("state")!;
  const callback2 = await s.request("GET", `/api/auth/github/callback?code=github-code&state=${state2}`, { headers: { Cookie: start2.headers.get("set-cookie")!.split(";")[0]! } });
  const code2 = new URL(callback2.headers.get("location")!).searchParams.get("code")!;
  const github = await githubSignInFinish(origin, ` ${code2}\n`, again.verifier, "Laptop", s.fetcher);
  assert.equal(github.user.id, "github:4242");
  assert.equal(await new AccountBackups(github, s.fetcher).get(), undefined);

  await s.signUp("fay");
  const browser = await s.request("POST", "/api/auth/password/login", { headers: { Origin: origin }, body: { username: "fay", password } });
  const cookie = browser.headers.get("set-cookie")!.split(";")[0]!;
  const csrf = (await (await s.request("GET", "/api/auth/csrf", { headers: { Cookie: cookie } })).json() as { csrfToken: string }).csrfToken;
  const made = await (await s.request("POST", "/api/me/app-codes", { headers: { Cookie: cookie, Origin: origin, "X-CSRF-Token": csrf }, body: { currentPassword: password } })).json() as AppSignInCode;
  const link = accountCodeLink(made.link);
  assert.deepEqual(link, { origin, code: made.code });
  assert.equal(accountCodeLink("https://example.com/?code=x"), undefined);
  const byCode = await codeSignIn(link!.origin, link!.code, "Laptop", s.fetcher);
  assert.equal(byCode.user.id, "password:fay");
  assert.equal(accountOrigin("localhost:8787"), "https://localhost:8787");
  assert.throws(() => accountOrigin("http://example.com"), refused(400));
});

test("the command line signs a host in, keeps its backup in the account, and restores it on a new host", { timeout: 180_000 }, async t => {
  const s = await service(t);
  await s.signUp("fay");
  const laptopDirectory = await directory(t);
  const laptop = await HostMesh.start(laptopDirectory, { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000, name: "Laptop" });
  t.after(() => laptop.close());
  const ws = await laptop.logs.foundWorkspace("Team");
  let given = password;
  let fetcher = s.fetcher;
  const run = async (dir: string, ...args: string[]) => {
    let output = "";
    await meshMain([...args, "--state-dir", dir, "--relay", "none", "--bind", "127.0.0.1:0"], text => { output += text; }, 20_000, () => Promise.resolve(`${given}\n`), fetcher);
    return output;
  };
  const sessions = () => s.sqlite.prepare("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = 'password:fay' AND client = 'native'").get()!.n;

  assert.match(await run(laptopDirectory, "account"), /isn't signed in to an account/);
  await assert.rejects(run(laptopDirectory, "account", "backup"), /isn't signed in to an account/);
  given = "wrong password entirely";
  await assert.rejects(run(laptopDirectory, "account", "sign-in", origin, "--username", "fay"), /password/i);
  given = password;
  assert.match(await run(laptopDirectory, "account", "sign-in", origin, "--username", "fay"), /^Signed in to http:\/\/localhost:8787 as fay, until /);
  await run(laptopDirectory, "account", "sign-in", origin, "--username", "fay");
  assert.equal(sessions(), 1, "signing in again ends the session it replaces");
  const file = join(laptopDirectory, "mesh", "account.json");
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.ok(!(await readFile(file, "utf8")).includes(password), "the password isn't kept, only the sign-in it gave");
  assert.match(await run(laptopDirectory, "account"), /keeps no backup yet/);
  given = PASSPHRASE;
  assert.match(await run(laptopDirectory, "account", "backup"), /keeps a backup of person .* now[^]*never sees: don't make it your account's password/);
  assert.match(await run(laptopDirectory, "account"), /It keeps a backup of \d+ bytes, saved on /);
  await assert.rejects(run(laptopDirectory, "account", "backup"), /already keeps a backup, saved on [^]*--replace/);
  assert.match(await run(laptopDirectory, "account", "backup", "--replace"), /keeps a backup of person/);
  fetcher = async (url, init) => url.endsWith("/api/auth/logout") ? Response.json({ error: "Unavailable." }, { status: 503 }) : s.fetcher(url, init);
  await assert.rejects(run(laptopDirectory, "account", "sign-out"), /couldn't be told \(Unavailable\), so the session still works there[^]*keeps it, so that "pikibun mesh account sign-out" can try again/);
  assert.match(await run(laptopDirectory, "account"), /^Signed in to/, "the host keeps its sign-in while the service hasn't heard");
  fetcher = s.fetcher;
  assert.match(await run(laptopDirectory, "account", "sign-out"), /^Signed out of/);
  assert.equal(sessions(), 0, "and trying again ends it");
  await laptop.close();

  const fresh = await directory(t);
  await assert.rejects(run(fresh, "account", "restore"), /isn't signed in/);
  given = password;
  await run(fresh, "account", "sign-in", origin, "--username", "fay");
  given = "not the passphrase";
  await assert.rejects(run(fresh, "account", "restore"), /doesn't open this backup/);
  given = PASSPHRASE;
  assert.match(await run(fresh, "account", "restore"), new RegExp(`^This host is now a device of person ${laptop.person}, from the backup http://localhost:8787 keeps`));
  assert.match(await run(fresh, "workspaces"), new RegExp(`Team: you are an owner, 1 member\\n {2}${ws}`));
  assert.match(await run(fresh, "account", "forget"), /keeps no backup of yours now/);
  assert.match(await run(fresh, "account", "forget"), /kept no backup of yours/);
  assert.match(await run(fresh, "account", "sign-out"), /Signed out of http:\/\/localhost:8787/);
  assert.equal(sessions(), 0);
  assert.match(await run(fresh, "account"), /isn't signed in/);
  await assert.rejects(run(fresh, "account", "nonsense"), /An account command is one of/);
});

test("an app keeps a backup it seals in the account one of its person's hosts is signed in to, through that host", { timeout: 180_000 }, async t => {
  const s = await service(t);
  await s.signUp("fay");
  const real = globalThis.fetch;
  let failing = false;
  t.mock.method(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).startsWith(origin)) return real(input, init);
    if (failing && String(input).endsWith("/api/me/backup/summary")) return Promise.resolve(Response.json({ error: "Unavailable." }, { status: 503 }));
    return s.fetcher(String(input), init ?? {});
  });
  const laptopDirectory = await directory(t);
  const laptop = await HostMesh.start(laptopDirectory, { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000, name: "Laptop" });
  t.after(() => laptop.close());
  await laptop.logs.foundWorkspace("Team");
  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name: "Tablet", relays: "none", bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  await client.enrol(await laptop.logs.enrolCode());
  const door = createMeshDoor({ client, askMs: 15_000 });
  const code = (await laptop.logs.savedRecovery())!;

  const none = await door.api<{ account: unknown; hosts: number; unreachable: string[] }>("/api/me/backup/account");
  assert.deepEqual(none, { account: null, hosts: 1, unreachable: [] }, "no host of the person is signed in");
  const keep = (body: Record<string, unknown>) => door.api<{ origin: string; size: number; savedAt: string }>("/api/me/backup/account", { method: "POST", body });
  await assert.rejects(keep({ host: laptop.device, passphrase: PASSPHRASE, recoveryCode: code }), (error: unknown) => error instanceof ApiError && error.status === 409 && /isn't signed in to an account/.test(error.message));

  await meshMain(["account", "sign-in", origin, "--username", "fay", "--state-dir", laptopDirectory, "--relay", "none"], () => {}, 20_000, () => Promise.resolve(`${password}\n`), s.fetcher);
  const signed = await door.api<{ account: { host: string; hostName: string; origin: string; user: { username?: string }; backup: unknown } }>("/api/me/backup/account");
  assert.deepEqual([signed.account.host, signed.account.hostName, signed.account.origin, signed.account.user.username, signed.account.backup], [laptop.device, "Laptop", origin, "fay", null]);
  failing = true;
  const unsure = await door.api<{ account: { host: string; backup: unknown; backupError?: string } | null }>("/api/me/backup/account");
  assert.deepEqual([unsure.account?.host, unsure.account?.backup, unsure.account?.backupError], [laptop.device, null, "Unavailable"], "a service that doesn't answer about the backup leaves the host signed in");
  failing = false;
  await assert.rejects(keep({ host: laptop.device, passphrase: "too short", recoveryCode: code }), (error: unknown) => error instanceof ApiError && error.status === 400);
  await assert.rejects(keep({ host: "nobody", passphrase: PASSPHRASE, recoveryCode: code }), (error: unknown) => error instanceof ApiError && error.status === 403);
  const saved = await keep({ host: laptop.device, passphrase: PASSPHRASE, recoveryCode: code });
  assert.equal(saved.origin, origin);
  const kept = await door.api<{ account: { backup: { size: number; savedAt: string } } }>("/api/me/backup/account");
  assert.deepEqual(kept.account.backup, { size: saved.size, savedAt: saved.savedAt });
  await assert.rejects(keep({ host: laptop.device, passphrase: PASSPHRASE, recoveryCode: code }), (error: unknown) => error instanceof ApiError && error.status === 409 && /already keeps a backup/.test(error.message));
  await keep({ host: laptop.device, passphrase: PASSPHRASE, recoveryCode: code, replace: true });

  const session = JSON.parse(await readFile(join(laptopDirectory, "mesh", "account.json"), "utf8")) as { token: string };
  const stored = await new AccountBackups({ origin, token: session.token, expiresAt: "", user: { id: "password:fay" } }, s.fetcher).get();
  const opened = await openBackup(stored!.sealed, PASSPHRASE);
  assert.equal(opened.person, laptop.person, "what the account keeps is the person's backup, sealed on the app");
  assert.equal(opened.madeBy, client.device);
});

test("a person's hosts give each other their backup keys, and a backup kept in the account in place of one names the hosts whose key it would leave out until that is confirmed", { timeout: 240_000 }, async t => {
  const s = await service(t);
  await s.signUp("fay");
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith(origin) ? s.fetcher(String(input), init ?? {}) : real(input, init)));
  const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
  const [laptopDirectory, deskDirectory, folder] = [await directory(t), await directory(t), await directory(t)];
  const laptop = await HostMesh.start(laptopDirectory, { ...loopback, name: "Laptop" });
  t.after(() => laptop.close());
  let desk = await HostMesh.start(deskDirectory, { ...loopback, name: "Desk" });
  t.after(() => desk.close());
  const enrol = decodeMeshCode(await laptop.logs.enrolCode());
  assert.ok(enrol?.kind === "enrol");
  assert.equal(await desk.logs.enrolWith(enrol), laptop.person);
  await until(async () => (await laptop.logs.me()).state.devices.filter(device => device.address).length, count => count === 2, "each host signing where it is reached");
  await desk.logs.pull(laptop.address(), [laptop.person]);
  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name: "Tablet", relays: "none", bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  await client.enrol(await laptop.logs.enrolCode());
  await until(async () => { await client.sync(); return client.ownHosts(); }, hosts => hosts.length === 2 && hosts.every(item => item.address), "the app knowing where both hosts are reached");
  const door = createMeshDoor({ client, askMs: 3_000 });
  const code = (await laptop.logs.savedRecovery())!;

  await desk.sessions.backups.setStorage({ kind: "filesystem", directory: folder });
  const meta = { sessionId: "s1", workspace: Buffer.alloc(32, "w").toString("base64url"), owner: laptop.person, title: "Fix the parser", createdAt: "2026-12-01T10:00:00.000Z", from: desk.device };
  await desk.sessions.backups.put(meta, Buffer.from(JSON.stringify({ format: "pi-runner-backup-v1" })));
  const deskKey = (await desk.sessions.backups.keys())[0]!;
  const deskKeyId = backupKeyId(Buffer.from(deskKey.key, "base64url"));

  let given = password;
  const run = async (dir: string, ...args: string[]) => {
    let output = "";
    await meshMain([...args, "--state-dir", dir, "--relay", "none", "--bind", "127.0.0.1:0"], text => { output += text; }, 20_000, () => Promise.resolve(`${given}\n`), s.fetcher);
    return output;
  };
  await run(laptopDirectory, "account", "sign-in", origin, "--username", "fay");
  given = PASSPHRASE;
  const keep = (body: Record<string, unknown>) => door.api<{ origin: string; size: number; savedAt: string }>("/api/me/backup/account", { method: "POST", body });
  const keptKeys = async () => {
    const session = JSON.parse(await readFile(join(laptopDirectory, "mesh", "account.json"), "utf8")) as { token: string };
    const stored = await new AccountBackups({ origin, token: session.token, expiresAt: "", user: { id: "password:fay" } }, s.fetcher).get();
    return ((await openBackup(stored!.sealed, PASSPHRASE)).backupKeys?.map(item => item.key) ?? []).sort();
  };
  await keep({ host: laptop.device, passphrase: PASSPHRASE, recoveryCode: code });
  const laptopKey = (await laptop.sessions.backups.keys())[0]!;
  const laptopKeyId = backupKeyId(Buffer.from(laptopKey.key, "base64url"));
  const both = [laptopKey.key, deskKey.key].sort();
  assert.deepEqual(await keptKeys(), both, "with both hosts up, the app's backup holds the key the desk sealed its session backups with, and the laptop's, made as the app asked");
  assert.deepEqual((await laptop.sessions.backups.held(laptop.device)).hosts, { [laptop.device]: laptopKeyId }, "hosts their person doesn't trust with their tokens give each other no backup key");

  await desk.close();
  const asked = await door.api<{ keys: number; unanswered: { device: string; name: string }[]; leftOut: { device: string; name: string }[]; unclaimed: number }>("/api/me/backup/keys");
  assert.deepEqual(asked, { keys: 1, unanswered: [{ device: desk.device, name: "Desk" }], leftOut: [{ device: desk.device, name: "Desk" }], unclaimed: 0 });
  await assert.rejects(keep({ host: laptop.device, passphrase: PASSPHRASE, recoveryCode: code, replace: true }),
    (error: unknown) => error instanceof ApiError && error.status === 409 && error.code === "keys_left_out" && /no backup key of Desk/.test(error.message),
    "with the desk off, the app refuses to replace the account's backup with one that holds no key of it, and names it");
  await assert.rejects(run(laptopDirectory, "account", "backup", "--replace"), /may hold no backup key of Desk[^]*--leave-out-keys/, "and so does the command line on a host that never had its key");
  assert.deepEqual(await keptKeys(), both, "so the account's backup still holds it");

  desk = await HostMesh.start(deskDirectory, { ...loopback, name: "Desk" });
  await laptop.logs.set(trustedHostKey(laptop.device), true);
  await laptop.logs.set(trustedHostKey(desk.device), true);
  await until(async () => {
    await laptop.logs.pull(desk.address(), [laptop.person]).catch(() => undefined);
    await desk.logs.pull(laptop.address(), [laptop.person]).catch(() => undefined);
    return [JSON.stringify((await laptop.logs.me()).state.devices.find(device => device.key === desk.device)?.address), trustedHosts((await desk.logs.me()).state).length] as const;
  }, ([address, trusted]) => address === JSON.stringify(desk.address()) && trusted === 2, "the desk's new address and the trust reaching both hosts");
  await laptop.sessions.own.sync();
  assert.deepEqual((await laptop.sessions.backups.keys()).map(item => item.key), [laptopKey.key, deskKey.key], "hosts their person trusts give each other their backup keys");
  assert.deepEqual((await laptop.sessions.backups.held(laptop.device)).hosts, { [laptop.device]: laptopKeyId, [desk.device]: deskKeyId }, "and say whose each is");
  assert.equal((await desk.sessions.backups.held(desk.device)).hosts[laptop.device], laptopKeyId);
  await desk.close();

  const later = await door.api<{ keys: number; unanswered: { name: string }[]; leftOut: unknown[] }>("/api/me/backup/keys");
  assert.deepEqual([later.keys, later.unanswered.map(item => item.name), later.leftOut], [2, ["Desk"], []], "with the desk off, the laptop gives its key");
  await keep({ host: laptop.device, passphrase: PASSPHRASE, recoveryCode: code, replace: true });
  assert.deepEqual(await keptKeys(), both, "so the app's backup made in the desk's absence still holds its key");
  const replaced = await run(laptopDirectory, "account", "backup", "--replace");
  assert.match(replaced, /It holds the 2 backup keys this host keeps/);
  assert.doesNotMatch(replaced, /hold no backup key/);
  assert.deepEqual(await keptKeys(), both, "and so does the command line's on the laptop");

  const fresh = await directory(t);
  given = password;
  await run(fresh, "account", "sign-in", origin, "--username", "fay");
  given = PASSPHRASE;
  assert.match(await run(fresh, "account", "restore"), /It holds 2 backup keys of your hosts, which this host keeps now/);
  const restored = new HostBackups(join(fresh, "mesh"));
  await restored.setStorage({ kind: "filesystem", directory: folder });
  const brought = await restored.bring();
  assert.deepEqual([brought.found, brought.added, brought.refused], [1, 1, 0], "a host restored from the newest backup brings in the desk's session backups");
  await assert.rejects(run(fresh, "account", "backup", "--replace", "--recovery-code", code),
    /may hold no backup key of (Laptop, Desk|Desk, Laptop)[^]*It holds 2 backup keys whose host this host wasn't told, which may be theirs/,
    "a host restored from a backup, told by none of the others whose key each is, says it can't tell rather than that it has none");
  assert.deepEqual((await restored.list()).map(item => item.title), ["Fix the parser"]);
});
