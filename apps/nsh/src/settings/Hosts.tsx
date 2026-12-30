import { signal, Text, untracked, View, type JSX } from "nsh";
import type { ConnectorInfo } from "../../../../packages/shared/src/connector";
import { hostDescriptionLimit } from "../../../../packages/shared/src/host-descriptions";
import type { TrustedHostsResponse } from "../../../../packages/shared/src/trusted-hosts";
import { modelKey, segment, type MeshHost, type MeshOfferState } from "../shared";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import { timestamp } from "../lib/format";
import { createAction, createResource } from "../lib/resource";
import { hostTabs, type HostTab } from "../lib/own-tabs";
import { computerTitle, hostsHere, localHosts } from "../lib/this-computer";
import { connectorVersionShown, newestConnector } from "../lib/connector-version";
import { palette, text, weight } from "../theme";
import { ConnectionStatus, createConnections, HostCapabilities, HostLinkRows, hostTone } from "../hosts";
import { CheckControl, Field, TextField } from "../form";
import {
  Badge, Banner, Button, CardBody, confirm, CopyField, EmptyState, Feedback, FormSheet, Note, ResourceState, Row, Section, Small, StatusDot,
} from "../ui";
import { Card } from "./accounts";
import { HostAdminsSection, HostCommandGrantsSection, HostCompactionSection, HostConfigSection, ModelsSection } from "./host-sections";
import { HostExtensionsSection } from "./host-extensions";
import { HostFormerSessionsSection } from "./host-former";
import { HostAgentActivitySection } from "./host-agents";
import { BROWSER_ONLY, BROWSER_TRUST, BrowserOnlyNote, confirmWhere, HostTokenTrustSection } from "./token-trust";
import { createSharedHosts, MachineWork, runsIt, SharedHostsWatch, type SharedHost } from "../components/MachineWork";
import { AdvancedSettings, SectionPage, type SectionProps } from "./parts";
import { TabbedPage } from "./tabs";

export const sharedInfo = <View style={{ gap: 8 }}>
  <Note>Hosts other members shared into your workspaces. You can run your own sessions on them; their operator sees your prompts and repository files. Agents, session permissions and its owner's credentials are not shared.</Note>
  <Note>Some things act with your own account: pushes, where a workspace's push access uses the session owner's account, and gh, glab and az writes (pull requests, comments, merges). They work in your sessions on your own hosts, and on a host here only once you trust it with your account. It starts off, and only you choose it, for each host.</Note>
  <Note>A host you trust also acts for you on the workspace's other hosts: an agent working on your message there lists, reads, messages and starts your sessions on them, with exactly your permissions.</Note>
  <Note>A host you trust receives your token. Its owner can read it while it is valid and act as you anywhere your account reaches, not only in the workspace's repositories. Pikibun resets a GitHub sign-in's token after each push, but tokens for gh writes, and other providers' tokens, stay valid. Trust only hosts whose owners you trust.</Note>
</View>;

export interface Trust {
  trusted: (connectorId: string) => boolean;
  browserOnly: (connectorId: string) => boolean;
  anyBrowserOnly: () => boolean;
  busy: () => boolean;
  browser: boolean;
  error: () => string;
  notice: () => string;
  change: (connector: ConnectorInfo, on: boolean, asked?: boolean) => Promise<void>;
}

export const BROWSER_ONLY_SERVED = "Since the connector 0.66.0, your hosts no longer count a browser's choice of the hosts you trust with your account: only the app or one of your hosts makes it. Until you confirm it, your sessions on a host that only a browser trusted with your account push and write with no account of yours.";

function servedHint(trust: Trust, connector: ConnectorInfo): string {
  if (trust.trusted(connector.id)) return `Your sessions here push and write with your account${trust.browser ? ` · ${BROWSER_TRUST}` : ""}`;
  if (trust.browserOnly(connector.id)) return `${BROWSER_ONLY}: ${confirmWhere()}, and your sessions here push and write with your account`;
  return `Off: your account's tokens never reach this host${trust.browser ? ` · ${BROWSER_TRUST}` : ""}`;
}

export function createTrust(): Trust {
  const trusted = createResource<TrustedHostsResponse>(() => "/api/served-hosts");
  const action = createAction();
  const browser = untracked(session).mesh.kind === "browser";
  const trust: Trust = {
    trusted: connectorId => (trusted.data()?.hosts ?? []).some(host => host.connectorId === connectorId),
    browserOnly: connectorId => (trusted.data()?.browserOnly ?? []).some(host => host.connectorId === connectorId),
    anyBrowserOnly: () => (trusted.data()?.browserOnly ?? []).length > 0,
    busy: () => action.busy() || !trusted.data() || browser,
    browser,
    error: () => trusted.error() || action.error(),
    notice: () => action.notice(),
    async change(connector, on, asked = true) {
      if (action.busy() || on === trust.trusted(connector.id)) return;
      if (on && asked && !await confirm({ title: `Trust ${connector.name} with your account?`, confirmLabel: "Trust host", destructive: true,
        message: `Your sessions on ${connector.ownerName}'s host will push and write with your own account, so the host receives your token. ${connector.ownerName} can read it while it is valid and act as you anywhere your account reaches. Agents working on your messages there will also reach your sessions on the workspace's other hosts, as you.${connector.capabilities.unsandboxed ? " This host runs without a sandbox." : ""}` })) return;
      await action.run(async () => {
        await session().api(`/api/served-hosts/${segment(connector.id)}`, { method: on ? "PUT" : "DELETE" });
        trusted.refresh();
      }, on ? `Your sessions on ${connector.name} now push and write with your account.` : `${connector.name} no longer receives your account's tokens.`);
    },
  };
  return trust;
}

function SharedMachine(props: { host: SharedHost; newest: () => string | undefined; openSession: (id: string) => void; back?: JSX.Element }) {
  const trust = createTrust();
  const connector = () => props.host.connector;
  const version = () => connectorVersionShown(connector(), props.newest(), "member");
  return (
    <SectionPage testID="shared-host">
      <View style={{ gap: 10 }}>
        {props.back}
        <MachineTitle connector={connector()} />
        <Each of={props.host.described} key={item => item.workspace}>
          {item => <Small testID={`shared-host-description-${item().workspace}`}>{props.host.described.length > 1 ? `${item().name}: ${item().text}` : item().text}</Small>}
        </Each>
        <Small testID="shared-host-whose">{`${connector().ownerName} runs it, and only ${connector().ownerName} changes its settings. It is shared with ${props.host.workspaces.join(", ")}.`}</Small>
      </View>
      <MachineWork connector={connector()} openSession={props.openSession} />
      <Section title="Your account" testID="host-trust" info={sharedInfo}>
        <Row title="Trust with my account" testID={`host-trust-${connector().id}`} hint={servedHint(trust, connector())}
          trailing={<If when={!trust.browser && !trust.trusted(connector().id) && trust.browserOnly(connector().id)}
            else={<CheckControl testID={`host-trust-toggle-${connector().id}`} label={`Trust ${connector().name} with my account`} checked={trust.trusted(connector().id)}
              disabled={trust.busy()} onChange={value => void trust.change(connector(), value)} />}>
            <Button small variant="primary" icon="check" label="Confirm" testID={`host-trust-confirm-${connector().id}`} disabled={trust.busy()}
              onPress={() => void trust.change(connector(), true, false)} />
          </If>} />
        <If when={trust.browserOnly(connector().id)}><BrowserOnlyNote testID="host-trust-browser-only" text={BROWSER_ONLY_SERVED} /></If>
        <If when={trust.error() || trust.notice()}><CardBody><Feedback error={trust.error()} notice={trust.notice()} /></CardBody></If>
      </Section>
      <Section title="Connection" bare>
        <View style={{ gap: 8 }}>
          <Card>
            <Row title="Status" trailing={<ConnectionStatus connector={connector()} />} />
            <HostLinkRows connector={connector()} />
            <Row title="Connector" testID="shared-host-version" hint={connector().version ? version().hint : "Shown to a workspace's owners and admins, by connectors that tell it"}
              trailing={<Badge tone={version().behind ? "warning" : "neutral"}>{version().label}</Badge>} />
          </Card>
          <HostCapabilities connector={connector()} />
        </View>
      </Section>
      <Section title="Models">
        <If when={connector().models.length} else={<Row title="No models offered" />}>
          <Each of={connector().models} key={model => modelKey(model)}>{model => <Row title={model().name} />}</Each>
        </If>
      </Section>
    </SectionPage>
  );
}

function MachineTitle(props: { connector: ConnectorInfo; children?: JSX.Element }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <StatusDot tone={hostTone(props.connector)} />
      <Text role="header" testID="host-title" style={{ flex: 1, minWidth: 0, numberOfLines: 1, fontSize: text.reading, fontWeight: weight.medium, color: palette().text }}>{props.connector.name}</Text>
      {props.children}
    </View>
  );
}

export function PairHostSheet(props: { open: boolean; onClose: () => void; refresh: () => void; go: SectionProps["go"] }) {
  const done = () => { props.refresh(); props.onClose(); };
  return (
    <FormSheet open={props.open} wide title="Add a machine" onClose={props.onClose} testID="pair-host-sheet" footer={<Button variant="primary" label="Done" onPress={done} />}>
      <Note>A machine that runs agents is a host, one of a person's devices: a computer that runs the pikibun connector. It isn't paired with anything. It becomes yours by a code one of your devices shows, or, on this device's network, by its token under On this network.</Note>
      <Field label="1. Here, show a code">
        <Button small variant="outline" icon="key" label="Open Devices" onPress={() => { props.onClose(); props.go({ name: "you", tab: "devices" }); }} />
      </Field>
      <Field label="2. On the machine, run this and paste the code"><CopyField testID="pair-command" value="pikibun mesh join" label="Copy command" /></Field>
      <Note>A host that was started by itself made a person of its own. Joining yours drops that one. To let a workspace's other members start sessions on it, share it with the workspace on its page here, or on the host with pikibun mesh share.</Note>
    </FormSheet>
  );
}

export function MachinePage(props: { id: string; tab: HostTab; onTab: (tab: HostTab) => void; onBack?: () => void; openSession: (id: string) => void; go: SectionProps["go"] }) {
  const own = createConnections(() => "/api/connectors");
  const shared = createSharedHosts();
  const connector = () => own.data()?.connectors.find(item => item.id === props.id && runsIt(item));
  const lent = () => shared.listed().find(item => item.connector.id === props.id);
  const looking = () => (own.loading() && !own.data()) || shared.loading();
  const newest = () => newestConnector();
  const back = () => (
    <If when={props.onBack}>
      <View style={{ flexDirection: "row", marginLeft: -8 }}>
        <Button small variant="ghost" icon="chevron-left" label="Machines" testID="hosts-back" onPress={() => props.onBack?.()} />
      </View>
    </If>
  );
  const kind = () => (connector() ? "own" : lent() ? "shared" : "none");
  return (
    <View testID="machine-page" style={{ flex: 1 }}>
      <If when={kind() !== "own" && (own.data() || own.error())}><SharedHostsWatch shared={shared} /></If>
      <Each of={[kind()]} key={value => value}>
        {value => {
          const found = untracked(value);
          if (found === "own") return <HostSections connector={untracked(connector)!} connectorOf={connector} newest={newest} tab={props.tab} onTab={props.onTab} openSession={props.openSession} refresh={own.refresh} go={props.go} back={back()} />;
          if (found === "shared") {
            const first = untracked(lent)!;
            return <SharedMachine host={lent() ?? first} newest={newest} openSession={props.openSession} back={back()} />;
          }
          return (
            <SectionPage testID="host-detail">
              {back()}
              <ResourceState inline loading={looking()} error={own.error()} retry={own.refresh}><EmptyState title="Machine not found">It may have been removed, or is no longer shared with you.</EmptyState></ResourceState>
            </SectionPage>
          );
        }}
      </Each>
    </View>
  );
}

function HostSections(props: { connector: ConnectorInfo; connectorOf: () => ConnectorInfo | undefined; newest: () => string | undefined; tab: HostTab; onTab: (tab: HostTab) => void; openSession: (id: string) => void; refresh: () => void; go: SectionProps["go"]; back: JSX.Element }) {
  const data = useAppData();
  const connector = () => props.connectorOf() ?? props.connector;
  const local = () => (hostsHere ? localHosts().withDevice(connector().id) : undefined);
  const share = createAction();
  const revokeAction = createAction();
  const reconnecting = signal(false);
  const pairing = signal(false);
  const renameAction = createAction();
  const renaming = signal(false);
  const newName = signal("");
  const owner = () => connector().role !== "admin";
  const version = () => connectorVersionShown(connector(), props.newest(), "own");
  const describeAction = createAction();
  const describing = signal(false);
  const newDescription = signal("");
  const description = () => Object.values((connector() as Partial<MeshHost>).mesh?.descriptions ?? {}).find(item => item.owners !== undefined)?.owners ?? "";
  const openDescribe = () => { describeAction.clear(); newDescription.set(description()); describing.set(true); };
  async function describe() {
    const next = newDescription().trim();
    if (describeAction.busy() || !owner()) return;
    if (next === description()) { describing.set(false); return; }
    const saved = await describeAction.run(async () => {
      await session().api(`/api/connectors/${segment(connector().id)}`, { method: "PATCH", body: { description: next || null } });
      props.refresh();
    }, next ? "Description saved. A workspace where you aren't an owner or admin uses it once one of them accepts it." : "Description removed");
    if (saved) describing.set(false);
  }
  const openRename = () => { renameAction.clear(); newName.set(connector().name); renaming.set(true); };
  async function rename() {
    const next = newName().trim();
    if (renameAction.busy() || !owner() || !next) return;
    if (next === connector().name) { renaming.set(false); return; }
    const saved = await renameAction.run(async () => {
      await session().api(`/api/connectors/${segment(connector().id)}`, { method: "PATCH", body: { name: next } });
      props.refresh();
    }, "Host renamed");
    if (saved) renaming.set(false);
  }
  const associated = () => [...new Set([...(connector().connectedWorkspaceIds ?? []), ...connector().workspaceIds])];
  const sharingRows = (): ShareTarget[] => {
    if (data.workspacesLoading()) return [];
    const listed = data.workspaces().filter(workspace => !workspace.personal || associated().includes(workspace.id));
    const known = new Set(listed.map(workspace => workspace.id));
    return [
      ...listed.map(workspace => ({ id: workspace.id, name: workspace.name, personal: Boolean(workspace.personal) })),
      ...associated().filter(id => !known.has(id)).map(id => ({ id, name: id, personal: false })),
    ];
  };
  const sharedCount = () => sharingRows().filter(row => connector().workspaceIds.includes(row.id)).length;
  const shareable = () => sharingRows().filter(row => !row.personal).length;
  async function remove() {
    if (!await confirm({ title: `Permanently remove ${connector().name}?`, confirmLabel: "Remove permanently", destructive: true,
      message: "This permanently removes the host from your list, invalidates its credentials and stops sharing it in all workspaces. Existing sessions and their historical host references remain, but cannot run on this host. Local files are not deleted. To use this machine again, pair it as a new host." })) return;
    await revokeAction.run(async () => {
      await session().api(`/api/connectors/${segment(connector().id)}/permanent`, { method: "DELETE" });
      props.go({ name: "machines" });
      props.refresh();
    });
  }
  async function revoke() {
    if (!await confirm({ title: `Revoke ${connector().name}?`, confirmLabel: "Revoke host", destructive: true,
      message: "This disconnects its runtime and blocks work in every connected workspace, including your own sessions. Pair again to reconnect; existing session records are not deleted." })) return;
    await revokeAction.run(async () => {
      await session().api(`/api/connectors/${segment(connector().id)}`, { method: "DELETE" });
      props.refresh();
    }, "Host revoked.");
  }
  const header = (
    <>
      {props.back}
      <MachineTitle connector={connector()}>
        <If when={local()}>
          {here => <Button small variant="outline" icon="monitor" label={`On ${computerTitle}`} testID="host-open-local"
            onPress={() => props.go({ name: "machines", tab: "here", id: here().id })} />}
        </If>
      </MachineTitle>
    </>
  );
  const overview = () => (
    <>
      <MachineWork connector={connector()} openSession={props.openSession} />
      <Section title="Status" bare>
        <View style={{ gap: 8 }}>
          <Card>
            <Row title="Status" trailing={<ConnectionStatus connector={connector()} />} />
            <HostLinkRows connector={connector()} />
            <If when={owner() && !connector().online}>
              <Row title={connector().revokedAt ? "Pair again" : "Reconnect host"}
                hint={connector().revokedAt ? "Revoked credentials cannot be reused; create a new pairing" : "Restart the saved connection on your host machine"}
                trailing={<Button small variant="outline" label={connector().revokedAt ? "Pair again" : "Reconnect"} disabled={revokeAction.busy()}
                  onPress={() => (connector().revokedAt ? pairing.set(true) : reconnecting.set(true))} />} />
            </If>
            <Row title="Name" trailing={<>
              <Small>{connector().name}</Small>
              <If when={owner() && !connector().revokedAt}>
                <Button small variant="outline" icon="pencil" label="Rename" testID="host-rename" disabled={renameAction.busy()} onPress={openRename} />
              </If>
            </>} />
            <Row title="Description" hintTestID="host-description" hint={description() || "None: say what this host is for, so that people and agents choose it well"} trailing={
              <If when={owner() && !connector().revokedAt}>
                <Button small variant="outline" icon="pencil" label={description() ? "Edit" : "Add"} testID="host-describe" disabled={describeAction.busy()} onPress={openDescribe} />
              </If>} />
            <If when={!describing() && describeAction.notice()}><CardBody><Feedback notice={describeAction.notice()} /></CardBody></If>
            <If when={!renaming() && renameAction.notice()}><CardBody><Feedback notice={renameAction.notice()} /></CardBody></If>
            <Row title="Owner" trailing={connector().ownerName} />
            <Row title="Connector" testID="host-version" hint={version().hint}
              trailing={<Badge tone={version().behind ? "warning" : "neutral"}>{version().label}</Badge>} />
            <Row title="Paired" trailing={timestamp(connector().createdAt)} />
            <If when={connector().revokedAt}><Row title="Revoked" trailing={timestamp(connector().revokedAt!)} /></If>
          </Card>
          <HostCapabilities connector={connector()} />
        </View>
      </Section>
      <If when={connector().role === "owner"}><HostFormerSessionsSection connector={connector()} /></If>
      <If when={connector().role === "owner"}><HostAgentActivitySection connector={connector()} /></If>
      <If when={owner()}>
        <Section title="Danger zone" testID="host-danger">
          <Row title="Revoke host" hint={connector().revokedAt ? `Revoked ${timestamp(connector().revokedAt!)}` : "Disconnects its runtime and blocks work in every connected workspace"}
            trailing={!connector().revokedAt ? <Button small variant="outline" label={revokeAction.busy() ? "Revoking…" : "Revoke"} disabled={revokeAction.busy()} onPress={() => void revoke()} /> : undefined} />
          <Row title="Permanently remove host" hint="Remove from Pikibun and invalidate access. Session history and local files are retained."
            trailing={<Button small variant="outline" label="Remove permanently" disabled={revokeAction.busy()} onPress={() => void remove()} />} />
          <If when={revokeAction.error() || revokeAction.notice()}><CardBody><Feedback error={revokeAction.error()} notice={revokeAction.notice()} /></CardBody></If>
        </Section>
      </If>
      <AdvancedSettings testID="host-overview-advanced" items={["Connection ID"]}>
        <Section title="Details" testID="host-details">
          <CardBody><Field label="Connection ID"><CopyField value={connector().id} label="Copy connection ID" /></Field></CardBody>
        </Section>
      </AdvancedSettings>
    </>
  );
  const models = () => <ModelsSection connector={connector()} refresh={props.refresh} modelKey={modelKey} />;
  const access = () => (
    <>
      <Section title="Sharing" testID="host-sharing" info="Turn sharing on for a workspace to let its members run their own sessions on this host; you will see their prompts and repository snapshots. Turn it off to stop them: the host stays connected for your own use and existing session records are unchanged. Agents, session permissions and GitHub credentials are not shared, and personal Pi history is never imported."
        action={shareable() ? <Badge testID="host-sharing-summary" tone={sharedCount() ? "success" : "neutral"}>{sharedCount() ? `Shared with ${sharedCount()} of ${shareable()}` : "Private"}</Badge> : undefined}>
        <If when={sharingRows().length > 0}
          else={data.workspacesLoading() ? <Row title="Loading workspaces…" />
            : <Row title="No workspaces yet" hint="Create or join a workspace and add a source to it to share this host with its members" chevron
              onPress={() => props.go({ name: "workspaces" })} />}>
          <Each of={sharingRows()} key={row => row.id}>
            {row => <ShareToggleRow connector={connector()} target={row()} owner={owner()} busy={share.busy()} run={share.run} refresh={props.refresh} />}
          </Each>
        </If>
        <If when={share.error() || share.notice()}><CardBody><Feedback error={share.error()} notice={share.notice()} /></CardBody></If>
      </Section>
      <If when={owner() && !connector().revokedAt}><HostTokenTrustSection id={connector().id} name={connector().name} /></If>
      <AdvancedSettings testID="host-access-advanced" items={connector().capabilities.hostCommands ? ["Host command access", "Admins"] : ["Admins"]}>
        <If when={connector().capabilities.hostCommands}><HostCommandGrantsSection connector={connector()} refresh={props.refresh} /></If>
        <HostAdminsSection connector={connector()} refresh={props.refresh} />
      </AdvancedSettings>
    </>
  );
  const setup = () => (
    <>
      <HostConfigSection connector={connector()} refresh={props.refresh} />
      <If when={connector().role}><HostExtensionsSection connector={connector()} refresh={props.refresh} go={props.go} /></If>
      <If when={connector().config}>
        <AdvancedSettings testID="host-setup-advanced" items={["Compaction"]}>
          <HostCompactionSection connector={connector()} refresh={props.refresh} />
        </AdvancedSettings>
      </If>
    </>
  );
  const pages: Record<HostTab, () => JSX.Element> = { overview, models, access, setup };
  return (
    <>
      <TabbedPage tab={props.tab} onTab={props.onTab} tabs={hostTabs} pages={pages} prefix="host" testID="host-detail" header={header} />
      <PairHostSheet open={pairing()} onClose={() => pairing.set(false)} refresh={props.refresh} go={props.go} />
      <FormSheet open={renaming()} title="Rename host" onClose={() => { if (!renameAction.busy()) renaming.set(false); }} testID="rename-host-sheet"
        footer={<>
          <Button label="Cancel" disabled={renameAction.busy()} onPress={() => renaming.set(false)} />
          <Button testID="host-rename-save" variant="primary" label={renameAction.busy() ? "Saving…" : "Rename"} disabled={renameAction.busy() || !newName().trim()}
            onPress={() => void rename()} />
        </>}>
        <Field label="Name" hint="Everyone you share it with sees the new name">
          <TextField testID="host-rename-name" value={newName()} onChange={value => newName.set(value)} maxLength={120} autoFocus onSubmit={() => void rename()} />
        </Field>
        <Feedback error={renameAction.error()} />
      </FormSheet>
      <FormSheet open={describing()} title="Describe host" onClose={() => { if (!describeAction.busy()) describing.set(false); }} testID="describe-host-sheet"
        footer={<>
          <Button label="Cancel" disabled={describeAction.busy()} onPress={() => describing.set(false)} />
          <Button testID="host-describe-save" variant="primary" label={describeAction.busy() ? "Saving…" : "Save"} disabled={describeAction.busy()} onPress={() => void describe()} />
        </>}>
        <Field label="Description" hint="Members of your workspaces can see it. A workspace's agents read it once an owner or admin there accepts it, or at once where you are one">
          <TextField testID="host-describe-text" value={newDescription()} onChange={value => newDescription.set(value)} maxLength={hostDescriptionLimit} multiline autoFocus
            placeholder="Such as: Linux build machine with a GPU. Use it for training and long test runs" />
        </Field>
        <Feedback error={describeAction.error()} />
      </FormSheet>
      <FormSheet open={reconnecting()} title={`Reconnect ${connector().name}`} onClose={() => reconnecting.set(false)}
        footer={<Button label="Done" onPress={() => { props.refresh(); reconnecting.set(false); }} />}>
        <Banner tone={connector().online ? "success" : "warning"} title={connector().online ? "Host is connected" : "Start the connection on your host"}>
          Pikibun cannot remotely start an offline host. If you use the desktop app, open it on the host and start its connection. For a CLI host, run the command below on the original machine with its saved pairing.
        </Banner>
        <Field label="Run on your host">
          <CopyField value={`npx pikibun@latest connect${connector().capabilities.unsandboxed ? " --unsafe-no-sandbox" : ""}`} label="Copy reconnect command" />
        </Field>
        <Note>Use the same OS user and any original options of the machine's own setup: --state-dir, --resources, --pi-agent-dir and --model. Everything else is this host's Configuration, here. Do not add --pairing-id or --force: the saved credentials preserve this host and its sessions. Stop any existing connector before starting another. Status refreshes every 10 seconds.</Note>
        <Note>If the saved pairing is missing, pair a new host instead. A new pairing does not reconnect this host's existing sessions.</Note>
        <Button variant="outline" label="Refresh status" onPress={props.refresh} />
      </FormSheet>
    </>
  );
}

interface ShareTarget { id: string; name: string; personal: boolean }

function ShareToggleRow(props: { connector: ConnectorInfo; target: ShareTarget; owner: boolean; busy: boolean;
  run: (task: () => Promise<void>, notice?: string | (() => string)) => Promise<boolean>; refresh: () => void | Promise<void> }) {
  const pending = signal<boolean | null>(null);
  const offer = (): MeshOfferState | undefined => (props.connector as Partial<MeshHost>).mesh?.offers?.[props.target.id];
  const shared = () => props.connector.workspaceIds.includes(props.target.id);
  const offered = () => shared() || offer() !== undefined;
  const revoked = () => Boolean(props.connector.revokedAt);
  const checked = () => pending() ?? offered();
  async function change(on: boolean) {
    if (props.busy || on === offered()) return;
    const name = props.target.name;
    if (on) {
      if (props.connector.capabilities.unsandboxed && !await confirm({ title: "Share an unsandboxed host?", confirmLabel: "Share host", destructive: true,
        message: `Share an unsandboxed Pi with ${name}? Commands of members you grant host commands will run directly on your machine as your user, with access to your files, credentials and network, and no resource limits.` })) return;
    } else if (!await confirm({ title: `Stop sharing with ${name}?`, confirmLabel: "Stop sharing",
      message: `Other members' sessions can no longer run work on this host in ${name}. It stays connected for ${props.owner ? "your" : "its owner's"} own use; existing session records are unchanged.` })) return;
    pending.set(on);
    let accepted = false;
    try {
      await props.run(async () => {
        const answer = await session().api<{ shared?: { accepted?: boolean } } | undefined>(`/api/connectors/${segment(props.connector.id)}/shares/${segment(props.target.id)}`, on ? { method: "PUT", body: {} } : { method: "DELETE" });
        accepted = answer?.shared?.accepted !== false;
        await props.refresh();
      }, () => (!on ? `Stopped sharing with ${name}. ${props.owner ? "Your" : "The owner's"} private connection remains available.`
        : accepted ? `Shared with ${name}. Session permissions are unchanged; personal Pi history is not imported.`
          : `Offered to ${name}. Its members start sessions here once one of its owners or admins accepts the offer.`));
    } finally {
      pending.set(null);
    }
  }
  const hint = () => {
    if (props.target.personal) return `Personal sessions: only ${props.owner ? "you use" : "its owner uses"} this host here, directly on it`;
    if (shared()) return "On: members can run their own sessions on this host";
    if (offer() === "offered") return "Offered: waiting for one of its owners or admins to accept";
    if (offer() === "disabled") return "Offered, and disabled by its owners and admins";
    if (offer() === "disallowed") return "Offered, and disallowed by its owners and admins";
    if (revoked()) return "Off: revoked hosts can't be shared";
    return `Off: ${props.owner ? "your" : "the owner's"} use only`;
  };
  return (
    <Row testID={`host-share-${props.target.id}`} title={props.target.name} hint={hint()}
      trailing={props.target.personal ? <Badge>Personal</Badge>
        : <CheckControl testID={`host-share-toggle-${props.target.id}`} label={`Share this host with ${props.target.name}`} checked={checked()}
          disabled={props.busy || (revoked() && !offered())} onChange={value => void change(value)} />} />
  );
}
