import { section, type PromptSection } from "@earendil-works/pi-durable";

export const MODEL_SECTION = "model";

const NAME_LIMIT = 200;

const shown = (value: unknown) => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, NAME_LIMIT) : "";

export function modelLine(provider: string, modelId: string, name?: string): string {
  const label = shown(name) || modelId;
  const details = label === modelId ? `provider: ${provider}` : `id: ${modelId}, provider: ${provider}`;
  return `You are powered by the model ${label} (${details}).`;
}

export function modelSection(lookup: (provider: string, modelId: string) => { name?: unknown } | undefined): PromptSection {
  return section(MODEL_SECTION, input => {
    const model = input.agent.model;
    if (!model) return undefined;
    let name: unknown;
    try { name = lookup(model.provider, model.modelId)?.name; } catch { name = undefined; }
    return modelLine(model.provider, model.modelId, typeof name === "string" ? name : undefined);
  });
}
