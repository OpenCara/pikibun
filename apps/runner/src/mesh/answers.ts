import { checkLocalChanges, redactLocalChanges } from "../../../../packages/shared/src/local-changes.js";
import { redactSecrets } from "../../../../packages/shared/src/redaction.js";

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function redactedText<T extends Record<string, unknown>>(item: T, key: string, mark: boolean): T {
  const text = item[key];
  if (typeof text !== "string") return item;
  const shown = redactSecrets(text);
  return shown === text ? item : { ...item, [key]: shown, ...(mark ? { redacted: true } : {}) };
}

export function shapedAnswer(action: string, answer: unknown): unknown {
  const value = record(answer);
  if (!value) return answer;
  if (action === "files") {
    const files = record(value.files);
    return files && files.type === "file" ? { ...value, files: redactedText(files, "text", true) } : value;
  }
  if (action === "changes") return { ...value, changes: redactLocalChanges(checkLocalChanges(value.changes)) };
  if (action === "translate") return redactedText(value, "text", false);
  if (action === "artifacts") {
    const artifact = record(value.artifact);
    if (artifact) return { ...value, artifact: redactedText(redactedText(artifact, "content", true), "title", false) };
    if (Array.isArray(value.artifacts)) {
      return { ...value, artifacts: value.artifacts.map(item => {
        const summary = record(item);
        return summary && Array.isArray(summary.versions) ? { ...summary, versions: summary.versions.map(version => (record(version) ? redactedText(record(version)!, "title", false) : version)) } : item;
      }) };
    }
  }
  return value;
}
