import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { providerVariables } from "./setup.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const piAi = dirname(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-ai/providers/faux"))));
const piAgent = dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")));

function variablesPiProvidersRead(): Set<string> {
  const providers = readdirSync(join(piAi, "providers")).filter(name => name.endsWith(".js") && !name.endsWith(".models.js")).map(name => join(piAi, "providers", name));
  const extensions = readdirSync(join(piAgent, "extensions"), { withFileTypes: true }).filter(entry => entry.isDirectory())
    .map(entry => join(piAgent, "extensions", entry.name, "provider.js")).filter(file => existsSync(file));
  return new Set([join(piAi, "env-api-keys.js"), ...providers, ...extensions]
    .flatMap(file => [...readFileSync(file, "utf8").matchAll(/["'`]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)["'`]/g)].map(match => match[1]!)));
}

test("the test setup clears every variable Pi's providers read for credentials", () => {
  const read = variablesPiProvidersRead();
  assert.ok(["ANTHROPIC_API_KEY", "GEMINI_API_KEY", "AWS_PROFILE", "GOOGLE_CLOUD_PROJECT", "LLAMA_BASE_URL"].every(name => read.has(name)), "Pi's providers read their variables where this looks");
  assert.deepEqual([...read].filter(name => !providerVariables.includes(name)).sort(), [], "a variable a newer Pi reads goes in tests/setup.ts");
});

test("a test process has none of the host's provider credentials, and an empty Pi agent directory of its own", async t => {
  const host = await mkdtemp(join(tmpdir(), "pikibun-host-pi-"));
  t.after(() => rm(host, { recursive: true, force: true }));
  await writeFile(join(host, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "sk-ant-the-hosts" } }));
  await writeFile(join(host, "models.json"), JSON.stringify({ providers: { "host-own": { api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1",
    apiKey: "the-hosts", models: [{ id: "base", name: "The host's own" }] } } }));
  const cleared = [...new Set([...variablesPiProvidersRead(), ...providerVariables, "PI_CODING_AGENT_SESSION_DIR"])];
  const script = `
import { readdirSync } from "node:fs";
const agentDir = process.env.PI_CODING_AGENT_DIR;
const entries = readdirSync(agentDir);
const { loadLocalPiModels } = await import("./apps/runner/src/local-pi.ts");
const models = await (await loadLocalPiModels()).manifest();
console.log(JSON.stringify({ left: ${JSON.stringify(cleared)}.filter(name => process.env[name] !== undefined), kept: process.env.PIKIBUN_SETUP_KEPT,
  agentDir, entries, models: models.map(model => model.provider + "/" + model.modelId) }));
`;
  const env: NodeJS.ProcessEnv = { ...process.env, ...Object.fromEntries(cleared.map(name => [name, "the-hosts"])), PI_CODING_AGENT_DIR: host, PIKIBUN_SETUP_KEPT: "kept" };
  delete env.NODE_TEST_CONTEXT;
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "--import", "./tests/setup.ts", "--input-type=module", "--eval", script],
    { cwd: root, env, timeout: 60_000 });
  const seen = JSON.parse(stdout.trim().split("\n").at(-1)!) as { left: string[]; kept: string; agentDir: string; entries: string[]; models: string[] };
  assert.deepEqual(seen.models, [], "Pi offers none of the host's models: no key, login or models.json of its own reaches it");
  assert.deepEqual(seen.left, []);
  assert.equal(seen.kept, "kept", "other variables are left as they were");
  assert.notEqual(seen.agentDir, host);
  assert.deepEqual(seen.entries, []);
  assert.equal(existsSync(seen.agentDir), false, "the temporary agent directory is removed when the process ends");
});
