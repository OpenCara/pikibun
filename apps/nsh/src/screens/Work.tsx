import { cleanup, computed, Scroll, signal, Text, untracked, View, type JSX } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { createSessionMenu, RenameSheet, type SessionMenu } from "../components/SessionMenu";
import { YourTurnList } from "../components/YourTurn";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import type { PageRoute } from "../lib/page";
import { createAction } from "../lib/resource";
import { maySetAside, useWork, waited } from "../lib/work";
import { sessionStatus, type SessionRecord, type YourTurn } from "../shared";
import { palette, radius, text, weight } from "../theme";
import { Button, Chip, Feedback, phoneWidth, Picker, RowMenu, rowPress, StatusDot, TurnCount } from "../ui";
import { sessionOwnerLabel } from "./SessionList";

const TICK_MS = 30_000;
const RESTING = 8;
const TURNS = 12;
const TURNS_ON_PHONE = 3;
const EVERYWHERE = "";

export interface WorkPlaces {
  openSession: (id: string) => void;
  openRoom: (workspaceId: string) => void;
  go: (route: PageRoute) => void;
}

function createNow() {
  const now = signal(Date.now());
  const timer = setInterval(() => now.set(Date.now()), TICK_MS);
  cleanup(() => clearInterval(timer));
  return now;
}

function Heading(props: { title: string; count?: number; trailing?: JSX.Element }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32 }}>
      <Text role="header" style={{ fontSize: text.large, fontWeight: weight.semibold, color: palette().text }}>{props.title}</Text>
      <TurnCount count={props.count ?? 0} />
      <View style={{ flex: 1 }} />
      {props.trailing}
    </View>
  );
}

function PutAllAside(props: { items: readonly YourTurn[] }) {
  const work = useWork();
  const action = createAction();
  return (
    <If when={props.items.filter(maySetAside).length > 2}>
      <If when={action.error()}><Feedback error={action.error()} /></If>
      <Button small variant="ghost" label="Put all aside" testID="work-aside-all" disabled={action.busy()} onPress={() => void action.run(() => work.putAside(untracked(() => props.items)))} />
    </If>
  );
}

export function YourTurnLead(props: WorkPlaces & { menu: SessionMenu }) {
  const work = useWork();
  const now = createNow();
  const items = computed(() => work.work().yours.filter(item => work.listed(item.workspaceId)));
  return (
    <If when={work.count() > 0}>
      <View testID="your-turn" style={{ gap: 8, paddingBottom: 16 }}>
        <Heading title="Your turn" count={work.count()} trailing={<PutAllAside items={items()} />} />
        <YourTurnList most={TURNS_ON_PHONE} items={items()} now={now()} menu={props.menu} openSession={props.openSession} openRoom={props.openRoom} go={props.go} />
      </View>
    </If>
  );
}

export function Work(props: WorkPlaces & { compose: JSX.Element; notices?: JSX.Element; onAll: () => void }) {
  const data = useAppData();
  const work = useWork();
  const menu = createSessionMenu();
  const now = createNow();
  const place = signal(EVERYWHERE);
  const shown = computed(() => (data.workspaces().some(item => item.id === place()) ? place() : EVERYWHERE));
  const here = (id: string) => (shown() === EVERYWHERE ? work.listed(id) : shown() === id);
  const yours = computed(() => work.work().yours.filter(item => here(item.workspaceId)));
  const working = computed(() => work.work().working.filter(item => here(item.workspaceId)));
  const rest = computed(() => work.work().rest.filter(item => here(item.workspaceId)));
  const choices = () => [{ value: EVERYWHERE, label: "All workspaces" }, ...data.workspaces().map(item => ({ value: item.id, label: item.name }))];
  const list = (items: () => SessionRecord[]) => (
    <View style={{ marginHorizontal: -8 }}>
      <Each of={items()} key={item => item.id}>{item => <WorkRow item={item()} now={now()} menu={menu} onOpen={props.openSession} />}</Each>
    </View>
  );
  return (
    <Scroll testID="work" style={{ flex: 1 }} contentStyle={{ gap: 28, width: "100%", maxWidth: 880, alignSelf: "center", paddingHorizontal: phoneWidth() ? 16 : 24, paddingTop: 8, paddingBottom: 56 }}>
      {props.notices}
      {props.compose}
      <If when={menu.action.error() || menu.action.notice()}><Feedback error={menu.action.error()} notice={menu.action.notice()} /></If>
      <If when={!data.sessionsLoading() && (data.sessions().length > 0 || work.count() > 0)}>
        <View testID="your-turn" style={{ gap: 10 }}>
          <Heading title="Your turn" count={yours().length} trailing={<>
            <PutAllAside items={yours()} />
            <If when={data.workspaces().length > 1}>
              <Picker<string> title="Show work in" value={shown()} onSelect={value => place.set(value)} placement="bottom" options={choices()}
                trigger={<Chip small testID="work-place" label={choices().find(item => item.value === shown())!.label} />} />
            </If>
          </>} />
          <If when={yours().length}
            else={
              <Text testID="your-turn-none" style={{ fontSize: text.body, lineHeight: 22, color: palette().muted }}>
                {working().length ? `Nothing waits for you. ${working().length === 1 ? "One agent is" : `${working().length} agents are`} working, and each comes back here when it stops.` : "Nothing waits for you."}
              </Text>
            }>
            <YourTurnList most={TURNS} items={yours()} now={now()} menu={menu} openSession={props.openSession} openRoom={props.openRoom} go={props.go} />
          </If>
        </View>
        <If when={working().length}>
          <View testID="work-working" style={{ gap: 4 }}>
            <Heading title="Working" />
            {list(working)}
          </View>
        </If>
        <If when={rest().length}>
          <View testID="work-rest" style={{ gap: 4 }}>
            <Heading title="At rest" trailing={<Button small variant="ghost" label="All sessions" testID="work-all" onPress={props.onAll} />} />
            {list(() => rest().slice(0, RESTING))}
          </View>
        </If>
      </If>
      <RenameSheet open={menu.renaming() !== null} title={menu.renaming()?.title ?? ""} busy={menu.action.busy()} error={menu.action.error()} onClose={menu.closeRename} onSave={menu.rename} />
    </Scroll>
  );
}

function WorkRow(props: { item: SessionRecord; now: number; menu: SessionMenu; onOpen: (id: string) => void }) {
  const data = useAppData();
  const { user } = untracked(session);
  const status = () => sessionStatus(props.item);
  const state = () => {
    const label = status().label ?? "";
    const at = props.item.activityAt;
    if (props.item.activity === "working") return at ? `Working ${waited(at, props.now)}` : "Working";
    if (!at || status().label === "Scheduled") return label;
    const age = waited(at, props.now);
    return age === "just now" ? `${label} just now` : `${label} ${age} ago`;
  };
  const place = () => [data.workspaces().find(item => item.id === props.item.workspaceId)?.name ?? "Another workspace", ...(props.item.agent ? [`@${props.item.agent}`] : []),
    ...[sessionOwnerLabel(props.item, user.id)].filter(Boolean)].join(" · ");
  return (
    <RowMenu items={() => props.menu.items(props.item)} testID={`work-menu-${props.item.id}`}>
      <BaseButton testID={`work-row-${props.item.id}`} accessibilityLabel={`${props.item.title}: ${state()}`} onPress={rowPress(() => { data.requestSideAsk({ sessionId: props.item.id, conversationId: null }); props.onOpen(props.item.id); })}
        style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 40, paddingVertical: 6, paddingHorizontal: 8, borderRadius: radius.medium }}
        hoverStyle={{ backgroundColor: palette().hover }} activeStyle={{ opacity: 0.7 }}>
        <StatusDot tone={status().tone === "success" ? "neutral" : status().tone} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text style={{ numberOfLines: 1, fontSize: text.body, color: palette().text }}>{props.item.title}</Text>
          <If when={phoneWidth()}><Text style={{ numberOfLines: 1, fontSize: text.caption, color: palette().muted }}>{`${state()} · ${place()}`}</Text></If>
        </View>
        <If when={!phoneWidth()}>
          <Text style={{ flexShrink: 1, maxWidth: 260, numberOfLines: 1, fontSize: text.caption, color: palette().muted }}>{place()}</Text>
          <Text style={{ width: 128, textAlign: "right", numberOfLines: 1, fontSize: text.caption, color: props.item.activity === "working" ? palette().tones.running.text : props.item.activity === "failed" ? palette().tones.danger.text : palette().muted }}>{state()}</Text>
        </If>
      </BaseButton>
    </RowMenu>
  );
}
