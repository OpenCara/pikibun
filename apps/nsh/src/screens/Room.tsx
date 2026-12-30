import { cleanup, computed, effect, List, signal, Storage, Text, untracked, View, type ListRef } from "nsh";
import { Button as BaseButton, TextView } from "nsh/base";
import { tasked, type RoomHostRow, type RoomInfo, type RoomMessageView, type RoomThreadView, type RoomView } from "../../../../packages/client/src/mesh-room";
import { randomToken } from "../../../../packages/shared/src/mesh-keys";
import { chooseAgentRun, type AgentChoice, type WorkspaceAgentList } from "../../../../packages/shared/src/workspace-agents";
import type { RoomMessage } from "../../../../packages/shared/src/workspace-room";
import { Composer } from "../components/Composer";
import { TextField } from "../form";
import { createConnections } from "../hosts";
import { Icon } from "../icons";
import { agentHosts } from "../lib/agent-hosts";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import { writeClipboard } from "../lib/clipboard";
import { createDraft, forgetSentDraft } from "../lib/drafts";
import { relativeTime, timestamp } from "../lib/format";
import { openMessageLink } from "../lib/links";
import type { PageRoute } from "../lib/page";
import { keptRooms } from "../lib/kept-lists";
import { createAction, createResource, refreshWhenTold } from "../lib/resource";
import { againRoom, changedRoom, followsOn, keptRoom, latestRoom, memberName, mentionsIn, mentionSuggestions, olderRoom, readAgain, roomHandles, roomMarkdown, type Handle, type RoomMember, type RoomShown } from "../lib/room";
import { ApiError, errorMessage, findModel, levelLabels, segment, sessionStatus, type SessionRecord, type SessionStatus, type Workspace } from "../shared";
import { palette, radius, text, weight } from "../theme";
import { Banner, Button, confirm, DropdownMenu, EmptyState, Feedback, FormSheet, IconButton, IdentityBadge, Loading, Small, StatusDot, type MenuAction } from "../ui";

const TRUSTED_KEY = "pikibun.roomHosts";
const TRUSTED_KEPT = 100;
const STARTING_MS = 60_000;
const SAID = { html: false, images: false } as const;
const WIDTH = { width: "100%", maxWidth: 760, alignSelf: "center" } as const;

const UNSENT = new Set(["not_found", "invalid_input", "host_unreachable", "connector_update_required"]);

interface Run { agent: string; modelId: string; thinkingLevel?: string }
interface Planned { agent: string; choice: AgentChoice }

function parseTrusted(raw: string | null | undefined): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length <= 200).slice(0, TRUSTED_KEPT) : [];
  } catch {
    return [];
  }
}

export function threadStatus(thread: RoomThreadView, record: SessionRecord | undefined, posted: string, now = Date.now()): SessionStatus & { startable: boolean } {
  if (record && tasked(thread, record)) return { ...sessionStatus(record), startable: false };
  if (thread.given) return { tone: "neutral", label: "Host not reached", startable: false };
  const missing = thread.state === "not-started" || record?.activity === "idle";
  if (thread.state === "starting" || (missing && !thread.error && now - Date.parse(posted) < STARTING_MS)) return { tone: "running", label: "Starting", startable: false };
  if (missing) return { tone: "warning", label: "Not started", startable: true };
  return record ? { ...sessionStatus(record), startable: false } : { tone: "neutral", label: "Host not reached", startable: false };
}

export function Room(props: { workspace: Workspace; openSession: (id: string) => void; go: (route: PageRoute) => void }) {
  const base = `/api/workspaces/${segment(props.workspace.id)}`;
  const info = createResource<RoomInfo>(() => `${base}/room`, 60_000);
  const settings = () => props.go({ name: "workspace", workspaceId: props.workspace.id, tab: "settings" });
  return (
    <If when={info.data()}
      else={
        <If when={info.error()} else={<Loading />}>
          <View style={{ padding: 20 }}>
            <Banner tone="danger" title="Couldn't open the room" actions={<Button small variant="outline" label="Try again" onPress={info.refresh} />}>{info.error()}</Banner>
          </View>
        </If>
      }>
      {found => (
        <If when={found().home}
          else={
            <EmptyState title={`${props.workspace.name} has no room yet`}
              action={found().manages ? <Button testID="room-choose-host" variant="primary" label="Choose its host" onPress={settings} /> : undefined}>
              {found().manages ? "In a room, a workspace's members talk in one place and give tasks to its agents by mentioning them. One host keeps it: choose which in the workspace's settings."
                : "In a room, a workspace's members talk in one place and give tasks to its agents by mentioning them. An owner or admin starts it."}
            </EmptyState>
          }>
          {home => (
            <Each of={[home()]} key={item => item.device}>
              {item => <Conversation workspace={props.workspace} base={base} home={item()} posts={found().posts} manages={found().manages} openSession={props.openSession} go={props.go} />}
            </Each>
          )}
        </If>
      )}
    </If>
  );
}

function Conversation(props: { workspace: Workspace; base: string; home: RoomHostRow; posts: boolean; manages: boolean; openSession: (id: string) => void; go: (route: PageRoute) => void }) {
  const data = useAppData();
  const { user, mesh } = untracked(session);
  const { base } = untracked(() => ({ base: props.base }));
  const draftId = `room:${untracked(() => props.workspace.id)}`;
  const page = createResource<RoomView>(() => `${base}/room/messages`, 30_000, { store: keptRooms, kept: () => `${base}/room/messages ${untracked(() => props.home.device)}`, keeps: keptRoom });
  const answered = signal(false);
  effect(() => { if (page.data() && !page.loading() && !page.error()) answered.set(true); });
  const current = () => answered() && !page.error();
  const members = createResource<{ members: RoomMember[] }>(() => `${base}/members`, 60_000);
  const agentList = createResource<WorkspaceAgentList>(() => `${base}/agents`, 30_000);
  const connections = createConnections(() => `${base}/connectors`);
  const shown = signal<RoomShown | null>(null);
  const olderPage = (before: string) => session().api<RoomView>(`${base}/room/messages?before=${segment(before)}`);
  const olderChanged = refreshWhenTold(async () => {
    const kept = untracked(shown);
    const first = untracked(page.data)?.messages[0]?.id;
    const older = kept && first !== undefined ? await readAgain(kept, first, olderPage).catch(() => null) : null;
    if (older) shown.update(current => (current ? againRoom(current, older, first!) : current));
  });
  effect(() => {
    const latest = page.data();
    if (!latest) return;
    const before = untracked(shown);
    shown.set(latestRoom(before, latest));
    if (before && before.revision !== latest.revision) olderChanged();
  });
  const told = refreshWhenTold(page.refresh);
  for (const stop of [mesh.onRoom?.(told), mesh.onSessions?.(told)]) if (stop) cleanup(stop);

  const draft = createDraft(draftId);
  const replying = signal<RoomMessageView | null>(null);
  const editing = signal<RoomMessageView | null>(null);
  const sending = createAction();
  const acting = createAction();
  const loadingOlder = signal(false);
  const list = signal<ListRef>();
  const trusted = signal<string[]>([]);
  Storage.getItem(TRUSTED_KEY).then(raw => trusted.set(parseTrusted(raw)), () => undefined);
  let pending: { key: string; id: string; runs?: Run[] } | undefined;

  const agents = () => agentList.data()?.agents ?? [];
  const handles = computed(() => roomHandles(agents(), members.data()?.members ?? []));
  const name = (id: string) => { const member = members.data()?.members.find(item => item.userId === id); return member ? memberName(member) : id === user.id ? user.displayName || "You" : "A former member"; };
  const connectors = () => connections.data()?.connectors ?? [];
  const connector = (id: string) => connectors().find(item => item.id === id);
  const plan = (agent: string, first?: string): Planned => {
    const found = agents().find(item => item.name === agent);
    const hosts = agentHosts(connectors(), data.sessions(), user.id);
    if (!connections.data()) return { agent, choice: { checking: true, lacks: [] } };
    if (!found) return { agent, choice: { checking: false, lacks: ["It is no longer one of this workspace's agents"] } };
    const named = first === undefined ? undefined : chooseAgentRun(found, hosts.filter(item => item.device === first));
    return { agent, choice: named && "host" in named ? named : chooseAgentRun(found, hosts) };
  };
  const mentions = computed(() => mentionsIn(draft(), handles()));
  const planned = computed(() => mentions().agents.map(agent => plan(agent)));
  const stuck = () => planned().filter(item => !("host" in item.choice));
  const runText = ({ agent, choice }: Planned): string => {
    if (!("host" in choice)) return "";
    const host = connector(choice.host);
    const model = findModel(host, choice);
    const level = choice.thinkingLevel && choice.thinkingLevel !== "off" ? ` · ${levelLabels[choice.thinkingLevel]}` : "";
    return `@${agent} starts on ${host?.name ?? "a host"}${host && host.ownerId !== user.id ? `, ${host.ownerName}'s host` : ""} · ${model?.name ?? choice.modelId}${level}`;
  };
  const hint = () => planned().map(runText).filter(Boolean).join("\n") || (agents().length ? "Mention an agent with @ to give it this message as a task" : "Everyone in the workspace can read this room");

  async function trusts(plans: readonly Planned[]): Promise<boolean> {
    for (const { agent, choice } of plans) {
      if (!("host" in choice)) return false;
      const host = connector(choice.host);
      if (!host) return false;
      const key = `${user.id} ${host.ownerId} ${host.id}`;
      if (host.ownerId === user.id || untracked(trusted).includes(key)) continue;
      if (!await confirm({ title: `Start @${agent} on ${host.ownerName}'s host?`, confirmLabel: "Trust this host",
        message: `${host.name} will process the thread's prompts and repository files, including private ones, and ${host.ownerName} can read them. The thread is your session, and works with your Git account. You are asked once for each host on this device.` })) return false;
      trusted.update(kept => [key, ...kept.filter(item => item !== key)].slice(0, TRUSTED_KEPT));
      Storage.setItem(TRUSTED_KEY, JSON.stringify(untracked(trusted))).catch(() => undefined);
    }
    return true;
  }
  const runOf = ({ agent, choice }: Planned): Run | null => ("host" in choice ? { agent, modelId: `${choice.host}/${choice.provider}/${choice.modelId}`, ...(choice.thinkingLevel ? { thinkingLevel: choice.thinkingLevel } : {}) } : null);

  async function send() {
    const typed = untracked(draft);
    const message = typed.trim();
    const plans = untracked(planned);
    const { people } = untracked(mentions);
    const answers = untracked(replying);
    if (!message || untracked(sending.busy) || untracked(stuck).length) return;
    await sending.run(async () => {
      if (!await trusts(plans)) return;
      const key = JSON.stringify([message, answers?.id ?? null]);
      if (pending?.key !== key) pending = { key, id: randomToken(16) };
      const runs = pending.runs ??= plans.map(runOf).filter((item): item is Run => item !== null);
      const sent = pending;
      await session().api(`${base}/room/messages`, { method: "POST", body: { id: sent.id, text: message, ...(answers ? { replyTo: answers.id } : {}), ...(people.length ? { people } : {}), ...(runs.length ? { agents: runs } : {}) } })
        .catch((reason: unknown) => {
          if (reason instanceof ApiError && UNSENT.has(reason.code)) delete sent.runs;
          throw reason;
        });
      pending = undefined;
      forgetSentDraft(draftId, typed);
      replying.set(null);
      await page.refresh();
      list()?.scrollToEnd({ animated: true });
    });
  }

  async function loadOlder() {
    const kept = untracked(shown);
    const before = kept?.messages[0]?.id;
    if (!kept?.more || !before || untracked(loadingOlder)) return;
    loadingOlder.set(true);
    await acting.run(async () => {
      const older = await olderPage(before);
      shown.update(current => (current ? olderRoom(current, older, before) : current));
    });
    loadingOlder.set(false);
  }

  const messagePath = (id: string) => `${base}/room/messages/${segment(id)}`;
  async function change(message: RoomMessageView, value: string): Promise<boolean> {
    return acting.run(async () => {
      const result = await session().api<{ message: RoomMessage }>(messagePath(message.id), { method: "PATCH", body: { text: value } });
      shown.update(kept => (kept ? changedRoom(kept, result.message) : kept));
    });
  }
  async function remove(message: RoomMessageView) {
    if (!await confirm({ title: "Delete this message?", confirmLabel: "Delete", destructive: true,
      message: message.threads?.length ? "Its text goes for everyone. The threads it started stay, and go on working." : "Its text goes for everyone." })) return;
    await acting.run(async () => {
      const result = await session().api<{ message: RoomMessage }>(messagePath(message.id), { method: "DELETE" });
      shown.update(kept => (kept ? changedRoom(kept, result.message) : kept));
    });
  }
  async function start(message: RoomMessageView, thread: RoomThreadView) {
    const chosen = untracked(() => plan(thread.agent, thread.host));
    const run = runOf(chosen);
    await acting.run(async () => {
      if (!run) throw new Error(`@${thread.agent} can't run now: ${"lacks" in chosen.choice && chosen.choice.lacks.length ? chosen.choice.lacks.join(". ") : "its hosts haven't answered yet"}.`);
      const elsewhere = "host" in chosen.choice && chosen.choice.host !== thread.host ? connector(chosen.choice.host)?.name ?? "another host" : undefined;
      const answered = message.replyTo ? quoted(message.replyTo) : undefined;
      const answers = answered && !answered.deletedAt && answered.text.trim() ? answered : undefined;
      const moving = elsewhere ? `${thread.hostName} can't take it now. If the task had reached ${thread.hostName} already, that host goes on with it beside the new thread.\n\n` : "";
      const task = `It is given this message as your own words:\n\n${message.text}${answers ? `\n\nWith the one it answers, by ${name(answers.author)}, quoted to be read:\n\n${answers.text}` : ""}`;
      if (!await confirm({ title: elsewhere ? `Start @${thread.agent} on ${elsewhere} instead?` : `Give @${thread.agent} this task?`, confirmLabel: elsewhere ? "Start it there" : "Start", message: `${moving}${task}` })) return;
      if (!await trusts([chosen])) return;
      const { agent: _agent, ...body } = run;
      await session().api(`${messagePath(message.id)}/threads/${segment(thread.agent)}`, { method: "POST",
        body: { ...body, text: message.text, host: thread.host, session: thread.session, ...(answers ? { answers: answers.text } : {}) } });
      await page.refresh();
    });
  }

  const messages = () => shown()?.messages ?? [];
  const quoted = (id: string): RoomMessage | undefined => messages().find(item => item.id === id) ?? shown()?.quoted.get(id);
  const previous = computed(() => new Map(messages().map((message, index) => [message.id, messages()[index - 1]])));
  let atEnd = false;
  effect(() => {
    const ref = list();
    if (!ref || !messages().length || atEnd) return;
    atEnd = true;
    ref.scrollToEnd({ animated: false });
  });
  const menu = (message: RoomMessageView): (MenuAction | "separator")[] => (message.deletedAt ? [] : [
    ...(props.posts ? [{ label: "Reply", icon: "undo" as const, testID: `room-reply-${message.id}`, onSelect: () => replying.set(message) }] : []),
    { label: "Copy text", icon: "copy", testID: `room-copy-${message.id}`, onSelect: () => void acting.run(() => writeClipboard(message.text), "Message copied") },
    ...(props.posts && message.author === user.id ? [{ label: "Edit", icon: "pencil" as const, testID: `room-edit-${message.id}`, onSelect: () => editing.set(message) }] : []),
    ...(message.author === user.id || props.manages ? [{ label: "Delete", icon: "trash" as const, destructive: true, testID: `room-delete-${message.id}`, onSelect: () => void remove(message) }] : []),
  ]);

  return (
    <View style={{ flex: 1 }} testID="room">
      <If when={page.error()}>
        <View style={{ paddingHorizontal: 20, paddingTop: 12 }}>
          <Banner testID="room-away" tone="warning" title={shown() ? "These messages may be out of date" : "The room can't be read now"} actions={<Button small variant="outline" label="Try again" onPress={page.refresh} />}>
            {`${page.error()} ${props.home.name}, ${props.home.yours ? "your host" : `${props.home.owner}'s host`}, keeps this room. ${shown() ? "You can write in it, and see newer messages, once that host is on." : "It can be read and written only while that host is on."}`}
          </Banner>
        </View>
      </If>
      <If when={shown()} else={<If when={!page.error()} else={<View style={{ flex: 1 }} />}><Loading /></If>}>
        <List each={messages()} keyExtractor={message => message.id} ref={list} style={{ flex: 1 }} contentStyle={{ paddingHorizontal: 20, paddingTop: 16, paddingBottom: 8 }} testID="room-messages"
          accessibilityLabel="Messages of this room" maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 80 }}
          onLoadMoreAtStart={() => { if (shown()?.more) void loadOlder(); }}
          header={() => (
            <If when={shown()?.more}>
              <View style={{ alignItems: "center", paddingBottom: 12 }}>
                <Button small variant="ghost" icon="chevron-up" busy={loadingOlder()} onPress={() => void loadOlder()} label="Show earlier messages" testID="room-earlier" />
              </View>
            </If>
          )}
          empty={() => (
            <EmptyState title="Nothing here yet">
              {props.posts ? "Write to everyone in the workspace. Mention an agent with @ to give it a task: it starts a thread, a session of yours that everyone here can follow." : "Messages of the workspace's members appear here."}
            </EmptyState>
          )}>
          {message => (
            <MessageRow message={message()} name={name} grouped={followsOn(message(), previous().get(message().id))} handles={handles()} answers={message().replyTo ? quoted(message().replyTo!) : undefined}
              current={current()} menu={menu(message())} you={user.id} busy={acting.busy()} record={id => data.sessions().find(item => item.id === id)} openSession={props.openSession} start={thread => void start(message(), thread)} />
          )}
        </List>
      </If>
      <View style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 16 }}>
      <View style={{ ...WIDTH, gap: 8 }}>
        <If when={shown() && !answered() && !page.error()}><Small testID="room-checking">{`Showing what this device kept. Asking ${props.home.name} for newer messages…`}</Small></If>
        <If when={acting.error() || acting.notice()}><Feedback error={acting.error()} notice={acting.notice()} /></If>
        <If when={props.posts} else={<Small testID="room-viewer">You're a viewer of this workspace, so you can read its room but not write in it.</Small>}>
          <If when={stuck()[0]}>
            {item => (
              <Banner testID="room-agent-stuck" tone={"checking" in item().choice && (item().choice as { checking: boolean }).checking ? "info" : "warning"}
                title={"checking" in item().choice && (item().choice as { checking: boolean }).checking ? `Checking where @${item().agent} can run` : `@${item().agent} can't run now`}>
                {`${((item().choice as { lacks?: string[] }).lacks ?? []).map(lack => `${lack}. `).join("")}To write about it without giving it a task, leave out the @.`}
              </Banner>
            )}
          </If>
          <If when={replying()}>
            {message => (
              <View testID="room-replying" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Icon name="undo" size={14} color={palette().muted} />
                <Text style={{ flex: 1, minWidth: 0, numberOfLines: 1, fontSize: text.small, color: palette().muted }}>{`Replying to ${name(message().author)}: ${message().text}`}</Text>
                <IconButton testID="room-reply-cancel" icon="x" label="Don't reply to it" size={24} onPress={() => replying.set(null)} />
              </View>
            )}
          </If>
          <Composer value={draft()} onChange={value => draft.set(value)} onSubmit={() => void send()} busy={sending.busy()} ready={draft().trim() !== "" && !stuck().length}
            placeholder={`Message ${props.workspace.name}`} sendLabel="Send" hint={hint()} testID="room-input" sendTestID="room-send" suggestions={value => mentionSuggestions(value, handles())} />
          <If when={sending.error()}><Feedback error={sending.error()} /></If>
        </If>
      </View>
      </View>
      <EditSheet message={editing()} busy={acting.busy()} error={acting.error()} onClose={() => editing.set(null)}
        onSave={value => { const message = untracked(editing); if (message) void change(message, value).then(saved => { if (saved) editing.set(null); }, reason => errorMessage(reason)); }} />
    </View>
  );
}

function MessageRow(props: {
  message: RoomMessageView; current: boolean; name: (id: string) => string; grouped: boolean; handles: readonly Handle[]; answers?: RoomMessage; menu: (MenuAction | "separator")[]; you: string; busy: boolean;
  record: (id: string) => SessionRecord | undefined; openSession: (id: string) => void; start: (thread: RoomThreadView) => void;
}) {
  const author = () => props.name(props.message.author);
  const markdown = () => roomMarkdown(props.message.text, props.message, props.handles);
  const quote = () => (props.answers ? props.answers.deletedAt ? "A deleted message" : `${props.name(props.answers.author)}: ${props.answers.text}` : "A message no longer here");
  return (
    <View testID={`room-message-${props.message.id}`} style={{ ...WIDTH, flexDirection: "row", gap: 10, paddingTop: props.grouped ? 4 : 14 }}>
      <View style={{ width: 28 }}><If when={!props.grouped}><IdentityBadge name={author()} id={props.message.author} size={28} /></If></View>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <If when={!props.grouped}>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
            <Text style={{ flexShrink: 1, numberOfLines: 1, fontSize: text.body, fontWeight: weight.medium, color: palette().text }}>{author()}</Text>
            <Text accessibilityLabel={timestamp(props.message.at)} style={{ fontSize: text.caption, color: palette().muted }}>{relativeTime(props.message.at)}</Text>
          </View>
        </If>
        <If when={props.message.replyTo}>
          <View testID={`room-quote-${props.message.id}`} style={{ borderLeftWidth: 2, borderColor: palette().borderStrong, paddingLeft: 8 }}>
            <Text style={{ numberOfLines: 2, fontSize: text.small, color: palette().muted }}>{quote()}</Text>
          </View>
        </If>
        <If when={!props.message.deletedAt} else={<Text style={{ fontSize: text.small, color: palette().muted }}>This message was deleted</Text>}>
          <TextView testID={`room-text-${props.message.id}`} markdown={markdown()} selectable options={SAID} onLinkPress={event => openMessageLink(event.url)} />
          <If when={props.message.editedAt}><Text style={{ fontSize: text.caption, color: palette().muted }}>Edited</Text></If>
        </If>
        <Each of={props.message.threads ?? []} key={thread => thread.agent}>
          {thread => <ThreadCard thread={thread()} current={props.current} record={props.record(thread().sessionId) ?? thread().record} posted={props.message.at} yours={props.message.author === props.you && !props.message.deletedAt}
            owner={author()} busy={props.busy} openSession={props.openSession} start={() => props.start(thread())} />}
        </Each>
      </View>
      <If when={props.menu.length}><DropdownMenu label={`Options for ${author()}'s message`} testID={`room-menu-${props.message.id}`} items={props.menu} /></If>
    </View>
  );
}

function ThreadCard(props: { thread: RoomThreadView; current: boolean; record?: SessionRecord; posted: string; yours: boolean; owner: string; busy: boolean; openSession: (id: string) => void; start: () => void }) {
  const status = (): ReturnType<typeof threadStatus> => (props.current || props.record ? threadStatus(props.thread, props.record, props.posted) : { tone: "neutral", label: "Can't tell now", startable: false });
  const finished = () => props.record?.activity === "done" || props.record?.activity === "failed" || props.record?.activity === "idle";
  const reply = createResource<{ text: string | null }>(() => (finished() ? `/api/sessions/${segment(props.thread.sessionId)}/reply` : null));
  return (
    <BaseButton testID={`room-thread-${props.thread.sessionId}`} accessibilityLabel={`@${props.thread.agent}'s thread: ${status().label ?? "Ready"}`} disabled={!props.record || status().startable} onPress={() => props.openSession(props.thread.sessionId)}
      style={{ gap: 6, marginTop: 4, paddingVertical: 10, paddingHorizontal: 12, borderWidth: 1, borderRadius: radius.medium, borderColor: palette().border, backgroundColor: palette().surface }}
      hoverStyle={props.record ? { borderColor: palette().borderStrong } : undefined} activeStyle={{ opacity: 0.8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="sparkles" size={14} color={palette().muted} />
        <Text style={{ flexShrink: 1, numberOfLines: 1, fontSize: text.small, fontWeight: weight.medium, color: palette().text }}>{`@${props.thread.agent}`}</Text>
        <StatusDot tone={status().tone} />
        <Text testID={`room-thread-status-${props.thread.sessionId}`} style={{ fontSize: text.small, color: palette().muted }}>{status().label ?? "Ready"}</Text>
        <Text style={{ flex: 1, minWidth: 0, numberOfLines: 1, textAlign: "right", fontSize: text.caption, color: palette().muted }}>{props.thread.hostName}</Text>
      </View>
      <If when={props.record}>{record => <Text style={{ numberOfLines: 1, fontSize: text.small, color: palette().muted }}>{record().title}</Text>}</If>
      <If when={reply.data()?.text}>
        {said => (
          <View testID={`room-thread-reply-${props.thread.sessionId}`} style={{ maxHeight: 160, overflow: "hidden" }}>
            <TextView markdown={said()} options={{ ...SAID, streaming: true }} onLinkPress={event => openMessageLink(event.url)} />
          </View>
        )}
      </If>
      <If when={props.current && status().startable}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ flex: 1, minWidth: 0, fontSize: text.small, color: palette().muted }}>{props.thread.error ?? (props.yours ? "The app stopped before this thread started." : `Only ${props.owner} can start it.`)}</Text>
          <If when={props.yours}><Button small variant="outline" label="Start" testID={`room-thread-start-${props.thread.sessionId}`} busy={props.busy} onPress={props.start} /></If>
        </View>
      </If>
    </BaseButton>
  );
}

function EditSheet(props: { message: RoomMessageView | null; busy: boolean; error?: string; onClose: () => void; onSave: (text: string) => void }) {
  const value = signal("");
  effect(() => { const message = props.message; if (message) value.set(message.text); });
  return (
    <FormSheet open={props.message !== null} title="Edit message" onClose={props.onClose} testID="room-edit"
      footer={<>
        <Button variant="outline" label="Cancel" onPress={props.onClose} />
        <Button testID="room-edit-save" variant="primary" label="Save" busy={props.busy} disabled={!value().trim() || value() === props.message?.text} onPress={() => props.onSave(value())} />
      </>}>
      <TextField testID="room-edit-text" multiline autoFocus value={value()} onChange={next => value.set(next)} accessibilityLabel="Message" />
      <Small>An edit changes what people read. An agent you mention in it isn't started, and one that was started keeps the task it had.</Small>
      <Feedback error={props.error} />
    </FormSheet>
  );
}
