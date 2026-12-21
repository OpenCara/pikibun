import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { glob } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createEventBus, createExtensionRuntime, type Extension as PiExtension, type ExtensionFactory, type ExtensionRuntime,
  type LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import type { EventBus } from "@earendil-works/pi-coding-agent";
import { extensionLimits, parseExtensionModules, type ExtensionModuleSummary, type InstalledExtension } from "../../../../packages/shared/src/host-extensions.js";
import { connectorRelease } from "../../../../packages/shared/src/managed-extensions.js";
import { processDescribe, type Describe } from "./describe.js";
import { renamedToolNames, retiredToolNames, toolNames } from "../../../../packages/shared/src/types.js";
import type { ExtensionStore, InstalledSource, ManagedInstall } from "./store.js";
import { pikiModulePath, connectorPikiExtensions, type PikiExtension } from "./piki/index.js";

export const supportedEvents = new Set(["session_start", "session_shutdown", "before_agent_start", "agent_start", "agent_end", "agent_settled",
  "turn_start", "turn_end", "message_end", "input", "tool_call", "tool_result", "tool_execution_start", "tool_execution_end", "context",
  "context_with_system", "agent_before_settle", "session_before_compact", "resources_discover"]);

interface PiLoader {
  loadExtensions(paths: string[], cwd: string, eventBus?: EventBus, runtime?: ExtensionRuntime): Promise<LoadExtensionsResult>;
  loadExtensionFromFactory(factory: ExtensionFactory, cwd: string, eventBus: EventBus, runtime: ExtensionRuntime, extensionPath?: string): Promise<PiExtension>;
}

let internals: Promise<PiLoader> | undefined;
export function piLoader(): Promise<PiLoader> {
  internals ??= import(new URL("./core/extensions/loader.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href) as Promise<PiLoader>;
  return internals;
}

const ENTRY = /\.(?:ts|js|mts|mjs)$/;
const isFile = (path: string) => stat(path).then(found => found.isFile(), () => false);
const isDirectory = (path: string) => stat(path).then(found => found.isDirectory(), () => false);

type PackageManifest = { name?: unknown; version?: unknown; description?: unknown; keywords?: unknown; pi?: Record<string, unknown> };

async function declaredPaths(directory: string, declared: unknown, field: string): Promise<{ included: string[]; excluded: Set<string> }> {
  if (!Array.isArray(declared) || declared.some(item => typeof item !== "string")) throw new Error(`"pi.${field}" in its package.json lists paths`);
  const included: string[] = [];
  const excluded = new Set<string>();
  for (const pattern of declared as string[]) {
    const negated = pattern.startsWith("!");
    const matches: string[] = [];
    if (/[*?[{]/.test(pattern)) for await (const match of glob(negated ? pattern.slice(1) : pattern, { cwd: directory })) matches.push(match);
    else matches.push(negated ? pattern.slice(1) : pattern);
    for (const match of matches) {
      const file = resolve(directory, match);
      if (relative(directory, file).startsWith("..") || isAbsolute(relative(directory, file))) throw new Error(`"pi.${field}" names ${pattern}, outside the package`);
      if (negated) excluded.add(file);
      else included.push(file);
    }
  }
  return { included, excluded };
}

const RESOURCE_FIELDS = ["extensions", "skills", "prompts", "themes"];

export async function packageSkills(directory: string, manifest: PackageManifest): Promise<string[]> {
  const pi = manifest.pi && typeof manifest.pi === "object" ? manifest.pi : undefined;
  if (pi && RESOURCE_FIELDS.some(field => pi[field] !== undefined)) {
    if (pi.skills === undefined) return [];
    const { included, excluded } = await declaredPaths(directory, pi.skills, "skills");
    const paths: string[] = [];
    for (const path of included) if (!excluded.has(path) && (await isDirectory(path) || (await isFile(path) && path.endsWith(".md")))) paths.push(path);
    return paths;
  }
  return await isDirectory(join(directory, "skills")) ? [join(directory, "skills")] : [];
}

export async function packageEntries(directory: string, requireManifest: boolean): Promise<{ files: string[]; skills: string[]; name?: string; version?: string; description?: string }> {
  let manifest: PackageManifest = {};
  try { manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Its package.json can't be read"); }
  const about = { ...(typeof manifest.name === "string" ? { name: manifest.name } : {}), ...(typeof manifest.version === "string" ? { version: manifest.version } : {}),
    ...(typeof manifest.description === "string" ? { description: manifest.description.slice(0, extensionLimits.text) } : {}) };
  const skills = await packageSkills(directory, manifest);
  const files: string[] = [];
  const declared = manifest.pi?.extensions;
  if (declared !== undefined) {
    if (!Array.isArray(declared) || declared.some(item => typeof item !== "string")) throw new Error(`"pi.extensions" in its package.json lists module paths`);
    const { included, excluded } = await declaredPaths(directory, declared, "extensions");
    for (const file of included) {
      if (await isDirectory(file)) files.push(...(await directoryEntries(file)));
      else if (await isFile(file)) files.push(file);
    }
    return { files: files.filter(file => !excluded.has(file)), skills, ...about };
  }
  if (await isDirectory(join(directory, "extensions"))) return { files: await directoryEntries(join(directory, "extensions")), skills, ...about };
  if (requireManifest) throw new Error(`${about.name ?? basename(directory)} isn't a Pi extension package: its package.json has no "pi": { "extensions": [...] } and it has no extensions/ directory`);
  for (const index of ["index.ts", "index.js"]) if (await isFile(join(directory, index))) return { files: [join(directory, index)], skills, ...about };
  return { files, skills, ...about };
}

async function directoryEntries(directory: string): Promise<string[]> {
  for (const index of ["index.ts", "index.js"]) if (await isFile(join(directory, index))) return [join(directory, index)];
  const files: string[] = [];
  for (const item of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (item.isFile() && ENTRY.test(item.name) && !item.name.endsWith(".d.ts")) files.push(join(directory, item.name));
    else if (item.isDirectory()) {
      for (const index of ["index.ts", "index.js"]) {
        if (await isFile(join(directory, item.name, index))) { files.push(join(directory, item.name, index)); break; }
      }
    }
  }
  return files;
}

export interface LoadedSource {
  installed: InstalledSource;
  root: string;
  files: string[];
  factories?: { path: string; factory: ExtensionFactory }[];
  managed?: ManagedInstall;
  mount?: string;
  skills?: string[];
  summary: InstalledExtension;
}

export function installMount(location: string): string {
  const at = location.lastIndexOf(`${sep}node_modules${sep}`);
  return at > 0 ? location.slice(0, at) : location;
}

export async function loadSource(loaded: Pick<LoadedSource, "files" | "factories">, cwd: string, eventBus: EventBus = createEventBus(),
  runtime: ExtensionRuntime = createExtensionRuntime()): Promise<LoadExtensionsResult> {
  const loader = await piLoader();
  if (!loaded.factories) return loader.loadExtensions(loaded.files, cwd, eventBus, runtime);
  const result: LoadExtensionsResult = { extensions: [], errors: [], runtime } as unknown as LoadExtensionsResult;
  for (const { path, factory } of loaded.factories) {
    try { result.extensions.push(await loader.loadExtensionFromFactory(factory, cwd, eventBus, runtime, path)); }
    catch (error) { result.errors.push({ path, error: `Failed to load extension: ${message(error)}` }); }
  }
  return result;
}

async function loadPikiExtension(extension: PikiExtension, cwd: string): Promise<LoadedSource> {
  const path = pikiModulePath(extension.info.name);
  const factories = [{ path, factory: extension.factory }];
  const summary: InstalledExtension = { source: extension.info.source, dev: false, name: extension.info.title, description: extension.info.description, modules: [] };
  try { summary.modules = summarizeModules("", [path], await loadSource({ files: [path], factories }, cwd), new Set()); }
  catch (error) { summary.error = message(error); }
  return { installed: { source: extension.info.source }, root: "", files: [path], factories, summary };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, extensionLimits.text);

export function pikibunOwn(name: string): boolean {
  return Object.keys(renamedToolNames).includes(name) || ((toolNames as readonly string[]).includes(name) && !(retiredToolNames as readonly string[]).includes(name));
}

export function summarizeModules(root: string, files: string[], result: LoadExtensionsResult, taken: Set<string>): ExtensionModuleSummary[] {
  const modules: ExtensionModuleSummary[] = [];
  const providers = [...result.runtime.pendingProviderRegistrations.map(item => ({ path: item.extensionPath, name: item.name })),
    ...result.runtime.pendingNativeProviderRegistrations.map(item => ({ path: item.extensionPath, name: item.provider.id }))];
  const models = result.runtime.pendingVirtualModelRegistrations;
  const servers = result.runtime.mcpServers.list() as { name: string; extensionPath?: string }[];
  for (const file of files.slice(0, extensionLimits.modulesPerSource)) {
    const path = relative(root, file).split(sep).join("/") || basename(file);
    const extension: PiExtension | undefined = result.extensions.find(item => item.path === file || item.resolvedPath === file);
    const error = result.errors.find(item => item.path === file || resolve(item.path) === file)?.error;
    if (!extension) {
      modules.push({ path, tools: [], events: [], flags: [], noops: [], ignored: [], error: message(error ?? "It didn't load") });
      continue;
    }
    const tools: ExtensionModuleSummary["tools"] = [];
    const ignored: string[] = [];
    for (const [name, tool] of extension.tools) {
      if (pikibunOwn(name)) { ignored.push(`tool ${name} (one of Pikibun's own)`); continue; }
      if (taken.has(name)) { ignored.push(`tool ${name} (another module's)`); continue; }
      if (tools.length >= extensionLimits.toolsPerModule) { ignored.push(`tool ${name} (too many tools)`); continue; }
      taken.add(name);
      tools.push({ name, description: String(tool.definition.description ?? "").slice(0, extensionLimits.toolDescription) });
    }
    const events = [...extension.handlers.keys()];
    ignored.push(...events.filter(event => !supportedEvents.has(event)).map(event => `${event} event`));
    ignored.push(...providers.filter(item => item.path === file).map(item => `provider ${item.name}`));
    ignored.push(...models.filter(item => item.extensionPath === file).map(item => `model ${item.definition.provider}/${item.definition.id}`));
    ignored.push(...servers.filter(item => item.extensionPath === file).map(item => `MCP server ${item.name}`));
    const noops = [...[...extension.shortcuts.keys()].map(key => `shortcut ${key}`),
      ...(extension.messageRenderers.size || extension.entryRenderers?.size || extension.toolRenderers?.length || extension.markdownTransformer ? ["renderers"] : [])];
    const flags = [...extension.flags.values()].slice(0, extensionLimits.flagsPerModule).map(flag => ({ name: flag.name, type: flag.type,
      ...(flag.description ? { description: flag.description.slice(0, extensionLimits.text) } : {}), ...(flag.default !== undefined ? { default: flag.default } : {}) }));
    modules.push({ path, tools, events: events.filter(event => supportedEvents.has(event)), flags,
      noops: noops.slice(0, 256).map(item => item.slice(0, 128)), ignored: ignored.slice(0, 256).map(item => item.slice(0, 128)) });
  }
  return modules;
}

export interface LoadOptions { describe?: Describe; version?: string }

export const DESCRIPTION_FILE = "pikibun-description.json";

export async function describedModules(options: LoadOptions, install: string | undefined, root: string, files: string[], mount: string | undefined): Promise<ExtensionModuleSummary[]> {
  const listed = files.map(file => relative(root, file));
  const kept = install !== undefined && connectorRelease(options.version) ? join(install, DESCRIPTION_FILE) : undefined;
  const checked = (value: unknown) => parseExtensionModules(value).map(module => ({ ...module, tools: module.tools.filter(tool => !pikibunOwn(tool.name)) }));
  if (kept) {
    try {
      const saved = JSON.parse(await readFile(kept, "utf8")) as { version?: unknown; files?: unknown; modules?: unknown };
      if (saved.version === options.version && JSON.stringify(saved.files) === JSON.stringify(listed)) return checked(saved.modules);
    } catch { }
  }
  const modules = checked(await (options.describe ?? processDescribe)({ root, files, ...(mount ? { mount } : {}) }));
  if (kept && !modules.some(module => module.error)) {
    await writeFile(kept, `${JSON.stringify({ version: options.version, files: listed, modules })}\n`, { mode: 0o600 }).catch(() => {});
  }
  return modules;
}

export async function loadManaged(store: ExtensionStore, installed: ManagedInstall, options: LoadOptions = {}): Promise<LoadedSource> {
  const summary: InstalledExtension = { source: installed.source, dev: false, version: installed.version, modules: [] };
  let root = "";
  let files: string[] = [];
  let skills: string[] = [];
  try {
    root = store.managedLocation(installed);
    const entries = await packageEntries(root, true);
    files = entries.files;
    skills = entries.skills;
    Object.assign(summary, entries.name ? { name: entries.name } : {}, entries.description ? { description: entries.description } : {});
    if (entries.name !== installed.package || entries.version !== installed.version) throw new Error(`Its package.json names ${entries.name ?? "no package"}@${entries.version ?? "no version"}, not ${installed.package}@${installed.version}`);
    if (!files.length) throw new Error("It has no extension modules");
    summary.modules = await describedModules(options, installMount(root), root, files, installMount(root));
  } catch (error) {
    summary.error = message(error);
  }
  return { installed: { source: installed.source }, root, files, managed: installed, ...(root ? { mount: installMount(root) } : {}), ...(skills.length ? { skills } : {}), summary };
}

export async function loadBuiltin(pikiExtensions: readonly PikiExtension[] = connectorPikiExtensions): Promise<LoadedSource[]> {
  const cwd = await mkdtemp(join(tmpdir(), "pikibun-extensions-"));
  try {
    const loaded: LoadedSource[] = [];
    for (const extension of pikiExtensions) loaded.push(await loadPikiExtension(extension, cwd));
    return loaded;
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

export async function loadInstalled(store: ExtensionStore, pikiExtensions: readonly PikiExtension[] = connectorPikiExtensions,
  managed: readonly LoadedSource[] = [], options: LoadOptions = {}): Promise<LoadedSource[]> {
  const loaded: LoadedSource[] = [];
  let installed: InstalledSource[] = [];
  let failure: unknown;
  try { installed = await store.list(); }
  catch (error) { failure = error; }
  if (failure) process.stderr.write(`Host extensions: ${message(failure)}\n`);
  const cwd = await mkdtemp(join(tmpdir(), "pikibun-extensions-"));
  try {
    for (const extension of pikiExtensions) loaded.push(managed.find(item => item.summary.source === extension.info.source) ?? await loadPikiExtension(extension, cwd));
    loaded.push(...managed.filter(item => !loaded.includes(item)));
    for (const source of installed) {
      const dev = source.source.startsWith("local:");
      const location = store.location(source);
      const root = (await isDirectory(location)) ? location : join(location, "..");
      const summary: InstalledExtension = { source: source.source, dev, modules: [] };
      let files: string[] = [];
      let skills: string[] = [];
      try {
        if (await isDirectory(location)) {
          const entries = await packageEntries(location, !dev);
          files = entries.files;
          skills = entries.skills;
          Object.assign(summary, entries.name ? { name: entries.name } : {}, entries.version ? { version: entries.version } : {}, entries.description ? { description: entries.description } : {});
          if (!files.length) throw new Error("It has no extension modules");
        } else if (await isFile(location) && ENTRY.test(location)) files = [location];
        else throw new Error(`${location} is not an extension file or package`);
        summary.modules = await describedModules(options, source.directory ? installMount(location) : undefined, root, files, installMount(location));
      } catch (error) {
        summary.error = message(error);
      }
      loaded.push({ installed: source, root, files, mount: installMount(location), ...(skills.length ? { skills } : {}), summary });
    }
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
  return loaded;
}
