import { untracked } from "nsh";
import { irohRelay, relayDescription, relayHost, type RelayPolicy } from "../../../../packages/shared/src/mesh-relays";
import type { MeshRelays } from "../../../../packages/shared/src/mesh-transport";
import { session } from "../lib/auth";
import { createResource } from "../lib/resource";
import { createConnections, hostLink, PublicRelayNote } from "../hosts";
import { Note, Row, Section, Small, StatusDot } from "../ui";

export function relaysSummary(relays: MeshRelays): string {
  if (relays === "default") return "iroh's public relays";
  if (relays === "none") return "No relay: direct paths only";
  const named = [...new Set(relays.filter(url => !irohRelay(url)).map(url => relayHost(url) ?? url))];
  const iroh = relays.some(url => irohRelay(url));
  return !named.length ? "iroh's public relays" : `${named.join(", ")}${iroh ? ", and iroh's public relays" : ""}`;
}

export function RelaySections() {
  const mesh = untracked(session).mesh;
  const browser = mesh.kind === "browser";
  const connections = createConnections(() => "/api/connectors");
  const policy = createResource<{ policy: RelayPolicy | null; inUse?: MeshRelays }>(() => "/api/relays/workspaces", 30_000);
  const governing = () => (policy.data()?.policy?.relays.length ? policy.data()!.policy! : undefined);
  const differs = () => {
    const named = governing();
    const used = policy.data()?.inUse;
    return named !== undefined && used !== undefined && JSON.stringify(used) !== JSON.stringify(named.relays);
  };
  const inUse = () => {
    const named = governing();
    const used = policy.data()?.inUse;
    if (used !== undefined) {
      return relaysSummary(used) + (differs() ? ", in place of the relays your workspaces name, which don't answer or this device hasn't taken yet" : "");
    }
    if (named) return relaysSummary(named.relays);
    const relays = mesh.relays?.();
    return relays === undefined ? "This build doesn't say" : relaysSummary(relays);
  };
  const connectors = () => connections.data()?.connectors ?? [];
  const relayed = () => connectors().filter(connector => hostLink(connector)?.method === "relay");
  return (
    <>
      <Section title="Relays" testID="relays-summary"
        info="Two devices talk directly where their networks allow, and through a relay otherwise. A relay carries what is encrypted between the two ends and reads none of it; it learns which devices talk to which, from which addresses, when and how much. A device's relays are where it is reached, and what it uses where a direct path isn't found.">
        <Row title="In use now" testID="relays-in-use" hint={inUse()} />
        <If when={governing()} else={
          <Row title="Named by your workspaces" testID="relays-workspaces-none" leading={<StatusDot tone="neutral" />}
            hint={policy.data() ? `${policy.data()!.policy?.unusable?.length ? `Your workspaces name only relays this device can't use (${policy.data()!.policy!.unusable!.map(url => relayHost(url) ?? url).join(", ")}), such as one on a local network` : "None of your workspaces names relays"}: this device uses ${browser ? "the relays its page names, or relay.pikibun.com" : "relay.pikibun.com, or iroh's public relays where its workspaces removed it or it doesn't answer"}.` : "Checking…"} />
        }>
          {named => (
            <Row title="Named by your workspaces" testID="relays-workspaces" leading={<StatusDot tone={named().conflict || named().unnamed?.length ? "warning" : "success"} />}
              hint={`${named().from.map(item => item.name).join(", ")} ${named().from.length === 1 ? "names" : "name"} ${named().relays.map(url => relayHost(url) ?? url).join(", ")}: ${differs() ? "this device uses them once they answer, and others meanwhile." : "this device uses them."}`
                + (named().conflict ? " Those workspaces name different relays: this device is reached at whichever answers first, which another workspace's members may not be let through." : "")
                + (named().unusable?.length ? ` ${browser ? "A browser" : "This device"} can't use ${named().unusable!.map(url => relayHost(url) ?? url).join(", ")}.` : "")
                + (named().unnamed?.length ? ` ${named().unnamed!.join(", ")} ${named().unnamed!.length === 1 ? "names" : "name"} no relay: ${named().unnamed!.length === 1 ? "its" : "their"} members reach this device through these relays, where those let them through, or directly.` : "")} />
          )}
        </If>
        <Note testID="relays-where">A workspace's owners and admins choose the relays every device of its members uses: Settings → Workspaces → the workspace → Network → Advanced settings → Relays.</Note>
      </Section>
      <Section title="Your hosts through a relay" testID="relays-hosts"
        info="Each connected host this device reaches through a relay, and which. Hosts reached directly aren't listed.">
        <If when={relayed().length} else={<Row title={connections.data() ? "None" : "Checking…"} hint={connections.data() ? "This device reaches every connected host of yours directly, or none is connected." : undefined} />}>
          <Each of={relayed()} key={connector => connector.id}>
            {connector => (
              <Row testID={`relays-host-${connector().id}`} title={connector().name}
                hint={hostLink(connector())?.address ? relayDescription(hostLink(connector())!.address!) : "A relay iroh didn't name"}
                trailing={<Small>{relayHost(hostLink(connector())?.address) ?? "Relay"}</Small>} />
            )}
          </Each>
        </If>
        <PublicRelayNote connectors={connectors()} here />
      </Section>
    </>
  );
}
