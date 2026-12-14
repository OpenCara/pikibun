import { cleanup, computed, effect, Scroll, signal, Text, untracked, View } from "nsh";
import { managesSession, nestSessions, pullRequestStateLabels, sessionStatus, type SessionRecord } from "../shared";
import { pullRequestLabel } from "../components/PullRequest";
import { createSessionMenu, RenameSheet } from "../components/SessionMenu";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import { relativeTime } from "../lib/format";
import { archiveSelected } from "../lib/session-actions";
import { Icon } from "../icons";
import { layout, palette, radius, text, weight } from "../theme";
import { CheckControl, TextField } from "../form";
import { Button as BaseButton } from "nsh/base";
import { Button, EmptyState, Feedback, IdentityBadge, InfoTip, Loading, Note, Row, RowMenu, rowPress, StatusDot } from "../ui";
import { Card } from "../settings/accounts";
import { matchesSession, sessionOwnerLabel } from "./SessionList";

const PAGE_SIZE = 50;

export function Sessions(props: { onOpen: (id: string) => void; onOpenById: () => void; onNew: () => void }) {
  const data = useAppData();
  const { user } = untracked(session);
  const menu = createSessionMenu();
  const query = signal("");
  effect(() => data.searchArchived("sessions", Boolean(query().trim())));
  cleanup(() => data.searchArchived("sessions", false));
  const showArchived = () => data.archivedShown("all");
  const limits = signal<Record<string, number>>({});
  const archivedCount = () => data.archivedCount();
  const groups = computed(() => {
    const needle = query().trim().toLowerCase();
    const byWorkspace = new Map<string, SessionRecord[]>();
    for (const item of data.sessions()) {
      if (item.status === "archived" && !showArchived()) continue;
      if (!matchesSession(item, needle)) continue;
      const list = byWorkspace.get(item.workspaceId);
      if (list) list.push(item); else byWorkspace.set(item.workspaceId, [item]);
    }
    const order = [data.lastWorkspaceId(), ...data.workspaces().map(workspace => workspace.id)];
    const rank = (id: string) => { const index = order.indexOf(id); return index < 0 ? order.length : index; };
    return [...byWorkspace.entries()].sort(([a], [b]) => rank(a) - rank(b))
      .map(([id, list]) => ({ id, name: data.workspaces().find(workspace => workspace.id === id)?.name ?? "Other workspace", sessions: list }));
  });
  const collapsed = signal<ReadonlySet<string>>(new Set());
  const folded = (id: string) => collapsed().has(id) && !query().trim();
  const fold = (id: string) => collapsed.update(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const selecting = signal(false);
  const selected = signal<ReadonlySet<string>>(new Set());
  const selectable = (record: SessionRecord) => record.status !== "archived"
    && managesSession(user.id, record.ownerId, data.workspaces().find(workspace => workspace.id === record.workspaceId)?.role);
  const shown = computed(() => groups().filter(group => !folded(group.id)).flatMap(group => nestSessions(group.sessions).slice(0, limits()[group.id] ?? PAGE_SIZE).map(item => item.session)).filter(selectable));
  const chosen = computed(() => shown().filter(record => selected().has(record.id)).map(record => record.id));
  const allChosen = () => shown().length > 0 && chosen().length === shown().length;
  const groupShown = (id: string) => shown().filter(record => record.workspaceId === id);
  const groupChosen = (id: string) => { const list = groupShown(id); return list.length > 0 && list.every(record => selected().has(record.id)); };
  const chooseGroup = (id: string) => {
    const ids = untracked(() => groupShown(id)).map(record => record.id);
    const all = untracked(() => groupChosen(id));
    selected.update(current => {
      const next = new Set(current);
      for (const item of ids) if (all) next.delete(item); else next.add(item);
      return next;
    });
  };
  const toggle = (id: string) => selected.update(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const startSelecting = () => { menu.action.clear(); selected.set(new Set()); selecting.set(true); };
  const stopSelecting = () => { selecting.set(false); selected.set(new Set()); };
  async function archiveChosen() {
    const failed = await archiveSelected(menu.action, untracked(data.sessions), untracked(chosen), data.refreshSessions);
    if (!failed) return;
    selected.set(new Set(failed));
    if (!failed.length) selecting.set(false);
  }
  return (
    <View testID="sessions-screen" style={{ flex: 1 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4, paddingVertical: 8, paddingHorizontal: 16 }}>
        <InfoTip label="Who can see a session">
          <View style={{ gap: 8 }}>
            <Note>Every session is visible to all members of its workspace. Collaborators can also send it messages, and the workspace's owner and admins manage every session in it.</Note>
            <Note>A session role gives someone more in one session. Opening a session keeps its original owner identity and history.</Note>
          </View>
        </InfoTip>
        <View style={{ flex: 1 }} />
        <If when={archivedCount() > 0}>
          <Button small variant="ghost" icon="archive" testID="sessions-archived" label={showArchived() ? "Hide archived" : `Show archived (${archivedCount()})`}
            onPress={() => data.showArchived("all", !showArchived())} />
        </If>
        <If when={!selecting()}>
          <Button small variant="ghost" icon="check" testID="sessions-select" label="Select" disabled={!data.sessions().some(selectable)} onPress={startSelecting} />
        </If>
        <Button small variant="outline" label="Open by ID" onPress={props.onOpenById} />
      </View>
      <If when={selecting()}>
        <View testID="sessions-selection" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingVertical: 8, paddingHorizontal: 16,
          borderTopWidth: 1, borderBottomWidth: 1, borderColor: palette().border, backgroundColor: palette().hover }}>
          <Text testID="sessions-selected-count" style={{ fontSize: text.body, color: palette().text }}>{chosen().length === 0 ? "Select sessions to archive" : `${chosen().length} selected`}</Text>
          <View style={{ flex: 1 }} />
          <Button small variant="ghost" testID="sessions-select-all" label={allChosen() ? "Select none" : "Select all"} disabled={!shown().length || menu.action.busy()}
            onPress={() => selected.set(allChosen() ? new Set() : new Set(shown().map(record => record.id)))} />
          <Button small variant="danger" icon="archive" testID="sessions-archive-selected" label={chosen().length ? `Archive (${chosen().length})` : "Archive"}
            busy={menu.action.busy()} disabled={!chosen().length} onPress={() => void archiveChosen()} />
          <Button small variant="outline" testID="sessions-select-cancel" label="Cancel" disabled={menu.action.busy()} onPress={stopSelecting} />
        </View>
      </If>
      <If when={!data.sessionsLoading()} else={<Loading />}>
        <If when={data.sessions().length || archivedCount()} else={<EmptyState title="No sessions yet" action={<Button variant="ghost" label="Start a session" onPress={props.onNew} />} />}>
          <Scroll style={{ flex: 1 }} contentStyle={{ gap: 32, width: "100%", maxWidth: layout.content, alignSelf: "center", paddingHorizontal: 24, paddingTop: 16, paddingBottom: 48 }}>
            <TextField testID="sessions-search" value={query()} onChange={value => query.set(value)} placeholder="Search sessions" accessibilityLabel="Search sessions by title or owner" />
            <If when={!menu.renaming() && (menu.action.error() || menu.action.notice())}>
              <View testID="sessions-feedback"><Feedback error={menu.action.error()} notice={menu.action.notice()} /></View>
            </If>
            <If when={groups().length} else={<EmptyState title={!query().trim() && !showArchived() ? "All sessions are archived" : "No matching sessions"} />}>
              <Each of={groups()} key={group => group.id}>
                {group => {
                  const limit = () => limits()[group().id] ?? PAGE_SIZE;
                  return (
                    <View style={{ gap: 8 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <If when={selecting() && groupShown(group().id).length > 0}>
                          <View style={{ paddingLeft: 8 }}>
                            <CheckControl testID={`sessions-workspace-check-${group().id}`} label={`Select every session in ${group().name}`} checked={groupChosen(group().id)}
                              disabled={menu.action.busy()} onChange={() => chooseGroup(group().id)} />
                          </View>
                        </If>
                        <BaseButton testID={`sessions-workspace-${group().id}`} accessibilityLabel={`${folded(group().id) ? "Expand" : "Collapse"} ${group().name}`}
                          selected={!folded(group().id)} onPress={() => fold(group().id)}
                          style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2, paddingVertical: 4, borderRadius: radius.medium }}
                          hoverStyle={{ backgroundColor: palette().hover }} activeStyle={{ opacity: 0.7 }}>
                          <IdentityBadge name={group().name} id={group().id} />
                          <Text style={{ flex: 1, fontSize: text.body, fontWeight: weight.medium, color: palette().muted }}>{group().name}</Text>
                          <If when={folded(group().id)}>
                            <Text testID={`sessions-workspace-count-${group().id}`} style={{ fontSize: text.caption, color: palette().muted }}>{String(group().sessions.length)}</Text>
                          </If>
                          <Icon name={folded(group().id) ? "chevron-down" : "chevron-up"} size={14} color={palette().muted} />
                        </BaseButton>
                      </View>
                      <If when={!folded(group().id)}>
                        <Card>
                          <Each of={nestSessions(group().sessions).slice(0, limit())} key={item => item.session.id}>
                            {item => {
                              const record = () => item().session;
                              const status = () => sessionStatus(record());
                              const owner = () => sessionOwnerLabel(record(), user.id) || "Yours";
                              const canSelect = () => selecting() && selectable(record());
                              const open = () => {
                                if (!selecting()) props.onOpen(record().id);
                                else if (selectable(record()) && !menu.action.busy()) toggle(record().id);
                              };
                              return (
                                <RowMenu items={() => menu.items(record())} testID={`sessions-menu-${record().id}`}>
                                  <Row testID={`sessions-row-${record().id}`} chevron={!selecting()} onPress={rowPress(open)}
                                    leading={<If when={canSelect()} else={<StatusDot tone={status().tone} label={status().label ?? record().status} />}>
                                      <CheckControl testID={`sessions-check-${record().id}`} label={`Select ${record().title}`} checked={selected().has(record().id)}
                                        disabled={menu.action.busy()} onChange={() => toggle(record().id)} />
                                    </If>}
                                    title={`${item().depth > 0 ? `${"  ".repeat(item().depth - 1)}↳ ` : ""}${record().title}`}
                                    hint={`${status().label ? `${status().label} · ` : ""}${record().tunnel ? "Online · " : ""}${record().pullRequest
                                      ? `${pullRequestLabel(record().pullRequest!)}${record().pullRequest!.state ? ` ${pullRequestStateLabels[record().pullRequest!.state!]}` : ""} · ` : ""}${owner()} · ${relativeTime(record().createdAt)}`} />
                                </RowMenu>
                              );
                            }}
                          </Each>
                          <If when={group().sessions.length > limit()}>
                            <View style={{ borderTopWidth: 1, borderColor: palette().border, padding: 4 }}>
                              <Button small block variant="ghost" label="Load more" onPress={() => limits.update(current => ({ ...current, [group().id]: limit() + PAGE_SIZE }))} />
                            </View>
                          </If>
                        </Card>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </If>
          </Scroll>
        </If>
      </If>
      <RenameSheet open={menu.renaming() !== null} title={menu.renaming()?.title ?? ""} busy={menu.action.busy()} error={menu.action.error()}
        onClose={menu.closeRename} onSave={menu.rename} />
    </View>
  );
}
