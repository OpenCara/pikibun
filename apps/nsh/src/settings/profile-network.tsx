import { View } from "nsh";
import { meshLinkSummary } from "../../../../packages/shared/src/mesh-network";
import { shortId, type MeshDeviceRow, type MeshDevices, type MeshHost } from "../shared";
import { session } from "../lib/auth";
import { createResource } from "../lib/resource";
import { createConnections } from "../hosts";
import type { Tone } from "../theme";
import { Badge, Button, CopyButton, Note, ResourceState, Row, Section, StatusDot } from "../ui";
import { RelaySections } from "./Relays";
import type { SectionProps } from "./parts";

const kinds: Record<MeshDeviceRow["kind"], string> = { host: "Host", app: "App", browser: "Browser" };

export function ProfileNetwork(props: { go: SectionProps["go"] }) {
  const user = () => session().user;
  const devices = createResource<MeshDevices>(() => "/api/me/devices", 15_000);
  const connections = createConnections(() => "/api/connectors");
  const hostOf = (device: string) => connections.data()?.connectors.find(item => item.id === device) as MeshHost | undefined;
  const reach = (device: MeshDeviceRow): string => {
    if (device.you) return "This device";
    if (device.kind !== "host") return "Dials out: only a host is reached";
    if (!device.reached) return "Hasn't said where it is reached";
    const found = hostOf(device.id);
    if (!found) return connections.loading() ? "Checking…" : "Not reached from here";
    if (found.online) return `Online${found.mesh?.link ? ` · ${meshLinkSummary(found.mesh.link)}` : ""}`;
    return found.mesh?.state === "asking" ? "Checking…" : found.mesh?.state === "unaddressed" ? "Hasn't said where it is reached" : found.mesh?.state === "refused" ? "Answers, but refused this device" : "Offline";
  };
  const reachTone = (device: MeshDeviceRow): Tone => {
    if (device.you) return "success";
    const found = device.kind === "host" ? hostOf(device.id) : undefined;
    return found?.online ? "success" : found?.mesh?.state === "unreachable" ? "danger" : found ? "warning" : "neutral";
  };
  const hosts = () => (devices.data()?.devices ?? []).filter(device => device.kind === "host");
  const online = () => hosts().filter(device => hostOf(device.id)?.online).length;
  return (
    <>
      <Section title="Your network" testID="profile-network" info={<View style={{ gap: 8 }}>
        <Note>You are a network too, named by your ID: your devices, every host, app and browser that acts as you, which your own log lists. Each of them answers your others wherever it is.</Note>
        <Note>A host is reached: directly where this device and it share a network (this computer, a LAN, Tailscale or ZeroTier) or find a path over the internet, and through a relay otherwise. Apps and browsers dial out, and are reached by nobody.</Note>
      </View>}>
        <Row title="Network ID" hint={user().id} hintTestID="profile-network-id" selectableHint trailing={<CopyButton value={user().id} label="Copy ID" />} />
        <Row testID="profile-network-summary" title="Your hosts"
          hint={!devices.data() ? "Checking…" : !hosts().length ? "None yet: add one under Machines" : `${online()} of ${hosts().length} reached from this device`}
          trailing={<Button small variant="ghost" icon="server" label="Machines" testID="profile-network-hosts" onPress={() => props.go({ name: "machines", tab: "machines" })} />} />
        <ResourceState inline loading={devices.loading() && !devices.data()} error={devices.error()} retry={devices.refresh}>
          <Each of={devices.data()?.devices ?? []} key={device => device.id}>
            {device => (
              <Row testID={`profile-network-device-${device().name}`} title={device().name}
                leading={<StatusDot tone={reachTone(device())} label={reach(device())} testID={`profile-network-device-${device().name}-status`} />}
                hint={`${reach(device())} · ${kinds[device().kind]} · ${shortId(device().id)}`}
                trailing={device().you ? <Badge tone="success">This device</Badge> : undefined} />
            )}
          </Each>
        </ResourceState>
      </Section>
      <RelaySections />
    </>
  );
}
