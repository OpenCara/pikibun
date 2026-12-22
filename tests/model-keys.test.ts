import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { chmod, mkdtemp, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, type AssistantMessage, type Model, type Api } from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import {
  HostModelKeys, keyCatalog, keyedModel, keyedModels, ModelKeyRefused, modelKeySummary, parseModelKeys, withModelKeys, type HostModelKey,
} from "../apps/runner/src/mesh/model-keys.js";
import {
  keyedProvider, modelKeyHint, modelKeyKind, modelKeyLimits, modelKeyProviders, modelMatches, parseKeyedProvider, parseModelKeySummary, validModelKey, validModelPatterns,
} from "../packages/shared/src/model-keys.js";
import { lentModelKeys, modelKeyOfferName, modelKeyOfferValue, offeredModelKey } from "../packages/shared/src/mesh-offers.js";
import type { WorkspaceLogState } from "../packages/shared/src/workspace-log.js";

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "model-keys-")));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

const ID = "0123456789abcdef";
const device = (seed: string) => Buffer.alloc(32, seed).toString("base64url");

test("a model key is one of the listed providers' keys, of printable characters, limited to models by their IDs or a beginning and *", () => {
  assert.ok(Object.keys(modelKeyProviders).includes("anthropic") && Object.keys(modelKeyProviders).includes("openrouter"));
  assert.ok(!Object.keys(modelKeyProviders).some(provider => ["amazon-bedrock", "azure-openai-responses", "google-vertex"].includes(provider)), "a provider that needs more than a key isn't one");
  assert.equal(validModelKey("sk-proj-abc"), true);
  assert.equal(validModelKey("has space"), false);
  assert.equal(validModelKey("x".repeat(modelKeyLimits.key + 1)), false);
  assert.equal(validModelPatterns(["gpt-5*", "claude-sonnet-4-5", "~anthropic/claude-sonnet-latest", "meta-llama/llama-4:free"]), true);
  for (const wrong of [[], ["*"], ["a*b"], ["a", "a"], ["../x"], [" x"]]) assert.equal(validModelPatterns(wrong), false, JSON.stringify(wrong));
  assert.equal(modelMatches(undefined, "anything"), true);
  assert.equal(modelMatches(["gpt-5*"], "gpt-5-mini"), true);
  assert.equal(modelMatches(["gpt-5"], "gpt-5-mini"), false);

  assert.equal(modelKeyKind("anthropic", "sk-ant-oat01-abc"), "subscription", "a Claude subscription's token is a subscription");
  assert.equal(modelKeyKind("anthropic", "sk-ant-api03-abc"), "api");
  assert.equal(modelKeyKind("openrouter", "sk-ant-oat01-abc"), "api");
  assert.equal(modelKeyHint("sk-proj-abcdefgh1234"), "1234");
  assert.equal(modelKeyHint("short-key"), "", "a short key shows none of itself");

  assert.equal(keyedProvider("openai", ID), `openai.key-${ID}`);
  assert.deepEqual(parseKeyedProvider(`openai.key-${ID}`), { provider: "openai", id: ID });
  for (const wrong of ["openai", `openai.key-${ID}x`, `nothing.key-${ID}`, `openai.key-${ID.toUpperCase()}`, 7]) assert.equal(parseKeyedProvider(wrong), undefined);

  const summary = { id: ID, provider: "openai", name: "Work", kind: "api", hint: "1234", models: ["gpt-5*"], createdAt: "2026-12-13T10:00:00.000Z" };
  assert.deepEqual(parseModelKeySummary(summary), summary);
  for (const wrong of [{ ...summary, kind: "other" }, { ...summary, hint: "12345" }, { ...summary, provider: "nope" }, { ...summary, id: "x" }]) assert.equal(parseModelKeySummary(wrong), undefined);
});

test("a key lent to a workspace is an offer that names it, its provider and its models, and holds no key", () => {
  const value = modelKeyOfferValue({ provider: "openai", name: "Work", models: ["gpt-5*"] });
  assert.deepEqual(value, { kind: "model-key", provider: "openai", name: "Work", models: ["gpt-5*"] });
  assert.deepEqual(offeredModelKey({ name: modelKeyOfferName(ID), value }), { id: ID, provider: "openai", name: "Work", models: ["gpt-5*"] });
  assert.equal(offeredModelKey({ name: modelKeyOfferName(ID), value: { ...value as object, key: "sk-secret" } }), undefined, "an offer with a key in it is none");
  assert.equal(offeredModelKey({ name: "model-key.x", value }), undefined);
  assert.equal(offeredModelKey({ name: modelKeyOfferName(ID), value: { ...value as object, provider: "nope" } }), undefined);

  const ada = device("a");
  const bo = device("b");
  const offer = (member: string, answer: "accepted" | "disabled" | undefined, id = ID) => ({ id: `o${id}${member.slice(0, 2)}`, member, name: modelKeyOfferName(id), value, ...(answer ? { answer } : {}) });
  const state = { roles: { [ada]: "owner", [bo]: "member" }, offers: [offer(ada, "accepted"), offer(ada, undefined, "1111111111111111"), offer(ada, "disabled", "2222222222222222"), offer(bo, "accepted", "3333333333333333")] } as unknown as WorkspaceLogState;
  assert.deepEqual(lentModelKeys(state, ada).map(item => item.id), [ID], "only the person's own keys that an owner or admin accepted are lent");
  assert.deepEqual(lentModelKeys(state, bo).map(item => item.id), ["3333333333333333"]);
  assert.deepEqual(lentModelKeys({ ...state, roles: { [ada]: "owner" } } as unknown as WorkspaceLogState, bo), [], "a person who left lends nothing");
});

test("a host keeps its person's model keys sealed in files only its user reads, and refuses ones it can't use", async t => {
  const mesh = join(await temporary(t), "mesh");
  const store = new HostModelKeys(mesh);
  assert.deepEqual(await store.list(), []);
  for (const [refused, why] of [
    [{ provider: "nope", key: "k" }, /one of anthropic/], [{ provider: "openai", key: "with space" }, /printable characters/], [{ provider: "openai", key: "" }, /printable characters/],
    [{ provider: "openai", key: "k", models: ["../x"] }, /IDs, or a beginning and \*/], [{ provider: "openai", key: "k", models: ["no-such-model"] }, /None of OpenAI's models matches those/],
    [{ provider: "openrouter", key: "k" }, /OpenRouter has \d+ models: name at most 100 of them/], [{ provider: "openai", key: "k", name: "x".repeat(61) }, /at most 60 characters/],
  ] as const) await assert.rejects(store.add(refused), (error: unknown) => error instanceof ModelKeyRefused && why.test(error.message), JSON.stringify(refused));

  const at = Date.parse("2026-12-13T10:00:00.000Z");
  const work = await store.add({ provider: " OpenAI ", key: " sk-proj-abcdefgh1234 ", name: " Work  keys ", models: ["gpt-5*", "gpt-5*"] }, () => at, device("a"));
  assert.deepEqual(modelKeySummary(work), { id: work.id, provider: "openai", name: "Work keys", kind: "api", hint: "1234", models: ["gpt-5*"], createdAt: "2026-12-13T10:00:00.000Z" });
  const max = await store.add({ provider: "anthropic", key: "sk-ant-oat01-abcdefgh5678" }, () => at + 1);
  assert.equal(max.name, "Anthropic", "a key's name is its provider's where none is given");
  assert.equal(modelKeySummary(max).kind, "subscription");
  assert.deepEqual((await store.list()).map(item => item.id), [work.id, max.id]);
  assert.equal((await store.get(work.id))?.key, "sk-proj-abcdefgh1234");
  assert.equal(await store.get("not an id"), undefined);
  const file = join(store.directory, `${work.id}.json`);
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600, "a key is a file only its host's user reads");
  assert.ok(!JSON.stringify(modelKeySummary(work)).includes("sk-proj"), "what a host says of a key holds none of it");

  const models = keyedModels(work);
  assert.ok(models.length > 0 && models.every(model => model.provider === keyedProvider("openai", work.id) && model.modelId.startsWith("gpt-5") && model.name.includes("Work keys")),
    "a key's models are listed under a provider of its own, named with the key");
  assert.equal(keyedModel(models[0]!.provider, models[0]!.modelId)?.provider, models[0]!.provider);
  assert.equal(keyCatalog("openrouter").length > modelKeyLimits.models, true);

  const other = new HostModelKeys(join(await temporary(t), "mesh"));
  assert.deepEqual(await other.merge(await store.list(), {}), { added: [work.id, max.id], removed: [] }, "another host takes the keys it lacks");
  assert.deepEqual(await other.merge(await store.list(), {}), { added: [], removed: [] });
  assert.equal(await store.remove(work.id, () => at + 10), true);
  assert.equal(await store.remove(work.id), false);
  const removed = await store.removed(() => at + 20);
  assert.deepEqual(Object.keys(removed), [work.id]);
  assert.deepEqual(await other.merge(await store.list(), removed), { added: [], removed: [work.id] }, "a key forgotten on one is forgotten on the other");
  assert.deepEqual(await store.merge(await other.list(), await other.removed()), { added: [], removed: [] });
  assert.deepEqual(await other.merge([work], {}), { added: [], removed: [] }, "and doesn't come back from one that still had it");
  assert.deepEqual((await store.removed(() => at + (modelKeyLimits.removedDays + 1) * 86_400_000)), {}, "a forgotten key is remembered for a year");

  const raced = await store.add({ provider: "openai", key: "sk-proj-raceraceRACE", models: ["gpt-5.5"] }, () => at);
  const copy = (await store.get(raced.id))!;
  assert.deepEqual(await Promise.all([store.remove(raced.id, () => at + 30), store.merge([copy], {}, () => at + 30), store.merge([copy], {}, () => at + 30)]),
    [true, { added: [], removed: [] }, { added: [], removed: [] }]);
  assert.equal(await store.get(raced.id), undefined, "a key another host passes back while it is being forgotten doesn't come back");

  const given = await other.add({ provider: "openai", key: "sk-proj-zzzzzzzz9999", models: ["gpt-5.5"] }, () => at, device("b"));
  assert.deepEqual(await other.keepOnly(device("b")), [], "a key from no other host stays");
  await store.merge(await other.list(), {});
  assert.deepEqual(await store.keepOnly(device("a")), [given.id], "a host that is no longer trusted forgets the keys another gave it");
  assert.deepEqual((await store.list()).map(item => item.id), [max.id]);

  assert.deepEqual(parseModelKeys([{ ...work }]), [work]);
  assert.equal(parseModelKeys([{ ...work, provider: "nope" }]), undefined);
  assert.equal(parseModelKeys([{ ...work, origin: "x" }]), undefined);
  assert.equal(parseModelKeys({}), undefined);
  assert.ok((await readdir(store.directory)).includes("removed.json"));
  assert.ok(!(await readFile(join(store.directory, "removed.json"), "utf8")).includes("sk-"));
});

test("a session's models run on a person's key, given to each request below what records it, and asked for again each time", async () => {
  const kept: HostModelKey = { id: ID, provider: "openai", name: "Work", key: "sk-proj-abcdefgh1234", models: ["gpt-5*"], createdAt: "2026-12-13T10:00:00.000Z" };
  const seen: { provider: string; apiKey?: string }[] = [];
  const message = (model: Model<Api>): AssistantMessage => ({ role: "assistant", content: [{ type: "text", text: "hi" }], api: model.api, provider: model.provider, model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() });
  const answering = (model: Model<Api>, _context: unknown, options?: { apiKey?: string }) => {
    seen.push({ provider: model.provider, ...(options?.apiKey ? { apiKey: options.apiKey } : {}) });
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => { stream.push({ type: "done", reason: "stop", message: message(model) }); stream.end(); });
    return stream;
  };
  const keyed = { streamSimple: answering, stream: answering } as unknown as Models;
  const base = { streamSimple: answering, getModel: () => undefined, getModels: () => [], extra: () => "base" } as unknown as Models;
  const asked: string[] = [];
  let allowed = true;
  const models = withModelKeys(base, (provider, modelId) => {
    asked.push(`${provider}/${modelId}`);
    return allowed ? Promise.resolve(kept) : Promise.reject(new Error("Work isn't lent to this session's workspace"));
  }, () => keyed);

  const provider = keyedProvider("openai", ID);
  const model = models.getModel(provider, "gpt-5.5")!;
  assert.equal(model.provider, provider, "a keyed model keeps the provider that names its key");
  assert.ok(models.getModels(provider).every(item => item.provider === provider));
  const answer = await models.completeSimple(model, { messages: [] });
  assert.equal(answer.stopReason, "stop");
  assert.deepEqual(seen, [{ provider: "openai", apiKey: "sk-proj-abcdefgh1234" }], "the provider is called as itself, with the key");
  assert.deepEqual(asked, [`${provider}/gpt-5.5`]);

  await models.completeSimple({ ...model, provider: "faux" }, { messages: [] });
  assert.deepEqual(seen.at(-1), { provider: "faux" }, "a model of the host's own is called as the host would, with no key of a person's");
  assert.equal((models as unknown as { extra: () => string }).extra(), "base");

  allowed = false;
  const refused = await models.completeSimple(model, { messages: [] });
  assert.equal(refused.stopReason, "error");
  assert.match(refused.errorMessage ?? "", /isn't lent/, "a key no longer allowed serves no further request");
  assert.equal(seen.length, 2);

  const keysOnly = withModelKeys(undefined, () => Promise.resolve(kept), () => keyed);
  assert.equal((await keysOnly.completeSimple(model, { messages: [] })).stopReason, "stop", "a host with no models of its own still runs a person's key");
  assert.throws(() => keysOnly.completeSimple({ ...model, provider: "faux" }, { messages: [] }), /offers no models of its own/);
});
