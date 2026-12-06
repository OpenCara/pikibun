import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { createConnector } from "./connector.js";
import { diskNotice } from "./disk-encryption.js";
import { SERVING, hostNotice, assertConnectorPlatform, assertPrerequisites, checkPrerequisites, defaultStateDir, loadConnectorModels, unsandboxedWarning, verifySandboxIsolation, isolationMessage } from "./connect-setup.js";
import { ConnectorSetupError } from "./protocol.js";
import { meshAnnouncer, meshRelays } from "./mesh/host.js";
import { meshDiscovery } from "./mesh/nearby.js";
import { IROH_RELAY_INSTALL, relayPlan, type RelayServeOptions } from "./mesh/relay.js";
import type { ResourceConfig } from "./resources.js";
import { DEFAULT_WINDOWS_LIMITS, validWindowsLimits, windowsRuntimeDirectory, type SandboxBackendConfig } from "./sandbox-backend.js";

const HELP = `Usage: pikibun connect

Run this machine as a Pikibun host. It opens its endpoint in Pikibun's peer-to-peer
network, which other hosts and apps reach it at, keeps your identity's and your
workspaces' logs, and runs the sessions its peers ask it for (see "pikibun mesh --help").

It asks no Pikibun server anything, and needs none. Its first start makes it an identity
of its own; "pikibun mesh join CODE" makes it a device of one you have, or a member of a
workspace.

Options:
  --unsafe-no-sandbox      Run agent work directly on this machine without isolation
                           (macOS, Windows, or Linux without bubblewrap); asks for confirmation
  --sessions-leave-sandbox With --unsafe-no-sandbox, also open the sessions here that last
                           ran in a sandbox: they then run directly on this machine too.
                           Without it they are refused
  --experimental-sandbox   macOS and native Windows: run sessions in this platform's own
                           sandbox (macOS Seatbelt; Windows 11 process containers through
                           Microsoft's MXC SDK). Experimental and not yet verified; see
                           docs/design/windows-sandbox.md
  --help                   Show this help without reading Pi configuration

This machine's own setup, when the defaults don't fit:
  --state-dir PATH         This host's private state (default ~/.local/share/pikibun/connector)
  --relay URL              A relay other peers reach this host through where there is
                           no direct path: an https:// address, or http:// for a relay
                           without a certificate (repeatable; "none" for no relay,
                           "iroh" for iroh's public relays alone). Default:
                           PIKIBUN_MESH_RELAYS, else iroh's public relays. Pikibun's
                           private relay is --relay https://relay.pikibun.com, for
                           the workspaces its administrator shares it with
  --no-discovery           Don't answer the devices on this computer's networks (LAN,
                           Tailscale, ZeroTier) that look for hosts. By default this
                           host answers them on TCP port 47474 (or the next free of
                           47475 to 47477), with its device key, name and address,
                           to addresses of private networks only. Also
                           PIKIBUN_MESH_DISCOVERY=off
  --bind ADDRESS           The address and port its endpoint listens on (default: any
                           address, on a port the system picks)

Serving a relay of its own, on a computer with a public address (docs/relays.md):
  --serve-relay URL        Run iroh's relay beside this host, at the address peers reach
                           it at: https://NAME with a certificate (TCP 80 and 443, and
                           UDP 7842 for its address discovery), or http://ADDRESS:PORT
                           without one. This host uses it first, so its address names it
  --relay-contact EMAIL    Have Let's Encrypt certify the relay's name, with this contact
  --relay-cert FILE        Or give its certificate (PEM, the chain), and with it
  --relay-key FILE         its private key (PEM); both are read again as they change
  --relay-access WHO       members (default): only the devices of this host's person and
                           of its workspaces' members, and anyone while a code this host
                           made is unused; everyone: any peer. A browser connects through
                           a relay only where it is open to everyone
  --iroh-relay PATH        iroh's relay binary (default: IROH_RELAY, else iroh-relay on
                           PATH). Install it: ${IROH_RELAY_INSTALL}
  --pi-agent-dir PATH      Pi config/auth directory (default: Pi's own getAgentDir())
  --model PROVIDER/MODEL   Offer this configured local model (repeatable); without it,
                           the models matched by enabledModels in Pi's settings.json are
                           offered, or every authenticated Pi model when that is unset
  --resources PATH         Operator-provisioned resource configuration JSON (cgroup v2
                           limits that let bash run in every session)
  --memory-limit MIB       Windows sandbox: memory for each sandboxed step's processes (4096)
  --process-limit N        Windows sandbox: processes per step (256)
  --cpu-limit PERCENT      Windows sandbox: share of this machine's CPU per step (50)
  --no-remote-installs     Never fetch an extension a workspace asks for; install them
                           here with "pikibun extensions" instead
  --no-managed-extensions  Run Pikibun's own extensions (piki:pr-flow, ...) only from the
                           copies built into this host. By default sandboxed hosts run
                           the version Pikibun pins, installed from npm, with the built-in
                           copies as the fallback (--managed-extensions turns that on elsewhere)
  --no-auto-cache-extensions
                           Don't fetch locked npm: workspace extensions on demand. By default
                           Linux and macOS sandboxed hosts fetch and verify them into a shared
                           cache and run them only inside each session's sandbox
  --no-extension-models    Never load an extension's model providers into this host,
                           whatever its settings mark as providing models
  --no-extension-model-calls
                           Never let an extension call your models. Pikibun's own prompt
                           audit still audits with a model

Development:
  --allow-test-shell         Fixture shell opt-in; requires --allow-faux

Linux or WSL2 with working bubblewrap, Python 3, Git and flock is required for the
isolated sandbox. On native Windows run this command inside WSL2, or try
--experimental-sandbox (Windows 11 24H2 or later with the October 2026 update, Git
for Windows, busybox-w32 and Microsoft's MXC SDK; it checks each and says what to do). On macOS,
--experimental-sandbox needs the developer tools (xcode-select --install); its shell
commands have no hard memory limits, so only you can let them run, in your own sessions.
--unsafe-no-sandbox needs only Git on PATH, but commands then run as your
user with access to your files, credentials and network, and no resource limits.
Your tokens for Git hosts are kept by this host ("pikibun mesh credential"): it adds them
to a session's requests itself, and the sandbox never sees them.
Commands in everyone's sessions (what git, node, python and the other program tools
run) additionally require verified per-session aggregate cgroups and a bounded private
filesystem; --resources does not provision these. Missing resource limits never run
anything on the host itself.
Pi model/auth configuration is used locally, including Pi's OAuth refresh. Provider
credentials, private history and personal Pi extensions are not uploaded or shared: sessions
run only the extensions installed with "pikibun extensions" or fetched for their workspace,
in a process of their own: in the session's sandbox on Linux and macOS, and as
this machine's user elsewhere.
Catalogs over 200 models need enabledModels in Pi's settings or --model. Restart to reload config.
`;

export async function resourceConfig(path: string): Promise<ResourceConfig> {
  const raw: unknown = JSON.parse(await readFile(resolve(path), "utf8"));
  if (!raw || typeof raw !== "object") throw new Error("Invalid resource configuration");
  const value = raw as Record<string, unknown>;
  const numeric = ["cpuQuotaMicros", "cpuPeriodMicros", "memoryMaxBytes", "pidsMax", "writableMaxBytes", "writableMaxInodes"] as const;
  if (Object.keys(value).some(key => !["cgroupRoot", "controlRoot", ...numeric].includes(key))
    || typeof value.cgroupRoot !== "string" || !value.cgroupRoot.startsWith("/")
    || typeof value.controlRoot !== "string" || !value.controlRoot.startsWith("/")
    || numeric.some(key => !Number.isSafeInteger(value[key]) || Number(value[key]) < 1)) throw new Error("Invalid resource configuration");
  return {
    cgroupRoot: value.cgroupRoot, controlRoot: value.controlRoot,
    cpuQuotaMicros: Number(value.cpuQuotaMicros), cpuPeriodMicros: Number(value.cpuPeriodMicros),
    memoryMaxBytes: Number(value.memoryMaxBytes), pidsMax: Number(value.pidsMax),
    writableMaxBytes: Number(value.writableMaxBytes), writableMaxInodes: Number(value.writableMaxInodes),
  };
}

function experimentalBackend(dataDir: string, values: { "memory-limit"?: string; "process-limit"?: string; "cpu-limit"?: string }): SandboxBackendConfig {
  if (process.platform === "darwin") return { kind: "seatbelt" };
  const number = (value: string | undefined, name: string, fallback: number) => {
    if (value === undefined) return fallback;
    if (!/^\d{1,9}$/.test(value)) throw new ConnectorSetupError(`--${name} must be a whole number.`);
    return Number(value);
  };
  try {
    return { kind: "windows", runtime: windowsRuntimeDirectory(dataDir), limits: validWindowsLimits({
      memoryBytes: number(values["memory-limit"], "memory-limit", DEFAULT_WINDOWS_LIMITS.memoryBytes / 1024 ** 2) * 1024 ** 2,
      processes: number(values["process-limit"], "process-limit", DEFAULT_WINDOWS_LIMITS.processes),
      cpuPercent: number(values["cpu-limit"], "cpu-limit", DEFAULT_WINDOWS_LIMITS.cpuPercent),
    }) };
  } catch (error) {
    throw error instanceof ConnectorSetupError ? error : new ConnectorSetupError(error instanceof Error ? `${error.message}.` : "Invalid Windows sandbox limits.");
  }
}

export function servedRelay(values: { "serve-relay"?: string; "relay-contact"?: string; "relay-cert"?: string; "relay-key"?: string; "relay-access"?: string; "iroh-relay"?: string }): RelayServeOptions | undefined {
  const url = values["serve-relay"];
  if (url === undefined) {
    const stray = (["relay-contact", "relay-cert", "relay-key", "relay-access", "iroh-relay"] as const).filter(name => values[name] !== undefined);
    if (stray.length) throw new ConnectorSetupError(`${stray.map(name => `--${name}`).join(", ")} ${stray.length === 1 ? "goes" : "go"} with --serve-relay.`);
    return undefined;
  }
  const access = values["relay-access"];
  if (access !== undefined && access !== "members" && access !== "everyone") throw new ConnectorSetupError("--relay-access is members or everyone.");
  if ((values["relay-cert"] === undefined) !== (values["relay-key"] === undefined)) throw new ConnectorSetupError("--relay-cert and --relay-key go together: the certificate and its private key.");
  const options: RelayServeOptions = {
    url, ...(access ? { access } : {}), ...(values["iroh-relay"] ? { binary: values["iroh-relay"] } : {}),
    ...(values["relay-contact"] !== undefined ? { contact: values["relay-contact"] } : {}),
    ...(values["relay-cert"] !== undefined ? { certificate: { cert: resolve(values["relay-cert"]), key: resolve(values["relay-key"]!) } } : {}),
  };
  relayPlan(options);
  return options;
}

export async function confirmUnsandboxed(): Promise<void> {
  process.stderr.write(unsandboxedWarning());
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    process.stderr.write("Non-interactive terminal: --unsafe-no-sandbox is taken as your consent.\n");
    return;
  }
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  prompt.on("SIGINT", () => prompt.close());
  try {
    const answer = await prompt.question('Type "unsandboxed" to continue: ').catch(() => "");
    if (answer.trim() !== "unsandboxed") throw new ConnectorSetupError("Unsandboxed mode was not confirmed; nothing was started.");
  } finally {
    prompt.close();
  }
}

export const LEAVING_SANDBOX = "Sessions here that last ran in a sandbox are opened too, and run directly on this machine from then on (--sessions-leave-sandbox).";
export const KEPT_IN_SANDBOX = "Sessions here that last ran in a sandbox are not opened: add --sessions-leave-sandbox to run them directly on this machine too.";

const GONE_OPTIONS = ["server", "pairing-id", "force", "identity-dir", "allow-insecure-loopback", "build-caches", "git-credentials", "repo-cache", "repo-cache-scope"] as const;

export function goneOptionsNotice(given: readonly string[]): string {
  if (!given.length) return "";
  const pairing = given.some(name => ["server", "pairing-id", "force"].includes(name));
  return `${given.map(name => `--${name}`).join(", ")} ${given.length === 1 ? "is" : "are"} gone with the Pikibun server.`
    + (pairing ? " A host pairs with nothing now: it serves Pikibun's peer-to-peer network, and \"pikibun mesh join CODE\" makes it a device of an identity you have." : "") + "\n";
}

export async function connectMain(args = process.argv.slice(2)): Promise<void> {
  const { values } = parseArgs({ args, strict: true, allowPositionals: false, options: {
    help: { type: "boolean" }, server: { type: "string" }, "pairing-id": { type: "string" }, force: { type: "boolean" },
    "state-dir": { type: "string" }, "identity-dir": { type: "string" }, "pi-agent-dir": { type: "string" }, model: { type: "string", multiple: true },
    relay: { type: "string", multiple: true }, bind: { type: "string" }, "no-discovery": { type: "boolean" },
    "serve-relay": { type: "string" }, "relay-contact": { type: "string" }, "relay-cert": { type: "string" }, "relay-key": { type: "string" }, "relay-access": { type: "string" }, "iroh-relay": { type: "string" },
    resources: { type: "string" }, "build-caches": { type: "string" }, "allow-insecure-loopback": { type: "boolean" },
    "allow-faux": { type: "boolean" }, "allow-test-shell": { type: "boolean" }, "unsafe-no-sandbox": { type: "boolean" }, "sessions-leave-sandbox": { type: "boolean" }, "no-remote-installs": { type: "boolean" },
    "managed-extensions": { type: "boolean" }, "auto-cache-extensions": { type: "boolean" },
    "no-managed-extensions": { type: "boolean" }, "no-auto-cache-extensions": { type: "boolean" }, "no-extension-models": { type: "boolean" }, "no-extension-model-calls": { type: "boolean" }, "git-credentials": { type: "boolean" }, "repo-cache": { type: "boolean" }, "repo-cache-scope": { type: "string" },
    "experimental-sandbox": { type: "boolean" }, "memory-limit": { type: "string" }, "process-limit": { type: "string" }, "cpu-limit": { type: "string" },
  } });
  if (values.help) { process.stdout.write(HELP); return; }
  const gone = GONE_OPTIONS.filter(name => values[name] !== undefined);
  if (gone.some(name => ["server", "pairing-id", "force"].includes(name))) throw new ConnectorSetupError(goneOptionsNotice(gone).trimEnd());
  process.stderr.write(goneOptionsNotice(gone));
  if (values["managed-extensions"] && values["no-managed-extensions"]) throw new ConnectorSetupError("Choose one of --managed-extensions and --no-managed-extensions.");
  if (values["auto-cache-extensions"] && values["no-auto-cache-extensions"]) throw new ConnectorSetupError("Choose one of --auto-cache-extensions and --no-auto-cache-extensions.");
  if (values["managed-extensions"] && values["no-remote-installs"]) process.stderr.write("--managed-extensions is ignored with --no-remote-installs: Pikibun's own extensions run from the copies built into this connector.\n");
  if (values["auto-cache-extensions"] && values["no-remote-installs"]) process.stderr.write("--auto-cache-extensions is ignored with --no-remote-installs: install extensions on this host with pikibun extensions.\n");
  const unsandboxed = values["unsafe-no-sandbox"] === true;
  const sessionsLeaveSandbox = values["sessions-leave-sandbox"] === true;
  if (sessionsLeaveSandbox && !unsandboxed) throw new ConnectorSetupError("--sessions-leave-sandbox goes with --unsafe-no-sandbox: it lets sessions that last ran in a sandbox run without one.");
  const experimental = values["experimental-sandbox"] === true;
  if (unsandboxed && experimental) throw new ConnectorSetupError("Choose one: --experimental-sandbox runs sessions in this platform's sandbox, --unsafe-no-sandbox runs them without one.");
  assertConnectorPlatform({ unsandboxed, experimentalSandbox: experimental });
  if (process.platform === "darwin" && !unsandboxed && !experimental) {
    throw new ConnectorSetupError("macOS has no default sandbox: the isolated sandbox needs Linux or WSL2 with bubblewrap. Try macOS's own sandbox with --experimental-sandbox, or run agent work directly on this Mac with --unsafe-no-sandbox and read its warning.");
  }
  if (unsandboxed && values.resources) throw new ConnectorSetupError("--resources configures Linux sandbox limits and cannot be combined with --unsafe-no-sandbox.");
  if (experimental && values.resources) throw new ConnectorSetupError("--resources configures Linux sandbox limits; the Windows sandbox takes --memory-limit, --process-limit and --cpu-limit.");
  if ((values["memory-limit"] || values["process-limit"] || values["cpu-limit"]) && !(experimental && process.platform === "win32")) {
    throw new ConnectorSetupError("--memory-limit, --process-limit and --cpu-limit apply only to the Windows sandbox (--experimental-sandbox on Windows).");
  }
  if (values["allow-test-shell"] && !values["allow-faux"]) throw new ConnectorSetupError("--allow-test-shell requires --allow-faux.");
  const relays = meshRelays(values.relay);
  const relay = servedRelay(values);
  const dataDir = values["state-dir"] ?? defaultStateDir();
  assertPrerequisites(await checkPrerequisites(unsandboxed, experimental ? { stateDir: dataDir } : undefined), unsandboxed,
    " Without bubblewrap you can run --unsafe-no-sandbox instead; read its warning first.");
  const sandboxBackend = experimental ? experimentalBackend(dataDir, values) : undefined;
  const models = values.model?.map(reference => {
    const slash = reference.indexOf("/");
    if (slash < 1 || slash === reference.length - 1) throw new ConnectorSetupError("--model expects PROVIDER/MODEL.");
    return { provider: reference.slice(0, slash), modelId: reference.slice(slash + 1) };
  });
  const localModels = await loadConnectorModels({ allowFaux: values["allow-faux"], piAgentDir: values["pi-agent-dir"], models });
  const resources = values.resources ? await resourceConfig(values.resources) : undefined;
  if (unsandboxed) await confirmUnsandboxed();
  const isolation = !unsandboxed && !sandboxBackend ? await verifySandboxIsolation() : undefined;
  const connector = createConnector({
    dataDir, mesh: { relays, ...(values.bind ? { bind: values.bind } : {}), ...(relay ? { relay } : {}), nearby: values["no-discovery"] !== true && meshDiscovery() }, onMeshAddress: meshAnnouncer(line => { process.stderr.write(`${line}\n`); }, relays, dataDir),
    localModels, resources, unsandboxed, sessionsLeaveSandbox, ...(sandboxBackend ? { sandboxBackend } : {}),
    remoteExtensionInstalls: values["no-remote-installs"] !== true,
    ...(values["managed-extensions"] || values["no-managed-extensions"] ? { managedExtensions: values["managed-extensions"] === true } : {}),
    ...(values["auto-cache-extensions"] || values["no-auto-cache-extensions"] ? { autoCacheExtensions: values["auto-cache-extensions"] === true } : {}),
    ...(values["no-extension-models"] ? { extensionModels: false } : {}),
    ...(values["no-extension-model-calls"] ? { extensionModelCalls: false } : {}),
    allowFaux: values["allow-faux"], allowTestShell: values["allow-test-shell"],
    onStatus: status => { if (status === "stopped") process.stderr.write("The host stopped.\n"); },
    onWarning: () => { process.stderr.write("Some resource domains are unavailable; commands stay limited to the sessions that may run them without limits.\n"); },
  });
  process.stderr.write(unsandboxed
    ? `Running unsandboxed: commands execute directly on this machine.\n${sessionsLeaveSandbox ? LEAVING_SANDBOX : KEPT_IN_SANDBOX}\n`
    : sandboxBackend ? `Experimental ${sandboxBackend.kind === "seatbelt" ? "macOS (Seatbelt)" : "Windows (process container)"} sandbox: not yet verified; report what breaks.\n`
    : `${isolationMessage(isolation)}\n`);
  process.stderr.write(`${SERVING}\n`);
  const stopped = Promise.withResolvers<void>();
  const stop = () => { void connector.stop().then(() => stopped.resolve(), () => stopped.reject(new Error("The host didn't stop cleanly"))); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await connector.start();
    if (connector.mesh) process.stderr.write(`${await hostNotice(connector.mesh).catch(() => "It is running.")}\n`);
    void diskNotice(dataDir).then(warning => { if (warning) process.stderr.write(`${warning}\n`); }, () => {});
    await stopped.promise;
  }
  finally {
    process.off("SIGINT", stop); process.off("SIGTERM", stop);
    await connector.stop();
  }
}
