import { signal, View } from "nsh";
import type { ConnectorInfo } from "../shared";
import { createAction } from "../lib/resource";
import { computerName, computerTitle, hostsHere, localHosts } from "../lib/this-computer";
import { Banner, Button, Feedback } from "../ui";

export function OfflineHostBanner(props: { host: ConnectorInfo; openSettings: () => void }) {
  if (!hostsHere) {
    return (
      <Banner testID="session-host-offline" tone="warning" title={`${props.host.name} is offline`}>
        {`This session runs on ${props.host.name}, and continues once its host is online. Open Pikibun on that computer and start its host, or run pikibun connect on it.`}
      </Banner>
    );
  }
  const hosts = localHosts();
  const checked = signal(false);
  void hosts.discover().catch(() => undefined).finally(() => checked.set(true));
  const action = createAction();
  const here = () => (checked() ? hosts.withDevice(props.host.id) : undefined);
  const phase = () => here()?.state() ?? "stopped";
  const back = () => Boolean(here()) && phase() === "connected";
  const start = () => {
    const host = here();
    if (!host) return;
    void action.run(async () => {
      const outcome = await host.start();
      if (!outcome.ok) throw new Error(outcome.error ?? "The host didn't start.");
    });
  };
  const text = () => {
    if (!checked()) return `This session runs on ${props.host.name}, which is offline. Checking whether that is one of ${computerName}'s hosts…`;
    const local = here();
    if (!local) return `This session runs on ${props.host.name}, which is offline, and isn't one of ${computerName}'s hosts. Open Pikibun on its computer and start its host, or run pikibun connect there.`;
    const state = phase();
    if (state === "starting") return `${local.name()} is starting. This session runs on ${computerName}, and continues once the host is online.`;
    if (state === "stopping") return `${local.name()} is stopping. Start it again once it has stopped to continue this session.`;
    if (state === "connected") return `${local.name()} is online again. This session continues as soon as Pikibun reaches it.`;
    return `This session runs on ${computerName}, whose host ${local.name()} isn't running. Start it to continue the session.`;
  };
  return (
    <View style={{ gap: 8 }}>
      <Banner testID="session-host-offline" tone={back() ? "info" : "warning"} title={back() ? `${computerTitle} is hosting this session again` : here() ? `${computerTitle} isn't hosting this session` : `${props.host.name} is offline`}
        actions={
          <View style={{ flexDirection: "row", gap: 8 }}>
            <If when={here() && phase() === "stopped"}
              else={<If when={checked() && !here()}><Button small variant="outline" testID="session-host-connect" label="Local hosts" onPress={props.openSettings} /></If>}>
              <Button small variant="outline" testID="session-host-start" label="Start host" busy={action.busy()} disabled={action.busy()} onPress={start} />
            </If>
          </View>
        }>
        {text()}
      </Banner>
      <Feedback error={action.error()} />
    </View>
  );
}
