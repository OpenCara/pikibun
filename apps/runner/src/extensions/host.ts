import { extensionLimits, isExtensionIntegrity, isPikiExtensionSource, parseExtensionSourceSpec, parseWorkspaceExtensionsAnswer, type ExtensionRequest, type ExtensionRequestResult,
  type HostExtensionsReport, type WorkspaceExtension, type WorkspaceExtensionsAnswer } from "../../../../packages/shared/src/host-extensions.js";
import { compareVersions, connectorRelease, connectorRunsPin, inManagedScope, isVersion, MANAGED_EXTENSION_SCOPE, managedPinKey,
  type ManagedExtensionPin } from "../../../../packages/shared/src/managed-extensions.js";
import { extensionCacheKey, type ExtensionCache } from "./cache.js";
import { connectorPikiExtensions, managedSource, type PikiExtension } from "./piki/index.js";
import type { Describe } from "./describe.js";
import { loadBuiltin, loadInstalled, loadManaged, type LoadedSource, type LoadOptions } from "./load.js";
import { newestLoaded, sameManaged, type ExtensionSource, type ExtensionStore } from "./store.js";

const WORKSPACE_TTL_MS = 30_000;
const WORKSPACE_STALE_MS = 5 * 60_000;
export const MANAGED_RETRY_MS = 10 * 60_000;

const none: WorkspaceExtensionsAnswer = Object.freeze({ extensions: [], automaticTools: false });
const loadFailure = (loaded: LoadedSource) => loaded.summary.error ?? loaded.summary.modules.find(module => module.error)?.error;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, extensionLimits.text);
export const SAFE_MODE_INSTALL = "This host runs in safe mode, with only the extensions built into pikibun: install extensions once it starts normally again.";

export interface HostExtensionsOptions {
  remoteInstalls: boolean;
  now?: () => number;
  pikiExtensions?: readonly PikiExtension[];
  managed?: boolean;
  autoCache?: boolean;
  autoCacheRefused?: boolean;
  cache?: ExtensionCache;
  connectorVersion?: string;
  log?: (line: string) => void;
  describe?: Describe;
  builtinOnly?: boolean;
}

export class HostExtensions {
  #loaded: LoadedSource[] = [];
  #workspaces = new Map<string, { value: WorkspaceExtensionsAnswer; at: number; refresh?: Promise<WorkspaceExtensionsAnswer> }>();
  #lastKnown = new Map<string, WorkspaceExtensionsAnswer>();
  #managed: LoadedSource[] = [];
  #cached = new Map<string, LoadedSource>();
  #cacheFailed = new Map<string, { at: number; reason: string }>();
  #fetching = new Map<string, Promise<LoadedSource>>();
  #failed = new Map<string, { at: number; reason: string }>();
  #logged = new Set<string>();
  #pruned = false;
  #cachePruned = false;
  #chosen = false;

  constructor(readonly store: ExtensionStore, readonly options: HostExtensionsOptions) {}

  get loaded(): readonly LoadedSource[] { return this.#loaded; }

  private get loading(): LoadOptions {
    const { describe, connectorVersion } = this.options;
    return { ...(describe ? { describe } : {}), ...(connectorVersion !== undefined ? { version: connectorVersion } : {}) };
  }

  get managesExtensions(): boolean {
    return this.options.builtinOnly !== true && this.options.managed === true && this.options.remoteInstalls && connectorRelease(this.options.connectorVersion);
  }

  async load(): Promise<void> {
    if (this.options.builtinOnly) {
      this.#loaded = await loadBuiltin(this.options.pikiExtensions);
      return;
    }
    if (!this.#chosen && this.managesExtensions) {
      this.#chosen = true;
      this.#managed = await this.choose(undefined);
    }
    this.#loaded = await loadInstalled(this.store, this.options.pikiExtensions, this.#managed, this.loading);
  }

  reportWithoutPikiExtensions(): HostExtensionsReport {
    const report = this.report();
    return { ...report, installed: report.installed.filter(item => !isPikiExtensionSource(item.source)) };
  }

  async refreshIfChanged(): Promise<void> {
    if (this.options.builtinOnly) return;
    const installed = (await this.store.list().catch(() => [])).map(item => item.source);
    const loaded = this.#loaded.filter(item => !item.factories && !item.managed && !isPikiExtensionSource(item.summary.source)).map(item => item.installed.source);
    if (installed.length !== loaded.length || installed.some((source, index) => source !== loaded[index])) await this.load();
  }

  report(): HostExtensionsReport {
    return { installed: this.#loaded.map(item => item.summary), remoteInstalls: this.options.remoteInstalls };
  }

  describedReport(): HostExtensionsReport {
    const cached = [...this.#cached.values()].map(item => item.summary).slice(0, extensionLimits.installed);
    return { ...this.report(), autoCache: this.canAutoCache(), ...(this.autoCacheRefused ? { autoCacheRefused: true as const } : {}), ...(cached.length ? { cached } : {}) };
  }

  async applyManaged(pins: readonly ManagedExtensionPin[] | undefined): Promise<boolean> {
    if (!this.managesExtensions) return false;
    let managed: LoadedSource[];
    try { managed = await this.choose(pins ?? []); }
    catch (error) {
      this.log(`the pins couldn't be applied: ${message(error)}`);
      return false;
    }
    const signature = (items: readonly LoadedSource[]) => JSON.stringify(items.map(item => [item.summary.source, item.managed?.directory, item.summary.error]));
    if (signature(managed) === signature(this.#managed)) return false;
    this.#managed = managed;
    await this.load();
    return true;
  }

  private async choose(pins: readonly ManagedExtensionPin[] | undefined): Promise<LoadedSource[]> {
    const bundled = this.options.pikiExtensions ?? connectorPikiExtensions;
    const usable: ManagedExtensionPin[] = [];
    for (const pin of pins ?? []) {
      if (managedSource(pin.source, bundled)) usable.push(pin);
      else this.log(`${pin.source}: the pin for ${pin.package}@${pin.version} is ignored: this connector runs ${pin.source} only as built in`);
    }
    if (pins !== undefined && !this.#pruned) {
      this.#pruned = true;
      try {
        const removed = await this.store.pruneManaged(usable);
        for (const item of removed) this.log(`${item.source}: removed ${item.package}@${item.version}, which is neither pinned nor the newest version this host has run`);
      } catch (error) { this.log(`managed extensions couldn't be pruned: ${message(error)}`); }
    }
    let installed = await this.store.listManaged().catch(error => { this.log(message(error)); return []; });
    const sources = [...new Set([...bundled.map(item => item.info.source), ...usable.map(pin => pin.source), ...installed.filter(item => item.loaded).map(item => item.source)])]
      .filter(source => managedSource(source, bundled));
    const chosen: LoadedSource[] = [];
    for (const source of sources) {
      const copy = bundled.find(item => item.info.source === source);
      const bundledVersion = copy?.version !== undefined && isVersion(copy.version) ? copy.version : undefined;
      if (copy?.version !== undefined && bundledVersion === undefined) this.log(`${source}: its bundled copy's version ${copy.version} isn't a version, so it counts as none`);
      let before: LoadedSource | undefined;
      for (let entry = newestLoaded(installed, source); entry && !before; entry = newestLoaded(installed, source)) {
        const candidate = this.#managed.find(item => item.managed?.directory === entry!.directory) ?? await loadManaged(this.store, entry, this.loading);
        const failure = loadFailure(candidate);
        if (failure === undefined) { before = candidate; break; }
        this.log(`${source}: removed ${entry.package}@${entry.version}, which ran here before but no longer loads: ${failure}`);
        await this.store.removeManaged(entry).catch(() => {});
        installed = installed.filter(item => item !== entry);
      }
      const pin = usable.find(item => item.source === source);
      const floor = [bundledVersion, before?.managed?.version].filter((version): version is string => version !== undefined)
        .reduce<string | undefined>((highest, version) => !highest || compareVersions(version, highest) > 0 ? version : highest, undefined);
      let pinned: LoadedSource | undefined;
      let refusal: string | undefined;
      if (pin && floor !== undefined && compareVersions(pin.version, floor) < 0) {
        this.log(`${source}: the pin for ${pin.package}@${pin.version} is ignored: this host runs ${floor}, and versions only go up`);
      } else if (pin && before?.managed && sameManaged(before.managed, pin)) {
        pinned = before;
      } else if (pin) {
        const outcome = await this.install(pin);
        if (typeof outcome === "string") refusal = outcome;
        else pinned = outcome;
      }
      const candidates: { version: string; loaded?: LoadedSource }[] = [
        ...(pinned ? [{ version: pin!.version, loaded: pinned }] : []),
        ...(before ? [{ version: before.managed!.version, loaded: before }] : []),
        ...(bundledVersion !== undefined ? [{ version: bundledVersion }] : []),
      ];
      const best = candidates.reduce<{ version: string; loaded?: LoadedSource } | undefined>((highest, candidate) =>
        !highest || compareVersions(candidate.version, highest.version) > 0 ? candidate : highest, undefined);
      if (best?.loaded) {
        if (!best.loaded.managed!.loaded) await this.store.markManagedLoaded(best.loaded.managed!).catch(error => { this.log(message(error)); });
        best.loaded.managed!.loaded = true;
        chosen.push(best.loaded);
      } else if (!best && refusal !== undefined) {
        chosen.push({ installed: { source }, root: "", files: [], summary: { source, dev: false, modules: [], error: refusal } });
      }
    }
    return chosen;
  }

  private async install(pin: ManagedExtensionPin): Promise<LoadedSource | string> {
    const now = this.options.now ?? Date.now;
    const reason = !inManagedScope(pin.package) ? `${pin.package} is not a ${MANAGED_EXTENSION_SCOPE} package`
      : !connectorRunsPin(pin, this.options.connectorVersion) ? `${pin.package}@${pin.version} needs connector ${pin.minimumConnector} or later: update it (npx pikibun@latest connect)`
      : undefined;
    if (reason) {
      this.log(`${pin.source}: ${reason}`);
      return reason;
    }
    const current = this.#managed.find(item => item.managed && sameManaged(item.managed, pin));
    if (current) return current;
    const key = managedPinKey(pin);
    const failed = this.#failed.get(key);
    if (failed && now() - failed.at < MANAGED_RETRY_MS) return failed.reason;
    try {
      const installed = await this.store.addManaged(pin);
      const loaded = await loadManaged(this.store, installed, this.loading);
      const failure = loadFailure(loaded);
      if (failure !== undefined) {
        await this.store.removeManaged(installed).catch(() => {});
        throw new Error(`${pin.package}@${pin.version} didn't load: ${failure}`);
      }
      this.#failed.delete(key);
      return loaded;
    } catch (error) {
      const reason = message(error);
      this.#failed.set(key, { at: now(), reason });
      this.log(`${pin.source}: ${pin.package}@${pin.version} isn't used, until it is tried again in ${MANAGED_RETRY_MS / 60_000} minutes: ${reason}`);
      return reason;
    }
  }

  async apply(requests: readonly ExtensionRequest[]): Promise<ExtensionRequestResult[]> {
    if (!requests.length) return [];
    if (!this.options.remoteInstalls) {
      return requests.map(request => ({ id: request.id, ok: false, error: "This host's connector runs with --no-remote-installs: install extensions on it with pikibun extensions." }));
    }
    const results: ExtensionRequestResult[] = [];
    for (const request of requests) {
      try {
        if (isPikiExtensionSource(request.source)) throw new Error(`${request.source} is built into the connector: update the connector instead (npx pikibun@latest connect).`);
        if (request.action === "install" && this.options.builtinOnly) throw new Error(SAFE_MODE_INSTALL);
        if (request.action === "install") await this.store.add(parseExtensionSourceSpec(request.source) as ExtensionSource);
        else if ((await this.store.list()).some(item => item.source === request.source)) await this.store.remove(request.source);
        results.push({ id: request.id, ok: true });
      } catch (error) {
        results.push({ id: request.id, ok: false, error: message(error) });
      }
    }
    await this.load();
    return results;
  }

  async workspace(workspaceId: string, fetch: () => Promise<unknown>): Promise<WorkspaceExtensionsAnswer> {
    const now = this.options.now ?? Date.now;
    const cached = this.#workspaces.get(workspaceId);
    if (cached && now() - cached.at < WORKSPACE_TTL_MS) return cached.value;
    if (cached?.refresh) return cached.refresh;
    const entry = cached ?? { value: none, at: -Infinity };
    entry.refresh = fetch().then(value => {
      entry.value = parseWorkspaceExtensionsAnswer(value);
      entry.at = now();
      this.#lastKnown.set(workspaceId, entry.value);
      return entry.value;
    }).catch(() => now() - entry.at < WORKSPACE_STALE_MS ? entry.value : none).finally(() => { entry.refresh = undefined; });
    this.#workspaces.set(workspaceId, entry);
    return entry.refresh;
  }

  lastKnown(workspaceId: string): WorkspaceExtensionsAnswer | undefined { return this.#lastKnown.get(workspaceId); }

  get autoCacheRefused(): boolean {
    return this.options.autoCacheRefused === true;
  }

  get autoCacheDefault(): boolean {
    return this.options.builtinOnly !== true && this.options.remoteInstalls && this.options.autoCache === true && this.options.autoCacheRefused !== true && this.options.cache?.sandboxed === true;
  }

  canAutoCache(answerAutoCache?: boolean): boolean {
    return this.options.builtinOnly !== true && this.options.remoteInstalls && this.options.autoCacheRefused !== true && this.options.cache?.sandboxed === true
      && (answerAutoCache ?? this.options.autoCache === true);
  }

  private knownCacheKeys(extra: readonly WorkspaceExtension[] = []): Set<string> {
    const keys = new Set<string>();
    const all = [...extra, ...[...this.#lastKnown.values()].flatMap(item => item.extensions)];
    for (const item of all) {
      if (item.enabled && item.source.startsWith("npm:") && isExtensionIntegrity(item.integrity)) {
        keys.add(extensionCacheKey(item.source, item.integrity));
      }
    }
    return keys;
  }

  async peekCached(extensions: readonly WorkspaceExtension[], answerAutoCache?: boolean): Promise<LoadedSource[]> {
    if (!this.canAutoCache(answerAutoCache)) return [];
    const cache = this.options.cache!;
    const found: LoadedSource[] = [];
    for (const item of extensions) {
      if (!item.enabled || !item.source.startsWith("npm:") || !isExtensionIntegrity(item.integrity)) continue;
      if (this.#loaded.some(loaded => !loaded.summary.dev && loaded.summary.source === item.source && !loaded.summary.error)) continue;
      const key = extensionCacheKey(item.source, item.integrity);
      const existing = this.#cached.get(key) ?? await cache.getIfCached(item.source, item.integrity);
      if (existing) {
        this.#cached.set(key, existing);
        found.push(existing);
      }
    }
    return found;
  }

  async ensureCached(extensions: readonly WorkspaceExtension[], answerAutoCache?: boolean, signal?: AbortSignal): Promise<LoadedSource[]> {
    if (!this.canAutoCache(answerAutoCache)) return [];
    const cache = this.options.cache!;
    const now = this.options.now ?? Date.now;
    if (!this.#cachePruned) {
      this.#cachePruned = true;
      await cache.prune(this.knownCacheKeys(extensions)).catch(error => { this.log(`cached extensions couldn't be pruned: ${message(error)}`); });
    }
    const ensured: LoadedSource[] = [];
    for (const item of extensions) {
      if (!item.enabled || !item.source.startsWith("npm:") || !isExtensionIntegrity(item.integrity)) continue;
      if (this.#loaded.some(loaded => !loaded.summary.dev && loaded.summary.source === item.source && !loaded.summary.error)) continue;
      const key = extensionCacheKey(item.source, item.integrity);
      const current = this.#cached.get(key);
      if (current) { ensured.push(current); continue; }
      const failed = this.#cacheFailed.get(key);
      if (failed && now() - failed.at < MANAGED_RETRY_MS) continue;
      try {
        const loaded = await this.fetch(cache, key, item.source, item.integrity, signal);
        this.#cacheFailed.delete(key);
        this.#cached.set(key, loaded);
        ensured.push(loaded);
      } catch (error) {
        const reason = message(error);
        this.#cacheFailed.set(key, { at: now(), reason });
        this.log(`${item.source}: auto-cache isn't used, until tried again in ${MANAGED_RETRY_MS / 60_000} minutes: ${reason}`);
      }
    }
    return ensured;
  }

  fetchFailed(item: WorkspaceExtension): string | undefined {
    if (!item.source.startsWith("npm:") || !isExtensionIntegrity(item.integrity)) return undefined;
    const failed = this.#cacheFailed.get(extensionCacheKey(item.source, item.integrity));
    return failed && (this.options.now ?? Date.now)() - failed.at < MANAGED_RETRY_MS ? failed.reason : undefined;
  }

  private fetch(cache: ExtensionCache, key: string, source: string, integrity: string, signal?: AbortSignal): Promise<LoadedSource> {
    if (signal) return cache.ensure(source, integrity, signal);
    let pending = this.#fetching.get(key);
    if (!pending) {
      pending = cache.ensure(source, integrity).finally(() => { this.#fetching.delete(key); });
      this.#fetching.set(key, pending);
    }
    return pending;
  }

  private log(line: string): void {
    if (this.#logged.has(line)) return;
    this.#logged.add(line);
    if (this.#logged.size > 1000) this.#logged.clear();
    (this.options.log ?? (text => { process.stderr.write(`Managed extensions: ${text.replace(/[\x00-\x1f\x7f]/g, " ")}\n`); }))(line);
  }
}
