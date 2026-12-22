import { mkdir, realpath, lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { LocalModelSummary } from "../../../packages/shared/src/connector.js";
import { connectorLimits } from "../../../packages/shared/src/connector.js";
import { acquireRunnerLease } from "./lease.js";
import type { SandboxBackendConfig } from "./sandbox-backend.js";
import { exactMode, hostServicesSupported } from "./platform.js";
import type { LocalModels } from "./local-pi.js";
import { modelSummary } from "./local-pi.js";
import { configuredCompaction, modelCompactsAt } from "./compaction.js";
import { ConnectorSetupError, RunnerError } from "./protocol.js";
import { recoverResourceOrphans } from "./resources.js";
import type { RunnerConfig } from "./session.js";
import { HostExtensions } from "./extensions/host.js";
import { defaultExtensionCacheDir, ExtensionCache, helperExtensionInstaller, refusingDescribe, sandboxExtensionInstaller } from "./extensions/cache.js";
import { helperDescribe, sandboxDescribe } from "./extensions/describe.js";
import { metalGpu, SeatbeltBackend } from "./seatbelt.js";
import { ExtensionStore } from "./extensions/store.js";
import { managedExtensions } from "../../../packages/shared/src/managed-extensions.js";
import { buildVersion } from "../../../packages/shared/src/version.js";
import { browserDownloads, HostBrowserSource, type HostBrowserOptions } from "./browser-host.js";
import { cloudflaredDownloads, HostTunnels, HostTunnelSource, type HostTunnelOptions } from "./tunnel-host.js";
import { HostMesh, meshDirectory, type HostMeshOptions } from "./mesh/host.js";
import { HostSettings, modelKey, type HostFacet } from "./mesh/host-settings.js";
import { listHostDirectories } from "./host-directories.js";
import { HardwareProbe } from "./hardware.js";
import { providerSources, type ProvidedModels } from "./extensions/providers.js";
import { RepositoryCache } from "./repo-cache.js";
import type { GpuKind, HostConfig } from "../../../packages/shared/src/host-config.js";
import { gpuMounts } from "./host-config.js";
import type { HostHardware } from "../../../packages/shared/src/hardware.js";
import { meshRunnerDirectory, RunnerRuntime, type RunnerRuntimeOptions, type ServerSessions, type SessionAuthority } from "./mesh/runtime.js";
import type { MeshAddress } from "../../../packages/shared/src/mesh.js";

async function privateDirectory(directory: string): Promise<string> {
  const path = resolve(directory);
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !exactMode(stat, 0o700) || await realpath(path) !== path) {
    throw new ConnectorSetupError("A host's state directory must be an owned, non-symlink mode0700 directory");
  }
  return path;
}

export function withCompaction(localModels: Pick<LocalModels, "compaction" | "catalog">, config: Pick<HostConfig, "compaction">, models: LocalModelSummary[]): LocalModelSummary[] {
  const settings = configuredCompaction(localModels.compaction, config.compaction);
  return models.map(model => {
    if (model.contextWindow === undefined) return model;
    let reasoning: boolean | undefined;
    try { reasoning = localModels.catalog?.getModel(model.provider, model.modelId)?.reasoning; }
    catch { reasoning = undefined; }
    const compactsAt = modelCompactsAt(settings, model, reasoning);
    return compactsAt === undefined ? model : { ...model, compactsAt };
  });
}

export async function connectorManifest(localModels: LocalModels, allowFaux = false): Promise<LocalModelSummary[]> {
  const models = (await localModels.manifest()).map(modelSummary);
  if (models.length > connectorLimits.models) throw new Error("Too many local models");
  const seen = new Set<string>();
  for (const model of models) {
    const key = JSON.stringify([model.provider, model.modelId]);
    if (seen.has(key) || (model.provider === "faux" && !allowFaux)) throw new Error("Invalid or disabled local model");
    seen.add(key);
  }
  return models;
}

export interface ConnectorOptions {
  dataDir: string;
  localModels: LocalModels;
  allowFaux?: boolean;
  allowTestShell?: boolean;
  resources?: RunnerConfig["resources"];
  unsandboxed?: boolean;
  sessionsLeaveSandbox?: boolean;
  privateEnvironment?: readonly string[];
  sandboxBackend?: SandboxBackendConfig;
  gpu?: GpuKind | null;
  version?: string;
  browser?: Partial<Omit<HostBrowserOptions, "root" | "signal">>;
  tunnel?: Partial<Omit<HostTunnelOptions, "root" | "signal">>;
  acquireLease?: typeof acquireRunnerLease;
  extensions?: HostExtensions;
  remoteExtensionInstalls?: boolean;
  managedExtensions?: boolean;
  autoCacheExtensions?: boolean;
  extensionModels?: boolean;
  extensionModelCalls?: boolean;
  builtinExtensionsOnly?: boolean;
  hardware?: { report(): Promise<HostHardware> } | null;
  mesh?: HostMeshOptions;
  onMeshAddress?: (address: MeshAddress) => void;
  onStatus?: (status: "starting" | "serving" | "stopped") => void;
  onWarning?: (warning: "resources-unavailable", detail?: string) => void;
}

export class LocalConnector {
  readonly ready: Promise<void>;
  private readonly readiness = Promise.withResolvers<void>();
  private readonly lifetime = new AbortController();
  private starting?: Promise<void>;
  private stopping?: Promise<void>;
  private releaseLease?: () => Promise<void>;
  private directory = "";
  private browser: HostBrowserSource | undefined;
  private tunnel: HostTunnelSource | undefined;
  private tunnels: HostTunnels | undefined;
  private hostExtensions?: HostExtensions;
  private hostMesh?: HostMesh;
  private settings?: HostSettings;
  private hardwareProbe?: HardwareProbe;
  private provided = "[]";
  private lendsGpu = false;

  constructor(private readonly options: ConnectorOptions) {
    this.ready = this.readiness.promise;
    void this.ready.catch(() => {});
    if (options.allowTestShell && !options.allowFaux) throw new Error("Test shell requires explicit faux test mode");
  }

  get mesh(): HostMesh | undefined { return this.hostMesh; }

  start(): Promise<void> {
    if (this.lifetime.signal.aborted) return Promise.reject(new Error("The host has stopped"));
    this.starting ??= this.initialize().catch(async (error: unknown) => {
      const failure = error instanceof ConnectorSetupError ? error
        : new Error("The host couldn't start; verify its private state, local models and lease prerequisites");
      this.readiness.reject(failure);
      await this.hostMesh?.close().catch(() => {});
      this.hostMesh = undefined;
      await this.releaseLease?.();
      this.releaseLease = undefined;
      throw failure;
    });
    return this.starting.then(() => this.ready);
  }

  private async initialize(): Promise<void> {
    const runs = this.options.mesh?.sessions === undefined;
    if (runs && !["linux", "darwin", "win32"].includes(process.platform)) throw new Error("A host requires Linux, macOS or Windows; no host-shell fallback");
    if (runs && process.platform !== "linux" && !this.options.unsandboxed && !this.options.sandboxBackend)
      throw new Error("This platform has no sandbox unless one is chosen (sandboxBackend); no host-shell fallback");
    this.directory = await privateDirectory(this.options.dataDir);
    this.options.onStatus?.("starting");
    this.releaseLease = await (this.options.acquireLease ?? acquireRunnerLease)(this.directory, () => {
      this.lifetime.abort();
      void this.stop().catch(() => {});
    });
    this.lifetime.signal.throwIfAborted();
    this.browser = new HostBrowserSource({ supported: hostServicesSupported(),
      ...this.options.browser, root: browserDownloads(this.directory), signal: this.lifetime.signal });
    const linuxSandboxed = process.platform === "linux" && !this.options.unsandboxed && !this.options.sandboxBackend && runs;
    const seatbeltSandboxed = process.platform === "darwin" && !this.options.unsandboxed && this.options.sandboxBackend?.kind === "seatbelt" && runs;
    this.lendsGpu = linuxSandboxed || seatbeltSandboxed;
    await this.prepareServices(linuxSandboxed, seatbeltSandboxed);
    this.settings = new HostSettings(meshDirectory(this.directory));
    await this.applySettings(await this.settings.config());
    this.hostMesh = await this.startMesh(this.options.mesh ?? {}, linuxSandboxed || seatbeltSandboxed || this.options.sandboxBackend !== undefined);
    this.lifetime.signal.throwIfAborted();
    const mesh = this.hostMesh;
    this.settings.follow(() => mesh.hostDefaults());
    if (this.options.resources) {
      try { await recoverResourceOrphans(this.options.resources); }
      catch { this.options.onWarning?.("resources-unavailable"); }
    }
    this.options.onStatus?.("serving");
    this.readiness.resolve();
  }

  private async prepareServices(linuxSandboxed: boolean, seatbeltSandboxed: boolean): Promise<void> {
    this.tunnel = new HostTunnelSource({ supported: hostServicesSupported(),
      ...this.options.tunnel, root: cloudflaredDownloads(this.directory), signal: this.lifetime.signal });
    const tunnel = this.tunnel;
    this.tunnels = new HostTunnels({ cloudflared: () => tunnel.current(), directory: join(this.directory, "tunnels"),
      log: line => { if (/\b(ERR|WRN)\b/.test(line)) process.stderr.write(`cloudflared: ${line.slice(0, 1000)}\n`); } });
    const connectorVersion = this.options.version ?? buildVersion;
    this.hostExtensions = this.options.extensions
      ?? new HostExtensions(ExtensionStore.forStateDir(this.directory), {
        remoteInstalls: this.options.remoteExtensionInstalls !== false,
        managed: this.options.managedExtensions ?? (linuxSandboxed || seatbeltSandboxed),
        autoCache: this.options.autoCacheExtensions ?? (linuxSandboxed || seatbeltSandboxed),
        autoCacheRefused: this.options.autoCacheExtensions === false,
        connectorVersion,
        ...(this.options.builtinExtensionsOnly ? { builtinOnly: true } : {}),
        ...(linuxSandboxed
          ? {
            describe: sandboxDescribe(this.directory),
            cache: new ExtensionCache(defaultExtensionCacheDir(this.directory), {
              fallbackDirectory: join(this.directory, "extensions", "cache"),
              sandboxed: true,
              install: sandboxExtensionInstaller(this.directory),
              describe: sandboxDescribe(this.directory, refusingDescribe),
              connectorVersion,
            }),
          }
          : seatbeltSandboxed
            ? {
              describe: helperDescribe(this.directory, () => new SeatbeltBackend()),
              cache: new ExtensionCache(defaultExtensionCacheDir(this.directory), {
                fallbackDirectory: join(this.directory, "extensions", "cache"),
                sandboxed: true,
                install: helperExtensionInstaller(this.directory, () => new SeatbeltBackend()),
                describe: helperDescribe(this.directory, () => new SeatbeltBackend(), refusingDescribe),
                connectorVersion,
              }),
            }
            : {}),
      });
    await this.hostExtensions.load();
    if (managedExtensions.length) await this.hostExtensions.applyManaged(managedExtensions).catch(() => false);
  }

  private meshExtensions(extensions: HostExtensions): NonNullable<RunnerRuntimeOptions["extensions"]> {
    return {
      installed: () => extensions.loaded,
      ensureCached: (items, autoCache, signal) => extensions.ensureCached(items, autoCache, signal),
      peekCached: (items, autoCache) => extensions.peekCached(items, autoCache),
      canAutoCache: autoCache => extensions.canAutoCache(autoCache),
      fetchFailed: item => extensions.fetchFailed(item),
      lastKnown: workspace => extensions.lastKnown(workspace),
      cached: (workspace, fetch) => extensions.workspace(workspace, fetch),
      ...(this.options.localModels.modelRegistry ? { modelRegistry: this.options.localModels.modelRegistry } : {}),
      ...(this.options.extensionModelCalls === false ? { modelCallsRefused: true as const } : {}),
    };
  }

  private async applySettings(config: HostConfig): Promise<void> {
    await this.browser?.apply(config.browser).catch(() => {});
    await this.tunnel?.apply(config.tunnel).catch(() => {});
    await this.provideModels(config).catch(() => {});
  }

  private takesExtensionModels(): boolean {
    return this.options.extensionModels !== false && typeof this.options.localModels.provide === "function" && this.hostExtensions !== undefined;
  }

  private takesModelCalls(): boolean {
    return this.options.extensionModelCalls !== false && this.options.localModels.modelRegistry !== undefined && this.hostExtensions !== undefined;
  }

  private async provideModels(config: HostConfig): Promise<void> {
    const extensions = this.hostExtensions;
    const { localModels } = this.options;
    if (!this.takesExtensionModels() || typeof localModels.provide !== "function" || !extensions) return;
    const { sources, missing } = providerSources({ modelExtensions: config.modelExtensions }, extensions.loaded);
    let results: ProvidedModels[];
    try { results = [...await localModels.provide(sources), ...missing]; }
    catch (error) { results = [{ source: "every marked extension", providers: [], error: error instanceof Error ? error.message : String(error) }]; }
    const signature = JSON.stringify(results);
    if (signature === this.provided) return;
    this.provided = signature;
    for (const result of results) {
      const line = result.error !== undefined ? `${result.source}: it provides no models: ${result.error}` : `${result.source}: provides ${result.providers.join(", ")}`;
      process.stderr.write(`Extension models: ${line.replace(/[\x00-\x1f\x7f]+/g, " ").slice(0, 1000)}\n`);
    }
    if (!results.length) process.stderr.write("Extension models: no extension provides models any more\n");
  }

  private gpu(): GpuKind | undefined {
    if (!this.lendsGpu) return undefined;
    if (this.options.gpu !== undefined) return this.options.gpu ?? undefined;
    return process.platform === "darwin" ? metalGpu() : gpuMounts()?.kind;
  }

  private hostFacet(settings: HostSettings, sandboxed: boolean): HostFacet {
    const probe = this.options.hardware === undefined ? (this.hardwareProbe ??= new HardwareProbe(this.options.dataDir)) : this.options.hardware;
    return {
      unsandboxed: this.options.unsandboxed === true,
      describe: async () => {
        const [all, off] = [await connectorManifest(this.options.localModels, this.options.allowFaux), await settings.disabled()];
        const disabled = (model: LocalModelSummary) => off.has(modelKey(model.provider, model.modelId));
        const hardware = await probe?.report().catch(() => undefined);
        const version = this.options.version ?? buildVersion;
        const gpu = this.gpu();
        const extensions = this.hostExtensions;
        await extensions?.refreshIfChanged().catch(() => {});
        const profile = await settings.profile();
        const config = await settings.config();
        const placed = withCompaction(this.options.localModels, config, all);
        return {
          config, models: placed.filter(model => !disabled(model)), disabledModels: placed.filter(disabled),
          platform: process.platform, sandbox: sandboxed, unsandboxed: this.options.unsandboxed === true, ...(gpu ? { gpu } : {}), ...(version ? { version } : {}), ...(hardware ? { hardware } : {}),
          grants: await settings.grants(), ...(profile ? { profile } : {}), ...(extensions ? { extensions: extensions.describedReport() } : {}),
          ...(this.takesExtensionModels() ? { extensionModels: true as const } : {}), ...(this.takesModelCalls() ? { modelCalls: true as const } : {}),
          extensionFileWorkspaces: true,
        };
      },
      hardware: async () => {
        const hardware = await probe?.report().catch(() => undefined);
        if (!hardware) return undefined;
        return { hardware, gpu: this.options.unsandboxed === true ? hardware.gpus.length > 0 : this.gpu() !== undefined && (await settings.config()).gpu };
      },
      config: () => settings.config(),
      configure: async change => {
        const config = await settings.change(change);
        void this.applySettings(config);
        return config;
      },
      model: (provider, modelId, enabled) => settings.setModel(provider, modelId, enabled),
      grant: input => settings.grant(input),
      revoke: input => settings.revoke(input),
      extension: async (action, source) => {
        const extensions = this.hostExtensions;
        if (!extensions) throw new RunnerError(501, "This host installs no extensions");
        const [result] = await extensions.apply([{ id: "mesh", action, source }]);
        if (!result?.ok) throw new RunnerError(extensions.options.remoteInstalls ? 400 : 409, result?.error ?? `${source} couldn't be ${action === "install" ? "installed" : "removed"}`);
        return extensions.describedReport();
      },
      granted: (workspaces, person) => settings.granted(workspaces, person),
      directories: path => listHostDirectories(path, { refused: [this.options.dataDir, ...(this.directory ? [this.directory] : [])] }),
    };
  }

  private async startMesh(options: HostMeshOptions, sandboxed: boolean): Promise<HostMesh> {
    const { allowFaux, allowTestShell, resources, unsandboxed, sessionsLeaveSandbox, privateEnvironment, sandboxBackend, localModels } = this.options;
    const served: ServerSessions = {
      directory: join(this.directory, "runner"),
      hold: () => Promise.resolve(),
      free: () => Promise.resolve(),
    };
    const mode = (await this.settings?.config())?.repositoryCache ?? "off";
    const cache = mode === "off" ? undefined : new RepositoryCache({ root: join(this.directory, "repo-cache"), scope: mode });
    const sessions = options.sessions ?? ((authority: SessionAuthority, device: string) => new RunnerRuntime({
      directory: meshRunnerDirectory(meshDirectory(this.directory)), device, models: localModels,
      runner: {
        allowFaux: allowFaux === true, ...(allowTestShell ? { allowTestShell } : {}), ...(resources ? { resources } : {}), ...(unsandboxed ? { unsandboxed } : {}),
        ...(sessionsLeaveSandbox ? { sessionsLeaveSandbox } : {}), ...(privateEnvironment ? { privateEnvironment } : {}), ...(sandboxBackend ? { sandboxBackend } : {}),
        browser: () => this.browser?.current(), browserStatus: () => this.browser?.status(),
      },
      ...(this.settings ? { host: { config: () => this.settings!.config(), disabled: () => this.settings!.disabled() } } : {}),
      ...(cache ? { repositoryCache: cache } : {}),
      ...(this.hostExtensions ? { extensions: this.meshExtensions(this.hostExtensions) } : {}),
      ...(this.tunnels && this.tunnel ? { tunnels: { open: (socket, signal, access, desktop) => this.tunnels!.open(socket, signal, access, desktop), status: () => this.tunnel?.status() } } : {}),
    }, authority));
    try {
      return await HostMesh.start(this.directory, { served, ...(this.settings && !options.sessions ? { host: this.hostFacet(this.settings, sandboxed) } : {}), ...options, sessions },
        { ...(this.options.onMeshAddress ? { onAddress: this.options.onMeshAddress } : {}) });
    } catch (error) {
      if (error instanceof ConnectorSetupError) throw error;
      const reason = (error instanceof Error ? error.message : String(error)).replace(/[\x00-\x1f\x7f]+/g, " ").slice(0, 300);
      throw new ConnectorSetupError(`This host couldn't open its endpoint in Pikibun's network: ${reason}`);
    }
  }

  stop(): Promise<void> {
    this.stopping ??= this.shutdown();
    return this.stopping;
  }

  private async shutdown(): Promise<void> {
    this.lifetime.abort();
    this.readiness.reject(new Error("The host stopped before it was ready"));
    try {
      await this.starting?.catch(() => {});
      await this.tunnels?.close().catch(() => {});
      this.tunnel?.close();
      await this.hostMesh?.close().catch(() => {});
    } finally { await this.releaseLease?.(); this.releaseLease = undefined; this.options.onStatus?.("stopped"); }
  }
}

export function createConnector(options: ConnectorOptions): LocalConnector { return new LocalConnector(options); }
