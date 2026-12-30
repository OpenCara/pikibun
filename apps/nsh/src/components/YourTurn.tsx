import { computed, signal, Text, untracked, View, type JSX } from "nsh";
import { Button as BaseButton, TextView } from "nsh/base";
import { randomToken } from "../../../../packages/shared/src/mesh-keys";
import { createDraft, forgetSentDraft } from "../lib/drafts";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import { randomId } from "../lib/format";
import type { PageRoute } from "../lib/page";
import { openMessageLink } from "../lib/links";
import { createAction, createResource } from "../lib/resource";
import type { WorkspaceAt } from "../lib/workspace-tabs";
import { mentionsIn, roomHandles, roomMarkdown, type RoomMember } from "../lib/room";
import { assignableRoles, roleHint, roleLabel } from "../lib/roles";
import { plainWords, useWork, waited } from "../lib/work";
import type { WorkspaceAgentList } from "../../../../packages/shared/src/workspace-agents";
import type { AssignableWorkspaceRole } from "../../../../packages/shared/src/types";
import { pullRequestStateLabels, seesEntryImages, segment, shortId, type WaitingOffer, type WaitingOfferKind, type YourTurn } from "../shared";
import { palette, radius, text, weight } from "../theme";
import { Button, Chip, confirm, DropdownMenu, Feedback, phoneWidth, Picker, RowMenu, rowPress, swipesRows } from "../ui";
import { Composer } from "./Composer";
import { pullRequestColor, pullRequestLabel, pullRequestTitle } from "./PullRequest";
import type { SessionMenu } from "./SessionMenu";
import { SuggestedReplies } from "./SuggestedReplies";
import { messageCodeBlockActions, messageImage } from "./TranscriptEntry";

type Of<K extends YourTurn["kind"]> = Extract<YourTurn, { kind: K }>;

export interface TurnListProps {
  items: readonly YourTurn[];
  most: number;
  now: number;
  menu: SessionMenu;
  openSession: (id: string) => void;
  openRoom: (workspaceId: string) => void;
  go: (route: PageRoute) => void;
}

interface OfferKind { what: (name: string) => string; gives: (place: string) => string; page?: WorkspaceAt }
const usable = (place: string) => `Sessions in ${place} can't use it until an owner or admin accepts it.`;
const offers: Record<WaitingOfferKind, OfferKind> = {
  host: { what: name => name, gives: place => `Once accepted, members of ${place} start sessions on it. Whoever runs that computer can read what those sessions work on.` },
  account: { what: name => `the Git account ${name}`, gives: usable },
  "model-key": { what: name => `the model key ${name}`, gives: usable },
  mcp: { what: name => `the MCP server ${name}`, gives: () => "Its page says where the server is and what accepting it gives the workspace's sessions.", page: { tab: "tools", part: "mcp" } },
  source: { what: name => `the document ${name}`, gives: usable },
  skill: { what: name => `the skill or prompt ${name}`, gives: usable },
  extension: { what: name => `the extension ${name}`, gives: place => `An extension is code: it runs on the hosts of ${place} whose owners install it.` },
  database: { what: name => name, gives: () => "You choose which host keeps the workspace's database, under Agents.", page: { tab: "agents", part: "memory" } },
  other: { what: name => name, gives: usable },
};

export const offerTitle = (offer: WaitingOffer): string => `${offer.memberName} offers ${offers[offer.kind].what(offer.name)}`;

const roles = assignableRoles(false);

interface TurnProps extends Omit<TurnListProps, "items" | "most"> { asideBusy: boolean; putAside: (item: YourTurn) => void }

export function YourTurnList(props: TurnListProps) {
  const all = signal(false);
  const work = useWork();
  const setting = createAction();
  const putAside = (item: YourTurn) => void setting.run(() => work.putAside([item]));
  const shown = () => (all() ? props.items : props.items.slice(0, props.most));
  const more = () => props.items.length - shown().length;
  return (
    <View style={{ gap: 8 }}>
    <Feedback error={setting.error()} />
    <View testID="your-turn-list" style={{ borderRadius: radius.large, borderWidth: 1, borderColor: palette().border, backgroundColor: palette().surface, overflow: "hidden" }}>
      <Each of={shown()} key={item => item.key}>
        {(item, index) => (
          <View testID={`turn-${item().key}`} style={{ borderTopWidth: index() ? 1 : 0, borderColor: palette().border, paddingVertical: 14, paddingHorizontal: phoneWidth() ? 14 : 18 }}>
            <If when={item().kind === "session" ? item() as Of<"session"> : null}>{found => <RowMenu items={() => props.menu.items(found().session)} testID={`session-menu-${found().session.id}`} detached={swipesRows}><View><SessionTurn menu={props.menu} now={props.now} openSession={props.openSession} openRoom={props.openRoom} go={props.go} asideBusy={setting.busy()} putAside={putAside} item={found()} /></View></RowMenu>}</If>
            <If when={item().kind === "mention" ? item() as Of<"mention"> : null}>{found => <MentionTurn menu={props.menu} now={props.now} openSession={props.openSession} openRoom={props.openRoom} go={props.go} asideBusy={setting.busy()} putAside={putAside} item={found()} />}</If>
            <If when={item().kind === "request" ? item() as Of<"request"> : null}>{found => <RequestTurn menu={props.menu} now={props.now} openSession={props.openSession} openRoom={props.openRoom} go={props.go} asideBusy={setting.busy()} putAside={putAside} item={found()} />}</If>
            <If when={item().kind === "offer" ? item() as Of<"offer"> : null}>{found => <OfferTurn menu={props.menu} now={props.now} openSession={props.openSession} openRoom={props.openRoom} go={props.go} asideBusy={setting.busy()} putAside={putAside} item={found()} />}</If>
          </View>
        )}
      </Each>
      <If when={more() > 0}>
        <View style={{ borderTopWidth: 1, borderColor: palette().border, padding: 4 }}>
          <Button small block variant="ghost" label={`Show ${more()} more`} testID="your-turn-more" onPress={() => all.set(true)} />
        </View>
      </If>
    </View>
    </View>
  );
}

const SURELY_SHOWN = 120;
const MENTIONED = { html: false, images: false } as const;

interface FullMessage { id: string; markdown: string }

const hasMore = (full: FullMessage, words: string): boolean => full.markdown.replace(/\*\*|__|`/g, "").trim() !== words || words.length > SURELY_SHOWN;

function Frame(props: { title: string; onOpen?: () => void; openID?: string; words?: string | null; full?: FullMessage | null; message?: JSX.Element; facts?: JSX.Element; place: string; since?: string; trailing?: JSX.Element; children?: JSX.Element }) {
  const opened = signal(false);
  let selecting = false;
  const expand = rowPress(() => {
    selecting = false;
    opened.set(true);
  });
  const collapse = rowPress(() => { if (!selecting) opened.set(false); });
  const start = () => <If when={props.words}>{words => <Text style={{ numberOfLines: 3, fontSize: text.body, lineHeight: 22, maxWidth: 640, color: palette().text }}>{words()}</Text>}</If>;
  const full = () => (props.full && hasMore(props.full, props.words ?? "") ? props.full : null);
  const place = () => (
    <View style={{ flexShrink: 0, flexDirection: phoneWidth() ? "row" : "column", alignItems: phoneWidth() ? "center" : "flex-end", columnGap: 8, rowGap: 2, maxWidth: phoneWidth() ? "100%" : 200 }}>
      <If when={props.since}><Text style={{ fontSize: text.caption, color: palette().text }}>{props.since}</Text></If>
      <Text style={{ flexShrink: 1, numberOfLines: 1, fontSize: text.caption, color: palette().muted }}>{props.place}</Text>
    </View>
  );
  const said = () => (
    <View style={{ gap: 4 }}>
      <If when={full() !== null} else={start()}>
        <If when={opened()}
          else={
            <BaseButton testID={`turn-expand-${props.full?.id}`} expanded={false} onPress={expand} style={{ alignSelf: "flex-start", maxWidth: "100%", borderRadius: radius.small, cursor: "pointer" }}
              hoverStyle={{ opacity: 0.75 }} activeStyle={{ opacity: 0.6 }}>
              <If when={props.words} else={<Text style={{ fontSize: text.body, lineHeight: 22, color: palette().muted }}>Open message</Text>}>{start()}</If>
            </BaseButton>
          }>
          <View testID={`turn-message-${props.full?.id}`} selectable accessibilityState={{ expanded: true }} accessibilityHint="Press to show less"
            onSelectionChange={event => { selecting = event.text !== ""; }} onPress={collapse}>
            {props.message}
          </View>
        </If>
      </If>
      {props.facts}
    </View>
  );
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <If when={props.onOpen}
            else={<Text style={{ fontSize: text.title, lineHeight: 22, fontWeight: weight.semibold, color: palette().text }}>{props.title}</Text>}>
            <BaseButton testID={props.openID} accessibilityLabel={props.title} onPress={() => props.onOpen?.()} style={{ alignSelf: "flex-start", borderRadius: radius.small }} hoverStyle={{ opacity: 0.75 }} activeStyle={{ opacity: 0.6 }}>
              <Text style={{ fontSize: text.title, lineHeight: 22, fontWeight: weight.semibold, color: palette().text }}>{props.title}</Text>
            </BaseButton>
          </If>
          <If when={phoneWidth()} else={said()}>{place()}</If>
        </View>
        <If when={!phoneWidth()}>{place()}</If>
        {props.trailing}
      </View>
      <If when={phoneWidth()}>{said()}</If>
      {props.children}
    </View>
  );
}

const Actions = (props: { children?: JSX.Element }) => <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingTop: 6 }}>{props.children}</View>;

function Answer(props: { draftId: string; name: string; placeholder: string; send: (typed: string, requestId: string) => Promise<void>; onDone: () => void; asideID: string; asideBusy: boolean; onAside: () => void; hint?: string; replies?: readonly string[] }) {
  const draftId = untracked(() => props.draftId);
  const draft = createDraft(draftId);
  const sending = createAction();
  let pending: { text: string; id: string } | undefined;
  async function deliver(message: string, typed?: string) {
    if (!message || untracked(sending.busy)) return;
    if (pending?.text !== message) pending = { text: message, id: randomId() };
    const { id } = pending;
    if (await sending.run(() => props.send(message, id))) {
      if (typed !== undefined) forgetSentDraft(draftId, typed);
      props.onDone();
    }
  }
  const submit = () => {
    const typed = untracked(draft);
    return deliver(typed.trim(), typed);
  };
  return (
    <View style={{ gap: 8, paddingTop: 6 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Button small variant="ghost" label="Put aside" testID={props.asideID} disabled={props.asideBusy || sending.busy()} onPress={props.onAside} />
        <SuggestedReplies replies={props.replies ?? []} testID={`${props.name}-suggested`} disabled={sending.busy()} onPick={reply => void deliver(reply)} />
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 280, minWidth: 0 }}>
          <Composer inline testID={`${props.name}-input`} sendTestID={`${props.name}-send`} value={draft()} onChange={value => draft.set(value)} onSubmit={() => void submit()} busy={sending.busy()}
            placeholder={props.placeholder} sendLabel="Send" sendText="Send" hint={props.hint ?? ""} />
        </View>
      </View>
      <Feedback error={sending.error()} />
    </View>
  );
}

function usePlace(id: () => string) {
  const data = useAppData();
  return () => data.workspaces().find(item => item.id === id())?.name ?? "Another workspace";
}

function SessionTurn(props: TurnProps & { item: Of<"session"> }) {
  const data = useAppData();
  const work = useWork();
  const record = () => props.item.session;
  const place = usePlace(() => record().workspaceId);
  const prompts = () => record().activity === "waiting";
  const reply = createResource<{ text: string | null; replies?: string[] }>(() => (prompts() ? null : `/api/sessions/${segment(record().id)}/reply?at=${encodeURIComponent(record().activityAt ?? "")}&full=1`));
  const words = () => (prompts() ? "It asks for something only you can give, such as a password for sudo. Open it to see what, and answer there." : plainWords(reply.data()?.text ?? ""));
  const imagesOf = computed(() => (seesEntryImages(record()) ? record().id : undefined));
  const full = (): FullMessage | null => {
    const markdown = reply.data()?.text;
    return markdown ? { id: record().id, markdown } : null;
  };
  const open = () => props.openSession(record().id);
  return (
    <Frame title={record().title} onOpen={open} openID={`session-row-${record().id}`} words={words()} full={full()}
      message={<TextView markdown={reply.data()?.text ?? ""} selectable onLinkPress={event => openMessageLink(event.url)} codeBlockActions={messageCodeBlockActions}
        renderImage={image => messageImage(image, imagesOf())} />}
      since={record().activityAt ? `Waiting ${waited(props.item.at, props.now)}` : undefined}
      place={[place(), ...(record().agent ? [`@${record().agent}`] : [])].join(" · ")}
      trailing={<DropdownMenu label={`${record().title} options`} testID={`turn-menu-${record().id}`} items={props.menu.items(record())} />}
      facts={
        <If when={record().activity === "failed" || record().pullRequest || record().tunnel}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 2 }}>
            <If when={record().activity === "failed"}><Text style={{ fontSize: text.small, fontWeight: weight.medium, color: palette().tones.danger.text }}>Failed</Text></If>
            <If when={record().pullRequest}>
              {pull => (
                <Text accessibilityLabel={pullRequestTitle(pull())} style={{ fontSize: text.small, color: pullRequestColor(pull()) }}>
                  {`${pullRequestLabel(pull())}${pull().state ? ` ${pullRequestStateLabels[pull().state!]}` : ""}`}
                </Text>
              )}
            </If>
            <If when={record().tunnel}><Text style={{ fontSize: text.small, color: palette().tones.success.text }}>Online</Text></If>
          </View>
        </If>
      }>
      <If when={!prompts()}
        else={
          <Actions>
            <Button small variant="turn" label="Open and answer" testID={`turn-answer-${record().id}`} onPress={open} />
          </Actions>
        }>
        <Answer draftId={record().id} name={`turn-${record().id}`} placeholder={record().agent ? `Reply to @${record().agent}` : "Reply to the agent"} replies={reply.data()?.replies}
          asideID={`turn-aside-${record().id}`} asideBusy={props.asideBusy} onAside={() => props.putAside(props.item)}
          send={async (content, requestId) => { await session().api(`/api/sessions/${segment(record().id)}/submit`, { method: "POST", body: { content, requestId } }); }}
          onDone={() => { work.sent(untracked(() => props.item)); void data.refreshSessions(); }} />
      </If>
    </Frame>
  );
}

async function named(base: string, message: string): Promise<string[]> {
  const { api } = session();
  const [{ agents }, { members }] = await Promise.all([api<WorkspaceAgentList>(`${base}/agents`), api<{ members: RoomMember[] }>(`${base}/members`)]);
  return mentionsIn(message, roomHandles(agents, members)).people;
}

function MentionTurn(props: TurnProps & { item: Of<"mention"> }) {
  const work = useWork();
  const mention = () => props.item.mention;
  const place = usePlace(() => props.item.workspaceId);
  let id: { request: string; message: string } | undefined;
  return (
    <Frame title={`${mention().authorName} mentioned you`} words={plainWords(mention().text)} full={{ id: mention().messageId, markdown: mention().text }}
      message={<TextView markdown={roomMarkdown(mention().text, {}, [])} selectable options={MENTIONED} codeBlockActions={messageCodeBlockActions} onLinkPress={event => openMessageLink(event.url)} />}
      since={`Waiting ${waited(props.item.at, props.now)}`} place={`${place()} · Room`}
      onOpen={() => props.openRoom(props.item.workspaceId)} openID={`turn-room-${mention().messageId}`}>
      <Answer draftId={`mention:${mention().messageId}`} name={`turn-${mention().messageId}`} placeholder={`Answer ${mention().authorName} in the room`}
        asideID={`turn-aside-${mention().messageId}`} asideBusy={props.asideBusy} onAside={() => props.putAside(props.item)}
        hint="Everyone in the room reads it. To give an agent a task, write in the room itself"
        send={async (message, request) => {
          if (id?.request !== request) id = { request, message: randomToken(16) };
          const { api } = session();
          const base = `/api/workspaces/${segment(props.item.workspaceId)}`;
          const people = message.includes("@") ? await named(base, message) : [];
          await api(`${base}/room/messages`, { method: "POST", body: { id: id.message, text: message, replyTo: mention().messageId, ...(people.length ? { people } : {}) } });
        }}
        onDone={() => { work.sent(untracked(() => props.item)); void work.refresh(); }} />
    </Frame>
  );
}

function RequestTurn(props: TurnProps & { item: Of<"request"> }) {
  const work = useWork();
  const action = createAction();
  const role = signal<AssignableWorkspaceRole>("member");
  const request = () => props.item.request;
  const place = usePlace(() => props.item.workspaceId);
  const who = () => request().name || shortId(request().person);
  const path = () => `/api/workspaces/${segment(props.item.workspaceId)}/network/requests/${segment(request().person)}`;
  const answer = (method: "POST" | "DELETE") => void action.run(async () => {
    await session().api(path(), { method, ...(method === "POST" ? { body: { role: untracked(role) } } : {}) });
    await work.refresh();
  });
  return (
    <Frame title={`${who()} asks to join ${place()}`} since={`Waiting ${waited(props.item.at, props.now)}`} place={place()}
      words={`${request().name ? "They chose that name themselves, and nobody has checked it. " : ""}Their ID is ${shortId(request().person)}: make sure it is who you expect.`}>
      <Actions>
        <Button small variant="turn" label="Let them in" testID={`turn-admit-${request().person}`} busy={action.busy()} onPress={() => answer("POST")} />
        <Picker<AssignableWorkspaceRole> title="Let them in as" value={role()} onSelect={value => role.set(value)} placement="bottom" options={roles.map(item => ({ value: item, label: roleLabel[item], hint: roleHint[item] }))}
          trigger={<Chip bordered label={`as ${roleLabel[role()].toLowerCase()}`} testID={`turn-role-${request().person}`} disabled={action.busy()} />} />
        <Button small variant="ghost" label="Refuse" testID={`turn-refuse-${request().person}`} disabled={action.busy()} onPress={() => answer("DELETE")} />
      </Actions>
      <Feedback error={action.error()} />
    </Frame>
  );
}

function OfferTurn(props: TurnProps & { item: Of<"offer"> }) {
  const work = useWork();
  const action = createAction();
  const offer = () => props.item.offer;
  const place = usePlace(() => props.item.workspaceId);
  const kind = () => offers[offer().kind];
  const answer = async (value: "accepted" | "disallowed") => {
    if (value === "disallowed" && !await confirm({ title: `Refuse ${offer().name}?`, confirmLabel: "Refuse", destructive: true, message: kind().page ? `It leaves this list, and ${place()} doesn't use it. You can still choose it on its page.`
        : `${place()} doesn't use it. To change that later, ${offer().memberName} has to take the offer back and make it again.` })) return;
    await action.run(async () => {
      await session().api(`/api/workspaces/${segment(props.item.workspaceId)}/offers/${segment(offer().id)}`, { method: "PUT", body: { answer: value } });
      await work.refresh();
    });
  };
  return (
    <Frame title={`${offerTitle(offer())} to ${place()}`} place={place()}
      words={kind().gives(place())}>
      <Actions>
        <If when={!kind().page}
          else={<Button small variant="turn" label="Look at it" testID={`turn-look-${offer().id}`} onPress={() => props.go({ name: "workspace", workspaceId: props.item.workspaceId, ...kind().page! })} />}>
          <Button small variant="turn" label="Accept" testID={`turn-accept-${offer().id}`} busy={action.busy()} onPress={() => void answer("accepted")} />
        </If>
        <Button small variant="ghost" label="Refuse" testID={`turn-disallow-${offer().id}`} disabled={action.busy()} onPress={() => void answer("disallowed")} />
      </Actions>
      <Feedback error={action.error()} />
    </Frame>
  );
}
