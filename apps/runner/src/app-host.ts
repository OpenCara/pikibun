import { parseArgs } from "node:util";
import { z } from "zod";
import { createConnector, type LocalConnector } from "./connector.js";
import { diskNotice } from "./disk-encryption.js";
import { SERVING, hostNotice, assertConnectorPlatform, assertPrerequisites, hostIsolation, loadConnectorModels, npmPrerequisite, pythonVenvPrerequisite, appUnsandboxedWarning, verifySandboxIsolation, isolationMessage, type HostIsolation } from "./connect-setup.js";
import { stdioTransport, type Transport } from "./app-host-transport.js";
import { HOST_FEATURES, type HostError, type HostErrorCode, type HostEvent, type HostIdentity, type HostInspection, type HostRequest, type HostState } from "../../../packages/shared/src/app-host-protocol.js";
import { RunnerLeaseBusyError } from "./lease.js";
import { buildVersion } from "../../../packages/shared/src/version.js";
import { AnotherPerson, hostIdentity, meshAnnouncer, meshRelays } from "./mesh/host.js";
import { meshDiscovery } from "./mesh/nearby.js";
import { ConnectorSetupError } from "./protocol.js";
import { hostStateDir } from "./host-check.js";
import { meshLimits } from "../../../packages/shared/src/mesh.js";
import { LoginError, LoginSession, loginProviders, piLogin, runLogin } from "./pi-login.js";
import { DEFAULT_WINDOWS_LIMITS, windowsRuntimeDirectory, type SandboxBackendConfig } from "./sandbox-backend.js";

class HostFailure extends ConnectorSetupError {
  constructor(readonly code: HostErrorCode, message: string) { super(message); }
}

const requestId = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const developmentOptions = { allowFaux: z.boolean().optional() };
const isolationOptions = { experimentalSandbox: z.boolean().optional() };
type Start = Extract<HostRequest, { type: "start" }>;
const hostRequestSchema: z.ZodType<HostRequest> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("inspect"), id: requestId, ...isolationOptions, ...developmentOptions }).strict(),
  z.object({
    type: z.literal("start"), id: requestId, enrol: z.string().min(1).max(meshLimits.addressBytes * 2).optional(),
    name: z.string().min(1).max(100).regex(/^[^\u0000-\u001f\u007f]+$/).optional(), unsandboxedConsent: z.boolean().optional(),
    models: z.array(z.object({ provider: z.string().min(1).max(128), modelId: z.string().min(1).max(256) }).strict()).min(1).max(200).optional(),
    relays: z.union([z.literal("public"), z.literal("none"), z.array(z.string().min(1).max(meshLimits.relayUrl)).min(1).max(16)]).optional(),
    safeMode: z.boolean().optional(),
    ...isolationOptions, ...developmentOptions,
  }).strict(),
  z.object({ type: z.literal("stop"), id: requestId }).strict(),
  z.object({ type: z.literal("providers"), id: requestId }).strict(),
  z.object({ type: z.literal("login"), id: requestId, provider: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/), method: z.enum(["oauth", "api_key"]) }).strict(),
  z.object({ type: z.literal("login-answer"), id: requestId, login: requestId, prompt: requestId, value: z.string().max(8192) }).strict(),
  z.object({ type: z.literal("login-cancel"), id: requestId, login: requestId }).strict(),
]);

function hostError(error: unknown, fallback: string): HostError {
  if (error instanceof HostFailure) return { code: error.code, message: error.message };
  if (error instanceof AnotherPerson) return { code: "another-person", message: error.message };
  if (error instanceof RunnerLeaseBusyError) return { code: "lease-busy", message: "Another Pikibun host is already running from this computer's state directory, for example `pikibun connect` in a terminal. Stop it there, then start the host here." };
  if (error instanceof ConnectorSetupError) return { code: "setup", message: error.message };
  return { code: "failed", message: fallback };
}

export const SAFE_MODE = "Safe mode: only the extensions built into pikibun run. Extensions installed on this host, managed copies and cached packages stay unloaded until it starts normally again.";

let stateDir: string;
let transport: Transport<HostEvent>;
let running: { connector: LocalConnector; stopRequested: boolean } | undefined;
let signingIn: { id: number; session: LoginSession } | undefined;

function emit(event: HostEvent): void { transport.send(event); }
function log(level: "info" | "warning" | "error", message: string): void { emit({ type: "log", level, message }); }
function status(state: HostState, detail: { unsandboxed?: boolean; sandbox?: HostInspection["sandbox"]; identity?: HostIdentity } = {}): void { emit({ type: "status", state, ...detail }); }

function isolation(experimentalSandbox = false): Promise<HostIsolation> {
  assertConnectorPlatform({ experimentalSandbox: experimentalSandbox && process.platform !== "linux" });
  return hostIsolation(experimentalSandbox ? { stateDir } : undefined);
}

function sandboxBackend(chosen: HostIsolation): SandboxBackendConfig | undefined {
  if (chosen.mode !== "sandboxed") return undefined;
  if (chosen.sandbox === "seatbelt") return { kind: "seatbelt" };
  if (chosen.sandbox === "windows") return { kind: "windows", runtime: windowsRuntimeDirectory(stateDir), limits: DEFAULT_WINDOWS_LIMITS };
  return undefined;
}

async function inspect(allowFaux = false, experimentalSandbox = false): Promise<HostInspection> {
  let chosen: HostIsolation;
  try { chosen = await isolation(experimentalSandbox); }
  catch (error) {
    return { platform: process.platform, stateDir, unsupported: hostError(error, "This computer cannot run the Pikibun host.").message, mode: "unsandboxed", prerequisites: [], models: [] };
  }
  const { mode, sandbox, sandboxPrerequisites, prerequisites } = chosen;
  const inspection: HostInspection = { platform: process.platform, stateDir, mode, prerequisites: [...prerequisites, npmPrerequisite(), ...[pythonVenvPrerequisite()].filter(item => item !== undefined)], models: [] };
  if (sandbox) inspection.sandbox = sandbox;
  if (sandboxPrerequisites) inspection.sandboxPrerequisites = sandboxPrerequisites;
  if (mode === "unsandboxed") inspection.unsandboxedWarning = appUnsandboxedWarning();
  try { assertPrerequisites(prerequisites, mode === "unsandboxed", ""); }
  catch (error) { inspection.prerequisitesError = hostError(error, "Prerequisites could not be checked.").message; }
  try {
    const identity = await hostIdentity(stateDir);
    if (identity) inspection.identity = identity;
  } catch (error) { inspection.identityError = hostError(error, "This host's key and logs could not be read.").message; }
  try { inspection.models = await (await loadConnectorModels({ allowFaux })).manifest(); }
  catch (error) { inspection.modelsError = hostError(error, "Pi's models could not be loaded. Check Pi's configuration on this computer; catalogs over 200 models need enabledModels in Pi's settings.json.").message; }
  return inspection;
}

async function start(request: Start): Promise<void> {
  if (running) throw new HostFailure("already-running", "The host is already running.");
  let chosen: HostIsolation;
  try { chosen = await isolation(request.experimentalSandbox); }
  catch (error) { throw new HostFailure("unsupported", hostError(error, "This computer cannot run the Pikibun host.").message); }
  const { mode, prerequisites } = chosen;
  const unsandboxed = mode === "unsandboxed";
  const backend = sandboxBackend(chosen);
  const sandbox = unsandboxed ? undefined : chosen.sandbox;
  if (unsandboxed && request.unsandboxedConsent !== true) throw new HostFailure("consent-required", "This computer has no isolated sandbox: running the host needs your consent to run agent work directly on it.");
  assertPrerequisites(prerequisites, unsandboxed, "");
  const localModels = await loadConnectorModels({ allowFaux: request.allowFaux, models: request.models });
  if (running) throw new HostFailure("already-running", "The host is already running.");
  const relays = meshRelays(request.relays === undefined ? undefined : typeof request.relays === "string" ? [request.relays] : request.relays, undefined, line => log("warning", line));
  const verified = !unsandboxed && !backend ? await verifySandboxIsolation() : undefined;
  const connector = createConnector({
    dataDir: stateDir, localModels, unsandboxed, sessionsLeaveSandbox: unsandboxed, ...(backend ? { sandboxBackend: backend } : {}),
    allowFaux: request.allowFaux, ...(request.safeMode ? { builtinExtensionsOnly: true } : {}),
    mesh: { relays, nearby: meshDiscovery(), ...(request.enrol !== undefined ? { enrol: request.enrol } : {}), ...(request.name?.trim() ? { name: request.name.trim() } : {}) }, onMeshAddress: meshAnnouncer(line => log("info", line), relays, stateDir),
    onStatus: state => {
      if (running?.connector !== connector || state !== "stopped") return;
      const expected = running.stopRequested;
      running = undefined;
      status("stopped");
      if (!expected) emit({ type: "failed", error: { code: "failed", message: "The host stopped unexpectedly: it lost its lock on its state directory. Start it again." } });
    },
    onWarning: () => log("warning", "Some resource domains are unavailable; commands stay limited to the sessions that may run them without limits."),
  });
  const current = { connector, stopRequested: false };
  running = current;
  status("starting", { unsandboxed, ...(sandbox ? { sandbox } : {}) });
  log("info", unsandboxed
    ? "Running unsandboxed: commands execute directly on this machine."
    : backend ? `Experimental ${backend.kind === "seatbelt" ? "macOS (Seatbelt)" : "Windows (process container)"} sandbox: not yet verified; report what breaks.`
    : isolationMessage(verified));
  if (request.safeMode) log("warning", SAFE_MODE);
  log("info", SERVING);
  void connector.start().then(
    async () => {
      if (running?.connector !== connector || current.stopRequested) return;
      const identity = await hostIdentity(stateDir).catch(() => undefined);
      status("connected", { unsandboxed, ...(sandbox ? { sandbox } : {}), ...(identity ? { identity } : {}) });
      if (connector.mesh) log("info", await hostNotice(connector.mesh).catch(() => "It is running."));
      void diskNotice(stateDir).then(warning => { if (warning && running?.connector === connector) log("warning", warning); }, () => {});
    },
    async (error: unknown) => {
      if (current.stopRequested) return;
      current.stopRequested = true;
      emit({ type: "failed", error: hostError(error, "The host failed to start. Check this computer's Pi configuration and prerequisites.") });
      await connector.stop().catch(() => {});
    },
  );
}

async function stop(): Promise<void> {
  const current = running;
  if (!current) return;
  current.stopRequested = true;
  status("stopping");
  await current.connector.stop();
}

async function login(id: number, provider: string, method: "oauth" | "api_key"): Promise<void> {
  if (signingIn) throw new HostFailure("busy", "Another sign-in is under way: finish or cancel it first.");
  const session = new LoginSession(event => emit({ type: "login", login: id, event }));
  signingIn = { id, session };
  try {
    const pi = await piLogin();
    await runLogin({ runtime: pi.runtime, provider, method, session, deviceId: pi.deviceId });
    log("info", "Pi signed in to a provider on this computer. Its models are offered from the host's next start.");
  } catch (error) {
    if (error instanceof LoginError) throw new HostFailure(error.cancelled ? "cancelled" : "failed", error.message);
    throw new HostFailure("failed", "Sign-in failed. Check this computer's network and Pi's configuration, then try again.");
  } finally {
    if (signingIn?.session === session) signingIn = undefined;
  }
}

async function handle(request: HostRequest): Promise<void> {
  try {
    if (request.type === "providers") {
      let providers;
      try { providers = await loginProviders((await piLogin()).runtime); }
      catch { throw new HostFailure("failed", "Pi's providers could not be read. Check Pi's configuration on this computer."); }
      emit({ type: "result", id: request.id, ok: true, providers });
    } else if (request.type === "login") {
      await login(request.id, request.provider, request.method);
      emit({ type: "result", id: request.id, ok: true });
    } else if (request.type === "login-answer" || request.type === "login-cancel") {
      const current = signingIn?.id === request.login ? signingIn.session : undefined;
      if (!current) throw new HostFailure("not-running", "That sign-in has ended.");
      if (request.type === "login-cancel") current.cancel();
      else if (!current.answer(request.prompt, request.value)) throw new HostFailure("not-running", "That question has been answered or has closed.");
      emit({ type: "result", id: request.id, ok: true });
    } else if (request.type === "inspect") {
      emit({ type: "result", id: request.id, ok: true, inspection: await inspect(request.allowFaux, request.experimentalSandbox) });
    } else {
      await (request.type === "start" ? start(request) : stop());
      emit({ type: "result", id: request.id, ok: true });
    }
  } catch (error) {
    emit({ type: "result", id: request.id, ok: false, error: hostError(error, request.type === "stop" ? "The host did not stop cleanly."
      : request.type.startsWith("login") || request.type === "providers" ? "Sign-in failed." : "The host could not start. Check this computer's Pi configuration and prerequisites.") });
  }
}

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  signingIn?.session.cancel();
  await stop().catch(() => {});
  process.exit(0);
}

export function runAppHost(args: string[]): void {
  if (transport) throw new Error("The host is already running in this process.");
  const { values } = parseArgs({ args, strict: true, allowPositionals: false, options: { "state-dir": { type: "string" }, stdio: { type: "boolean" } } });
  if (!values.stdio) throw new Error("The host speaks only over --stdio.");
  stateDir = hostStateDir(values["state-dir"]);
  transport = stdioTransport<HostEvent>();
  transport.onMessage(value => {
    const request = hostRequestSchema.safeParse(value);
    if (request.success) { void handle(request.data); return; }
    const id = value && typeof value === "object" && "id" in value && typeof value.id === "number" && Number.isSafeInteger(value.id) && value.id >= 0 ? value.id : undefined;
    if (id === undefined) log("error", "Ignored a malformed host request.");
    else emit({ type: "result", id, ok: false, error: { code: "invalid-request", message: "The host refused a malformed request." } });
  });
  transport.onClose(() => { void shutdown(); });
  process.once("SIGTERM", () => { void shutdown(); });
  process.once("SIGINT", () => { void shutdown(); });
  emit({ type: "ready", ...(buildVersion ? { version: buildVersion } : {}), features: [...HOST_FEATURES] });
}
