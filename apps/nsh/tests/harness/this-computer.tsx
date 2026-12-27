import { host as embedder, mount, signal, Text, View } from "nsh";
import type { HostInspection, LoginProvider } from "../../../../packages/shared/src/app-host-protocol";
import {
  appCliFolder, checkCommandUpdates, commandAutoChecking, installCommand, localHosts, nativeEnvironment, resumeThisComputer, setAppIdentity, setCommandUpdate, setHostLauncher, setInstaller, setSupervision, setWslLister, thisComputerDevices,
  wslInstallCommand, type HostLink, type HostTarget, type InstallRun,
} from "../../src/lib/this-computer";
import { Button } from "../../src/ui";
import { LocalHostsPanel } from "../../src/settings/ThisComputer";
import type { PageRoute } from "../../src/lib/page";
import { HomeCommandUpdate } from "../../src/components/CommandUpdate";

const params = embedder.params as {
  command?: unknown; wslCommand?: unknown; enrolled?: unknown; piSignedIn?: unknown; deviceCode?: unknown; npm?: unknown; npmMs?: unknown; appVersion?: unknown; person?: unknown;
  ownCopy?: unknown; enrolledDirs?: unknown; distros?: unknown; id?: unknown; wslSandbox?: unknown; cliVersion?: unknown; reports?: unknown; probes?: unknown; latest?: unknown; unreadable?: unknown;
  routes?: unknown; provenance?: unknown; check?: unknown; crashVersion?: unknown; brokenVersion?: unknown; crashStarts?: unknown; crashSafe?: unknown; noSafeMode?: unknown; stayMs?: unknown;
};
const number = (value: unknown, fallback: number) => (typeof value === "number" ? value : fallback);
setSupervision({ startMs: 3000, stayMs: number(params.stayMs, 50), restartMs: 20 });
let crashesLeft = number(params.crashStarts, 0);
const MINE = "person-ada";
const mine = params.person === null ? undefined : typeof params.person === "string" ? params.person : MINE;
let command = String(params.command ?? "ok");
let wslCommandState = String(params.wslCommand ?? "ok");
const npm = String(params.npm ?? "ok");
const npmMs = typeof params.npmMs === "number" ? params.npmMs : 5;
const LATEST = "0.10.0";
let ownCopy: string | null = typeof params.ownCopy === "string" ? params.ownCopy : null;
const cliVersion = typeof params.cliVersion === "string" ? params.cliVersion : undefined;
let reports = typeof params.reports === "string" ? params.reports : undefined;
const probes = typeof params.probes === "string" ? params.probes : null;
const latest = typeof params.latest === "string" ? params.latest : undefined;
let distros: string[] | null = params.distros === null ? null : Array.isArray(params.distros) ? params.distros as string[] : ["Ubuntu"];
setWslLister(async () => distros);
const sent = signal<string[]>([]);
if (typeof params.appVersion === "string" || cliVersion || latest) {
  setCommandUpdate({ appVersion: typeof params.appVersion === "string" ? params.appVersion : "dev", ownCopy: async () => {
    if (ownCopy === "unreadable") throw new Error("filesystem read of `cli/node_modules/pikibun/package.json` is not granted by capabilities.fs.read");
    return ownCopy;
  }, ...(cliVersion ? { cliVersion, commandVersion: async () => { sent.update(list => [...list, "pikibun --version"]); return probes; } } : {}),
  ...(latest ? { latest: async () => {
    sent.update(list => [...list, "npm latest"]);
    if (latest === "offline") throw new Error("fetch failed");
    return latest;
  }, provenance: async (version: string) => {
    sent.update(list => [...list, `npm provenance ${version}`]);
    if (params.provenance === "offline") throw new Error("fetch failed");
    return typeof params.provenance === "string" ? params.provenance : null;
  }, check: async (target: HostTarget, version: string, stateDirs: readonly (string | undefined)[]) => {
    sent.update(list => [...list, `check ${wslPlace(target) ? `${wslPlace(target)} ` : ""}pikibun@${version} ${stateDirs.map(dir => dir ?? "<default>").join(",") || "<none>"}`]);
    return params.check === "broken" ? "pikibun --version failed (SyntaxError: Unexpected token 'export')" : null;
  } } : {}) });
}
const DEFAULT_DIR = "/Users/ada/.local/share/pikibun/connector";
const people = new Map<string, string>();
if (typeof params.enrolled === "string") people.set(DEFAULT_DIR, params.enrolled);
if (params.enrolledDirs && typeof params.enrolledDirs === "object") for (const [dir, person] of Object.entries(params.enrolledDirs as Record<string, string>)) people.set(dir, person);
const devices = new Map<string, string>([[DEFAULT_DIR, "d9"]]);
let signedIn = params.piSignedIn !== false;
const wslPlace = (target: HostTarget) => (target.wsl ? `wsl:${target.wsl.distro ?? ""}` : "");

const model = { provider: "anthropic", modelId: "claude-sonnet", name: "Claude Sonnet" };
const inspection = (dir: string, target: HostTarget): HostInspection => {
  const person = people.get(dir);
  const wsl = Boolean(target.wsl);
  const sandboxed = wsl && params.wslSandbox !== false;
  return {
    platform: wsl ? "linux" : "darwin", stateDir: dir, mode: sandboxed ? "sandboxed" : "unsandboxed", ...(sandboxed ? { sandbox: "bubblewrap" as const } : {}),
    ...(sandboxed ? {} : { unsandboxedWarning: "WARNING: --unsafe-no-sandbox runs agent work directly on this machine." }),
    prerequisites: [
      { name: "Git", ok: true },
      { name: "npm", ok: false, optional: true, fix: { text: "Install Node.js and npm to add extensions.", command: "brew install node", url: "https://nodejs.org" } },
    ],
    models: signedIn ? [model, { provider: "anthropic", modelId: "claude-opus", name: "Claude Opus" }] : [],
    ...(signedIn ? {} : { modelsError: "Pi has no models with configured authentication." }),
    ...(params.unreadable === dir ? { identityError: "This host's key and logs could not be read." }
      : person ? { identity: { device: devices.get(dir)!, person, ...(person === MINE ? { name: "Ada" } : {}) } } : {}),
  };
};
const providers = (): LoginProvider[] => [{ id: "anthropic", name: "Anthropic", signedIn, methods: [{ type: "api_key", name: "Anthropic API key" }] }];

const launches = signal(0);

function fakeHost(args: string[], target: HostTarget): HostLink {
  launches.update(count => count + 1);
  const at = args.indexOf("--state-dir");
  const place = wslPlace(target);
  const dir = `${place ? `${place}:` : ""}${at < 0 ? DEFAULT_DIR : args[at + 1]!}`;
  if (at >= 0 || place) sent.update(list => [...list, `launch ${dir}`]);
  if (!devices.has(dir)) devices.set(dir, `d${devices.size + 9}`);
  const messages: ((value: unknown) => void)[] = [];
  const output: ((line: string) => void)[] = [];
  const exits: ((result: { code?: number | null }) => void)[] = [];
  let ended = false;
  const emit = (value: unknown) => setTimeout(() => { if (!ended) for (const listener of messages) listener(value); }, 1);
  const exit = (code: number) => setTimeout(() => { ended = true; for (const listener of exits) listener({ code }); }, 1);
  let login: number | undefined;
  setTimeout(() => {
    const state = place ? wslCommandState : command;
    if (state === "missing") { for (const listener of output) listener(place ? "bash: line 1: exec: pikibun: not found" : "zsh:1: command not found: pikibun"); exit(127); return; }
    if (state === "outdated") { for (const listener of output) listener("Unknown command: host"); exit(2); return; }
    if (state === "no-wsl") { for (const listener of output) listener("Windows Subsystem for Linux has no installed distributions."); exit(1); return; }
    if (reports && reports === params.brokenVersion) { for (const listener of output) listener("SyntaxError: Unexpected token 'export'"); exit(1); return; }
    emit({ type: "ready", ...(reports ? { version: reports } : {}), ...(params.noSafeMode ? {} : { features: ["safe-mode"] }) });
  }, 1);
  return {
    send: message => {
      const request = message as { type: string; id: number; [key: string]: unknown };
      const { id: _id, ...shown } = request;
      if (shown.enrol) shown.enrol = "<code>";
      if (typeof shown.value === "string") shown.value = `<${shown.value.length} characters>`;
      sent.update(list => [...list, `${place ? `${place} ` : ""}${JSON.stringify(shown)}`]);
      const reply = (extra: object = {}) => emit({ type: "result", id: request.id, ok: true, ...extra });
      if (request.type === "inspect") reply({ inspection: inspection(dir, target) });
      else if (request.type === "providers") reply({ providers: providers() });
      else if (request.type === "start") {
        const unsandboxed = request.unsandboxedConsent === true;
        emit({ type: "status", state: "starting", unsandboxed, ...(unsandboxed ? {} : { sandbox: "bubblewrap" }) });
        reply();
        if (people.has(dir) && request.enrol && people.get(dir) !== MINE) {
          emit({ type: "failed", error: { code: "another-person", message: "This host is a device of another identity already." } });
          emit({ type: "status", state: "stopped" });
          return;
        }
        if (!people.has(dir)) people.set(dir, request.enrol ? MINE : `person-of-${devices.get(dir)}`);
        emit({ type: "status", state: "connected", unsandboxed, ...(unsandboxed ? {} : { sandbox: "bubblewrap" }), identity: { device: devices.get(dir), person: people.get(dir) } });
        emit({ type: "log", level: "info", message: `It is a device of person ${people.get(dir)}, and keeps 0 workspaces you are in.` });
        const safe = request.safeMode === true;
        const crashes = (reports !== undefined && reports === params.crashVersion) || (safe ? params.crashSafe === true : crashesLeft > 0);
        if (crashes) {
          if (!safe && crashesLeft > 0) crashesLeft--;
          setTimeout(() => exit(1), 30);
        }
      } else if (request.type === "stop") {
        emit({ type: "status", state: "stopping" });
        emit({ type: "status", state: "stopped" });
        reply();
      } else if (request.type === "login") {
        login = request.id;
        if (params.deviceCode) emit({ type: "login", login, event: params.deviceCode });
        else emit({ type: "login", login, event: { kind: "prompt", prompt: 1, detail: { type: "secret", message: "Anthropic API key", placeholder: "sk-ant-…" } } });
      } else if (request.type === "login-answer") {
        signedIn = true;
        reply();
        if (login !== undefined) emit({ type: "result", id: login, ok: true });
      } else reply();
    },
    onMessage: listener => { messages.push(listener); },
    onOutput: listener => { output.push(listener); },
    onExit: listener => { exits.push(listener); },
    end: () => exit(0),
    kill: () => exit(1),
  };
}

function fakeInstall(target: HostTarget, version?: string): InstallRun {
  const place = wslPlace(target);
  sent.update(list => [...list, `${place ? `install ${place}` : "install"}${version ? ` pikibun@${version}` : ""}`]);
  const output: ((line: string) => void)[] = [];
  const exits: ((result: { code?: number | null }) => void)[] = [];
  const global = npm === "elsewhere";
  setTimeout(() => {
    const say = (lines: string[]) => { for (const line of lines) for (const listener of output) listener(line); };
    let code = 0;
    if (npm === "missing") { say([place ? "bash: line 1: npm: command not found" : "zsh:1: command not found: npm"]); code = 127; }
    else if (npm === "root-cache") {
      say(["npm error code EACCES", "npm error syscall open", "npm error Your cache folder contains root-owned files, due to a bug in", "npm error previous versions of npm which has since been addressed.",
        "npm error To permanently fix this problem, please run:", "npm error   sudo chown -R 501:20 \"/Users/ada/.npm\""]);
      code = 243;
    } else if (npm === "denied") {
      say(["npm error code EACCES", "npm error syscall mkdir", "npm error path /usr/local/lib/node_modules/pikibun", "npm error Error: EACCES: permission denied, mkdir '/usr/local/lib/node_modules/pikibun'"]);
      code = 243;
    } else {
      if (npm === "ok") { if (place) wslCommandState = "ok"; else command = "ok"; }
      if (cliVersion) reports = version ?? cliVersion;
      if (!global && !place) ownCopy = version ?? LATEST;
      say(["", "added 1 package in 2s"]);
    }
    for (const listener of exits) listener({ code });
  }, npmMs);
  return {
    line: place ? wslInstallCommand(target.wsl?.distro).line : installCommand("macos", "/bin/zsh", global ? null : appCliFolder("macos", "/Users/ada/Library/Application Support/com.pikibun.app")).line,
    where: place ? "wsl" : global ? "global" : "app",
    onOutput: listener => { output.push(listener); },
    onExit: listener => { exits.push(listener); },
  };
}

setHostLauncher(fakeHost);
setInstaller(fakeInstall);
setAppIdentity({
  person: async () => mine,
  enrolCode: async () => {
    sent.update(list => [...list, "code"]);
    if (!mine) throw new Error("This app is nobody's device yet.");
    return "mesh-enrol1.fixture";
  },
});
mount(() => (
  <View style={{ flex: 1 }}>
    <LocalHostsPanel {...(typeof params.id === "string" ? { id: params.id } : {})}
      {...(params.routes === true ? { go: (route: PageRoute) => sent.update(list => [...list, `go ${JSON.stringify(route)}`]) } : {})} />
    <HomeCommandUpdate openLocalHosts={() => sent.update(list => [...list, "open local hosts"])} />
    <Button testID="fake-terminal-install" label="Install in a terminal" onPress={() => { command = "ok"; }} />
    <Button testID="fake-old-command" label="Make the command old" onPress={() => { command = "outdated"; }} />
    <Button testID="fake-wsl-installed" label="Set up WSL" onPress={() => { distros = ["Ubuntu-24.04"]; }} />
    <Text>{`install error: ${nativeEnvironment().installError()}`}</Text>
    <Text>{`launches: ${launches()}`}</Text>
    <Text>{`checking npm: ${commandAutoChecking() ? "yes" : "no"}`}</Text>
    <Text>{`this computer's hosts: ${thisComputerDevices().join(",") || "none"}`}</Text>
    <Text>{`hosts: ${localHosts().all().map(item => `${item.person() ?? "nobody"}=${item.state()}`).join(" ")}`}</Text>
    <Button testID="fake-resume" label="Resume hosting" onPress={() => resumeThisComputer()} />
    <Button testID="fake-auto-check" label="Scheduled check" onPress={() => void checkCommandUpdates()} />
    <View testID="fake-host-sent">
      <Each of={sent()} key="index">{line => <Text>{`sent ${line()}`}</Text>}</Each>
    </View>
  </View>
));
