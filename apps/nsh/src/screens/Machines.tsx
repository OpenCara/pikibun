import { Scroll, signal, Text, untracked, View, windowSize, type JSX } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { ConnectorInfo } from "../../../../packages/shared/src/connector";
import { hardwareSummary } from "../../../../packages/shared/src/hardware";
import { meshLinkSummary } from "../../../../packages/shared/src/mesh-network";
import { asleepText, createMachineSessions, createRooms, createSharedHosts, RoomsWatch, runsIt, SharedHostsWatch, type MachineSessions } from "../components/MachineWork";
import { NearbyHosts } from "../components/NearbyHosts";
import { TabRow } from "../components/TabRow";
import { createConnections, hostLink, hostState, hostTone, PublicRelayNote } from "../hosts";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import { machinesTabs, type MachinesAt, type MachinesTab } from "../lib/own-tabs";
import type { PageRoute } from "../lib/page";
import { hostsHere } from "../lib/this-computer";
import { connectorVersionLine, newestConnector } from "../lib/connector-version";
import { HostDefaultsSection } from "../settings/host-defaults";
import { BROWSER_ONLY_SERVED, createTrust, PairHostSheet, sharedInfo } from "../settings/Hosts";
import { SectionPage } from "../settings/parts";
import { ProfileNetwork } from "../settings/profile-network";
import { LocalHostsPanel } from "../settings/ThisComputer";
import { BrowserOnlyNote } from "../settings/token-trust";
import { palette, radius, text, weight } from "../theme";
import { Button, CollapsibleRow, EmptyState, ResourceState, Row, Section, Small, StatusDot, TurnDot } from "../ui";

const machinesInfo = "Every machine that runs Pikibun's agents is a host. One you add is yours, not a workspace's: you use it in every workspace you belong to, and nobody else can until you share it. Whoever runs a machine sees the prompts and repository files of the sessions on it, including private source, but never a GitHub token. Its model credentials stay on it. How each is reached is refreshed every 10 seconds.";

const SHOWN = 4;
const list = (names: readonly string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const fewer = (names: readonly string[], most: number) => (names.length > most ? `${names.slice(0, most).join(", ")} and ${names.length - most} more` : names.join(", "));

export function MachinesPage(props: { at: MachinesAt; onAt: (at: MachinesAt) => void; openSession: (id: string) => void; go: (route: PageRoute) => void }) {
  const tab = (): MachinesTab => (props.at.tab === "here" && !hostsHere ? "machines" : props.at.tab);
  const hint = (value: MachinesTab) => <Small testID="machines-tab-hint">{machinesTabs.find(item => item.value === value)!.hint}</Small>;
  const page = (value: MachinesTab): JSX.Element => {
    switch (value) {
      case "machines": return <MachineList openSession={props.openSession} go={props.go} />;
      case "network": return <SectionPage testID="machines-tab-network">{hint(value)}<ProfileNetwork go={props.go} /></SectionPage>;
      case "defaults": return <SectionPage testID="machines-tab-defaults">{hint(value)}<HostDefaultsSection /></SectionPage>;
      case "here": return <LocalHostsPanel id={untracked(() => props.at.id)} go={props.go} />;
    }
  };
  return (
    <View testID="machines-page" style={{ flex: 1 }}>
      <TabRow<MachinesTab> testID="machines-tabs" tabs={machinesTabs.filter(item => item.value !== "here" || hostsHere)} tab={tab()} onTab={value => props.onAt({ tab: value })} />
      <Each of={[{ tab: tab(), key: `${tab()} ${props.at.id ?? ""}` }]} key={item => item.key}>{item => page(untracked(item).tab)}</Each>
    </View>
  );
}

function MachineList(props: { openSession: (id: string) => void; go: (route: PageRoute) => void }) {
  const data = useAppData();
  const own = createConnections(() => "/api/connectors");
  const shared = createSharedHosts();
  const rooms = createRooms();
  const sessionsOn = createMachineSessions();
  const trust = createTrust();
  const pairing = signal(false);
  const mine = () => (own.data()?.connectors ?? []).filter(runsIt);
  const theirs = () => shared.listed().filter(item => !mine().some(known => known.id === item.connector.id));
  const empty = () => Boolean(own.data()) && !own.error() && !mine().length;
  const names = (ids: readonly string[]) => data.workspaces().filter(item => !item.personal && ids.includes(item.id)).map(item => item.name);
  const whose = (connector: ConnectorInfo) => {
    const sharedWith = names(connector.workspaceIds);
    const owner = connector.role === "admin" ? `${connector.ownerName}'s, and you are an admin` : "Yours";
    return `${owner}, ${sharedWith.length ? `shared with ${list(sharedWith)}` : "shared with nobody"}`;
  };
  const versionLine = (connector: ConnectorInfo, own: boolean): string | undefined => {
    if (!connector.version && !(own && connector.online)) return undefined;
    return connectorVersionLine(connector, newestConnector());
  };
  const machine = (connector: () => ConnectorInfo, says: () => string, own: boolean) => (
    <Machine connector={connector()} whose={says()} version={versionLine(connector(), own)} keeps={rooms.keptBy(connector().id)} sessions={sessionsOn(connector().id)} openSession={props.openSession}
      open={() => props.go({ name: "machine", id: connector().id })} />
  );
  const add = (variant: "primary" | "outline") => <Button small variant={variant} icon="plus" label="Add a machine" testID="pair-host" onPress={() => pairing.set(true)} />;
  return (
    <Scroll testID="machines-list" style={{ flex: 1 }} contentStyle={{ gap: 32, paddingHorizontal: windowSize().width >= 700 ? 24 : 16, paddingTop: 24, paddingBottom: 48, width: "100%", maxWidth: 1080, alignSelf: "center" }}>
      <SharedHostsWatch shared={shared} />
      <RoomsWatch rooms={rooms} />
      <Small testID="machines-tab-hint">{`${machinesTabs[0]!.hint}.`}</Small>
      <Section title="Your machines" testID="settings-hosts" info={machinesInfo} bare={empty()} action={mine().length ? add("outline") : undefined}>
        <ResourceState inline loading={own.loading() && !own.data()} error={own.error()} retry={own.refresh}>
          <If when={!empty()} else={<EmptyState title="No machines yet" action={add("primary")}>Agents run on computers you own. Add one to start.</EmptyState>}>
            <Each of={mine()} key={item => item.id}>{item => machine(item, () => whose(item()), true)}</Each>
          </If>
        </ResourceState>
        <PublicRelayNote connectors={mine()} go={props.go} />
      </Section>
      <Section title="Shared with you" testID="hosts-shared" info={sharedInfo}>
        <Each of={theirs()} key={item => item.connector.id}>
          {item => machine(() => item().connector, () => `${item().connector.ownerName}'s, shared with ${list(item().workspaces)}${trust.trusted(item().connector.id) ? ". You trust it with your account" : ""}`, false)}
        </Each>
        <Each of={shared.failed()} key={item => item.workspace}>
          {item => <Row leading={<StatusDot tone="danger" />} title={`Unable to load hosts for ${item().workspace}`} hint={item().error} trailing={<Button small variant="outline" label="Try again" onPress={item().refresh} />} />}
        </Each>
        <If when={!theirs().length && !shared.failed().length}>
          <Row title={shared.loading() ? "Loading…" : "Nothing shared with you"} hint={shared.loading() ? undefined : "Machines that members share with your workspaces appear here"} />
        </If>
        <If when={trust.anyBrowserOnly()}><BrowserOnlyNote testID="hosts-shared-browser-only" text={BROWSER_ONLY_SERVED} /></If>
      </Section>
      <ModelsNow connectors={[...mine(), ...theirs().map(item => item.connector)]} />
      <If when={session().mesh.nearby && session().mesh.addHost}>
        <Section title="On this network" testID="hosts-nearby" info="Hosts that answer on this device's networks: its Wi-Fi or LAN, and the Tailscale and ZeroTier networks it is on. Yours are reached directly where they are found, before their relay.">
          <View style={{ padding: 16 }}>
            <NearbyHosts mesh={session().mesh} mode="add" connect={(host, token) => session().mesh.addHost!(host.address, token).then(() => undefined)} connected={() => own.refresh()} />
          </View>
        </Section>
      </If>
      <PairHostSheet open={pairing()} onClose={() => pairing.set(false)} refresh={own.refresh} go={props.go} />
    </Scroll>
  );
}

function reached(connector: ConnectorInfo): string {
  const link = hostLink(connector);
  const state = hostState(connector);
  return [state === "Online" ? "" : state, link ? meshLinkSummary(link) : ""].filter(Boolean).join(" · ") || state;
}

function Machine(props: { connector: ConnectorInfo; whose: string; version: string | undefined; keeps: string[]; sessions: MachineSessions; open: () => void; openSession: (id: string) => void }) {
  const beside = () => windowSize().width >= 820;
  const column = (grow: number) => (beside() ? { flexGrow: grow, flexShrink: 1, flexBasis: 0, minWidth: 0, gap: 4 } : { gap: 4 });
  const awake = () => (props.connector.online ? [...props.sessions.yours.map(item => ({ item, turn: true })), ...props.sessions.working.map(item => ({ item, turn: false }))] : []);
  const asleep = () => (props.connector.online ? 0 : props.sessions.yours.length + props.sessions.working.length + props.sessions.rest.length);
  const models = () => props.connector.models.map(item => item.name);
  return (
    <View testID={`machine-${props.connector.id}`} style={{ flexDirection: beside() ? "row" : "column", gap: beside() ? 24 : 12, padding: 16, borderTopWidth: 1, borderColor: palette().border }}>
      <View style={column(5)}>
        <BaseButton testID={`host-row-${props.connector.id}`} accessibilityLabel={`${props.connector.name}, ${hostState(props.connector)}`} onPress={props.open}
          style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32, marginHorizontal: -6, paddingHorizontal: 6, borderRadius: radius.small }} hoverStyle={{ backgroundColor: palette().hover }} activeStyle={{ opacity: 0.7 }}>
          <StatusDot tone={hostTone(props.connector)} />
          <Text style={{ flexShrink: 1, numberOfLines: 1, fontSize: text.reading, fontWeight: weight.semibold, color: palette().text }}>{props.connector.name}</Text>
        </BaseButton>
        <Small testID={`host-row-${props.connector.id}-reached`}>{reached(props.connector)}</Small>
        <If when={props.version}>{line => <Small testID={`host-row-${props.connector.id}-version`}>{line()}</Small>}</If>
        <If when={props.connector.hardware}>{hardware => <Small>{hardwareSummary(hardware())}</Small>}</If>
        <Each of={props.keeps} key={name => name}>{name => <Small>{`Keeps ${name()}'s room, so leave it on`}</Small>}</Each>
      </View>
      <View style={column(5)}>
        <Each of={awake().slice(0, SHOWN)} key={found => found.item.id}>
          {found => (
            <BaseButton testID={`machine-session-${found().item.id}`} accessibilityLabel={`${found().item.title}, ${found().turn ? "your turn" : "working"}`} onPress={() => props.openSession(found().item.id)}
              style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32, marginHorizontal: -6, paddingHorizontal: 6, borderRadius: radius.small }} hoverStyle={{ backgroundColor: palette().hover }} activeStyle={{ opacity: 0.7 }}>
              <If when={found().turn} else={<StatusDot tone="running" />}><TurnDot /></If>
              <Text style={{ flexShrink: 1, numberOfLines: 1, fontSize: text.body, color: palette().text }}>{found().item.title}</Text>
            </BaseButton>
          )}
        </Each>
        <If when={awake().length > SHOWN}><Button small variant="ghost" label={`${awake().length - SHOWN} more`} onPress={props.open} /></If>
        <If when={!awake().length}><View style={{ minHeight: 32, justifyContent: "center" }}><Small>{asleep() ? asleepText(asleep()) : "Nothing running"}</Small></View></If>
      </View>
      <View style={column(4)}>
        <View style={{ minHeight: 32, justifyContent: "center" }}><Text testID={`host-row-${props.connector.id}-whose`} style={{ fontSize: text.body, lineHeight: 21, color: palette().text }}>{props.whose}</Text></View>
        <Small>{models().length ? fewer(models(), 3) : "Offers no models"}</Small>
      </View>
    </View>
  );
}

function ModelsNow(props: { connectors: ConnectorInfo[] }) {
  const models = () => {
    const found = new Map<string, string[]>();
    for (const connector of props.connectors.filter(item => item.online && !item.revokedAt)) {
      for (const model of connector.models) {
        const on = found.get(model.name) ?? [];
        if (!on.includes(connector.name)) found.set(model.name, [...on, connector.name]);
      }
    }
    return [...found].map(([name, on]) => ({ name, on })).sort((left, right) => left.name.localeCompare(right.name));
  };
  return (
    <If when={models().length}>
      <Section title="Models" testID="machines-models">
        <CollapsibleRow testID="machines-models-now" title="Models you can use now" hint={`${models().length} ${models().length === 1 ? "model" : "models"}, on the machines that are on`}>
          <Each of={models()} key={item => item.name}>{item => <Row title={item().name} hint={`On ${list(item().on)}`} />}</Each>
        </CollapsibleRow>
      </Section>
    </If>
  );
}
