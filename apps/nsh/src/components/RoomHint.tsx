import { signal, Storage, Text, untracked, View } from "nsh";
import { Icon } from "../icons";
import type { PageRoute } from "../lib/page";
import type { Workspace } from "../shared";
import { palette, radius, text } from "../theme";
import { Button, IconButton } from "../ui";

const DISMISSED_KEY = "pikibun.roomHints";
const KEPT = 100;

function parseDismissed(raw: string | null | undefined): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length <= 200).slice(0, KEPT) : [];
  } catch {
    return [];
  }
}

export const mayStartRoom = (workspace: Workspace): boolean => !workspace.personal && !workspace.room && (workspace.members ?? 0) > 1 && (workspace.role === "owner" || workspace.role === "admin");

export function RoomHint(props: { workspace: Workspace; go?: (route: PageRoute) => void }) {
  const dismissed = signal<string[] | null>(null);
  Storage.getItem(DISMISSED_KEY).then(raw => dismissed.set(parseDismissed(raw)), () => dismissed.set([]));
  const dismiss = () => {
    const next = [props.workspace.id, ...(untracked(dismissed) ?? []).filter(id => id !== props.workspace.id)].slice(0, KEPT);
    dismissed.set(next);
    Storage.setItem(DISMISSED_KEY, JSON.stringify(next)).catch(() => undefined);
  };
  return (
    <If when={props.go && mayStartRoom(props.workspace) && dismissed() && !dismissed()!.includes(props.workspace.id)}>
      <View testID="room-hint" style={{ flexDirection: "row", alignItems: "center", gap: 10, marginTop: 8, paddingVertical: 8, paddingHorizontal: 12, borderWidth: 1, borderRadius: radius.medium, borderColor: palette().border }}>
        <Icon name="message" size={14} color={palette().muted} />
        <Text style={{ flex: 1, minWidth: 0, fontSize: text.small, lineHeight: 19, color: palette().muted }}>{`${props.workspace.name} can have a room, where its members talk and give its agents tasks`}</Text>
        <Button small variant="outline" label="Start a room" testID="room-hint-start" onPress={() => props.go?.({ name: "workspace", workspaceId: props.workspace.id, tab: "settings" })} />
        <IconButton testID="room-hint-dismiss" icon="x" label="Don't show this again" size={24} onPress={dismiss} />
      </View>
    </If>
  );
}
