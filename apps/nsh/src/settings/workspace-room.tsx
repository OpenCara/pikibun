import { View } from "nsh";
import type { RoomHostRow, RoomInfo } from "../../../../packages/client/src/mesh-room";
import type { RoomStorage } from "../../../../packages/shared/src/workspace-room";
import { segment, type Workspace } from "../shared";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import type { PageRoute } from "../lib/page";
import { createAction, createResource } from "../lib/resource";
import { CheckControl } from "../form";
import { Button, CardBody, confirm, Feedback, Note, ResourceState, Row, Section } from "../ui";

const whose = (host: RoomHostRow) => (host.yours ? "Your host" : `${host.owner}'s host`);

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`);

function storageHint(storage: RoomStorage, host: string): string {
  const holds = `${storage.messages.toLocaleString()} ${storage.messages === 1 ? "message" : "messages"}, ${size(storage.bytes)}. `;
  if (storage.encrypted && !storage.keychain) return `${holds}Their text is encrypted, but the key lies beside it: ${host}'s keychain protection was turned off since.`;
  if (storage.encrypted) return `${holds}Their text is encrypted on ${host}'s disk, with a key its keychain protects.`;
  return `${holds}They are plain text in a file on ${host}'s disk.${storage.keychain ? "" : ` To encrypt them, ${host}'s owner first turns on its keychain protection: pikibun mesh keychain on, while the host is stopped.`}`;
}

function RoomStorageRow(props: { path: string; home: RoomHostRow; manages: boolean }) {
  const resource = createResource<RoomStorage>(() => `${props.path}/storage`);
  const action = createAction();
  async function encrypt(on: boolean) {
    if (action.busy()) return;
    if (!on && !await confirm({ title: "Keep the room as plain text?", confirmLabel: "Stop encrypting", message: `The messages will be readable in a file on ${props.home.name}'s disk by whoever can open its files.` })) return;
    await action.run(async () => { resource.replace(await session().api<RoomStorage>(`${props.path}/storage`, { method: "PUT", body: { encrypted: on } })); }, on ? "The room's messages are encrypted on the host now." : "The room's messages are plain text on the host now.");
  }
  return (
    <>
      <Row title="Encrypt messages on the host" testID="workspace-room-storage" hintTestID="workspace-room-storage-hint"
        hint={resource.data() ? storageHint(resource.data()!, props.home.name) : resource.error() ? `${props.home.name} can't be asked now: ${resource.error()}` : `Asking ${props.home.name}…`}
        trailing={<If when={props.manages ? resource.data() : null}>
          {storage => <CheckControl testID="workspace-room-encrypt" label="Encrypt messages on the host" checked={storage().encrypted} disabled={action.busy() || (!storage().encrypted && !storage().keychain)} onChange={on => void encrypt(on)} />}
        </If>} />
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </>
  );
}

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
      ? { title: `Keep the room on ${host.name}?`, confirmLabel: "Start the room", message: `${host.name} will keep every message of the room, and ${host.yours ? "you, as its owner," : `${host.owner}, its owner,`} can read them. Nobody can write in the room while it is off. The room can't move to another host yet, and isn't backed up.` }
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
      <Note>Messages are always encrypted on their way between each device and that host, so no relay or network in between can read them. The host reads them, and so can its owner. Each device keeps the latest ones, to show them while the host is off.</Note>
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
            <>
            <Row title={`Kept by ${home().name}`} hint={whose(home())} testID="workspace-room-home"
              trailing={<View style={{ flexDirection: "row", gap: 8 }}>
                <Button small variant="outline" label="Open" testID="workspace-room-open" onPress={() => props.go({ name: "workspace", workspaceId: props.workspace.id })} />
                <If when={info()?.manages}><Button small variant="outline" label="Close it" testID="workspace-room-close" disabled={action.busy()} onPress={() => void choose(null)} /></If>
              </View>} />
            <Each of={[home()]} key={item => item.device}>{item => <RoomStorageRow path={path()} home={item()} manages={info()?.manages === true} />}</Each>
            </>
          )}
        </If>
      </ResourceState>
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </Section>
  );
}
