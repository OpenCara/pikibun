import { cleanup, effect, signal, untracked, View, type Accessor } from "nsh";
import type { RoomInfo } from "../../../../packages/client/src/mesh-room";
import type { ConnectorInfo } from "../../../../packages/shared/src/connector";
import { createConnections } from "../hosts";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import { createResource } from "../lib/resource";
import { useWork } from "../lib/work";
import { segment, type MeshHost, type SessionRecord, type Workspace } from "../shared";
import { Row, Section, StatusDot, TurnDot } from "../ui";

export const runsIt = (connector: ConnectorInfo): boolean => connector.ownerId === session().user.id || connector.role === "admin";

export interface SharedHost { connector: ConnectorInfo; workspaces: string[]; described: { workspace: string; name: string; text: string }[] }

interface Told { workspace: string; connectors: ConnectorInfo[] | null; error: string; refresh: () => void }

export interface SharedHosts {
  told: Accessor<Readonly<Record<string, Told>>>;
  report: (id: string, value: Told | null) => void;
  listed: () => SharedHost[];
  failed: () => Told[];
  loading: () => boolean;
}

const others = (workspaces: readonly Workspace[]) => workspaces.filter(item => !item.personal);

function without<T>(record: Readonly<Record<string, T>>, id: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== id));
}

export function createSharedHosts(): SharedHosts {
  const data = useAppData();
  const told = signal<Readonly<Record<string, Told>>>({});
  return {
    told,
    report: (id, value) => told.update(current => (value ? { ...current, [id]: value } : without(current, id))),
    listed() {
      const found = new Map<string, SharedHost>();
      for (const workspace of others(data.workspaces())) {
        for (const connector of told()[workspace.id]?.connectors ?? []) {
          const known = found.get(connector.id) ?? { connector, workspaces: [], described: [] };
          if (!known.connector.version && connector.version) known.connector = { ...known.connector, version: connector.version };
          const text = (connector as Partial<MeshHost>).mesh?.descriptions?.[workspace.id]?.text;
          known.workspaces.push(workspace.name);
          if (text) known.described.push({ workspace: workspace.id, name: workspace.name, text });
          found.set(connector.id, known);
        }
      }
      return [...found.values()];
    },
    failed: () => Object.values(told()).filter(item => item.error),
    loading: () => data.workspacesLoading() || others(data.workspaces()).some(item => { const said = told()[item.id]; return !said || (!said.connectors && !said.error); }),
  };
}

function HostsOf(props: { workspace: Workspace; shared: SharedHosts }) {
  const { user } = untracked(session);
  const id = untracked(() => props.workspace.id);
  const resource = createConnections(() => `/api/workspaces/${segment(id)}/connectors`);
  effect(() => {
    const value: Told = { workspace: props.workspace.name, connectors: resource.data()?.connectors.filter(item => item.ownerId !== user.id) ?? null, error: resource.error(), refresh: resource.refresh };
    untracked(() => props.shared.report(id, value));
  });
  cleanup(() => props.shared.report(id, null));
  return <></>;
}

export function SharedHostsWatch(props: { shared: SharedHosts }) {
  const data = useAppData();
  return <Each of={others(data.workspaces())} key={item => item.id}>{item => <HostsOf workspace={item()} shared={props.shared} />}</Each>;
}

export interface Rooms { keptBy: (hostId: string) => string[]; report: (workspace: string, host: string | null, name: string) => void }

export function createRooms(): Rooms {
  const homes = signal<Readonly<Record<string, { host: string; name: string }>>>({});
  return {
    keptBy: hostId => Object.values(homes()).filter(item => item.host === hostId).map(item => item.name),
    report: (workspace, host, name) => homes.update(current => (host ? { ...current, [workspace]: { host, name } } : without(current, workspace))),
  };
}

function RoomOf(props: { workspace: Workspace; rooms: Rooms }) {
  const id = untracked(() => props.workspace.id);
  const info = createResource<RoomInfo>(() => `/api/workspaces/${segment(id)}/room`, 60_000);
  effect(() => {
    const home = info.data()?.home?.device ?? null;
    const name = props.workspace.name;
    untracked(() => props.rooms.report(id, home, name));
  });
  cleanup(() => props.rooms.report(id, null, ""));
  return <></>;
}

export function RoomsWatch(props: { rooms: Rooms }) {
  const data = useAppData();
  return <Each of={data.workspaces().filter(item => item.room)} key={item => item.id}>{item => <RoomOf workspace={item()} rooms={props.rooms} />}</Each>;
}

export interface MachineSessions { yours: SessionRecord[]; working: SessionRecord[]; rest: SessionRecord[] }

export function createMachineSessions(): (hostId: string) => MachineSessions {
  const work = useWork();
  return hostId => {
    const { yours, working, rest } = work.work();
    const here = (list: readonly SessionRecord[]) => list.filter(item => item.connectorId === hostId);
    return { yours: here(yours.flatMap(item => (item.kind === "session" ? [item.session] : []))), working: here(working), rest: here(rest) };
  };
}

export const asleepText = (count: number): string => `${count} ${count === 1 ? "session sleeps" : "sessions sleep"} until it is on`;

export function MachineWork(props: { connector: ConnectorInfo; openSession: (id: string) => void }) {
  const data = useAppData();
  const sessionsOn = createMachineSessions();
  const rooms = createRooms();
  const here = () => sessionsOn(props.connector.id);
  const count = () => here().yours.length + here().working.length + here().rest.length;
  const awake = () => (props.connector.online ? [...here().yours.map(item => ({ item, turn: true })), ...here().working.map(item => ({ item, turn: false }))] : []);
  const workspace = (id: string) => data.workspaces().find(item => item.id === id)?.name;
  const kept = () => rooms.keptBy(props.connector.id);
  const resting = () => here().rest.length;
  return (
    <Section title="What it does now" testID="host-work">
      <RoomsWatch rooms={rooms} />
      <Each of={kept()} key={name => name}>{name => <Row title={`Keeps ${name()}'s room`} hint="Leave it on: the room is closed while it is off" />}</Each>
      <Each of={awake()} key={found => found.item.id}>
        {found => (
          <Row testID={`host-session-${found().item.id}`} title={found().item.title} hint={[found().turn ? "Your turn" : "Working", workspace(found().item.workspaceId)].filter(Boolean).join(" · ")} chevron
            leading={<View style={{ width: 8, alignItems: "center" }}><If when={found().turn} else={<StatusDot tone="running" />}><TurnDot /></If></View>} onPress={() => props.openSession(found().item.id)} />
        )}
      </Each>
      <If when={!props.connector.online && count() > 0}><Row testID="host-asleep" title={asleepText(count())} /></If>
      <If when={props.connector.online && resting() > 0}><Row testID="host-resting" title={`${resting()} ${resting() === 1 ? "session rests" : "sessions rest"} here`} hint="Each stays on this machine, and starts again with its next message" /></If>
      <If when={!kept().length && !count()}><Row title="Nothing right now" /></If>
    </Section>
  );
}
