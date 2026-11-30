import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { createConnector, controlPlaneOrigin, LocalViewUnavailable, type LocalConnector } from "./connector.js";
import { ALONE, aloneNotice, assertConnectorPlatform, assertPrerequisites, defaultStateDir, hostIsolation, loadConnectorModels, npmPrerequisite, pythonVenvPrerequisite, savedPairing, appUnsandboxedWarning, verifySandboxIsolation, isolationMessage, type HostIsolation } from "./connect-setup.js";
import { stdioTransport, type Transport } from "./app-host-transport.js";
import { pairingCodePattern, pairingIdPattern, type HostError, type HostErrorCode, type HostEvent, type HostInspection, type HostRequest, type HostState, type StartRequest } from "../../../packages/shared/src/app-host-protocol.js";
import { RunnerLeaseBusyError } from "./lease.js";
import { buildVersion } from "../../../packages/shared/src/version.js";
import { identityDirectory } from "./identity.js";
import { meshAnnouncer, meshRelays } from "./mesh/host.js";
import { startPrivateHome, type PrivateHome } from "./private-home.js";
import { ConnectorSetupError, RunnerError } from "./protocol.js";
import { transcriptPage } from "../../../packages/shared/src/transcript-display.js";
import { LoginError, LoginSession, loginProviders, piLogin, runLogin } from "./pi-login.js";
import { DEFAULT_WINDOWS_LIMITS, windowsRuntimeDirectory, type SandboxBackendConfig } from "./sandbox-backend.js";

class HostFailure extends ConnectorSetupError {
  constructor(readonly code: HostErrorCode, message: string) { super(message); }
}

const requestId = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const sessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const revision = z.string().regex(/^[0-9a-f]{32}$/);
const entryName = z.string().regex(/^[^\u0000-\u001f\u007f]{1,300}$/);
const developmentOptions = { allowFaux: z.boolean().optional(), allowInsecureLoopback: z.boolean().optional() };
const isolationOptions = { experimentalSandbox: z.boolean().optional() };
type Start = Omit<StartRequest, "server"> & { server?: string };
type Asked = Exclude<HostRequest, StartRequest> | Start;
const hostRequestSchema: z.ZodType<Asked> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("inspect"), id: requestId, ...isolationOptions, ...developmentOptions }).strict(),
  z.object({
    type: z.literal("start"), id: requestId, server: z.string().min(1).max(2048).optional(),
    pairing: z.object({ id: z.string().regex(pairingIdPattern), code: z.string().regex(pairingCodePattern) }).strict().optional(),
    replacePairing: z.boolean().optional(), unsandboxedConsent: z.boolean().optional(),
    models: z.array(z.object({ provider: z.string().min(1).max(128), modelId: z.string().min(1).max(256) }).strict()).min(1).max(200).optional(),
    ...isolationOptions, ...developmentOptions,
  }).strict(),
  z.object({ type: z.literal("stop"), id: requestId }).strict(),
  z.object({ type: z.literal("providers"), id: requestId }).strict(),
  z.object({ type: z.literal("login"), id: requestId, provider: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/), method: z.enum(["oauth", "api_key"]) }).strict(),
  z.object({ type: z.literal("login-answer"), id: requestId, login: requestId, prompt: requestId, value: z.string().max(8192) }).strict(),
  z.object({ type: z.literal("login-cancel"), id: requestId, login: requestId }).strict(),
  z.object({ type: z.literal("view"), id: requestId, sessionId, since: revision.optional(), brief: z.boolean().optional() }).strict(),
  z.object({
    type: z.literal("entries"), id: requestId, sessionId, conversation: entryName, before: entryName,
    limit: z.number().int().min(1).max(transcriptPage.max), brief: z.boolean().optional(),
  }).strict(),
]);

function hostError(error: unknown, fallback: string): HostError {
  if (error instanceof HostFailure) return { code: error.code, message: error.message };
  if (error instanceof LocalViewUnavailable) return { code: "not-running", message: error.message };
  if (error instanceof RunnerError && error.status === 404) return { code: "not-found", message: "This host has no such session." };
  if (error instanceof RunnerLeaseBusyError) return { code: "lease-busy", message: "Another Pikibun connector is already running with this computer's pairing, for example `pikibun connect` in a terminal. Stop it there, then start the host here." };
  if (error instanceof ConnectorSetupError) return { code: "setup", message: error.message };
  return { code: "failed", message: fallback };
}

let stateDir: string;
let identityDir: string;
let transport: Transport<HostEvent>;
let running: { connector: LocalConnector; stopRequested: boolean } | undefined;
let privateHome: PrivateHome | undefined;
let signingIn: { id: number; session: LoginSession } | undefined;

function emit(event: HostEvent): void { transport.send(event); }
function log(level: "info" | "warning" | "error", message: string): void { emit({ type: "log", level, message }); }
function status(state: HostState, detail: { server?: string; unsandboxed?: boolean; sandbox?: HostInspection["sandbox"]; connectorId?: string } = {}): void { emit({ type: "status", state, ...detail }); }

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

async function inspect(allowFaux = false, allowInsecureLoopback = false, experimentalSandbox = false): Promise<HostInspection> {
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
  try { inspection.pairedServer = await savedPairing(stateDir, allowInsecureLoopback); }
  catch (error) { inspection.pairingError = hostError(error, "This computer's saved pairing could not be read.").message; }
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
  let asked: string | undefined;
  try { asked = request.server === undefined ? undefined : controlPlaneOrigin(request.server, request.allowInsecureLoopback); }
  catch { throw new HostFailure("setup", "The server must be an HTTPS origin such as https://pikibun.com."); }
  if (asked === undefined && request.pairing) throw new HostFailure("setup", "A pairing code is a Pikibun server's: name the server it is from.");
  const localModels = await loadConnectorModels({ allowFaux: request.allowFaux, models: request.models });
  const replace = request.pairing !== undefined && request.replacePairing === true;
  const paired = replace ? undefined : await savedPairing(stateDir, request.allowInsecureLoopback);
  if (asked !== undefined && !request.pairing && !paired) throw new HostFailure("not-paired", "This computer is not paired yet. In Pikibun, open Settings › Hosts, create a pairing code, then enter its pairing ID and code here.");
  if (request.pairing && paired) throw new HostFailure("already-paired", "This computer is already paired. Choose \"Replace existing pairing\" to pair it again, or start without a new code to keep using it.");
  if (asked !== undefined && paired && paired !== asked) throw new HostFailure("server-mismatch", `This computer is paired with ${paired}, not ${asked}. Pair it again with a code from ${asked}, or switch the server back in Settings.`);
  if (running) throw new HostFailure("already-running", "The host is already running.");
  const server = asked ?? paired;
  const served = server === undefined ? {} : { server };
  const pairing = request.pairing && { id: request.pairing.id, code: request.pairing.code };
  const relays = meshRelays();
  const verified = !unsandboxed && !backend ? await verifySandboxIsolation() : undefined;
  const capabilities = { platform: process.platform, sandbox: verified?.ok === true, productionShell: false };
  if (server !== undefined) privateHome ??= startPrivateHome({ localModels, unsandboxed, sessionsLeaveSandbox: unsandboxed, ...(backend ? { sandboxBackend: backend } : {}), identityDir, allowFaux: request.allowFaux, capabilities });
  const connector = createConnector({
    dataDir: stateDir, identityDir, ...served, pairing, replacePairing: replace, localModels, unsandboxed, sessionsLeaveSandbox: unsandboxed, ...(backend ? { sandboxBackend: backend } : {}),
    allowInsecureLoopback: request.allowInsecureLoopback, allowFaux: request.allowFaux, ...(privateHome ? { privateHome } : {}),
    capabilities, mesh: { relays }, onMeshAddress: meshAnnouncer(line => log("info", line), relays, stateDir),
    onStatus: state => {
      if (running?.connector !== connector) return;
      if (state !== "stopped") {
        const connectorId = state === "connected" ? connector.connectorId : undefined;
        status(state, { ...served, unsandboxed, ...(sandbox ? { sandbox } : {}), ...(connectorId ? { connectorId } : {}) });
        return;
      }
      const expected = running.stopRequested;
      running = undefined;
      status("stopped");
      if (!expected) emit({ type: "failed", error: { code: "failed", message: "The host stopped unexpectedly: it lost its lock on this computer's pairing. Start it again." } });
    },
    onWarning: (warning, detail) => log("warning", warning === "identity-unavailable" ? `Your identity couldn't be read or made (${detail}), so this host's private sessions aren't portable until it can.` : "Some resource domains are unavailable; commands stay limited to the sessions that may run them without limits."),
  });
  const current = { connector, stopRequested: false };
  running = current;
  status("starting", { ...served, unsandboxed, ...(sandbox ? { sandbox } : {}) });
  log("info", unsandboxed
    ? "Running unsandboxed: commands execute directly on this machine."
    : backend ? `Experimental ${backend.kind === "seatbelt" ? "macOS (Seatbelt)" : "Windows (process container)"} sandbox: not yet verified; report what breaks.`
    : isolationMessage(verified));
  log("info", server === undefined ? ALONE : "Host configuration (command time limit, GPU, Git credentials, repository cache) is set in Pikibun: Settings › Hosts › this host.");
  void connector.start().then(
    async () => {
      if (server !== undefined) return log("info", `Connected to ${server}.`);
      if (running?.connector !== connector || current.stopRequested) return;
      status("connected", { unsandboxed, ...(sandbox ? { sandbox } : {}) });
      if (connector.mesh) log("info", await aloneNotice(connector.mesh).catch(() => "It is running."));
    },
    async (error: unknown) => {
      if (current.stopRequested) return;
      current.stopRequested = true;
      emit({ type: "failed", error: hostError(error, "The host failed to start. Check this computer's pairing, Pi configuration and prerequisites.") });
      await connector.stop().catch(() => {});
    },
  ).finally(() => { if (pairing) pairing.code = ""; });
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

async function handle(request: Asked): Promise<void> {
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
    } else if (request.type === "view" || request.type === "entries") {
      if (!running) throw new HostFailure("not-running", "The host isn't running.");
      const { sessionId: id, brief } = request;
      if (request.type === "view") {
        const view = await running.connector.localView(id, { ...(request.since ? { since: request.since } : {}), ...(brief ? { brief } : {}) });
        emit({ type: "result", id: request.id, ok: true, view });
      } else {
        const page = await running.connector.localEntries(id, { conversation: request.conversation, before: request.before, limit: request.limit, ...(brief ? { brief } : {}) });
        emit({ type: "result", id: request.id, ok: true, page });
      }
    } else if (request.type === "inspect") {
      emit({ type: "result", id: request.id, ok: true, inspection: await inspect(request.allowFaux, request.allowInsecureLoopback, request.experimentalSandbox) });
    } else {
      await (request.type === "start" ? start(request) : stop());
      emit({ type: "result", id: request.id, ok: true });
    }
  } catch (error) {
    emit({ type: "result", id: request.id, ok: false, error: hostError(error, request.type === "stop" ? "The host did not stop cleanly."
      : request.type === "view" || request.type === "entries" ? "The host could not read the session." : request.type.startsWith("login") || request.type === "providers" ? "Sign-in failed." : "The host could not start. Check this computer's pairing, Pi configuration and prerequisites.") });
  }
}

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  signingIn?.session.cancel();
  await stop().catch(() => {});
  await privateHome?.stop().catch(() => {});
  process.exit(0);
}

export function runAppHost(args: string[]): void {
  if (transport) throw new Error("The host is already running in this process.");
  const { values } = parseArgs({ args, strict: true, allowPositionals: false, options: { "state-dir": { type: "string" }, "identity-dir": { type: "string" }, stdio: { type: "boolean" } } });
  if (!values.stdio) throw new Error("The host speaks only over --stdio.");
  const givenStateDir = values["state-dir"];
  stateDir = givenStateDir === undefined ? defaultStateDir() : givenStateDir.startsWith("~/") ? join(homedir(), givenStateDir.slice(2)) : givenStateDir;
  identityDir = identityDirectory(values["identity-dir"]);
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
  emit({ type: "ready", ...(buildVersion ? { version: buildVersion } : {}) });
}
