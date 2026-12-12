import assert from "node:assert/strict";
import test from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { PromptInput } from "@earendil-works/pi-durable";
import { MODEL_SECTION, modelLine, modelSection } from "../apps/runner/src/session/model-section.js";

const input = (model?: { provider: string; modelId: string }) => ({ agent: { ...(model ? { model } : {}) } }) as unknown as PromptInput;

test("the model section names the model as Pi 1.9.1's does: its name, and its id where that differs", () => {
  assert.equal(modelLine("anthropic", "claude-opus-5", "Claude Opus 5"), "You are powered by the model Claude Opus 5 (id: claude-opus-5, provider: anthropic).");
  assert.equal(modelLine("llama", "qwen3.8"), "You are powered by the model qwen3.8 (provider: llama).");
  assert.equal(modelLine("llama", "qwen3.8", "qwen3.8"), "You are powered by the model qwen3.8 (provider: llama).");
  assert.equal(modelLine("x", "m", " Two\nlines\u0000 "), "You are powered by the model Two lines (id: m, provider: x).", "a name is one line of text");
  assert.equal(modelLine("x", "m", "   "), "You are powered by the model m (provider: x).");
  assert.equal(modelLine("x", "m", "n".repeat(300)).length, "You are powered by the model  (id: m, provider: x).".length + 200);
});

test("the model section follows the conversation's model, and says nothing without one", async () => {
  const names: Record<string, string> = { "anthropic/claude-opus-5": "Claude Opus 5" };
  const looked: string[] = [];
  const section = modelSection((provider, modelId) => {
    looked.push(`${provider}/${modelId}`);
    if (provider === "broken") throw new Error("no catalog");
    const name = names[`${provider}/${modelId}`];
    return name ? { name } : undefined;
  });
  assert.equal(section.key, MODEL_SECTION);
  assert.notEqual(section.tag, false, "it is the <model> section, as in Pi");
  assert.equal(await section.render(input({ provider: "anthropic", modelId: "claude-opus-5" }), context),
    "You are powered by the model Claude Opus 5 (id: claude-opus-5, provider: anthropic).");
  assert.equal(await section.render(input({ provider: "llama", modelId: "qwen3.8" }), context), "You are powered by the model qwen3.8 (provider: llama).",
    "a switch to another model names that one");
  assert.equal(await section.render(input({ provider: "broken", modelId: "m" }), context), "You are powered by the model m (provider: broken).",
    "a catalog that fails still names the model by its id");
  assert.equal(await section.render(input(), context), undefined);
  assert.deepEqual(looked, ["anthropic/claude-opus-5", "llama/qwen3.8", "broken/m"]);
});
