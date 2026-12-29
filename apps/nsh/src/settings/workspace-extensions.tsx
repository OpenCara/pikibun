import { signal, Text, untracked, View } from "nsh";
import {
  missingNeeds, pikiCommandExtensions, pikiControlPlaneExtensions, pikiExtension, pikiSessionToolExtensions, pikiWorkflowExtensions, sessionToolExtensionOn,
  type PikiExtensionInfo,
} from "../../../../packages/shared/src/piki-extensions";
import {
  descriptionSummary, extensionDescription, extensionLabel, extensionOffer, PIKIBUN, workspaceTools, type ExtensionOffer, type ShadowKind, type WorkspaceTool, type WorkspaceTools,
} from "../../../../packages/shared/src/workspace-tools";
import {
  extensionLimits, extensionPackageKey, isPikiExtensionSource, normalizeExtensionSource, type ExtensionAvailability, type ExtensionFlag, type ExtensionSettings,
  type HostExtensionsReport, type InstalledExtension, type RegistryExtensionMetadata, type WorkspaceExtension,
} from "../../../../packages/shared/src/host-extensions";
import { AUTO_MODE_SOURCE, autoModeModels, autoModelsText } from "../../../../packages/shared/src/auto-mode";
import { segment, type Workspace } from "../shared";
import { session } from "../lib/auth";
import { openExternal } from "../lib/links";
import { createAction, createResource } from "../lib/resource";
import { Icon } from "../icons";
import { monospace, palette, text, weight } from "../theme";
import { Checkbox, Field, TextField } from "../form";
import { Badge, Banner, Button, CardBody, CollapsibleRow, confirm, EmptyState, Feedback, FormSheet, Note, ResourceState, Section, Small } from "../ui";
import { available } from "../components/NotInBrowser";
import { ExtensionSettingsFields } from "./extension-fields";
import { ExtensionsManager, type ExtensionChange } from "./extensions-manager";

interface ExtensionHost {
  id: string; name: string; ownerId: string; ownerName: string;
  report?: HostExtensionsReport; reportedAt?: string; availability?: Record<string, ExtensionAvailability>;
}
interface ExtensionsResponse { extensions: WorkspaceExtension[]; hosts: ExtensionHost[]; admin: boolean; registryMetadata?: Record<string, RegistryExtensionMetadata> }


function flagsOf(source: string, hosts: readonly ExtensionHost[]): ExtensionFlag[] | undefined {
  const known = pikiExtension(source);
  if (known?.controlPlane) return [...known.settings ?? []];
  for (const host of hosts) {
    const installed = [...(host.report?.installed ?? []), ...(host.report?.cached ?? [])].find(item => item.source === source);
    if (installed) return installed.modules.flatMap(module => module.flags);
  }
  return undefined;
}
const installedOn = (hosts: readonly ExtensionHost[]): InstalledExtension[] => hosts.flatMap(host => [...(host.report?.installed ?? []), ...(host.report?.cached ?? [])]);

function AvailabilityBadge(props: { availability?: ExtensionAvailability; source: string }) {
  return (
    <If when={props.availability} else={<Badge>Not reported</Badge>}>
      {availability => availability().status === "installed" ? <Badge tone="success">{isPikiExtensionSource(props.source) ? "Available" : "Installed"}</Badge>
        : isPikiExtensionSource(props.source) ? <Badge tone="warning">Update its connector</Badge>
        : availability().status === "auto-cache" ? <Badge tone="success">Fetched on first use</Badge>
        : availability().status === "other-version" ? <Badge tone="warning">{`${(availability() as { installed: string }).installed.slice((availability() as { installed: string }).installed.lastIndexOf("@") + 1)} installed`}</Badge>
        : <Badge>Missing</Badge>}
    </If>
  );
}

function ToolList(props: { tools: readonly Pick<WorkspaceTool, "name" | "description" | "source" | "mode">[]; sources?: boolean; shadowed?: ReadonlyMap<string, string> }) {
  return (
    <View>
      <Each of={props.tools} key={tool => `${tool.source} ${tool.name}`}>
        {(tool, index) => {
          const by = () => props.shadowed?.get(tool().name);
          return (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 12, rowGap: 2, paddingVertical: 8, borderTopWidth: index() ? 1 : 0, borderColor: palette().border }}>
              <Text style={{ fontFamily: monospace, fontSize: text.small, color: by() ? palette().muted : palette().text, textDecorationLine: by() ? "line-through" : "none" }}>{tool().name}</Text>
              <Text style={{ flex: 1, minWidth: 160, fontSize: text.small, color: palette().muted }}>{descriptionSummary(tool().description) || (by() ? "" : "No description")}</Text>
              <If when={by() || props.sources}>
                <Text style={{ fontSize: text.small, color: palette().muted, numberOfLines: 1 }}>
                  {by() ? `Left out: ${extensionLabel(by()!)} has it` : extensionLabel(tool().source)}
                </Text>
              </If>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

function ToolsOverview(props: { usable: WorkspaceTools }) {
  const own = () => props.usable.tools.filter(tool => tool.origin !== "extension");
  const offered = () => props.usable.tools.filter(tool => tool.origin === "extension");
  return (
    <CollapsibleRow leading={<Icon name="terminal" size={16} color={palette().muted} />} title="Tools sessions can use"
      hint={`${props.usable.tools.length} tools: ${own().length} of Pikibun's own, ${offered().length} from extensions${props.usable.off.length ? ` · ${props.usable.off.length} not added` : ""}`}>
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: text.body, fontWeight: weight.medium, color: palette().text }}>Pikibun's own</Text>
        <Small>In the session's sandbox or through Pikibun, with the session's permissions, tool group and Read-only rules</Small>
        <ToolList tools={own()} sources />
      </View>
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: text.body, fontWeight: weight.medium, color: palette().text }}>From extensions</Text>
        <Small>On the host, outside the sandbox: its calls run for the host's owner and members granted host commands, or for every session where the host's owner allows that</Small>
        <If when={offered().length} else={<Small>{`None: no extension enabled here offers a tool${props.usable.unreported.length ? " that hosts have reported" : ""}.`}</Small>}>
          <ToolList tools={offered()} sources />
        </If>
      </View>
      <If when={props.usable.off.length}><Small>{`Not added here (Add extension adds them): ${props.usable.off.map(tool => tool.name).join(", ")}.`}</Small></If>
      <If when={props.usable.unreported.length}>
        <Small>{`Not listed yet: the tools of ${props.usable.unreported.join(", ")}, which no host that has ${props.usable.unreported.length === 1 ? "it" : "them"} installed has reported.`}</Small>
      </If>
      <Small>Each host offers what it can of these: the browser only with Chromium there, an extension only once it is installed there at this version. A host's owner may add extensions they require of every session on their host.</Small>
    </CollapsibleRow>
  );
}

function extensionHint(offer: ExtensionOffer | undefined, shadowed?: ReadonlyMap<string, string>, limit = 300, note?: string, extra?: string, registered?: string): string {
  const parts: string[] = [];
  if (offer?.description) parts.push(`${descriptionSummary(offer.description, limit)}${note ? ` ${note}` : ""}`);
  if (offer) {
    const names = offer.tools.map(tool => (shadowed?.has(tool.name) ? `${tool.name} (left out)` : tool.name));
    parts.push(names.length ? `${names.length === 1 ? "Tool" : "Tools"}: ${names.join(", ")}` : "No tools: prompt text or hooks only");
  } else if (registered) {
    parts.push(`${descriptionSummary(registered, limit)}`, "Its tools show here once a host that runs it reports them.");
  } else parts.push("What it is and its tools show here once a host that has it installed reports them.");
  if (extra) parts.push(extra);
  return parts.join("\n");
}

export function WorkspaceExtensions(props: { workspace: Workspace }) {
  const { user } = untracked(session);
  const path = () => `/api/workspaces/${segment(props.workspace.id)}/extensions`;
  const resource = createResource<ExtensionsResponse>(path);
  const action = createAction();
  const editing = signal<WorkspaceExtension | "new" | null>(null);
  const managing = signal(false);
  const data = () => resource.data();
  const installs = available("hostExtensions") === true;
  const admin = () => data()?.admin === true;
  async function save(extension: WorkspaceExtension, notice = "Extension saved. Sessions pick it up from their next message."): Promise<boolean> {
    const done = await action.run(async () => { await session().api(path(), { method: "PUT", body: extension }); }, notice);
    if (done) resource.refresh();
    return done;
  }
  function install(host: ExtensionHost, source: string) {
    let done = false;
    void action.run(async () => {
      done = (await session().api<{ done?: boolean }>(`/api/connectors/${segment(host.id)}/extensions/requests`, { method: "POST", body: { action: "install", source } })).done === true;
      if (done) resource.refresh();
    }, () => (done ? `Installed on ${host.name}. Its sessions run it from their next message.`
      : `Asked ${host.name} to install it: it does within half a minute while it is online. Its page shows how it went.`));
  }
  async function remove(extension: WorkspaceExtension) {
    if (!await confirm({ title: "Remove this extension?", confirmLabel: "Remove", destructive: true,
      message: `Sessions stop running ${extension.source} from their next message. Hosts keep it installed until their owners remove it.` })) return;
    await action.run(async () => {
      await session().api(`${path()}?source=${encodeURIComponent(extension.source)}`, { method: "DELETE" });
      resource.refresh();
    }, "Extension removed.");
  }
  async function applyChanges(changes: ExtensionChange[]) {
    let applied = 0;
    const done = await action.run(async () => {
      try {
        for (const change of changes) {
          if (change.remove) await session().api(`${path()}?source=${encodeURIComponent(change.source)}`, { method: "DELETE" });
          else await session().api(path(), { method: "PUT", body: change.extension });
          applied += 1;
        }
      } catch (reason) {
        if (applied) { resource.refresh(); managing.set(false); }
        const detail = reason instanceof Error ? reason.message : String(reason);
        throw new Error(applied ? `Saved ${applied} of ${changes.length} changes, then: ${detail}` : detail);
      }
    }, () => `${changes.length === 1 ? "Change" : `${changes.length} changes`} saved. Sessions pick ${changes.length === 1 ? "it" : "them"} up from their next message.`);
    if (done) { resource.refresh(); managing.set(false); }
  }
  function removeSessionTools(source: string) {
    void action.run(async () => {
      await session().api(`${path()}?source=${encodeURIComponent(source)}`, { method: "DELETE" });
      resource.refresh();
    }, "Removed. Sessions stop offering its tools from their next message.");
  }
  const sessionToolSources = new Set<string>(pikiSessionToolExtensions().map(item => item.source));
  const filter = signal("");
  const matches = (...values: readonly string[]) => {
    const wanted = filter().trim().toLowerCase();
    return !wanted || values.some(value => value.toLowerCase().includes(wanted));
  };
  const listed = () => (data()?.extensions ?? []).filter(extension => !sessionToolSources.has(extension.source));
  const sessionToolsOn = () => pikiSessionToolExtensions().filter(item => !item.retired && (item.core || sessionToolExtensionOn(data()?.extensions ?? [], item.source)));
  const shownSessionTools = () => sessionToolsOn().filter(item => matches(item.title, item.source, ...item.sessionTools ?? []));
  const shownListed = () => listed().filter(extension => matches(pikiExtension(extension.source)?.title ?? "", extension.source,
    ...extensionOffer(extension.source, installed())?.tools.map(tool => tool.name) ?? []));
  const filterable = () => sessionToolsOn().length + listed().length > 6;
  const sessionToolsOff = () => pikiSessionToolExtensions().filter(item => !item.retired && !item.core && !sessionToolExtensionOn(data()?.extensions ?? [], item.source));
  const installed = () => installedOn(data()?.hosts ?? []);
  const usable = () => (data() ? workspaceTools(data()!.extensions, installed()) : undefined);
  const shadowedOf = (source: string) => new Map((usable()?.shadowed ?? []).filter(item => item.source === source).map(item => [item.name, item.by]));
  const conflicts = () => {
    const result: { kind: ShadowKind; tool: string; by: string; sources: string[] }[] = [];
    for (const item of usable()?.shadowed ?? []) {
      const conflict = result.find(other => other.kind === item.kind && other.tool === item.name && other.by === item.by);
      if (conflict) conflict.sources.push(item.source);
      else result.push({ kind: item.kind, tool: item.name, by: item.by, sources: [item.source] });
    }
    return result;
  };
  return (
    <Section title="Extensions" testID="workspace-extensions" info={<View style={{ gap: 8 }}>
      <Note>Pi extensions add tools, prompt text and hooks to this workspace's sessions. A session runs those enabled here that its host has installed at the same version: its host's owner installs them there, from the host's page or with pikibun extensions. Sandboxed Linux and macOS hosts fetch npm: extensions themselves on first use, checked against the digest Pikibun locked from npm when the extension was added, and run them only in the session's sandbox.</Note>
      <Note>Tools sessions can use lists every tool they get: Pikibun's own, which the session-tool extensions below add, the built-in code mode, and those of the extensions enabled here, as hosts that have them report them.</Note>
      <Note>A new workspace starts with Pikibun's starter set on: Git, GitHub and its command-line tool, Node.js, Python, scheduled prompts, other sessions, workspace management, artifacts, skills, context files and web access. A document source's reader comes with the first source of its kind. Add the others (Rust, Go, the browser, the tunnel, ...) with Add extension, and remove what you don't want.</Note>
      <Note>Each row shows what the extension is in a line: open it for the whole description, its tools and its switches. The filter finds an extension by its name, its source or one of its tools.</Note>
      <Note>Installed extensions run in the session's sandbox on Linux hosts, and on macOS hosts with the sandbox, within the network access above, and their tools run for anyone who may send the session messages. Elsewhere, and for Pikibun's own, they run on the host, as its owner's OS user, outside the sandbox: their tool calls run like host commands, for the host's owner and members granted host commands, and for everyone else only where the host's owner lets every session run them.</Note>
      <Note>Settings are the extension's own options. Never put secrets in them: an extension reads keys on its host, which its owner sets up.</Note>
    </View>} action={admin() ? (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <If when={data()}><Button small variant="outline" icon="list" label="Manage all" testID="manage-extensions" onPress={() => { action.clear(); managing.set(true); }} /></If>
        <If when={listed().length < extensionLimits.workspace || sessionToolsOff().length > 0}>
          <Button small variant="outline" icon="plus" label="Add extension" onPress={() => editing.set("new")} />
        </If>
      </View>
    ) : undefined}>
      <ResourceState inline loading={resource.loading() && !data()} error={resource.error()} retry={resource.refresh}>
        <If when={data()}>
          {current => (
            <>
              <If when={usable()}>{tools => <ToolsOverview usable={tools()} />}</If>
              <If when={filterable()}>
                <CardBody>
                  <TextField testID="extensions-filter" value={filter()} onChange={value => filter.set(value)} maxLength={80} placeholder="Filter by name, source or tool" />
                  <If when={filter().trim() && !shownSessionTools().length && !shownListed().length}><Small testID="extensions-filter-empty">{`Nothing here matches “${filter().trim()}”. Add extension offers what this workspace doesn't have.`}</Small></If>
                </CardBody>
              </If>
              <Each of={shownSessionTools()} key={item => item.source}>
                {item => (
                  <CollapsibleRow testID={`session-tools-${item().name}`} leading={<Icon name="tool" size={16} color={palette().muted} />} title={`${item().title} · ${item().source}`}
                    hint={extensionHint(extensionOffer(item().source, installed()), undefined, 110)}
                    trailing={<Badge tone={item().core ? "neutral" : "success"}>{item().core ? "Always on" : "On"}</Badge>}>
                    <Small>{`${item().description}${item().core ? "" : item().optIn ? " Hosts on older connectors don't have it." : " Hosts on older connectors offer its tools whatever is chosen here."}`}</Small>
                    <If when={!item().core && admin()}>
                      <View style={{ flexDirection: "row" }}>
                        <Button small variant="outline" icon="trash" label="Remove" testID={`session-tools-remove-${item().name}`} disabled={action.busy()} onPress={() => removeSessionTools(item().source)} />
                      </View>
                    </If>
                  </CollapsibleRow>
                )}
              </Each>
              <If when={!listed().length}>
                <EmptyState title="No other extensions">{admin() ? "Add one of Pikibun's tools, such as Node.js or Python, or a Pi extension, such as npm:cc-safety-net@2.7.2 or piki:gh (the GitHub CLI), to run it in this workspace's sessions." : "Owners and admins add the extensions this workspace's sessions run."}</EmptyState>
              </If>
              <Each of={shownListed()} key={extension => extension.source}>
                {extension => {
                  const cli = () => pikiExtension(extension().source);
                  const controlPlane = () => cli()?.controlPlane === true;
                  const offer = () => extensionOffer(extension().source, installed());
                  const hostsWithIt = () => current().hosts.filter(host => host.availability?.[extension().source]?.status === "installed").length;
                  const hostsFetching = () => current().hosts.filter(host => host.availability?.[extension().source]?.status === "auto-cache").length;
                  const registered = () => (offer() ? undefined : extensionDescription(extension().source, installed(), current().registryMetadata));
                  const missing = () => (extension().enabled ? missingNeeds(extension().source, current().extensions) : []);
                  const needsNote = () => missing().length ? `Does nothing without ${missing().map(item => item.title).join(" and ")}, which ${missing().length === 1 ? "is" : "are"} off here` : undefined;
                  return (
                    <CollapsibleRow leading={<Icon name={controlPlane() ? "sparkles" : "tool"} size={16} color={palette().muted} />} title={cli() ? `${cli()!.title} · ${extension().source}` : extension().source}
                      hint={controlPlane() ? `${descriptionSummary(cli()!.description, 110)}\nRuns in Pikibun itself: hosts install nothing`
                        : extensionHint(offer(), extension().enabled ? shadowedOf(extension().source) : undefined, 110, undefined,
                        [`${cli() ? "On" : "Installed on"} ${hostsWithIt()} of ${current().hosts.length} ${current().hosts.length === 1 ? "host" : "hosts"}${hostsFetching() ? `; ${hostsFetching()} more fetch it in their sandbox on first use` : ""}`, needsNote()].filter(Boolean).join("\n"), registered())}
                      trailing={<Badge tone={extension().enabled ? "success" : "neutral"}>{extension().enabled ? "On" : "Off"}</Badge>}>
                      <Each of={missing()} key={item => item.source}>
                        {needed => (
                          <Banner tone="warning" testID={`needs-${needed().name}`} title={`Needs ${needed().title}`} actions={admin() ? <Button small variant="outline" label={`Add ${needed().title}`} disabled={action.busy()}
                            onPress={() => void save({ source: needed().source, enabled: true, tools: "automatic", settings: {} }, `${needed().title} added. Sessions offer its tools from their next message.`)} /> : undefined}>
                            {`${cli()?.title ?? extension().source} works through ${needed().title} (${needed().source}), which is off in this workspace, so it does nothing. ${admin() ? "Add it here, or with Add extension." : "A workspace owner or admin adds it."}`}
                          </Banner>
                        )}
                      </Each>
                      <If when={controlPlane() ? undefined : offer()?.description ?? registered()}>{description => <Small>{description().trim()}</Small>}</If>
                      <If when={offer()?.tools.length}>
                        <ToolList tools={offer()!.tools.map(tool => ({ ...tool, source: extension().source }))} shadowed={extension().enabled ? shadowedOf(extension().source) : undefined} />
                      </If>
                      <If when={controlPlane()}>
                        <Small>{`${cli()?.description ?? ""} Members see Auto in the new session's host and model menus, and in a session's model menu, while it is on.`}</Small>
                        <If when={extension().source === AUTO_MODE_SOURCE}>
                          <Small testID="auto-mode-models">{autoModeModels([extension()]) !== undefined
                            ? `Auto chooses only among: ${autoModelsText(autoModeModels([extension()]) ?? [])}. Each member can narrow it further for their own messages under Your Auto models.`
                            : "Auto chooses among every model the session's host offers: set models under Edit to limit it. Each member can narrow it for their own messages under Your Auto models."}</Small>
                        </If>
                      </If>
                      <Each of={controlPlane() ? [] : current().hosts} key={host => host.id}>
                        {host => {
                          const availability = () => host().availability?.[extension().source];
                          const installable = () => installs && !cli() && host().ownerId === user.id && host().report?.remoteInstalls === true && availability() && availability()!.status !== "installed" && availability()!.status !== "auto-cache";
                          return (
                            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                              <Icon name="server" size={16} color={palette().muted} />
                              <View style={{ flex: 1, minWidth: 120 }}>
                                <Text style={{ fontSize: text.body, color: palette().text }}>{host().name}</Text>
                                <Small>{`Hosted by ${host().ownerId === user.id ? "you" : host().ownerName}`}</Small>
                              </View>
                              <AvailabilityBadge availability={availability()} source={extension().source} />
                              <If when={installable()}>
                                <Button small variant="outline" label={availability()?.status === "other-version" ? "Update" : "Install"} disabled={action.busy()} onPress={() => install(host(), extension().source)} />
                              </If>
                            </View>
                          );
                        }}
                      </Each>
                      <If when={!current().hosts.length && !controlPlane()}><Small>No host is connected to this workspace yet</Small></If>
                      <If when={cli()?.tool && cli()?.install && cli()?.account}>
                        <Small>{`Each host needs ${cli()?.tool} installed (${cli()?.install}) where its sandbox finds it. It acts as the session's owner, with ${cli()?.account} in Pikibun: it reads the workspace's repositories, and writes only outside Read only, on the session owner's own host, or on a host the owner trusts with their account (Settings → Hosts). Turn on read-only under Edit to keep it from writing.`}</Small>
                        <View style={{ flexDirection: "row" }}><Button small variant="ghost" icon="external-link" label="How to install it" onPress={() => openExternal(cli()!.install!)} /></View>
                      </If>
                      <If when={admin()}>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                          <Checkbox label="Enabled" checked={extension().enabled} disabled={action.busy()}
                            onChange={value => void save({ ...extension(), enabled: value }, value ? "Extension on." : "Extension off.")} />
                          <View style={{ flex: 1 }} />
                          <Button small variant="outline" icon="pencil" label="Edit" disabled={action.busy()} onPress={() => editing.set(extension())} />
                          <Button small variant="ghost" icon="trash" label="Remove" disabled={action.busy()} onPress={() => void remove(extension())} />
                        </View>
                      </If>
                    </CollapsibleRow>
                  );
                }}
              </Each>
              <Each of={conflicts()} key={conflict => `${conflict.kind} ${conflict.tool} ${conflict.by}`}>
                {conflict => {
                  const one = () => conflict().sources.length === 1;
                  return (
                    <CardBody>
                      <If when={conflict().kind === "own"}>
                        <Banner tone="warning" title={`${conflict().tool} is one of Pikibun's own tools`}>
                          {`${conflict().sources.join(" and ")} ${one() ? "registers" : "register"} a tool named ${conflict().tool}, like Pikibun's own${conflict().by === PIKIBUN ? "" : ` (${conflict().by})`}. Sessions keep Pikibun's, even while it is turned off here, and leave out the ${one() ? "extension's" : "extensions'"}.`}
                        </Banner>
                      </If>
                      <If when={conflict().kind === "extension"}>
                        <Banner tone="warning" title={`${one() ? "Two" : "Several"} extensions offer ${conflict().tool}`}>
                          {`${[conflict().by, ...conflict().sources].join(" and ")} ${one() ? "both" : "all"} register a tool named ${conflict().tool}. Sessions keep the first one's, in this list's order, and leave out the ${one() ? "other's" : "others'"}.`}
                        </Banner>
                      </If>
                      <If when={conflict().kind !== "own" && conflict().kind !== "extension"}>
                        <Banner tone="info" title={`${conflict().by} replaces the built-in ${conflict().tool}`}>
                          {`It registers a tool named ${conflict().tool}, like ${conflict().sources.join(" and ")}: sessions use the extension's instead of the built-in.`}
                        </Banner>
                      </If>
                    </CardBody>
                  );
                }}
              </Each>
            </>
          )}
        </If>
      </ResourceState>
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
      <If when={editing() && data() ? editing() : null}>
        {current => (
          <ExtensionSheet extension={current() === "new" ? undefined : current() as WorkspaceExtension} taken={data()!.extensions} installed={installed()} sessionTools={sessionToolsOff()}
            flags={current() === "new" ? undefined : flagsOf((current() as WorkspaceExtension).source, data()!.hosts)}
            close={() => editing.set(null)} save={async extension => { if (await save(extension)) editing.set(null); }} busy={action.busy()} error={action.error()} />
        )}
      </If>
      <If when={managing() && data() ? data() : null}>
        {current => (
          <ExtensionsManager extensions={current().extensions} used={listed().length} close={() => managing.set(false)} apply={applyChanges}
            busy={action.busy()} error={action.error()} />
        )}
      </If>
    </Section>
  );
}

function ExtensionSheet(props: { extension?: WorkspaceExtension; taken: readonly WorkspaceExtension[]; installed: readonly InstalledExtension[]; flags?: ExtensionFlag[];
  sessionTools: readonly PikiExtensionInfo[];
  close: () => void; save: (extension: WorkspaceExtension) => Promise<void>; busy: boolean; error: string }) {
  const existing = untracked(() => props.extension);
  const source = signal(existing?.source ?? "");
  const settings = signal<ExtensionSettings>(existing?.settings ?? {});
  const parsed = () => {
    try { return { normalized: source().trim() ? normalizeExtensionSource(source().trim()) : undefined, invalid: "" }; }
    catch (reason) { return { normalized: undefined, invalid: reason instanceof Error ? reason.message : "Invalid source" }; }
  };
  const normalized = () => parsed().normalized;
  const cli = () => (normalized() ? pikiExtension(normalized()!) : undefined);
  const sessionTool = () => Boolean(cli()?.sessionTools);
  const replacing = () => (!existing && normalized() && !sessionTool() ? props.taken.find(item => extensionPackageKey(item.source) === extensionPackageKey(normalized()!)) : undefined);
  const offer = () => (normalized() ? extensionOffer(normalized()!, props.installed) : undefined);
  const offered = () => pikiCommandExtensions().filter(item => !props.taken.some(used => used.source === item.source));
  const workflows = () => pikiWorkflowExtensions().filter(item => !props.taken.some(used => used.source === item.source));
  const features = () => pikiControlPlaneExtensions().filter(item => !props.taken.some(used => used.source === item.source));
  const editingCli = Boolean(existing && isPikiExtensionSource(existing.source));
  const extra = () => Object.keys(settings()).filter(name => !props.flags?.some(flag => flag.name === name));
  function submit() {
    const value = normalized();
    if (value) void props.save(sessionTool() ? { source: value, enabled: true, tools: "automatic", settings: {} }
      : { source: value, enabled: existing?.enabled ?? true, tools: "automatic", settings: settings() });
  }
  return (
    <FormSheet open title={existing ? "Edit extension" : "Add extension"} onClose={() => { if (!props.busy) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={props.busy} onPress={props.close} />
        <Button variant="primary" label={props.busy ? "Saving…" : "Save"} disabled={props.busy || !normalized()} onPress={submit} />
      </>}>
      <If when={!existing && props.sessionTools.length}>
        <Field label="Pikibun tools" hint="The session's own tools, which run in its sandbox or through Pikibun, as the owner's tool group allows. They take none of the workspace's places.">
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Each of={props.sessionTools} key={item => item.source}>
              {item => <Button small variant={normalized() === item().source ? "primary" : "outline"} label={item().title} disabled={props.busy} onPress={() => source.set(item().source)} />}
            </Each>
          </View>
        </Field>
      </If>
      <If when={!existing && offered().length}>
        <Field label="Command-line tools" hint="These come with every host's connector: each host needs only the command itself, signed in by its owner.">
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Each of={offered()} key={item => item.source}>
              {item => <Button small variant={normalized() === item().source ? "primary" : "outline"} label={item().title} disabled={props.busy} onPress={() => source.set(item().source)} />}
            </Each>
          </View>
        </Field>
      </If>
      <If when={!existing && workflows().length}>
        <Field label="Workflows" hint="These come with every host's connector too: they guide how the agent works with the session's own tools, and add none. Set their settings with Edit once added.">
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Each of={workflows()} key={item => item.source}>
              {item => <Button small variant={normalized() === item().source ? "primary" : "outline"} label={item().title} disabled={props.busy} onPress={() => source.set(item().source)} />}
            </Each>
          </View>
        </Field>
      </If>
      <If when={!existing && features().length}>
        <Field label="Pikibun features" hint="These run in Pikibun itself, not on hosts, so nothing is installed anywhere: they change what members can choose.">
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Each of={features()} key={item => item.source}>
              {item => <Button small variant={normalized() === item().source ? "primary" : "outline"} label={item().title} disabled={props.busy} onPress={() => source.set(item().source)} />}
            </Each>
          </View>
        </Field>
      </If>
      <Field label="Source" error={parsed().invalid} hint={editingCli ? (cli()?.controlPlane ? "Part of Pikibun itself, not of hosts' connectors" : "Built into the connector: its version is each host's connector's")
        : existing ? "Change the version to move every host to it: until a host's owner installs it there, sessions on that host run without it"
        : "npm:<package>@<exact version>, git:<https URL>@<full commit>, or piki:<name>. A Pi extension package, pinned"}>
        <TextField monospace value={source()} onChange={value => source.set(value)} disabled={props.busy || editingCli} maxLength={512} placeholder="npm:cc-safety-net@2.7.2" autoFocus={!existing} />
      </Field>
      <If when={cli()?.controlPlane}><Note>{`${cli()!.description}${cli()!.settings?.length ? existing ? "" : " Set its settings with Edit once added." : " It has no settings."}`}</Note></If>
      <If when={cli()?.controlPlane ? undefined : offer()} else={<If when={normalized() && !cli()?.controlPlane}><Note>What it is and its tools show here once a host that has it installed at this version reports them.</Note></If>}>
        {current => (
          <View style={{ gap: 8 }}>
            <If when={current().description}><Note>{`${current().description!.trim()}${cli()?.tool ? ` It runs ${cli()!.tool} as the host's owner is signed in to it.` : ""}`}</Note></If>
            <If when={current().tools.length} else={<Note>No tools: it adds prompt text or hooks only.</Note>}>
              <ToolList tools={current().tools.map(tool => ({ ...tool, source: normalized()! }))} shadowed={new Map(current().tools.filter(tool => tool.own).map(tool => [tool.name, PIKIBUN]))} />
            </If>
          </View>
        )}
      </If>
      <If when={replacing()}><Note>{`The workspace uses ${replacing()?.source}: this replaces it, in its place.`}</Note></If>
      <If when={!existing && !replacing() && normalized() ? missingNeeds(normalized()!, props.taken) : []}>
        {needed => <If when={needed().length}><Note>{`It works through ${needed().map(item => `${item.title} (${item.source})`).join(" and ")}, off here: adding it adds ${needed().length === 1 ? "that" : "those"} too, unless this workspace turned ${needed().length === 1 ? "it" : "them"} off itself. Its row then says so, with a button that turns ${needed().length === 1 ? "it" : "them"} on.`}</Note></If>}
      </If>
      <If when={existing && (!cli()?.controlPlane || cli()!.settings?.length)}>
        <If when={props.flags !== undefined} else={<Note>Its settings show here once a host that has it installed reports them.</Note>}>
          <If when={props.flags?.length || extra().length} else={<Note>This extension has no settings.</Note>}>
            <ExtensionSettingsFields flags={props.flags ?? []} settings={settings()} onChange={value => settings.set(value)} busy={props.busy} />
            <Note>Never put secrets here: every member of the workspace can read these, and they are in its audit log.</Note>
          </If>
        </If>
      </If>
      <Feedback error={props.error} />
    </FormSheet>
  );
}
