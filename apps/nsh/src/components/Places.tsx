import { safeArea, Text, View, windowSize } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { t } from "nsh/i18n";
import { Icon, type IconName } from "../icons";
import { Logo } from "../logo";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import { useWork } from "../lib/work";
import { shortId } from "../shared";
import { palette, radius, text, weight } from "../theme";
import { DropdownMenu, IconButton, IdentityBadge, TurnCount, TurnDot } from "../ui";

export type Place = { name: "work" } | { name: "workspaces" } | { name: "workspace"; id: string } | { name: "machines" } | { name: "machine"; id: string } | { name: "you" };

export interface PlacesProps {
  place: Place;
  onWork: () => void;
  onWorkspaces: () => void;
  onWorkspace: (id: string) => void;
  onNewWorkspace: () => void;
  onNew: () => void;
  onCommands: () => void;
  onMachines: () => void;
  onYou: () => void;
  keys: { create: string; commands: string; you: string };
}

const onMachines = (place: Place) => place.name === "machines" || place.name === "machine";

export function shownWorkspaces<T extends { id: string }>(all: readonly T[], room: number, current: string | undefined): { shown: T[]; more: T[] } {
  const shown = all.slice(0, room);
  const here = all.find(item => item.id === current);
  if (here && room > 0 && !shown.includes(here)) shown[room - 1] = here;
  return { shown, more: all.filter(item => !shown.includes(item)) };
}

function PlaceButton(props: { testID: string; label: string; active: boolean; count?: number; countID?: string; waits?: boolean; onPress: () => void }) {
  return (
    <BaseButton testID={props.testID} accessibilityLabel={props.waits ? `${props.label}, a mention waits for you` : props.label} selected={props.active} onPress={props.onPress}
      style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 36, flexShrink: 1, maxWidth: 200, paddingHorizontal: 12, borderRadius: radius.medium, backgroundColor: props.active ? palette().selection : "transparent" }}
      hoverStyle={{ backgroundColor: props.active ? palette().selection : palette().hover }} activeStyle={{ opacity: 0.7 }}>
      <Text style={{ flexShrink: 1, numberOfLines: 1, fontSize: text.body, fontWeight: props.active ? weight.semibold : weight.medium, color: props.active ? palette().text : palette().muted }}>{props.label}</Text>
      <TurnCount testID={props.countID} count={props.count ?? 0} />
      <If when={props.waits}><TurnDot /></If>
    </BaseButton>
  );
}

export function TopBar(props: PlacesProps) {
  const data = useAppData();
  const work = useWork();
  const user = () => session().user;
  const current = () => (props.place.name === "workspace" ? props.place.id : undefined);
  const room = () => (windowSize().width >= 1200 ? 3 : windowSize().width >= 960 ? 2 : 1);
  const spaces = () => shownWorkspaces(data.workspaces().filter(item => !item.personal && (!item.hidden || item.id === current())), room(), current());
  const waits = (id: string) => work.work().yours.some(item => item.kind === "mention" && item.workspaceId === id);
  const moreWaits = () => spaces().more.some(item => waits(item.id));
  return (
    <View testID="top-bar" desktop={{ windowDrag: true }}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: 52, paddingTop: safeArea().top, paddingLeft: 16, paddingRight: 12, backgroundColor: palette().sidebar, borderBottomWidth: 1, borderColor: palette().border }}>
      <View style={{ paddingRight: 8 }}><Logo size={22} /></View>
      <PlaceButton testID="open-work" countID="work-count" label={t("nav.work")} active={props.place.name === "work"} count={work.count()} onPress={props.onWork} />
      <PlaceButton testID="open-machines" label={t("nav.machines")} active={onMachines(props.place)} onPress={props.onMachines} />
      <View style={{ width: 1, height: 20, marginHorizontal: 6, backgroundColor: palette().border }} />
      <Each of={spaces().shown} key={item => item.id}>
        {item => <PlaceButton testID={`place-${item().id}`} label={item().name} active={current() === item().id} waits={waits(item().id)} onPress={() => props.onWorkspace(item().id)} />}
      </Each>
      <DropdownMenu testID="place-more" label={moreWaits() ? `${t("nav.workspaces")}, a mention waits for you` : t("nav.workspaces")} icon="chevron-down" items={[
        ...spaces().more.map(item => ({ label: item.name, waits: waits(item.id), testID: `place-${item.id}`, onSelect: () => props.onWorkspace(item.id) })),
        ...(spaces().more.length ? ["separator" as const] : []),
        { label: t("nav.all_workspaces"), icon: "list", testID: "open-workspaces", onSelect: props.onWorkspaces },
        { label: t("commands.new_workspace"), icon: "plus", testID: "top-new-workspace", onSelect: props.onNewWorkspace },
      ]} />
      <If when={moreWaits()}><TurnDot testID="place-more-waits" /></If>
      <View style={{ flex: 1 }} />
      <IconButton testID="new-session" icon="compose" label={t("nav.new_session")} shortcut={props.keys.create} onPress={props.onNew} />
      <IconButton testID="open-commands" icon="search" label={t("nav.find")} shortcut={props.keys.commands} onPress={props.onCommands} />
      <BaseButton testID="open-you" accessibilityLabel={`${user().displayName || shortId(user().id)}: ${t("nav.you")}, ${t("nav.settings")}`} selected={props.place.name === "you"} onPress={props.onYou}
        style={{ padding: 4, marginLeft: 4, borderRadius: radius.medium, backgroundColor: props.place.name === "you" ? palette().selection : "transparent" }} hoverStyle={{ backgroundColor: palette().hover }} activeStyle={{ opacity: 0.7 }}>
        <IdentityBadge name={user().displayName || "?"} id={user().id} size={24} />
      </BaseButton>
    </View>
  );
}

function BottomItem(props: { testID: string; icon: IconName; label: string; active: boolean; count?: number; onPress: () => void }) {
  const color = () => (props.active ? palette().text : palette().muted);
  return (
    <BaseButton role="tab" testID={props.testID} accessibilityLabel={props.label} selected={props.active} onPress={props.onPress}
      style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 2, height: 52 }} activeStyle={{ opacity: 0.7 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, height: 22 }}>
        <Icon name={props.icon} size={20} color={color()} />
        <TurnCount count={props.count ?? 0} />
      </View>
      <Text style={{ fontSize: text.caption, lineHeight: 16, fontWeight: props.active ? weight.semibold : weight.normal, color: color() }}>{props.label}</Text>
    </BaseButton>
  );
}

export function BottomBar(props: PlacesProps) {
  const work = useWork();
  return (
    <View testID="bottom-bar" role="tablist" style={{ flexDirection: "row", paddingBottom: safeArea().bottom, backgroundColor: palette().sidebar, borderTopWidth: 1, borderColor: palette().border }}>
      <BottomItem testID="open-work" icon="list" label={t("nav.work")} active={props.place.name === "work"} count={work.count()} onPress={props.onWork} />
      <BottomItem testID="open-workspaces" icon="users" label={t("nav.workspaces")} active={props.place.name === "workspaces"} onPress={props.onWorkspaces} />
      <BottomItem testID="open-machines" icon="server" label={t("nav.machines")} active={onMachines(props.place)} onPress={props.onMachines} />
      <BottomItem testID="open-you" icon="user" label={t("nav.you")} active={props.place.name === "you"} onPress={props.onYou} />
    </View>
  );
}
