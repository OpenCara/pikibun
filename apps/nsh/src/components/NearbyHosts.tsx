import { signal, View } from "nsh";
import { Input } from "nsh/base";
import { meshNetworkNames, meshNetworkOf } from "../../../../packages/shared/src/mesh-network";
import type { AppMesh, NearbyListing } from "../lib/mesh";
import { createAction } from "../lib/resource";
import { palette, radius, text } from "../theme";
import { Badge, Banner, Button, Row, Small } from "../ui";

const inputStyle = () => ({
  borderWidth: 1, borderRadius: radius.medium, paddingHorizontal: 12, height: 40, fontSize: text.reading,
  backgroundColor: palette().surface, borderColor: palette().borderStrong, color: palette().text, placeholderColor: palette().faint,
});

const where = (host: NearbyListing) => {
  const network = meshNetworkOf(host.at);
  return `${network ? `${meshNetworkNames[network]} · ` : ""}At ${host.at}${host.address.relay ? ", and through its relay from anywhere" : ""}`;
};

export const searchedText = (subnets: readonly string[] | undefined): string => {
  if (!subnets) return "";
  if (!subnets.length) return "This device is on no Wi-Fi or LAN it could look on, so only the addresses named and its Tailscale peers were asked. ";
  return `Looked on ${subnets.join(", ")}. `;
};

export const nearbyIntro = {
  enrol: "Hosts on this device's networks (its Wi-Fi or LAN, and Tailscale or ZeroTier networks) answer here. Connect to one with its token, which pikibun mesh token shows on the host: this device becomes one of that host's person's devices.",
  add: "Hosts on this device's networks (its Wi-Fi or LAN, and Tailscale or ZeroTier networks) answer here. A host of another identity, such as one just started with pikibun connect, becomes one of your hosts with its token, which pikibun mesh token shows on it, where its own identity has no other device and shares no workspace.",
};

export function NearbyHosts(props: { mesh: AppMesh; mode: "enrol" | "add"; connect: (host: NearbyListing, token: string) => Promise<void>; connected?: (host: NearbyListing) => void }) {
  const found = signal<NearbyListing[] | null>(null);
  const looking = createAction();
  const connecting = createAction();
  const named = signal("");
  const chosen = signal<string | null>(null);
  const token = signal("");
  const look = () => void looking.run(async () => {
    const extra = named().split(/[\s,]+/).map(item => item.trim()).filter(Boolean);
    found.set(await props.mesh.nearby!(extra));
    chosen.set(null);
  });
  const connect = (host: NearbyListing) => void connecting.run(async () => {
    await props.connect(host, token());
    token.set("");
    chosen.set(null);
    props.connected?.(host);
    if (props.mode === "add") found.set((found() ?? []).map(item => (item.device === host.device ? { ...item, whose: "yours" as const } : item)));
  }, props.mode === "add" ? `${host.name} is one of your hosts now.` : "");
  const choose = (host: NearbyListing) => {
    connecting.clear();
    token.set("");
    chosen.set(chosen() === host.device ? null : host.device);
  };
  const action = (host: NearbyListing) => {
    if (host.whose === "yours") return <Badge tone="success">Yours</Badge>;
    if (host.whose === "member") return <Badge>{`${host.personName ?? "A member"}'s`}</Badge>;
    if (!host.token) return <Small>Takes no token</Small>;
    return <Button small variant="outline" testID={`nearby-connect-${host.device}`} label={props.mode === "add" ? "Add" : "Connect"} disabled={connecting.busy()} onPress={() => choose(host)} />;
  };
  return (
    <View testID="nearby-hosts" style={{ gap: 8 }}>
      <Small>{nearbyIntro[props.mode]}</Small>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <View style={{ flex: 1 }}>
          <Input testID="nearby-named" value={named()} onChange={event => named.set(event.value)} autoCapitalize="none" autoCorrect={false} autoComplete="off"
            placeholder="Also look at: an address or a Tailscale name" accessibilityLabel="Addresses or names to look at as well" style={inputStyle()} onSubmit={look} />
        </View>
        <Button testID="nearby-look" variant="outline" icon="search" label={looking.busy() ? "Looking" : found() ? "Look again" : "Look for hosts"} busy={looking.busy()} disabled={looking.busy()} onPress={look} />
      </View>
      <If when={looking.error()}>{problem => <Banner tone="danger" testID="nearby-problem">{problem()}</Banner>}</If>
      <If when={found() && !found()!.length && !looking.busy()}>
        <Small testID="nearby-none">{`No host answered. ${searchedText(props.mesh.nearbySearched?.())}A host answers where it runs (pikibun connect, or the app's host) on TCP ports 47474 to 47477, unless it was started with --no-discovery; a firewall between the two may hold that back. Name it above to ask it directly.`}</Small>
      </If>
      <Each of={found() ?? []} key={host => host.device}>
        {host => (
          <View style={{ gap: 6 }}>
            <Row testID={`nearby-host-${host().device}`} title={host().name} hint={<Small>{where(host())}</Small>} trailing={action(host())} />
            <If when={chosen() === host().device}>
              <View style={{ gap: 8, paddingHorizontal: 4 }}>
                <Input testID="nearby-token" value={token()} onChange={event => token.set(event.value)} autoCapitalize="none" autoCorrect={false} masked autoComplete="off"
                  placeholder="xxxxx-xxxxx-xxxxx-xxxxx-xxxxx" accessibilityLabel={`The token of ${host().name}`} style={inputStyle()} onSubmit={() => connect(host())} />
                <Small>{props.mode === "add"
                  ? `On ${host().name}, pikibun mesh token shows it. ${host().name} then becomes one of your devices, and its own identity is dropped.`
                  : `On ${host().name}, pikibun mesh token shows it. Connect only to a host that is yours, or whose person you are: this device then acts as them.`}</Small>
                <Button testID="nearby-token-connect" variant="primary" block icon="key" label={connecting.busy() ? "Connecting" : props.mode === "add" ? `Add ${host().name}` : `Connect to ${host().name}`}
                  busy={connecting.busy()} disabled={connecting.busy() || !token().trim()} onPress={() => connect(host())} />
                <If when={props.mode === "add"}>
                  <Small testID="nearby-join-instead">{`Or, without its token: show a code under Settings → Profile → Devices → Enrol a device, and run pikibun mesh join with it on ${host().name}. A code works once, for fifteen minutes, and leaves nothing on the host.`}</Small>
                </If>
              </View>
            </If>
          </View>
        )}
      </Each>
      <If when={connecting.error()}>{problem => <Banner tone="danger" testID="nearby-connect-problem">{problem()}</Banner>}</If>
      <If when={connecting.notice()}>{notice => <Banner tone="success" testID="nearby-connected">{notice()}</Banner>}</If>
    </View>
  );
}
