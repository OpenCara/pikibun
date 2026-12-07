import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { SessionExtensions, type ExtensionHost } from "../apps/runner/src/extensions/adapter.js";
import type { LoadedSource } from "../apps/runner/src/extensions/load.js";
import { ProcessChannel, replyOf, type WorkerLaunch } from "../apps/runner/src/extensions/process.js";
import { extensionUsage, usageLimits, type ExtensionUsage } from "../apps/runner/src/extensions/usage.js";

const usage = { input: 10, output: 5, cacheRead: 1, cacheWrite: 2, totalTokens: 18, cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0.05, total: 0.35 } };
const record = { kind: "subagent", provider: "fixture", model: "explorer", usage, note: "scout" };

async function directory(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "extension-usage-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function local(root: string, name: string, file: string): LoadedSource {
  return { installed: { source: name }, root, files: [file], summary: { source: name, dev: true, modules: [{ path: file, tools: [], events: ["input"], flags: [], noops: [], ignored: [] }] } };
}

function host(root: string, recorded: string[], warnings: string[], extra: Partial<ExtensionHost> = {}): ExtensionHost {
  return { directory: root, model: () => undefined, state: async () => ({ active: true, settings: {} }),
    runTool: async (_call, execute) => execute(new AbortController().signal), hookTimeoutMs: 20_000, inputTimeoutMs: 20_000,
    warn: (source, message) => { warnings.push(`${source}: ${message}`); },
    recordUsage: (source, used: ExtensionUsage) => { recorded.push(`${source} ${used.kind} ${used.provider}/${used.model} ${used.usage.totalTokens} ${used.usage.cost.total}${used.note ? ` ${used.note}` : ""}`); },
    ...extra };
}

async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !check(); tries++) await new Promise(resolve => setTimeout(resolve, 10));
}

test("a usage record is checked and copied: names, token counts and amounts, with the totals filled in when left out", () => {
  assert.deepEqual(extensionUsage(record), record);
  const { totalTokens: _tokens, ...untotalled } = usage;
  const { total: _total, ...costs } = usage.cost;
  const filled = extensionUsage({ kind: "subagent", provider: "fixture", model: "explorer", usage: { ...untotalled, cost: costs, reasoning: 3, extra: "dropped" }, junk: 1 });
  assert.deepEqual(filled, { kind: "subagent", provider: "fixture", model: "explorer", usage: { ...usage, reasoning: 3, cost: { ...usage.cost, total: 0.35000000000000003 } } });
  const bad: [unknown, RegExp][] = [
    [null, /a usage record is an object/],
    [{ ...record, kind: "" }, /its kind names/],
    [{ ...record, provider: "a\nb" }, /its provider/],
    [{ ...record, model: "m".repeat(usageLimits.name + 1) }, /its model/],
    [{ ...record, note: 3 }, /its note/],
    [{ ...record, usage: "lots" }, /its usage is an object/],
    [{ ...record, usage: { ...usage, input: -1 } }, /usage\.input is a token count/],
    [{ ...record, usage: { ...usage, output: Number.NaN } }, /usage\.output is a token count/],
    [{ ...record, usage: { ...usage, reasoning: "x" } }, /usage\.reasoning is a token count/],
    [{ ...record, usage: { ...usage, totalTokens: usageLimits.tokens * 2 } }, /usage\.totalTokens/],
    [{ ...record, usage: { ...usage, cost: undefined } }, /usage\.cost is an object/],
    [{ ...record, usage: { ...usage, cost: { ...usage.cost, cacheRead: Infinity } } }, /usage\.cost\.cacheRead is an amount/],
    [{ ...record, usage: { ...usage, cost: { ...usage.cost, total: usageLimits.cost + 1 } } }, /usage\.cost\.total is an amount/],
  ];
  for (const [value, refusal] of bad) {
    const checked = extensionUsage(value);
    assert.equal(typeof checked, "string", JSON.stringify(value));
    assert.match(checked as string, refusal);
  }
  assert.deepEqual(replyOf({ usage: { source: "local:a", value: record } }), { usage: { source: "local:a", value: record } });
  assert.equal(replyOf({ usage: { source: 1, value: record } }), undefined);
  assert.equal(replyOf({ usage: "x" }), undefined);
});

test("pi.appendUsage() in an extension's process reaches the session's host as a checked record, and a refused one is said once", async t => {
  const root = await directory(t);
  const file = join(root, "usage.ts");
  await writeFile(file, `export default function (pi) {
  pi.on("input", (event, ctx) => {
    if (event.text === "used") pi.appendUsage(${JSON.stringify(record)});
    if (event.text === "junk") { pi.appendUsage({ kind: "subagent" }); pi.appendUsage({ kind: "subagent" }); }
    ctx.ui.notify("ok");
    return { action: "handled" };
  });
}`);
  const recorded: string[] = [];
  const warnings: string[] = [];
  const session = new SessionExtensions(host(root, recorded, warnings), []);
  t.after(() => session.shutdown());
  await session.ensure([local(root, "local:usage", file)]);
  await session.sessionStart();
  assert.equal((await session.input(["local:usage"], "used", [], "rpc")).action, "refused");
  await until(() => recorded.length > 0);
  assert.deepEqual(recorded, ["local:usage subagent fixture/explorer 18 0.35 scout"]);
  await session.input(["local:usage"], "junk", [], "rpc");
  await until(() => warnings.some(warning => warning.includes("appendUsage")));
  assert.deepEqual(warnings.filter(warning => warning.includes("appendUsage")), ["local:usage: appendUsage() recorded nothing: its provider names the model's provider"]);
  assert.equal(recorded.length, 1);
});

test("the host checks a usage record an extension's process sends again, and takes one only for a source that process runs", async t => {
  const root = await directory(t);
  const recorded: string[] = [];
  const warnings: string[] = [];
  const launch: WorkerLaunch = async handlers => ({
    send: (message: unknown) => {
      const { id, method, params } = message as { id: number; method: string; params: { source: string } };
      if (method === "input") {
        handlers.reply({ usage: { source: params.source, value: { ...record, usage: { ...usage, input: -5 } } } });
        handlers.reply({ usage: { source: "local:other", value: record } });
        handlers.reply({ usage: { source: params.source, value: { ...record, note: undefined } } });
        handlers.reply({ id, value: { result: { action: "continue" }, notices: [], errors: [] } });
        return;
      }
      handlers.reply({ id, value: method === "open" ? { errors: [], tools: [] } : null, ...(method === "open" ? { handlers: ["input"] } : {}) });
    },
    hold: () => {}, kill: () => {}, exited: Promise.resolve(),
  });
  const extensionProcess: ExtensionHost["extensionProcess"] = (warn, options) => new ProcessChannel({ directory: root, warn, log: () => {}, launch, ...options });
  const session = new SessionExtensions(host(root, recorded, warnings, { extensionProcess }), []);
  t.after(() => session.shutdown());
  await session.ensure([local(root, "local:forged", join(root, "forged.ts"))]);
  assert.deepEqual(await session.input(["local:forged"], "hello", [], "rpc"), { action: "continue", text: "hello", images: [] });
  await until(() => recorded.length > 0);
  assert.deepEqual(recorded, ["local:forged subagent fixture/explorer 18 0.35"], "a record for another source is dropped");
  assert.deepEqual(warnings, ["local:forged: appendUsage() recorded nothing: its usage.input is a token count"]);
});
