import { computed, View } from "nsh";
import type { ConnectorInfo } from "../../../packages/shared/src/connector";
import { hardwareSummary } from "../../../packages/shared/src/hardware";
import { meshLinkMethod, meshLinkSummary, meshNetworkNames, irohRelayLink, relayName, type MeshLink, type MeshNetwork } from "../../../packages/shared/src/mesh-network";
import { irohRelay, pikibunRelay, relayDescription } from "../../../packages/shared/src/mesh-relays";
import type { PageRoute } from "./lib/page";
import { FAKE_IP_RANGE, fakeIpReach } from "./lib/fake-ip";
import { createResource, type Resource } from "./lib/resource";
import type { MeshHost } from "./shared";
import type { Tone } from "./theme";
import { Badge, Banner, Button, CardBody, CollapsibleRow, Note, Row, Small } from "./ui";

const CONNECTIONS_MS = 10_000;
const ASKING_MS = 2_000;

export function createConnections(path: () => string | null): Resource<{ connectors: ConnectorInfo[] }> {
  let asking: () => boolean = () => false;
  const resource = createResource<{ connectors: ConnectorInfo[] }>(path, () => (asking() ? ASKING_MS : CONNECTIONS_MS),
    { kept: true, complete: value => !value.connectors.some(hostAsking) });
  asking = computed(() => Boolean(resource.data()?.connectors.some(hostAsking)));
  return resource;
}

type HostState = "Revoked" | "Checking" | "Offline" | "Unsandboxed" | "Sandbox unverified" | "Online";

export function hostAsking(connector: ConnectorInfo): boolean {
  return (connector as Partial<MeshHost>).mesh?.state === "asking";
}

export function hostState(connector: ConnectorInfo): HostState {
  return connector.revokedAt ? "Revoked" : hostAsking(connector) ? "Checking" : !connector.online ? "Offline" : connector.capabilities.unsandboxed ? "Unsandboxed" : !connector.capabilities.sandbox ? "Sandbox unverified" : "Online";
}

export function hostTone(connector: ConnectorInfo): Tone {
  const state = hostState(connector);
  return state === "Online" ? "success" : state === "Unsandboxed" ? "danger" : "warning";
}

export function ConnectionStatus(props: { connector: ConnectorInfo }) {
  return <Badge tone={hostTone(props.connector)} dot={hostState(props.connector) === "Online"}>{hostState(props.connector)}</Badge>;
}

export function hostLink(connector: ConnectorInfo): MeshLink | undefined {
  return connector.online ? (connector as Partial<MeshHost>).mesh?.link : undefined;
}

export function linkHint(connector: ConnectorInfo): string {
  const link = hostLink(connector);
  return link ? `${meshLinkSummary(link)} · ` : "";
}

const networkPlaces: Record<Exclude<MeshNetwork, "internet">, string> = { local: "this computer", lan: "a local network", tailscale: "a Tailscale network", zerotier: "a ZeroTier network" };

function networkHint(link: MeshLink): string {
  if (link.method === "relay") {
    return !link.network || link.network === "internet" ? "Over the internet, to the relay and from it to the host"
      : `The relay's address is on ${networkPlaces[link.network]}: this device and the host each reach the relay there`;
  }
  switch (link.network) {
    case "local": return "The host runs on this computer";
    case "lan": return "A local network this device shares with the host: its Wi-Fi or LAN";
    case "tailscale": return "A Tailscale network this device and the host are both on";
    case "zerotier": return "A ZeroTier network this device and the host are both on";
    case "internet": return "The internet: the two found a direct path through their routers";
    default: return "The host's address doesn't say which network it is on";
  }
}

function methodHint(link: MeshLink): string {
  if (link.method === "direct") return `Straight to the host${link.address ? ` at ${link.address}` : ""}, encrypted end to end`;
  if (link.method === "relay") {
    const named = link.address && relayName(link.address) ? link.address : undefined;
    const through = named ? relayDescription(named) : "a relay";
    const kind = !named ? "" : irohRelay(named)
      ? " iroh's makers run it for everyone, rate-limited: it learns which devices talk to which, from which addresses, when and how much."
      : pikibunRelay(named)
        ? " Pikibun runs it for everyone, the relay a workspace uses unless its owners and admins choose others: it learns which devices talk to which, from which addresses, when and how much."
        : " Only whoever runs it learns which devices talk to which, from which addresses, when and how much.";
    return `Through ${through}, as no direct path was found (yet): it carries the encrypted traffic, and sees who talks to whom, never what.${kind}`;
  }
  return "iroh didn't say which path the connection uses";
}

export function publicRelayHosts(connectors: readonly ConnectorInfo[]): ConnectorInfo[] {
  return connectors.filter(connector => irohRelayLink(hostLink(connector)));
}

export function PublicRelayNote(props: { connectors: readonly ConnectorInfo[]; go?: (route: PageRoute) => void; here?: boolean }) {
  const relayed = () => publicRelayHosts(props.connectors);
  const names = () => relayed().map(connector => connector.name);
  const listed = () => (names().length > 3 ? `${names().slice(0, 3).join(", ")} and ${names().length - 3} more` : names().join(", "));
  return (
    <If when={relayed().length}>
      <CardBody>
        <View testID="public-relay-note" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1, minWidth: 200 }}>
            <Note>{`${listed()} ${relayed().length === 1 ? "is" : "are"} reached through iroh's public relays, which learn which of your devices talk to which, and when. A workspace's owners and admins choose the relays every device of its members uses, under Settings → Workspaces → the workspace → Network → Advanced settings → Relays.`}</Note>
          </View>
          <If when={props.go && !props.here}>
            <Button small variant="ghost" icon="globe" label="Relays" testID="public-relay-settings" onPress={() => props.go?.({ name: "settings", section: "profile", tab: "network" })} />
          </If>
        </View>
      </CardBody>
    </If>
  );
}

export function HostLinkRows(props: { connector: ConnectorInfo }) {
  return (
    <If when={hostLink(props.connector)}>
      {link => (
        <>
          <Row testID="host-network" title="Network" hint={networkHint(link())} trailing={<Small>{link().network ? meshNetworkNames[link().network!] : "Unknown"}</Small>} />
          <Row testID="host-connection" title="Connection" hint={methodHint(link())} trailing={<Small>{meshLinkMethod(link())}</Small>} />
        </>
      )}
    </If>
  );
}

export function HostCapabilities(props: { connector: ConnectorInfo }) {
  return (
    <View style={{ gap: 8 }}>
      <UnsandboxedHost connector={props.connector} />
      <CollapsibleRow plain title="Host details" hint={props.connector.capabilities.platform || "Unknown platform"}>
        <HostDetails connector={props.connector} />
      </CollapsibleRow>
    </View>
  );
}

export function UnsandboxedHost(props: { connector: ConnectorInfo }) {
  return (
    <If when={props.connector.capabilities.unsandboxed}>
      <Banner collapsible tone="danger" title="Unsandboxed host">Agent work runs directly on the owner's machine without isolation: commands and commits run as their user, as soon as the agent calls them, with access to their files, credentials and network, and no resource limits. File tools are confined to the session folder by path checks only, except read, which takes a host path in a message that may run commands.</Banner>
    </If>
  );
}

export function HostDetails(props: { connector: ConnectorInfo }) {
  const capabilities = () => props.connector.capabilities;
  const config = () => props.connector.config;
  return (
    <>
      <Note>{`Platform: ${capabilities().platform || "Unknown"}.${!props.connector.online ? " Offline: it must reconnect before work can run." : ""}`}</Note>
      <Note>{props.connector.hardware ? `Hardware: ${hardwareSummary(props.connector.hardware)}.` : "Hardware: not reported; connectors report it from this release on."}</Note>
      <Note>{`Sandbox: ${capabilities().unsandboxed ? "disabled by the host owner." : !capabilities().sandbox ? "unverified (not necessarily unavailable): the host's isolation self-test didn't pass when it connected, or it runs an experimental sandbox or an older connector; the runner still checks isolation when preparing each session." : "the host's isolation self-test passed when it connected; reported by the host, not a security attestation."} Resource limits for commands: ${capabilities().productionShell ? "reported; still verified per session." : "not confirmed."}`}</Note>
      <If when={config()?.gitCredentials || capabilities().gitCredentials}><Note>Git credentials: the host owner's own sessions push and reach GitHub with this machine's Git credential helpers, where the host keeps no token of theirs for that Git host.</Note></If>
      <If when={capabilities().repositoryCache}><Note>Repository cache: this host fetches repositories into its own cache with the host owner's Git credentials, after Pikibun confirms that the session's owner can read them with their own account.</Note></If>
      <If when={config() && config()!.buildCaches !== "off" && capabilities().buildCaches}>
        <Note>{config()?.buildCaches === "workspace"
          ? "Build caches: this host keeps workspaces' build caches. Sessions of a workspace's owner, admins and collaborators who can write files share one copy of each; everyone else's get their own."
          : "Build caches: this host keeps workspaces' build caches, a separate copy for each session owner."}</Note>
      </If>
      <If when={(config()?.hostSessions || capabilities().ownerHostSessions) && capabilities().hostConfig && !capabilities().unsandboxed}>
        <Note>{capabilities().ownerHostSessions
          ? `Sessions on the host: its owner${config()?.hostSessions ? ", and members they grant it," : ""} may start sessions that run directly on it, without the sandbox.`
          : "Sessions on the host: its owner may start sessions that run directly on it, without the sandbox."}</Note>
      </If>
      <If when={config()?.fakeIpTunnels && capabilities().fakeIpTunnels}><Note>{`Fake-IP proxy: its owner trusts it, so where this host's DNS answers with ${FAKE_IP_RANGE}: ${fakeIpReach(capabilities().unsandboxed)} Pikibun can't check where that proxy connects.`}</Note></If>
      <If when={config() && capabilities().hostConfig}>
        <Note>{`Commands: ${config()?.commandTimeoutUnlimited ? "no time limit" : `stopped after ${config()?.commandTimeoutSeconds} seconds`}${config()?.gpu && capabilities().gpu ? `, with the host's GPU (${capabilities().gpu === "dxg" ? "WSL /dev/dxg" : capabilities().gpu === "metal" ? "Metal" : "render nodes"})` : ""}.`}</Note>
      </If>
      <If when={capabilities().hostMigration}><Note>Moves: this host accepts sessions moved to it from another connected host.</Note></If>
      <Note>The runner verifies prerequisites for every session and stops work that fails. Commands (what git, node, python and the other program tools run) need verified CPU, memory, process and storage limits in everyone's sessions. Without them, commands run unlimited, still inside the sandbox, only in the host owner's own sessions and those of members they grant host commands.</Note>
      <Note>Native Windows is unsupported: use Linux or WSL2 with Pi configured there, or macOS without isolation.</Note>
    </>
  );
}
