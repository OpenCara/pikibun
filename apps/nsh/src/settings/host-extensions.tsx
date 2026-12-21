import { computed, effect, signal, untracked, View, type JSX } from "nsh";
import type { ConnectorInfo } from "../../../../packages/shared/src/connector";
import {
  builtinExtensions, extensionFilePackage, hostConfigLimits, validExtensionFilePath, validExtensionFileTarget, type BuiltinExtensionName, type ExtensionFile, type RequiredExtension,
} from "../../../../packages/shared/src/host-config";
import {
  isPikiExtensionSource, missingRequiredExtensions, normalizeExtensionSource, type ExtensionAvailability, type ExtensionSettings, type HostExtensionsReport,
  type InstalledExtension,
} from "../../../../packages/shared/src/host-extensions";
import { pikiExtension } from "../../../../packages/shared/src/piki-extensions";
import { defaultHostBrowserConfig, type BrowserSource, type HostBrowserConfig, type HostBrowserStatus } from "../../../../packages/shared/src/browser";
import { defaultHostTunnelConfig, type HostTunnelConfig, type HostTunnelStatus, type TunnelSource } from "../../../../packages/shared/src/tunnel";
import { hostToolPrograms } from "../../../../packages/shared/src/program-install";
import { segment } from "../shared";
import { session } from "../lib/auth";
import { InstallChatButton } from "../lib/install-chat";
import type { PageRoute } from "../lib/page";
import { relativeTime } from "../lib/format";
import { createAction, createResource } from "../lib/resource";
import { Icon } from "../icons";
import { palette } from "../theme";
import { Checkbox, CheckControl, Field, TextField } from "../form";
import { Badge, Banner, Button, CardBody, CollapsibleRow, confirm, Feedback, FormSheet, Note, ResourceState, Row, Section, Segmented, Small, Value } from "../ui";
import { ExtensionSettingsFields } from "./extension-fields";
import { NotInBrowser, refusal } from "../components/NotInBrowser";

interface HostRequest { id: string; action: "install" | "remove"; source: string; status: "pending" | "done" | "failed"; error?: string; requestedAt: string; finishedAt?: string }
interface HostExtensionsResponse {
  role: "owner" | "admin";
  report?: HostExtensionsReport; reportedAt?: string;
  automaticTools: boolean;
  autoCache?: boolean;
  autoCacheChoice?: "on" | "off" | "host";
  hostAutoCache?: boolean;
  hostAutoCacheRefused?: boolean;
  requests: HostRequest[];
  fixed?: boolean;
  workspaces: { id: string; name: string; shared: boolean; extensions: { source: string; availability: ExtensionAvailability }[] }[];
}

const BROWSER = "piki:browser";
const TUNNEL = "piki:tunnel";

const browserHints: Readonly<Record<HostBrowserStatus["state"], string>> = {
  ready: "Sessions in this host's sandbox can open web pages with it",
  missing: "No Chromium for it on this host: its sessions have no browser until you set one up below",
  downloading: "Downloading Chromium for it: its sessions get the browser once it is ready",
  failed: "Chromium's download failed: it is tried again in a few minutes, or set one up another way below",
  off: "Off on this host: its sessions have no browser",
  unsupported: "It runs in the Linux sandbox only, which this host's sessions don't have",
};
const tunnelHints: Readonly<Record<HostTunnelStatus["state"], string>> = {
  ready: "Sessions in this host's sandbox can put their servers online with it, where their workspace turns the tunnel on",
  missing: "No cloudflared for it on this host: its sessions have no tunnel until you set one up below",
  downloading: "Downloading cloudflared for it: its sessions get the tunnel once it is ready",
  failed: "cloudflared's download failed: it is tried again in a few minutes, or set one up another way below",
  off: "Off on this host: its sessions put nothing online",
  unsupported: "Session services run in the Linux sandbox only, which this host's sessions don't have",
};

type ToolState = HostBrowserStatus["state"];
function StateBadge(props: { state: ToolState; missing: string }) {
  return (
    <Badge tone={props.state === "ready" ? "success" : props.state === "missing" ? "warning" : props.state === "failed" ? "danger" : "neutral"} dot={props.state === "downloading"}>
      {props.state === "ready" ? "Ready" : props.state === "downloading" ? "Downloading" : props.state === "missing" ? props.missing : props.state === "failed" ? "Download failed"
        : props.state === "off" ? "Off" : "Not on this host"}
    </Badge>
  );
}

export const browserSources: { value: BrowserSource; label: string; hint: string }[] = [
  { value: "auto", label: "Find it", hint: "Looks on this host: PIKIBUN_BROWSER, your distribution's chromium, Google Chrome or Chromium, then Playwright's and Puppeteer's downloads, then one downloaded here" },
  { value: "path", label: "This path", hint: "Runs the Chromium executable you name, and no other" },
  { value: "download", label: "Download", hint: "The connector downloads Chrome for Testing's headless shell (about 110 MB) into its own folder, and keeps it up to date" },
  { value: "off", label: "Off", hint: "Sessions on this host get no browser" },
];
const tunnelSources: { value: TunnelSource; label: string; hint: string }[] = [
  { value: "auto", label: "Find it", hint: "Looks on this host: PIKIBUN_CLOUDFLARED, cloudflared on the connector's PATH, /usr/local/bin and /usr/bin, Homebrew's, then one downloaded here" },
  { value: "path", label: "This path", hint: "Runs the cloudflared executable you name, and no other" },
  { value: "download", label: "Download", hint: "The connector downloads Cloudflare's latest cloudflared (about 40 MB) into its own folder, checked against its release's SHA-256, and keeps it up to date" },
  { value: "off", label: "Off", hint: "Sessions on this host put nothing online, whatever their workspace chose" },
];

export function ToolSetup<S extends "auto" | "path" | "download" | "off">(props: {
  kind: "browser" | "tunnel"; saved: { source: S; path?: string }; status?: { state: ToolState; source: S; executable?: string; version?: string; error?: string; downloadable?: boolean };
  owner: boolean; busy: boolean; revoked: boolean; sources: { value: S; label: string; hint: string }[]; save: (value: { source: S; path?: string }) => void;
  chat?: JSX.Element;
}) {
  const browser = props.kind === "browser";
  const source = signal<S>(untracked(() => props.saved.source));
  const path = signal(untracked(() => props.saved.path ?? ""));
  const savedSource = computed(() => props.saved.source);
  const savedPath = computed(() => props.saved.path ?? "");
  effect(() => {
    const nextSource = savedSource();
    const nextPath = savedPath();
    untracked(() => { source.set(nextSource); path.set(nextPath); });
  });
  const chosen = () => path().trim();
  const pathError = () => (source() === "path" && chosen() && !chosen().startsWith("/")
    ? browser ? "The executable's absolute path, such as /usr/lib/chromium/chromium" : "The executable's absolute path, such as /usr/local/bin/cloudflared" : undefined);
  const changed = () => source() !== props.saved.source || (source() === "path" && chosen() !== (props.saved.path ?? ""));
  const current = () => (props.status && props.status.source === props.saved.source ? props.status : undefined);
  const hints = browser ? browserHints : tunnelHints;
  function submit() {
    if (!changed() || pathError() || (source() === "path" && !chosen())) return;
    props.save(source() === "path" ? { source: source(), path: chosen() } : { source: source() });
  }
  return (
    <View style={{ gap: 12 }}>
      <If when={current()?.state === "ready"}>
        <Small>{browser
          ? `Sessions run ${current()?.executable ?? "the host's Chromium"}${current()?.version ? ` (${current()!.version})` : ""}, read-only in their sandbox.`
          : `Tunnels run ${current()?.executable ?? "the host's cloudflared"}${current()?.version ? ` (${current()!.version})` : ""} in this host's connector, never in a session's sandbox. It needs to reach Cloudflare's edge on port 7844.`}</Small>
      </If>
      <If when={current() && current()!.state !== "ready" && current()!.state !== "off" ? current() : null}>
        {status => (
          <Banner tone={status().state === "downloading" ? "info" : "warning"} actions={status().state === "missing" || status().state === "failed" ? props.chat : undefined}
            title={status().state === "downloading" ? `Downloading ${browser ? "Chromium" : "cloudflared"}` : status().state === "failed" ? `${browser ? "Chromium" : "cloudflared"}'s download failed`
              : status().state === "unsupported" ? "Not on this host" : browser ? "No Chromium for the browser" : "No cloudflared for the tunnel"}>
            {status().error ?? hints[status().state]}
          </Banner>
        )}
      </If>
      <If when={props.status && !current()}><Small>The host applies your choice as it next reports, within a minute.</Small></If>
      <If when={props.owner}
        else={<Small>{browser ? "Only the host's owner chooses where its Chromium comes from." : "Only the host's owner chooses where its cloudflared comes from, or refuses tunnels on it."}</Small>}>
        <Segmented<S> small value={source()} onChange={value => source.set(value)} options={props.sources.map(({ value, label }) => ({ value, label }))} />
        <Small>{`${props.sources.find(item => item.value === source())?.hint ?? ""}${source() === "download" && props.status && !props.status.downloadable
          ? browser ? ". Chrome for Testing builds it for Linux on x86-64 only: on this host, install your distribution's chromium and find it instead."
            : ". Cloudflare builds a lone cloudflared for Linux on x86-64 and ARM64 only: on this host, install its package and find it instead." : ""}`}</Small>
        <If when={source() === "path"}>
          <Field label={browser ? "Chromium executable" : "cloudflared executable"} error={pathError()}
            hint={browser ? "The program itself, beside Chromium's own files (icudtl.dat, its .pak files): /usr/lib/chromium/chromium rather than the /usr/bin/chromium script" : "The program itself, such as /usr/local/bin/cloudflared"}>
            <TextField testID={`${props.kind}-path`} monospace value={path()} onChange={value => path.set(value)} maxLength={4096} placeholder={browser ? "/usr/lib/chromium/chromium" : "/usr/local/bin/cloudflared"} />
          </Field>
        </If>
        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Button small variant="primary" label="Save" disabled={!changed() || props.busy || Boolean(pathError()) || (source() === "path" && !chosen()) || props.revoked} onPress={submit} />
        </View>
      </If>
    </View>
  );
}

function ModuleDetails(props: { extension: InstalledExtension }) {
  return (
    <If when={!props.extension.error} else={<Small tone="danger">{`Doesn't load: ${props.extension.error}`}</Small>}>
      <Each of={props.extension.modules} key={module => module.path}>
        {module => (
          <View style={{ gap: 4 }}>
            <Value monospace>{module().path}</Value>
            <If when={module().error}><Small tone="danger">{`Doesn't load: ${module().error}`}</Small></If>
            <If when={module().tools.length}><Small>{`Tools: ${module().tools.map(tool => tool.name).join(", ")}`}</Small></If>
            <If when={module().events.length}><Small>{`Events: ${module().events.join(", ")}`}</Small></If>
            <If when={module().flags.length}><Small>{`Settings: ${module().flags.map(flag => flag.name).join(", ")}`}</Small></If>
            <If when={module().noops.length}><Small>{`Does nothing in Pikibun: ${module().noops.join(", ")}`}</Small></If>
            <If when={module().ignored.length}><Small>{`Not supported: ${module().ignored.join(", ")}`}</Small></If>
          </View>
        )}
      </Each>
    </If>
  );
}

const info = (
  <View style={{ gap: 8 }}>
    <Note>Pi extensions this host runs for the sessions on it: those a workspace chose that it has installed at the same version. They run in a process of their own: in the session's sandbox on a Linux host, or a macOS host with the sandbox, and as your OS user, outside the sandbox, elsewhere.</Note>
    <Note>Install what your workspaces use here, or on the host with pikibun extensions add. A dev extension, installed there from a local path, runs only in your own sessions on this host.</Note>
    <Note>Pikibun's own built-in extensions come with the connector too: piki:gh, piki:glab and piki:azure-cli run the GitHub, GitLab and Azure CLIs where your workspaces use them, as you are signed in to them on this host.</Note>
    <Note>Where an extension runs in the session's sandbox, its tool calls run for anyone who may send the session messages. Elsewhere they run for you and members granted host commands; for everyone else only if you let every session run them here. Nobody approves each call.</Note>
    <Note>Require an extension of every session to run it on this host whatever each workspace chose, yours included, with the settings you give it here. While this host can't run one you require, its sessions take no messages.</Note>
    <Note>An extension that registers model providers offers its models here only once you tick Provide models on it. Its code then runs in this host's connector, as your OS user and outside any sandbox, and its models join this host's list, where you turn them on or off like the others. Sign in to such a provider with Pi on the host first.</Note>
    <Note>An extension that reads a file of its own, such as pi-web-access's web-search.json, finds none of yours in the sandbox. Share it under Files shared with extensions: in sandboxed Linux sessions its process reads it, read-only, and the agent's commands don't. Your own sessions on this host get it, or, where you name workspaces, every session of those, members' included, so their messages use the keys in it. Only the path leaves this host.</Note>
  </View>
);

export function HostExtensionsSection(props: { connector: ConnectorInfo; refresh: () => void; go: (route: PageRoute) => void }) {
  const path = () => `/api/connectors/${segment(props.connector.id)}/extensions`;
  const resource = createResource<HostExtensionsResponse>(path);
  const action = createAction();
  const chat = createAction();
  const installChat = (tool: "browser" | "tunnel") => (
    <InstallChatButton host={props.connector} missing={{ [tool]: hostToolPrograms(tool) ?? [] }} action={chat} go={props.go} testID={`install-chat-${tool}`} />);
  const installing = signal(false);
  const configuring = signal<{ extension: RequiredExtension; flags: InstalledExtension["modules"][number]["flags"] } | null>(null);
  const data = () => resource.data();
  const refused = refusal("hostExtensions");
  const owner = () => !refused && data()?.role === "owner";
  const pending = () => data()?.requests.filter(request => request.status === "pending") ?? [];
  const config = () => props.connector.config;
  const report = () => data()?.report;
  const changing = () => pending().length > 0
    || Boolean(report()?.browser && config() && (report()!.browser!.source !== config()!.browser.source || report()!.browser!.state === "downloading"))
    || Boolean(report()?.tunnel && config()?.tunnel && (report()!.tunnel!.source !== config()!.tunnel!.source || report()!.tunnel!.state === "downloading"));
  effect(() => {
    if (!changing()) return;
    const timer = setInterval(resource.refresh, 5000);
    return () => clearInterval(timer);
  });
  const notice = () => (props.connector.online ? "Asked the host: it carries this out within half a minute." : "Asked the host: it carries this out once it is online.");
  async function request(requestAction: "install" | "remove", source: string): Promise<boolean> {
    let done = false;
    return action.run(async () => {
      done = (await session().api<{ done?: boolean }>(`${path()}/requests`, { method: "POST", body: { action: requestAction, source } })).done === true;
      resource.refresh();
      if (done) props.refresh();
    }, () => (done ? `${requestAction === "install" ? "Installed" : "Removed"}: sessions on this host ${requestAction === "install" ? "run it" : "stop running it"} from their next message.` : notice()));
  }
  const settable = () => owner() && data()?.fixed !== true;
  const fixedHint = " Set by this host's connector: pikibun connect's flags on the host change it";
  const fixedToolsHint = "Where an extension runs in the session's sandbox, its tools run for anyone who may send the session messages. Where it runs on this machine, outside the sandbox, they run only for you and members you granted host commands: a host of the mesh doesn't let every session run those";
  async function remove(source: string) {
    if (!await confirm({ title: "Remove this extension from the host?", confirmLabel: "Remove", destructive: true,
      message: `Sessions on this host stop running ${source} once it is removed, in every workspace that uses it.` })) return;
    await request("remove", source);
  }
  const patchConfig = (body: Record<string, unknown>) => session().api(`/api/connectors/${segment(props.connector.id)}/config`, { method: "PATCH", body });
  function setAutomatic(automaticTools: boolean) {
    void action.run(async () => {
      await session().api(path(), { method: "PATCH", body: { automaticTools } });
      resource.refresh();
    }, automaticTools ? "Every session on this host may now run its workspace's extension tools." : "Extension tools on this host run only for you and members you granted host commands again.");
  }
  function setAutoCache(choice: "on" | "off" | "host") {
    if (action.busy() || revoked() || choice === (data()?.autoCacheChoice ?? "host")) return;
    void action.run(async () => {
      await session().api(path(), { method: "PATCH", body: { autoCache: choice === "host" ? null : choice === "on" } });
      resource.refresh();
    }, choice === "off" ? "Sessions on this host no longer fetch npm: extensions themselves: install them here instead."
      : choice === "on" ? "Sandboxed sessions on this host fetch and verify locked npm: extensions on first use."
      : "This host follows its connector's default again.");
  }
  const autoCacheHint = () => {
    const sandboxed = props.connector.capabilities.sandbox === true && (props.connector.capabilities.platform === "linux" || props.connector.capabilities.platform === "darwin");
    if (!sandboxed) return "Only Linux and macOS hosts whose sessions run in the sandbox fetch extensions themselves; this one needs them installed";
    if (report() && !report()!.remoteInstalls) return "Its connector runs with --no-remote-installs, so it fetches nothing itself";
    if (data()?.hostAutoCacheRefused) return "Its connector runs with --no-auto-cache-extensions, which wins over the setting here: it fetches nothing itself, so install what its workspaces use";
    return "Workspaces' npm: extensions are fetched from npm on first use, checked against the digest Pikibun locked when they were added, and run only in each session's sandbox";
  };
  const builtin = () => config()?.builtinExtensions ?? [];
  function setBuiltin(name: BuiltinExtensionName, on: boolean) {
    const next = builtinExtensions.map(item => item.name).filter(item => (item === name ? on : builtin().includes(item)));
    const item = builtinExtensions.find(candidate => candidate.name === name);
    const title = item?.title ?? name;
    const core = Boolean(item && "core" in item && item.core === true);
    void action.run(async () => { await patchConfig({ builtinExtensions: next }); props.refresh(); }, core
      ? on ? `${title} is on for older connectors too. Connectors of this release or later always run it.` : `${title} is off for older connectors only. Connectors of this release or later always run it.`
      : on ? `${title} is on: sessions on this host get it with their next message, within a minute.` : `${title} is off: sessions on this host run without it from their next message, within a minute.`);
  }
  const required = () => config()?.requiredExtensions ?? [];
  function saveTool(kind: "browser" | "tunnel", value: HostBrowserConfig | HostTunnelConfig) {
    void action.run(async () => {
      await patchConfig({ [kind]: value });
      props.refresh();
      setTimeout(resource.refresh, 35_000);
    }, value.source === "download" ? `Saved: the host starts downloading ${kind === "browser" ? "Chromium" : "cloudflared"} within a minute, and keeps it up to date`
      : kind === "tunnel" && value.source === "off" ? "Saved: the host refuses tunnels within a minute; one online now stays until it stops" : "Saved: the host applies it within a minute");
  }
  const saveRequired = (next: RequiredExtension[], message: string) => action.run(async () => { await patchConfig({ requiredExtensions: next }); props.refresh(); }, message);
  async function setRequired(extension: InstalledExtension, on: boolean) {
    const name = pikiExtension(extension.source)?.title ?? extension.source;
    if (on && !await confirm({ title: `Require ${name} of every session?`, confirmLabel: "Require",
      message: `Every session on ${props.connector.name} will run ${extension.source}, yours included, in every workspace, whatever the workspace chose. It runs in this host's connector, as your OS user. Its settings are yours to set here.` })) return;
    const next = on ? [...required(), { source: extension.source, settings: {} }] : required().filter(item => item.source !== extension.source);
    const saved = await saveRequired(next, on ? `Every session on this host runs ${name} from its next message, within a minute.` : `${name} is no longer required: sessions run it only where their workspace chose it.`);
    if (saved && on && extension.modules.some(module => module.flags.length)) configuring.set({ extension: { source: extension.source, settings: {} }, flags: extension.modules.flatMap(module => module.flags) });
  }
  const isRequired = (source: string) => required().some(item => item.source === source);
  const callsModels = (source: string) => required().some(item => item.source === source && item.allowModelCalls === true);
  async function setModelCalls(source: string, on: boolean) {
    if (on && !await confirm({ title: "Let it call models?", confirmLabel: "Allow",
      message: `${source} may then ask this host's connector to call your models, on your provider accounts, for every session here: at most 4,096 tokens and 60 seconds a call. Your keys stay with the connector; the extension gets the model's text answer.` })) return;
    void saveRequired(required().map(item => item.source !== source ? item : on ? { ...item, allowModelCalls: true as const } : { source: item.source, settings: item.settings }),
      on ? `${source} may call this host's models from its next session.` : `${source} no longer calls this host's models.`);
  }
  const modelExtensions = () => config()?.modelExtensions;
  const providesModels = (source: string) => modelExtensions()?.includes(source) === true;
  const takesModelExtensions = () => props.connector.capabilities.extensionModels === true;
  const saveModelExtensions = (next: string[], message: string) => action.run(async () => { await patchConfig({ modelExtensions: next }); props.refresh(); }, message);
  async function setProvidesModels(source: string, on: boolean) {
    if (on && !await confirm({ title: `Let ${source} provide models?`, confirmLabel: "Provide models",
      message: `${source} will be loaded into ${props.connector.name}'s connector itself, as your OS user and outside any sandbox, with your files, your network and Pi's sign-ins, for as long as the connector runs. Every request a session makes to one of its models passes through it. Its models join this host's list for every workspace the host is shared with. Only do this for a package you would install in Pi on that machine.` })) return;
    const others = (modelExtensions() ?? []).filter(item => item !== source);
    void saveModelExtensions(on ? [...others, source] : others,
      on ? `${source} provides models once the host has loaded it, within a minute: they appear under Models. If none do, the host's log says why.` : `${source} no longer provides models: the host withdraws them within a minute.`);
  }
  const sharedFiles = () => config()?.extensionFiles;
  const sharing = signal(false);
  const scopesFiles = () => props.connector.capabilities.extensionFileWorkspaces === true;
  const workspaceNames = (ids: readonly string[]) => ids.map(id => data()?.workspaces.find(workspace => workspace.id === id)?.name ?? `workspace ${id.slice(0, 8)}`).join(", ");
  const fileScope = (file: ExtensionFile) => (!scopesFiles() ? "every sandboxed session on this host, in every workspace, until its connector is updated (npx pikibun@latest connect)"
    : file.workspaces?.length ? `every session of ${workspaceNames(file.workspaces)}, members' included` : "your own sessions only");
  const saveSharedFiles = (next: ExtensionFile[], message: string) => action.run(async () => { await patchConfig({ extensionFiles: next }); props.refresh(); }, message);
  async function shareFile(file: ExtensionFile) {
    const who = !scopesFiles() ? `In sandboxed sessions on ${props.connector.name}, in every workspace, as its connector predates choosing them,`
      : file.workspaces?.length ? `In sandboxed sessions on ${props.connector.name} of ${workspaceNames(file.workspaces)}, members' included, so their messages use what it holds,`
      : `In your own sandboxed sessions on ${props.connector.name}, not other members',`;
    if (!await confirm({ title: `Share ${file.path} with ${file.extension}?`, confirmLabel: "Share",
      message: `${who} ${file.extension}'s process can read this file, read-only, at ~/${file.target}, and so can the session's other installed extensions. The agent's own commands can't. Its contents stay on the host. Share only what that extension needs, never Pi's auth.json.` })) return;
    if (await saveSharedFiles([...(sharedFiles() ?? []), file], `Shared: sandboxed sessions on this host give it to ${file.extension} from its next start, within a minute.`)) sharing.set(false);
  }
  const installedSources = () => new Set(report()?.installed.map(item => item.source) ?? []);
  const strayModelExtensions = () => (report() ? (modelExtensions() ?? []).filter(source => !installedSources().has(source)) : []);
  const unavailable = () => (report() ? missingRequiredExtensions(required(), report()!.installed).flatMap(source => required().filter(item => item.source === source)) : []);
  const missing = () => (data()?.workspaces ?? []).flatMap(workspace => workspace.extensions.filter(item => item.availability.status !== "installed" && item.availability.status !== "auto-cache").map(item => ({ workspace, ...item })));
  const fetched = () => (data()?.workspaces ?? []).flatMap(workspace => workspace.extensions.filter(item => item.availability.status === "auto-cache").map(item => ({ workspace, ...item })));
  const waiting = (source: string) => pending().some(item => item.source === source);
  const revoked = () => Boolean(props.connector.revokedAt);
  return (
    <Section title="Extensions" info={info} testID="host-extensions" action={owner() && report()?.remoteInstalls !== false
      ? <Button small variant="outline" icon="plus" label="Install extension" disabled={revoked()} onPress={() => installing.set(true)} /> : undefined}>
      <If when={refused}>{reason => <NotInBrowser testID="host-extensions-not-in-browser" reason={reason()} />}</If>
      <ResourceState inline loading={resource.loading() && !data()} error={resource.error()} retry={resource.refresh}>
        <If when={config()}>
          <Each of={builtinExtensions} key={item => item.name}>
            {item => {
              const core = () => "core" in item() && (item() as { core?: boolean }).core === true;
              return (
                <Row leading={<Icon name="tool" size={16} color={palette().muted} />} title={`${item().title} · ${item().name}`}
                  hint={props.connector.capabilities.builtinExtensions ? `${item().description} Tools: ${item().tools.join(", ")}${core() ? ". Always on with connectors of this release or later; older ones run it only where it's ticked here." : ""}`
                    : "This host's connector predates built-in extensions: its sessions run without them until it is updated (npx pikibun@latest connect)"}
                  trailing={<Checkbox label={core() ? "Older connectors too" : "Every session"} checked={builtin().includes(item().name)} disabled={action.busy() || revoked() || Boolean(refused)}
                    onChange={on => setBuiltin(item().name, on)} />} />
              );
            }}
          </Each>
        </If>
        <If when={!props.connector.capabilities.extensions}><Row title="Update the host's connector" hint="This host's connector predates extensions: its sessions run none until it is updated (npx pikibun@latest connect)." /></If>
        <If when={props.connector.capabilities.extensions && data() && !report()}><Row title="Not reported yet" hint="The host reports its extensions once its connector is online" /></If>
        <If when={report() && !report()!.remoteInstalls}><Row title="Installs from Pikibun are off" hint="Its connector runs with --no-remote-installs: install extensions on the host with pikibun extensions" /></If>
        <If when={report() && !report()!.installed.length}><Row title="No extensions installed" hint="Install those your workspaces use, below" /></If>
        <Each of={report()?.installed ?? []} key={extension => extension.source}>
          {extension => {
            const source = () => extension().source;
            const broken = () => Boolean(extension().error || extension().modules.some(module => module.error));
            return (
              <CollapsibleRow leading={<Icon name="tool" size={16} color={palette().muted} />} title={source()}
                hint={source() === BROWSER && report()?.browser ? browserHints[report()!.browser!.state] : source() === TUNNEL && report()?.tunnel ? tunnelHints[report()!.tunnel!.state]
                  : extension().dev ? "Dev extension: your own sessions on this host" : extension().description ?? `${extension().modules.flatMap(module => module.tools).length} tools`}
                trailing={broken() ? <Badge tone="danger">Error</Badge>
                  : source() === BROWSER && report()?.browser ? <StateBadge state={report()!.browser!.state} missing="No Chromium" />
                  : source() === TUNNEL && report()?.tunnel ? <StateBadge state={report()!.tunnel!.state} missing="No cloudflared" />
                  : extension().dev ? <Badge tone="warning">Dev</Badge> : isPikiExtensionSource(source()) ? <Badge>With the connector</Badge>
                  : waiting(source()) ? <Badge dot>Removing</Badge> : <Badge tone="success">Installed</Badge>}>
                <If when={source() === BROWSER && config()}>
                  <ToolSetup<BrowserSource> kind="browser" saved={config()?.browser ?? defaultHostBrowserConfig} status={report()?.browser} owner={owner()} busy={action.busy()} revoked={revoked()}
                    sources={browserSources} save={value => saveTool("browser", value as HostBrowserConfig)} chat={installChat("browser")} />
                </If>
                <If when={source() === TUNNEL && config()}>
                  <ToolSetup<TunnelSource> kind="tunnel" saved={config()?.tunnel ?? defaultHostTunnelConfig} status={report()?.tunnel} owner={owner()} busy={action.busy()} revoked={revoked()}
                    sources={tunnelSources} save={value => saveTool("tunnel", value as HostTunnelConfig)} chat={installChat("tunnel")} />
                </If>
                <ModuleDetails extension={extension()} />
                <If when={!extension().dev && !extension().error && !pikiExtension(source())?.sessionTools && (owner() || isRequired(source()))}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    <If when={owner()} else={<Badge tone="success">Required of every session</Badge>}>
                      <Checkbox label="Require of every session" checked={isRequired(source())}
                        disabled={action.busy() || revoked() || (!isRequired(source()) && required().length >= hostConfigLimits.requiredExtensions)}
                        onChange={on => void setRequired(extension(), on)} />
                    </If>
                    <If when={owner() && isRequired(source()) && !isPikiExtensionSource(source())}>
                      <Checkbox label={props.connector.capabilities.modelCalls ? "May call models" : "May call models (not on this connector: it is older, or runs with --no-extension-model-calls)"} checked={callsModels(source())}
                        disabled={action.busy() || revoked() || !props.connector.capabilities.modelCalls} onChange={on => void setModelCalls(source(), on)} />
                    </If>
                    <If when={owner() && !isPikiExtensionSource(source()) && modelExtensions() !== undefined}>
                      <Checkbox testID={`provide-models-${source()}`} label={takesModelExtensions() ? "Provide models" : "Provide models (not with this host's connector)"} checked={providesModels(source())}
                        disabled={action.busy() || revoked() || (!providesModels(source()) && (!takesModelExtensions() || (modelExtensions()?.length ?? 0) >= hostConfigLimits.modelExtensions))}
                        onChange={on => void setProvidesModels(source(), on)} />
                    </If>
                    <If when={owner() && isRequired(source()) && extension().modules.some(module => module.flags.length)}>
                      <Button small variant="outline" icon="pencil" label="Settings" disabled={action.busy()}
                        onPress={() => configuring.set({ extension: required().find(item => item.source === source())!, flags: extension().modules.flatMap(module => module.flags) })} />
                    </If>
                    <View style={{ flex: 1 }} />
                    <If when={owner() && !isPikiExtensionSource(source()) && report()?.remoteInstalls}>
                      <Button small variant="ghost" icon="trash" label="Remove" disabled={action.busy() || waiting(source())} onPress={() => void remove(source())} />
                    </If>
                  </View>
                </If>
              </CollapsibleRow>
            );
          }}
        </Each>
        <If when={props.connector.capabilities.extensions && !props.connector.capabilities.requiredExtensions && required().length > 0}>
          <Row leading={<Icon name="alert" size={16} color={palette().muted} />} title="Update the host's connector"
            hint="This host's connector predates required extensions: its sessions run only what their workspace chose, and messages go unaudited, until it is updated (npx pikibun@latest connect)" />
        </If>
        <Each of={owner() ? strayModelExtensions() : []} key={source => source}>
          {source => (
            <Row leading={<Icon name="alert" size={16} color={palette().muted} />} title={source()}
              hint="Marked to provide models, but not installed here at that version: it provides none. Mark the version that is installed instead"
              trailing={<Button small variant="ghost" label="Unmark" disabled={action.busy()}
                onPress={() => void saveModelExtensions((modelExtensions() ?? []).filter(item => item !== source()), `${source()} is no longer marked to provide models.`)} />} />
          )}
        </Each>
        <If when={owner() && sharedFiles() !== undefined}>
          <Row testID="host-extension-files" leading={<Icon name="file" size={16} color={palette().muted} />} title="Files shared with extensions"
            hint={sharedFiles()!.length ? `Each one, read-only, in that extension's process in the sandboxed sessions it names; never in the agent's commands${scopesFiles() ? "" : ". This host's connector predates choosing them: it gives each to every sandboxed session, in every workspace, until it is updated (npx pikibun@latest connect)"}`
              : "An extension that reads its settings from a file, such as pi-web-access's web-search.json, gets it in sandboxed sessions only once you share it here"}
            trailing={<Button small variant="outline" icon="plus" label="Share a file" testID="share-extension-file"
              disabled={action.busy() || revoked() || sharedFiles()!.length >= hostConfigLimits.extensionFiles} onPress={() => sharing.set(true)} />} />
          <Each of={sharedFiles() ?? []} key={file => `${file.extension} ${file.target}`}>
            {file => (
              <Row leading={<Icon name="file" size={16} color={palette().muted} />} title={file().path} hint={`To ${file().extension}, at ~/${file().target} in its sandbox, in ${fileScope(file())}`}
                trailing={<Button small variant="ghost" label="Stop sharing" disabled={action.busy()}
                  onPress={() => void saveSharedFiles((sharedFiles() ?? []).filter(other => other !== file()), `No longer shared: sandboxed sessions stop giving it to ${file().extension} as their extensions next start.`)} />} />
            )}
          </Each>
        </If>
        <Each of={unavailable()} key={item => item.source}>
          {item => (
            <Row leading={<Icon name="alert" size={16} color={palette().muted} />} title={item().source}
              hint={isPikiExtensionSource(item().source) ? "Required of every session, but this host's connector doesn't have it: no session here takes messages until the connector is updated (npx pikibun@latest connect), or you stop requiring it"
                : installedSources().has(item().source) ? "Required of every session, but it doesn't load here: no session takes messages until it does, or you stop requiring it"
                : "Required of every session, but not installed here: no session takes messages until it is, or you stop requiring it"}
              trailing={<>
                <If when={owner() && !isPikiExtensionSource(item().source) && !installedSources().has(item().source) && report()?.remoteInstalls}>
                  <If when={!waiting(item().source)} else={<Badge dot>Installing</Badge>}>
                    <Button small variant="outline" label="Install" disabled={action.busy() || revoked()} onPress={() => void request("install", item().source)} />
                  </If>
                </If>
                <If when={owner()} else={<Badge tone="danger">Missing</Badge>}>
                  <Button small variant="ghost" label="Stop requiring" disabled={action.busy()} onPress={() => void saveRequired(required().filter(other => other.source !== item().source), "No longer required.")} />
                </If>
              </>} />
          )}
        </Each>
        <Each of={missing()} key={item => `${item.workspace.id} ${item.source}`}>
          {item => (
            <Row leading={<Icon name="alert" size={16} color={palette().muted} />} title={item().source}
              hint={isPikiExtensionSource(item().source) ? `${item().workspace.name} uses it, which comes with newer connectors. Its sessions here run without it until this host's connector is updated (npx pikibun@latest connect)`
                : `${item().workspace.name} uses it${item().availability.status === "other-version" ? `; this host has ${(item().availability as { installed?: string }).installed}` : "; this host doesn't have it"}. Its sessions here run without it`}
              trailing={isPikiExtensionSource(item().source) ? <Badge tone="warning">Update the connector</Badge>
                : waiting(item().source) ? <Badge dot>Installing</Badge>
                : owner() && report()?.remoteInstalls !== false ? <Button small variant="outline" label={item().availability.status === "other-version" ? "Update" : "Install"}
                  disabled={action.busy() || revoked()} onPress={() => void request("install", item().source)} />
                : <Badge>Missing</Badge>} />
          )}
        </Each>
        <Each of={fetched()} key={item => `${item.workspace.id} ${item.source}`}>
          {item => (
            <Row leading={<Icon name="tool" size={16} color={palette().muted} />} title={item().source}
              hint={`${item().workspace.name} uses it: sessions here fetch it in their sandbox on first use, checked against the digest Pikibun locked`}
              trailing={<Badge tone="success">Fetched on first use</Badge>} />
          )}
        </Each>
        <If when={data()}>
          <If when={settable()} else={<Row title="Fetch workspace extensions in the sandbox" hint={`${autoCacheHint()}${owner() ? `.${fixedHint}` : ""}`} trailing={<Badge tone={data()?.autoCache ? "success" : "neutral"}>{data()?.autoCache ? "On" : "Off"}</Badge>} />}>
            <Row title="Fetch workspace extensions in the sandbox" hint={`${autoCacheHint()}${data()?.hostAutoCache !== undefined ? `. Its connector's default: ${data()!.hostAutoCache ? "on" : "off"}` : ""}`}
              trailing={<Segmented small testID="host-auto-cache" value={data()?.autoCacheChoice ?? "host"}
                options={[{ value: "host", label: "Host default" }, { value: "on", label: "On" }, { value: "off", label: "Off" }]}
                onChange={value => setAutoCache(value as "on" | "off" | "host")} />} />
          </If>
          <If when={settable()} else={<Row title="Extension tools for every session" hint={owner() && data()?.fixed ? fixedToolsHint : undefined} trailing={<Badge tone={data()?.automaticTools ? "warning" : "neutral"}>{data()?.automaticTools ? "Allowed" : "Off"}</Badge>} />}>
            <Row title="Let every session run extension tools" hint="For extensions that run on this machine, outside the sandbox. Off: only your sessions, and those of members you granted host commands, run their tools; everyone else's are refused"
              trailing={<CheckControl label="Let every session run extension tools" checked={Boolean(data()?.automaticTools)} disabled={action.busy()} onChange={setAutomatic} />} />
          </If>
        </If>
        <If when={data()?.requests.length}>
          <CollapsibleRow title="Recent requests" hint={pending().length ? `${pending().length} waiting for the host` : "Installs and removals asked for here"}>
            <Each of={data()?.requests ?? []} key={item => item.id}>
              {item => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Value monospace>{`${item().action === "install" ? "Install" : "Remove"} ${item().source}`}</Value>
                    <Small tone={item().error ? "danger" : undefined}>{item().error ?? relativeTime(item().finishedAt ?? item().requestedAt)}</Small>
                  </View>
                  <Badge tone={item().status === "done" ? "success" : item().status === "failed" ? "danger" : "neutral"} dot={item().status === "pending"}>
                    {item().status === "pending" ? "Waiting" : item().status === "done" ? "Done" : "Failed"}
                  </Badge>
                </View>
              )}
            </Each>
          </CollapsibleRow>
        </If>
      </ResourceState>
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
      <If when={chat.error()}><CardBody><Feedback error={chat.error()} /></CardBody></If>
      <If when={sharing()}>
        <ShareFileSheet busy={action.busy()} error={action.error()} close={() => sharing.set(false)} taken={(sharedFiles() ?? []).map(file => file.target)}
          workspaces={scopesFiles() ? (data()?.workspaces ?? []).map(({ id, name }) => ({ id, name })) : undefined}
          suggest={[...(report()?.installed.map(item => item.source) ?? []), ...fetched().map(item => item.source)]} share={file => shareFile(file)} />
      </If>
      <InstallSheet open={installing()} close={() => installing.set(false)} busy={action.busy()} error={action.error()}
        install={async source => { if (await request("install", source)) installing.set(false); }} />
      <If when={configuring()}>
        {current => (
          <RequiredSettingsSheet extension={current().extension} flags={current().flags} busy={action.busy()} error={action.error()} close={() => configuring.set(null)}
            save={async settings => {
              const next = required().map(item => (item.source === current().extension.source ? { ...item, settings } : item));
              if (await saveRequired(next, "Settings saved. Sessions on this host use them from their next message, within a minute.")) configuring.set(null);
            }} />
        )}
      </If>
    </Section>
  );
}

function RequiredSettingsSheet(props: { extension: RequiredExtension; flags: InstalledExtension["modules"][number]["flags"]; close: () => void;
  save: (settings: ExtensionSettings) => Promise<void>; busy: boolean; error: string }) {
  const settings = signal<ExtensionSettings>(untracked(() => props.extension.settings));
  const piki = () => pikiExtension(props.extension.source);
  return (
    <FormSheet open title={`${piki()?.title ?? props.extension.source} settings`} onClose={() => { if (!props.busy) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={props.busy} onPress={props.close} />
        <Button variant="primary" label={props.busy ? "Saving…" : "Save"} disabled={props.busy} onPress={() => void props.save(settings())} />
      </>}>
      <If when={piki()}><Note>{piki()?.description}</Note></If>
      <ExtensionSettingsFields flags={props.flags} settings={settings()} onChange={value => settings.set(value)} busy={props.busy} multiline={["policy"]} />
      <Note>Every session on this host runs it with these settings, whatever its workspace set. Never put secrets here: they are in the host's audit log, which its admins can read.</Note>
      <Feedback error={props.error} />
    </FormSheet>
  );
}

const WEB_ACCESS_FILE = { path: "~/.pi/agent/web-search.json", target: ".config/pi/web-search.json" };

function ShareFileSheet(props: { close: () => void; share: (file: ExtensionFile) => Promise<void>; busy: boolean; error: string; taken: string[]; suggest: string[];
  workspaces?: { id: string; name: string }[] }) {
  const suggested = untracked(() => props.suggest.find(source => !isPikiExtensionSource(source) && source.startsWith("npm:pi-web-access@")));
  const extension = signal(suggested ? suggested.slice(0, suggested.lastIndexOf("@")) : "");
  const path = signal(suggested ? WEB_ACCESS_FILE.path : "");
  const target = signal(suggested ? WEB_ACCESS_FILE.target : "");
  const chosen = signal<string[]>([]);
  const choose = (id: string, on: boolean) => chosen.set(on ? [...chosen().filter(other => other !== id), id] : chosen().filter(other => other !== id));
  const key = () => {
    try { return { value: extension().trim() ? extensionFilePackage(extension()) : undefined, invalid: "" }; }
    catch (reason) { return { value: undefined, invalid: reason instanceof Error ? reason.message : "Invalid extension" }; }
  };
  const pathError = () => (path().trim() && !validExtensionFilePath(path().trim()) ? "The file's absolute path on the host, or one from ~/, without .." : undefined);
  const targetError = () => (!target().trim() ? undefined : !validExtensionFileTarget(target().trim()) ? "A path in the session's home, without a leading /, . or .., and not .gitconfig or .tmp"
    : props.taken.includes(target().trim()) ? "Another shared file goes there" : undefined);
  const ready = () => Boolean(key().value && path().trim() && target().trim() && !pathError() && !targetError());
  return (
    <FormSheet open title="Share a file with an extension" onClose={() => { if (!props.busy) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={props.busy} onPress={props.close} />
        <Button variant="primary" label={props.busy ? "Sharing…" : "Share"} disabled={props.busy || !ready()}
          onPress={() => {
            const value = key().value;
            const workspaces = props.workspaces ? chosen().filter(id => props.workspaces!.some(workspace => workspace.id === id)) : [];
            if (value && ready()) void props.share({ extension: value, path: path().trim(), target: target().trim(), ...(workspaces.length ? { workspaces } : {}) });
          }} />
      </>}>
      <Note>In a sandboxed session on Linux, the extension's process sees the host's file, read-only, at that place in the session's home: the agent's own commands don't. Elsewhere extensions run as you, outside the sandbox, and read your files themselves.</Note>
      <Field label="Extension" hint="The npm: or Git package, any version: npm:pi-web-access" error={key().invalid}>
        <TextField testID="extension-file-extension" monospace value={extension()} onChange={value => extension.set(value)} disabled={props.busy} maxLength={512} placeholder="npm:pi-web-access" autoFocus />
      </Field>
      <Field label="File on the host" hint="Its absolute path, or one from your home folder: ~/.pi/agent/web-search.json" error={pathError()}>
        <TextField testID="extension-file-path" monospace value={path()} onChange={value => path.set(value)} disabled={props.busy} maxLength={hostConfigLimits.extensionFilePath} placeholder={WEB_ACCESS_FILE.path} />
      </Field>
      <Field label="Place in the session's home" hint={`Where the extension looks for it there. pi-web-access reads ${WEB_ACCESS_FILE.target}, as sessions set XDG_CONFIG_HOME`} error={targetError()}>
        <TextField testID="extension-file-target" monospace value={target()} onChange={value => target.set(value)} disabled={props.busy} maxLength={hostConfigLimits.extensionFileTarget} placeholder={WEB_ACCESS_FILE.target} />
      </Field>
      <If when={props.workspaces} else={<Note>This host's connector predates choosing who gets the file: it gives it to every sandboxed session on the host, in every workspace, members' included. Update it (npx pikibun@latest connect) to keep it to your own sessions or to the workspaces you name.</Note>}>
        <Field label="Workspaces" hint={chosen().length ? "Every sandboxed session of these workspaces gets it, members' included, so their messages use what it holds" : "None ticked: only your own sessions on this host get it, in any workspace"}>
          <Each of={props.workspaces ?? []} key={workspace => workspace.id}>
            {workspace => (
              <Checkbox testID={`extension-file-workspace-${workspace().id}`} label={workspace().name} checked={chosen().includes(workspace().id)} disabled={props.busy}
                onChange={on => choose(workspace().id, on)} />
            )}
          </Each>
        </Field>
      </If>
      <Feedback error={props.error} />
    </FormSheet>
  );
}

function InstallSheet(props: { open: boolean; close: () => void; install: (source: string) => Promise<void>; busy: boolean; error: string }) {
  const source = signal("");
  const parsed = () => {
    try { return { normalized: source().trim() ? normalizeExtensionSource(source().trim()) : undefined, invalid: "" }; }
    catch (reason) { return { normalized: undefined, invalid: reason instanceof Error ? reason.message : "Invalid source" }; }
  };
  return (
    <FormSheet open={props.open} title="Install extension" onClose={() => { if (!props.busy) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={props.busy} onPress={props.close} />
        <Button variant="primary" label={props.busy ? "Asking…" : "Install"} disabled={props.busy || !parsed().normalized}
          onPress={() => { const value = parsed().normalized; if (value) void props.install(value); }} />
      </>}>
      <Banner tone="warning" title="Runs on your machine">An extension runs in this host's connector, as your OS user, with your files, credentials and network. Install only code you trust. npm runs none of its install scripts.</Banner>
      <Field label="Source" hint="npm:<package>@<exact version>, or git:<https URL>@<full commit>" error={parsed().invalid}>
        <TextField monospace value={source()} onChange={value => source.set(value)} disabled={props.busy} maxLength={512} placeholder="npm:cc-safety-net@2.7.2" autoFocus />
      </Field>
      <Feedback error={props.error} />
    </FormSheet>
  );
}
