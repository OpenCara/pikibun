import { mkdir, realpath, lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { LocalModelSummary } from "../../../packages/shared/src/connector.js";
import { connectorLimits } from "../../../packages/shared/src/connector.js";
import { acquireRunnerLease } from "./lease.js";
import type { SandboxBackendConfig } from "./sandbox-backend.js";
import { exactMode, hostServicesSupported } from "./platform.js";
import type { LocalModels } from "./local-pi.js";
import { modelSummary } from "./local-pi.js";
import { ConnectorSetupError } from "./protocol.js";
import { recoverResourceOrphans } from "./resources.js";
import type { RunnerConfig } from "./session.js";
import { HostExtensions } from "./extensions/host.js";
import { defaultExtensionCacheDir, ExtensionCache, helperExtensionInstaller, refusingDescribe, sandboxExtensionInstaller } from "./extensions/cache.js";
import { helperDescribe, sandboxDescribe } from "./extensions/describe.js";
import { SeatbeltBackend } from "./seatbelt.js";
import { ExtensionStore } from "./extensions/store.js";
import { managedExtensions } from "../../../packages/shared/src/managed-extensions.js";
import { buildVersion } from "../../../packages/shared/src/version.js";
import { browserDownloads, HostBrowserSource, type HostBrowserOptions } from "./browser-host.js";
import { cloudflaredDownloads, HostTunnels, HostTunnelSource, type HostTunnelOptions } from "./tunnel-host.js";
import { HostMesh, meshDirectory, type HostMeshOptions } from "./mesh/host.js";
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
  version?: string;
  browser?: Partial<Omit<HostBrowserOptions, "root" | "signal">>;
  tunnel?: Partial<Omit<HostTunnelOptions, "root" | "signal">>;
  acquireLease?: typeof acquireRunnerLease;
  extensions?: HostExtensions;
  remoteExtensionInstalls?: boolean;
  managedExtensions?: boolean;
  autoCacheExtensions?: boolean;
  extensionModelCalls?: boolean;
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
    await this.prepareServices(linuxSandboxed, seatbeltSandboxed);
    this.hostMesh = await this.startMesh(this.options.mesh ?? {});
    this.lifetime.signal.throwIfAborted();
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
      lastKnown: workspace => extensions.lastKnown(workspace),
      cached: (workspace, fetch) => extensions.workspace(workspace, fetch),
      ...(this.options.localModels.modelRegistry ? { modelRegistry: this.options.localModels.modelRegistry } : {}),
      ...(this.options.extensionModelCalls === false ? { modelCallsRefused: true as const } : {}),
    };
  }

  private async startMesh(options: HostMeshOptions): Promise<HostMesh> {
    const { allowFaux, allowTestShell, resources, unsandboxed, sessionsLeaveSandbox, privateEnvironment, sandboxBackend, localModels } = this.options;
    const served: ServerSessions = {
      directory: join(this.directory, "runner"),
      hold: () => Promise.resolve(),
      free: () => Promise.resolve(),
    };
    const sessions = options.sessions ?? ((authority: SessionAuthority, device: string) => new RunnerRuntime({
      directory: meshRunnerDirectory(meshDirectory(this.directory)), device, models: localModels,
      runner: {
        allowFaux: allowFaux === true, ...(allowTestShell ? { allowTestShell } : {}), ...(resources ? { resources } : {}), ...(unsandboxed ? { unsandboxed } : {}),
        ...(sessionsLeaveSandbox ? { sessionsLeaveSandbox } : {}), ...(privateEnvironment ? { privateEnvironment } : {}), ...(sandboxBackend ? { sandboxBackend } : {}),
        browser: () => this.browser?.current(), browserStatus: () => this.browser?.status(),
      },
      ...(this.hostExtensions ? { extensions: this.meshExtensions(this.hostExtensions) } : {}),
      ...(this.tunnels && this.tunnel ? { tunnels: { open: (socket, signal, access) => this.tunnels!.open(socket, signal, access), status: () => this.tunnel?.status() } } : {}),
    }, authority));
    try {
      return await HostMesh.start(this.directory, { served, ...options, sessions }, { ...(this.options.onMeshAddress ? { onAddress: this.options.onMeshAddress } : {}) });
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
