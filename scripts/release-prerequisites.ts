import { pathToFileURL } from "node:url";
import { managedExtensions, type ManagedExtensionPin } from "../packages/shared/src/managed-extensions.js";

export interface Published { integrity?: string }
export type Registry = (name: string, version: string) => Promise<Published | undefined>;

export function npmRegistry(fetcher: typeof fetch = fetch, origin = "https://registry.npmjs.org"): Registry {
  return async (name, version) => {
    const response = await fetcher(`${origin}/${name.replace("/", "%2f")}/${encodeURIComponent(version)}`,
      { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    if (response.status === 404) { await response.body?.cancel(); return undefined; }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`npm answered HTTP ${response.status} for ${name}@${version}`); }
    const body = await response.json() as { dist?: { integrity?: unknown } } | null;
    const integrity = body?.dist?.integrity;
    return typeof integrity === "string" ? { integrity } : {};
  };
}

function extensionName(pin: ManagedExtensionPin): string {
  return pin.source.slice("piki:".length);
}

export async function releaseProblems(options: { pins: readonly ManagedExtensionPin[]; registry: Registry }): Promise<string[]> {
  const problems: string[] = [];
  for (const pin of options.pins) {
    const published = await options.registry(pin.package, pin.version);
    if (!published) {
      problems.push(`${pin.source} is pinned to ${pin.package}@${pin.version} (packages/shared/src/managed-extensions.ts), which npm doesn't have: `
        + `release it first (ext-${extensionName(pin)}-v${pin.version}), and pin it once npm shows it.`);
    } else if (published.integrity !== pin.integrity) {
      problems.push(`${pin.source}'s pin of ${pin.package}@${pin.version} names integrity ${pin.integrity}, but npm has ${published.integrity ?? "none"}: `
        + `copy the digest npm shows (npm view ${pin.package}@${pin.version} dist.integrity).`);
    }
  }
  return problems;
}

export async function main(registry: Registry = npmRegistry()): Promise<number> {
  const problems = await releaseProblems({ pins: managedExtensions, registry });
  for (const problem of problems) console.error(`::error::${problem}`);
  if (!problems.length) {
    console.log(managedExtensions.length ? `npm has every extension this host's release pins (${managedExtensions.map(pin => `${pin.package}@${pin.version}`).join(", ")}).` : "This host's release pins no extension.");
  }
  return problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
