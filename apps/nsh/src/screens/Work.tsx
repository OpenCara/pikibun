import { cleanup, computed, Scroll, signal, Text, untracked, View, type JSX } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { createSessionMenu, RenameSheet, type SessionMenu } from "../components/SessionMenu";
import { YourTurnList } from "../components/YourTurn";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import type { PageRoute } from "../lib/page";
import { createAction } from "../lib/resource";
import { maySetAside, useWork, waited } from "../lib/work";
import { pullRequestStateLabels, sessionStatus, type SessionRecord, type YourTurn } from "../shared";
import { palette, radius, text, weight } from "../theme";
import { Banner, Button, Chip, Feedback, Loading, phoneWidth, Picker, RowMenu, rowPress, StatusDot, SwipeRow, swipesRows, TurnCount } from "../ui";
import { forwardedLabel, sessionOwnerLabel } from "../lib/session-rows";
import { pullRequestColor, pullRequestLabel, pullRequestTitle } from "../components/PullRequest";

const TICK_MS = 30_000;
const RESTING = 8;
const TURNS = 12;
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

export function Work(props: WorkPlaces & { compose: JSX.Element; notices?: JSX.Element; onAll: () => void; place: string | undefined; onPlace: (id: string | undefined) => void }) {
  const data = useAppData();
  const work = useWork();
  const menu = createSessionMenu();
  const now = createNow();
  const shown = computed(() => (props.place && data.workspaces().some(item => item.id === props.place) ? props.place : EVERYWHERE));
  const here = (id: string) => (shown() === EVERYWHERE ? work.listed(id) : shown() === id);
  const yours = computed(() => work.work().yours.filter(item => here(item.workspaceId)));
  const working = computed(() => work.work().working.filter(item => here(item.workspaceId)));
  const rest = computed(() => work.work().rest.filter(item => here(item.workspaceId)));
  const choices = () => [{ value: EVERYWHERE, label: "All workspaces" }, ...data.workspaces().map(item => ({ value: item.id, label: item.name }))];
  const swiped = signal<string | null>(null);
  const severalComputers = computed(() => new Set(data.sessions().flatMap(item => (item.forwarded ? [item.forwarded.hostName] : []))).size > 1);
  const list = (items: () => SessionRecord[]) => (
    <View style={{ marginHorizontal: -8 }}>
      <Each of={items()} key={item => item.id}>{item => <WorkRow item={item()} now={now()} menu={menu} severalComputers={severalComputers()} onOpen={props.openSession} swiped={swiped() === item().id}
        onSwipe={open => swiped.update(current => (open ? item().id : current === item().id ? null : current))} />}</Each>
    </View>
  );
  const refreshing = signal(false);
  const refresh = () => { refreshing.set(true); void Promise.all([work.refresh(), data.refreshWorkspaces()]).finally(() => refreshing.set(false)); };
  return (
    <Scroll testID="work" style={{ flex: 1 }} {...(swipesRows ? { refreshing: refreshing(), onRefresh: refresh } : {})} contentStyle={{ gap: 28, width: "100%", maxWidth: 880, alignSelf: "center", paddingHorizontal: phoneWidth() ? 16 : 24, paddingTop: phoneWidth() ? 8 : 20, paddingBottom: 56 }}>
      {props.notices}
      {props.compose}
      <If when={data.sessionsError()}>
        <Banner tone="danger" title="Could not load sessions" actions={<Button small variant="outline" label="Try again" onPress={data.refreshSessions} />}>{data.sessionsError()}</Banner>
      </If>
      <If when={!menu.renaming() && (menu.action.error() || menu.action.notice())}><Feedback error={menu.action.error()} notice={menu.action.notice()} /></If>
      <If when={data.sessionsLoading()}><Loading /></If>
      <If when={!data.sessionsLoading() && (data.sessions().length > 0 || work.count() > 0)}>
        <View testID="your-turn" style={{ gap: 10 }}>
          <Heading title="Your turn" count={yours().length} trailing={<>
            <PutAllAside items={yours()} />
            <If when={data.workspaces().length > 1}>
              <Picker<string> title="Show work in" value={shown()} onSelect={value => props.onPlace(value || undefined)} placement="bottom" options={choices()}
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

function WorkRow(props: { item: SessionRecord; now: number; menu: SessionMenu; severalComputers: boolean; onOpen: (id: string) => void; swiped: boolean; onSwipe: (open: boolean) => void }) {
  const data = useAppData();
  const { user } = untracked(session);
  const menuOpen = signal(false);
  const swipe = computed(() => props.menu.swipe(props.item, () => menuOpen.set(true)));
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
    ...[sessionOwnerLabel(props.item, user.id), forwardedLabel(props.item, props.severalComputers)].filter(Boolean)].join(" · ");
  const stateColor = () => (props.item.activity === "working" ? palette().tones.running.text : props.item.activity === "failed" ? palette().tones.danger.text : palette().muted);
  const press = rowPress(() => (props.swiped ? props.onSwipe(false) : props.onOpen(props.item.id)));
  const style = () => ({ flexDirection: "row" as const, alignItems: "center" as const, gap: 10, minHeight: 48, paddingVertical: 6, paddingHorizontal: 8, borderRadius: radius.medium });
  const body = () => (
    <>
      <StatusDot tone={status().tone === "success" ? "neutral" : status().tone} />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text style={{ numberOfLines: 1, fontSize: text.body, color: palette().text }}>{props.item.title}</Text>
        <Text style={{ numberOfLines: 1, fontSize: text.caption, color: palette().muted }}>
          <If when={phoneWidth() && state()}><Text style={{ color: stateColor() }}>{`${state()} · `}</Text></If>
          {place()}
          <If when={props.item.tunnel}><Text style={{ color: palette().tones.success.text }}> · Online</Text></If>
          <If when={props.item.pullRequest}>
            {pull => <Text accessibilityLabel={pullRequestTitle(pull())} style={{ color: pullRequestColor(pull()) }}>{` · ${pullRequestLabel(pull())}${pull().state ? ` ${pullRequestStateLabels[pull().state!]}` : ""}`}</Text>}
          </If>
        </Text>
      </View>
      <If when={!phoneWidth()}><Text style={{ textAlign: "right", numberOfLines: 1, fontSize: text.caption, color: stateColor() }}>{state()}</Text></If>
    </>
  );
  const row = swipesRows
    ? (
      <SwipeRow leading={swipe().leading} trailing={swipe().trailing} open={props.swiped} onOpenChange={props.onSwipe} background={palette().background} testID={`session-swipe-${props.item.id}`}>
        <View testID={`session-row-${props.item.id}`} role="button" accessibilityLabel={`${props.item.title}: ${state()}`} onPress={press} onLongPress={() => { props.onSwipe(false); menuOpen.set(true); }}
          style={style()} activeStyle={{ backgroundColor: palette().selection }}>{body()}</View>
      </SwipeRow>
    )
    : (
      <BaseButton testID={`session-row-${props.item.id}`} accessibilityLabel={`${props.item.title}: ${state()}`} onPress={press} style={style()} hoverStyle={{ backgroundColor: palette().hover }} activeStyle={{ opacity: 0.7 }}>
        {body()}
      </BaseButton>
    );
  return (
    <RowMenu items={() => props.menu.items(props.item)} testID={`session-menu-${props.item.id}`} open={menuOpen()} onOpenChange={open => menuOpen.set(open)} detached={swipesRows}>{row}</RowMenu>
  );
}
