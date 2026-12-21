import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { APP_ASSET_SUFFIXES, APP_NPM_PACKAGE, appAssets, main, releaseLine, releaseState } from "../scripts/release-published.mjs";

const root = join(import.meta.dirname, "..");
const workflows = join(root, ".github", "workflows");
const repository = "OpenCara/pikibun";

type Route = (init?: RequestInit) => Response;

function registry(routes: Record<string, Route>) {
  const calls: string[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    calls.push(key);
    const route = routes[key];
    if (!route) throw new Error(`unexpected request ${key}`);
    return route(init);
  }) as typeof fetch;
  return { fetcher, calls };
}

test("each release line is looked up where it is published", async () => {
  assert.deepEqual(releaseLine("cli-"), { kind: "npm", package: "pikibun" });
  assert.deepEqual(releaseLine("server-"), { kind: "image" });
  assert.deepEqual(releaseLine("app-"), { kind: "app" });
  const manifest = JSON.parse(await readFile(join(root, "extensions", "pr-flow", "package.json"), "utf8")) as { name: string };
  assert.deepEqual(releaseLine("ext-pr-flow-"), { kind: "npm", package: manifest.name });
  assert.throws(() => releaseLine("ext-missing-"), /no Pi extension extensions\/missing/);
  assert.throws(() => releaseLine("desktop-"), /Unknown release line/);
  await assert.rejects(releaseState({ prefix: "cli-", version: "latest", repository }), /Not a release version/);
});

test("an npm line is released when npm has that version, and unknown when npm doesn't say", async () => {
  const url = "GET https://registry.npmjs.org/pikibun/1.2.3-beta.1";
  const scoped = "GET https://registry.npmjs.org/@pikibun%2fpi-pr-flow/0.2.0";
  const answer = (status: number) => registry({ [url]: () => new Response("{}", { status }), [scoped]: () => new Response("{}", { status }) }).fetcher;
  assert.deepEqual(await releaseState({ prefix: "cli-", version: "1.2.3-beta.1", repository, fetcher: answer(200) }), { state: "released", detail: "npm has pikibun@1.2.3-beta.1" });
  assert.deepEqual(await releaseState({ prefix: "cli-", version: "1.2.3-beta.1", repository, fetcher: answer(404) }), { state: "missing", detail: "npm has no pikibun@1.2.3-beta.1" });
  assert.equal((await releaseState({ prefix: "cli-", version: "1.2.3-beta.1", repository, fetcher: answer(503) })).state, "unknown");
  assert.equal((await releaseState({ prefix: "ext-pr-flow-", version: "0.2.0", repository, fetcher: answer(200) })).state, "released", "a scoped package is asked for by its escaped name");
  const failing = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
  assert.deepEqual(await releaseState({ prefix: "cli-", version: "1.2.3", repository, fetcher: failing }), { state: "unknown", detail: "the lookup failed: fetch failed" });
});

test("the server line is released when GHCR has the version's image, asked anonymously", async () => {
  const token = "GET https://ghcr.io/token?service=ghcr.io&scope=repository%3Aopencara%2Fpikibun%3Apull";
  const manifest = "HEAD https://ghcr.io/v2/opencara/pikibun/manifests/1.4.0";
  for (const [status, state] of [[200, "released"], [404, "missing"], [401, "unknown"]] as const) {
    const { fetcher } = registry({
      [token]: () => Response.json({ token: "anonymous" }),
      [manifest]: init => {
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer anonymous");
        assert.match(new Headers(init?.headers).get("accept") ?? "", /application\/vnd\.oci\.image\.index\.v1\+json/);
        return new Response(null, { status });
      },
    });
    assert.equal((await releaseState({ prefix: "server-", version: "1.4.0", repository, fetcher })).state, state);
  }
  const { fetcher, calls } = registry({ [token]: () => new Response("", { status: 403 }) });
  const result = await releaseState({ prefix: "server-", version: "1.4.0", repository, fetcher });
  assert.equal(result.state, "unknown");
  assert.match(result.detail, /private/);
  assert.equal(calls.length, 1);
});

test("the app line is released only when its GitHub release has every platform's package and signature", async () => {
  const url = "GET https://api.github.com/repos/OpenCara/pikibun/releases/tags/app-v1.2.3";
  const npm = "GET https://registry.npmjs.org/@pikibun%2ftui/1.2.3";
  const every = appAssets("1.2.3").map(name => ({ name, state: "uploaded" }));
  const state = async (answer: Route) => {
    const { fetcher } = registry({ [url]: init => {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer the-token");
      return answer(init);
    }, [npm]: () => new Response("{}", { status: 200 }) });
    return releaseState({ prefix: "app-", version: "1.2.3", repository, token: "the-token", fetcher });
  };
  assert.deepEqual(appAssets("1.2.3"), ["Pikibun-1.2.3-macos-arm64.dmg", "Pikibun-1.2.3-macos-arm64.dmg.sig", "Pikibun-1.2.3-windows-x64-setup.exe", "Pikibun-1.2.3-windows-x64-setup.exe.sig", "Pikibun-1.2.3-linux-x86_64.tar.gz", "Pikibun-1.2.3-linux-x86_64.tar.gz.sig"]);
  assert.equal((await state(() => Response.json({ draft: false, assets: every }))).state, "released");
  assert.deepEqual(await state(() => new Response("", { status: 404 })), { state: "missing", detail: "GitHub has no release app-v1.2.3" });
  assert.equal((await state(() => Response.json({ draft: true, assets: every }))).state, "missing", "a draft isn't released");
  const partial = await state(() => Response.json({ draft: false, assets: every.filter(asset => !asset.name.includes("windows")) }));
  assert.equal(partial.state, "missing", "a release that lacks a platform is released again");
  assert.match(partial.detail, /lacks Pikibun-1\.2\.3-windows-x64-setup\.exe, Pikibun-1\.2\.3-windows-x64-setup\.exe\.sig/);
  assert.equal((await state(() => Response.json({ draft: false, assets: every.map((asset, index) => index === 0 ? { ...asset, state: "starter" } : asset) }))).state, "missing", "an upload that didn't finish isn't there");
  assert.equal((await state(() => new Response("", { status: 502 }))).state, "unknown");
});

test("the app line is released only when npm has the terminal app too, which npm-tui publishes after its hosts", async () => {
  const url = "GET https://api.github.com/repos/OpenCara/pikibun/releases/tags/app-v1.2.3-beta.1";
  const npm = "GET https://registry.npmjs.org/@pikibun%2ftui/1.2.3-beta.1";
  const every = appAssets("1.2.3-beta.1").map(name => ({ name, state: "uploaded" }));
  const state = async (release: Route, status: number) => {
    const { fetcher, calls } = registry({ [url]: release, [npm]: () => new Response("{}", { status }) });
    return { ...await releaseState({ prefix: "app-", version: "1.2.3-beta.1", repository, fetcher }), calls };
  };
  const complete = () => Response.json({ draft: false, assets: every });
  const released = await state(complete, 200);
  assert.equal(released.state, "released");
  assert.match(released.detail, /every platform's package and signature/);
  assert.match(released.detail, /npm has @pikibun\/tui@1\.2\.3-beta\.1/);
  assert.deepEqual(await state(complete, 404), { state: "missing", detail: "GitHub's release app-v1.2.3-beta.1 is complete, but npm has no @pikibun/tui@1.2.3-beta.1 (the terminal app)", calls: [url, npm] }, "a release whose terminal app never reached npm is released again");
  assert.equal((await state(complete, 503)).state, "unknown");
  const missing = await state(() => new Response("", { status: 404 }), 200);
  assert.equal(missing.state, "missing");
  assert.deepEqual(missing.calls, [url], "npm isn't asked while the release is missing");
});

test("the terminal app looked for on npm is the package npm-tui publishes last", async () => {
  const manifest = JSON.parse(await readFile(join(root, "packages", "tui", "package.json"), "utf8")) as { name: string };
  assert.equal(APP_NPM_PACKAGE, manifest.name);
  const publish = jobs(await readFile(join(workflows, "release-app.yml"), "utf8")).get("npm-tui") ?? "";
  assert.match(publish, /for file in "\$\{hosts\[@\]\}" "\$\{main\[0\]\}"; do/, "npm-tui publishes @pikibun/tui after its hosts, so it being on npm means they are");
});

test("the app's packages looked for are the ones its release signs", async () => {
  const workflow = await readFile(join(workflows, "release-app.yml"), "utf8");
  const signed = /^ {10}for suffix in ([^;]+); do/m.exec(workflow)?.[1]?.trim().split(/\s+/);
  assert.deepEqual(signed, APP_ASSET_SUFFIXES);
});

test("the command writes released to the step's output and says why", async t => {
  const directory = await mkdtemp(join(tmpdir(), "pikibun-release-published-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, "output");
  const logged: string[] = [];
  t.mock.method(console, "log", (line: string) => { logged.push(line); });
  const { fetcher } = registry({ "GET https://registry.npmjs.org/pikibun/1.2.3": () => new Response("{}", { status: 200 }) });
  await main(["cli-", "1.2.3"], { GITHUB_REPOSITORY: repository, GITHUB_OUTPUT: output }, fetcher);
  const unknown = registry({ "GET https://registry.npmjs.org/pikibun/1.2.4": () => new Response("{}", { status: 500 }) });
  await main(["cli-", "1.2.4"], { GITHUB_REPOSITORY: repository, GITHUB_OUTPUT: output }, unknown.fetcher);
  assert.equal(await readFile(output, "utf8"), "released=true\nreleased=false\n");
  assert.match(logged[0]!, /^::notice::cli-v1\.2\.3 is released already \(npm has pikibun@1\.2\.3\): this run publishes nothing/);
  assert.match(logged[1]!, /^::warning::Couldn't tell whether cli-v1\.2\.4 is released/);
  await assert.rejects(main(["cli-"], { GITHUB_REPOSITORY: repository }, fetcher), /usage/);
});

function jobs(workflow: string): Map<string, string> {
  const body = workflow.slice(workflow.search(/^jobs:\n/m));
  const found = new Map<string, string>();
  const heads = [...body.matchAll(/^ {2}([a-z][a-z0-9-]*):\n/gm)];
  heads.forEach((head, index) => found.set(head[1]!, body.slice(head.index, heads[index + 1]?.index)));
  return found;
}

test("every release workflow skips all but its check when the version is released already", async () => {
  const lines = { "release.yml": ["ci", "npm"], "release-server.yml": ["ci", "docker", "deploy", "deploy-preview"],
    "release-extensions.yml": ["ci", "npm"], "release-app.yml": ["ci", "prerequisites", "windows", "macos", "linux", "ios", "tui-host", "tui", "tui-start", "npm-tui", "github-release"] };
  for (const [file, gated] of Object.entries(lines)) {
    const workflow = await readFile(join(workflows, file), "utf8");
    const found = jobs(workflow);
    assert.deepEqual([...found.keys()].filter(name => name !== "check" && name !== "extension"), gated, `${file}'s jobs`);
    for (const name of gated) assert.match(/^ {4}if: (.*)$/m.exec(found.get(name)!)?.[1] ?? "", /needs\.check\.outputs\.released != 'true'/, `${file}'s ${name} skips a released version`);
    assert.match(workflow, /^concurrency:\n {2}group: release-(app-)?\$\{\{ github\.ref \}\}\n/m, `${file} queues a second run of a tag behind the first`);
    const npm = found.get("npm");
    if (npm) assert.match(npm, /if: steps\.published\.outputs\.released != 'true'/, `${file} looks at npm again just before publishing`);
  }
  const check = await readFile(join(workflows, "release-check.yml"), "utf8");
  assert.match(check, /node scripts\/release-published\.mjs "\$PREFIX" "\$VERSION"/);
  assert.match(check, /released: \$\{\{ steps\.released\.outputs\.released \}\}/);
});
