import { View } from "nsh";
import type { RoomHostRow, RoomInfo } from "../../../../packages/client/src/mesh-room";
import { segment, type Workspace } from "../shared";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import type { PageRoute } from "../lib/page";
import { createAction, createResource } from "../lib/resource";
import { Button, CardBody, confirm, Feedback, Note, ResourceState, Row, Section } from "../ui";

const whose = (host: RoomHostRow) => (host.yours ? "Your host" : `${host.owner}'s host`);

export function WorkspaceRoom(props: { workspace: Workspace; go: (route: PageRoute) => void }) {
  const data = useAppData();
  const path = () => `/api/workspaces/${segment(props.workspace.id)}/room`;
  const resource = createResource<RoomInfo>(path);
  const action = createAction();
  const info = () => resource.data();
  async function choose(host: RoomHostRow | null) {
    if (action.busy()) return;
    const home = info()?.home;
    if (!await confirm(host
      ? { title: `Keep the room on ${host.name}?`, confirmLabel: "Start the room", message: `${host.name} will keep every message of the room, and ${host.yours ? "you, as its owner," : `${host.owner}, its owner,`} can read them. The room can be read and written only while it is on. The room can't move to another host yet, and isn't backed up.` }
      : { title: "Close the room?", confirmLabel: "Close it", destructive: true, message: `Nobody can read or write in it any more. Its messages stay on ${home?.name ?? "its host"}: the room has them again if you start it there again. The threads it started stay as sessions.` })) return;
    await action.run(async () => {
      resource.replace(await session().api<RoomInfo>(path(), { method: "PUT", body: { host: host?.device ?? null } }));
      await data.refreshWorkspaces();
    }, host ? `${host.name} keeps the room now.` : "The room is closed.");
  }
  return (
    <Section title="Room" testID="workspace-room" info={<View style={{ gap: 8 }}>
      <Note>In the workspace's room its members talk in one place. Mentioning one of the workspace's agents gives it the message as a task: it starts a thread, a session of the person who wrote it, which everyone in the room can follow.</Note>
      <Note>One host keeps the room's messages. It is one shared with the workspace, or an owner's or admin's.</Note>
    </View>}>
      <ResourceState inline loading={resource.loading() && !resource.data()} error={resource.error()} retry={resource.refresh}>
        <If when={info()?.home}
          else={
            <>
              <Row title="No room yet" testID="workspace-room-none" hint={!info()?.manages ? "An owner or admin starts it" : info()?.choices.length ? "Choose the host that keeps it" : "Share a host with the workspace, or add one of your own, to keep it"} />
              <Each of={info()?.choices ?? []} key={host => host.device}>{host => (
                <Row title={host().name} hint={whose(host())} testID={`workspace-room-choice-${host().device}`}
                  trailing={<Button small variant="outline" label="Keep it here" testID={`workspace-room-choose-${host().device}`} disabled={action.busy()} onPress={() => void choose(host())} />} />
              )}</Each>
            </>
          }>
          {home => (
            <Row title={`Kept by ${home().name}`} hint={whose(home())} testID="workspace-room-home"
              trailing={<View style={{ flexDirection: "row", gap: 8 }}>
                <Button small variant="outline" label="Open" testID="workspace-room-open" onPress={() => props.go({ name: "room", workspaceId: props.workspace.id })} />
                <If when={info()?.manages}><Button small variant="outline" label="Close it" testID="workspace-room-close" disabled={action.busy()} onPress={() => void choose(null)} /></If>
              </View>} />
          )}
        </If>
      </ResourceState>
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </Section>
  );
}
