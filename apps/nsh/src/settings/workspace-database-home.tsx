import { View } from "nsh";
import { segment, type Workspace } from "../shared";
import { session } from "../lib/auth";
import { createAction, createResource } from "../lib/resource";
import { Checkbox } from "../form";
import { Button, CardBody, confirm, Feedback, Note, ResourceState, Row, Section } from "../ui";

export interface DatabaseHostRow { device: string; name: string; owner: string; offered: boolean; accepted?: boolean }

export interface WorkspaceDatabaseHome {
  home: { device: string; name: string; owner: string } | null;
  offered: DatabaseHostRow[];
  mine: DatabaseHostRow[];
  admin: boolean;
}

export function WorkspaceDatabaseHomeSection(props: { workspace: Workspace }) {
  const path = () => `/api/workspaces/${segment(props.workspace.id)}/database-home`;
  const resource = createResource<WorkspaceDatabaseHome>(path);
  const action = createAction();
  const data = () => resource.data();
  async function offer(host: DatabaseHostRow, offered: boolean) {
    if (action.busy()) return;
    await action.run(async () => {
      await session().api(path(), { method: "PUT", body: { offer: { device: host.device, offered } } });
      resource.refresh();
    }, offered ? `${host.name} is offered to keep this workspace's database.` : `${host.name} is no longer offered.`);
  }
  async function choose(host: DatabaseHostRow | null) {
    if (action.busy()) return;
    if (host && !await confirm({ title: `Keep this workspace's database on ${host.name}?`, confirmLabel: "Keep it there",
      message: `${host.owner}'s host ${host.name} will keep this workspace's memory and its schedules, and answer every member's hosts for them. It sends a sealed copy to the workspace's owners' hosts each day. A host that kept it before stops answering, and ${host.name} starts from the newest copy it finds.` })) return;
    await action.run(async () => {
      await session().api(path(), { method: "PUT", body: { home: host?.device ?? null } });
      resource.refresh();
    }, host ? `${host.name} keeps this workspace's database.` : "No host keeps this workspace's database now.");
  }
  return (
    <Section title="Database" testID="workspace-database" info={<View style={{ gap: 8 }}>
      <Note>A workspace's database holds its memory and its schedules. One host keeps it: a member offers one of their hosts, and an owner or admin chooses it. Every member's hosts ask that host, and use what they read last while it is off.</Note>
      <Note>The host that keeps it reads everything in it, and sends a sealed copy to the workspace's owners' hosts each day, so a host that is lost doesn't take the memory with it.</Note>
    </View>}>
      <ResourceState inline loading={resource.loading() && !resource.data()} error={resource.error()} retry={resource.refresh}>
        <Row title={data()?.home ? `Kept by ${data()!.home!.name}` : "No host keeps it yet"} testID="workspace-database-home"
          hint={data()?.home ? `${data()!.home!.owner}'s host` : "Offer one of your hosts below, and an owner or admin chooses it"}
          trailing={<If when={data()?.admin && data()?.home}><Button small variant="outline" label="Stop keeping it" testID="workspace-database-home-clear" disabled={action.busy()} onPress={() => void choose(null)} /></If>} />
        <Each of={data()?.mine ?? []} key={host => host.device}>{host => (
          <Row title={host().name} hint="One of your hosts" testID={`workspace-database-mine-${host().device}`}
            trailing={<Checkbox label="Offer to keep it" testID={`workspace-database-offer-${host().device}`} checked={host().offered} disabled={action.busy()} onChange={on => void offer(host(), on)} />} />
        )}</Each>
        <If when={data()?.admin}>
          <Each of={(data()?.offered ?? []).filter(host => host.device !== data()?.home?.device)} key={host => host.device}>{host => (
            <Row title={host().name} hint={`Offered by ${host().owner}`} testID={`workspace-database-offered-${host().device}`}
              trailing={<Button small variant="outline" label="Keep it here" testID={`workspace-database-choose-${host().device}`} disabled={action.busy()} onPress={() => void choose(host())} />} />
          )}</Each>
        </If>
      </ResourceState>
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </Section>
  );
}
