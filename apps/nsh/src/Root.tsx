import { cleanup, computed, effect, keymap, safeArea, setTheme, signal, Text, untracked, View, windowSize } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { createNavStack, NavPage, NavStack } from "nsh/base";
import { t } from "nsh/i18n";
import "./font-files";
import { HomeUpdate } from "./components/AppUpdate";
import { CommandPalette } from "./components/CommandPalette";
import { NewWorkspaceSheet } from "./components/NewWorkspaceSheet";
import { AppDataContext, createAppData } from "./lib/app-data";
import { startUpdateChecks } from "./lib/app-update";
import { CommandsContext, createCommandRegistry, type AppCommand, type CommandRegistry } from "./lib/commands";
import { auth, restore, session } from "./lib/auth";
import { followNetwork } from "./lib/mesh";
import { createNotificationDelivery } from "./lib/notifications";
import { createWork, WorkContext } from "./lib/work";
import { pageRoute, sessionIdIn, showRoute, startPage, type PageRoute } from "./lib/page";
import { firstTab, isTabOf, revealSetting, shownTab, showTab } from "./lib/settings-tabs";
import { JoinWorkspace } from "./screens/JoinWorkspace";
import { NewSessionForm } from "./screens/NewSession";
import { OpenSession } from "./screens/OpenSession";
import { drawsHeaders, headerInPage, Page, PageHeader, pageStyle } from "./screens/PageHeader";
import { SessionList } from "./screens/SessionList";
import { WorkspacePage } from "./screens/WorkspacePage";
import { SessionView } from "./screens/SessionView";
import { Work } from "./screens/Work";
import { BottomBar, TopBar, type Place, type PlacesProps } from "./components/Places";
import { JoinSheet } from "./settings/Workspaces";
import { placeAt, type WorkspaceAt } from "./lib/workspace-tabs";
import { Enrol, madeRecoveryCode, RecoveryCode, RecoveryReminder } from "./screens/Enrol";
import { applyStoredLanguage } from "./lib/language";
import { appearanceAppliers, applyStoredAppearance } from "./settings/Appearance";
import { followPreferences } from "./lib/preferences";
import { translationPreference } from "./lib/translation";
import { resumeThisComputer } from "./lib/this-computer";
import { findSection, resolveTarget, scopeTitle, SectionList, SettingsSidebar, visibleSections, type SettingsTarget } from "./settings";
import { nextTurn, turnTitle } from "./components/NextTurn";
import { canCreateSessions, type PaletteSession, type YourTurn } from "./shared";
import { SharedSession } from "./screens/SharedSession";
import { componentTheme, palette, radius, text, themePreference } from "./theme";
import { EmptyState, IconButton, Loading } from "./ui";

const NEW_SESSION_KEY = "mod+shift+o";
const COMMANDS_KEY = "mod+k";
const SETTINGS_KEY = "mod+,";
const NEXT_KEY = "mod+j";

type Route =
  | { name: "places" }
  | { name: "session"; id: string }
  | { name: "new"; workspaceId?: string }
  | { name: "workspace"; id: string }
  | { name: "open"; id?: string }
  | { name: "settings" }
  | { name: "settings-section"; section: string; id?: string }
  | { name: "join"; token: string };

const WIDE = 700;

export function Root() {
  effect(() => setTheme(componentTheme(themePreference())));
  startPage();
  void applyStoredAppearance();
  void applyStoredLanguage();
  void restore();
  followNetwork();
  startUpdateChecks();
  const signedIn = () => auth().status === "signedIn";
  const shared = () => pageRoute().name === "shared";
  const sharedToken = () => { const route = pageRoute(); return route.name === "shared" ? route.token : ""; };
  return (
    <View style={{ flex: 1, backgroundColor: palette().background }}>
      <If when={!shared()}
        else={<Each of={[sharedToken()]} key={value => value}>{value => <SharedSession token={value()} />}</Each>}>
        <If when={auth().status !== "loading"} else={<Loading />}>
          <If when={signedIn()} else={<Enrol />}>
            <If when={madeRecoveryCode()} else={<Shell />}>
              {code => <RecoveryCode code={code()} onDone={() => madeRecoveryCode.set(null)} />}
            </If>
          </If>
        </If>
      </If>
    </View>
  );
}

function Shell() {
  const data = createAppData();
  const work = createWork(data);
  createNotificationDelivery(untracked(session).user.id);
  followPreferences({
    current: { ...appearanceAppliers.current, chat: () => untracked(data.lastChat) ?? null, translation: () => untracked(translationPreference), aside: () => untracked(work.aside) },
    apply: { ...appearanceAppliers.apply, chat: value => data.followChat(value), translation: value => translationPreference.set(value ?? null), aside: value => work.followAside(value) },
    pushed: ["theme", "language"],
  });
  cleanup(() => translationPreference.set(null));
  resumeThisComputer();
  const nav = createNavStack<Route>([{ name: "places" }]);
  const wide = () => windowSize().width >= WIDE;
  const place = signal<Place>({ name: "work" });
  const tabs = signal<Readonly<Record<string, WorkspaceAt>>>({});
  const tabOf = (id: string): WorkspaceAt => tabs()[id] ?? { tab: "room" };
  const showTabOf = (id: string, at: WorkspaceAt) => tabs.update(current => ({ ...current, [id]: at }));
  const workIn = signal<string | undefined>(undefined);
  const homeWorkspace = signal<string | undefined>(undefined);
  const homeKey = signal(0);
  const settingsAt = signal<{ section?: string; id?: string }>({});
  const creatingWorkspace = signal(false);
  const joining = signal(false);
  const commands = createCommandRegistry();

  function openSession(id: string) {
    const top = untracked(nav.routes).at(-1);
    if (top?.name !== "session" || top.id !== id) nav.push({ name: "session", id });
  }
  function openPlace(next: Place) {
    nav.popToRoot();
    place.set(next);
  }
  function openWorkspace(id: string, at?: WorkspaceAt) {
    if (untracked(data.workspaces).some(item => item.id === id && item.personal)) { workIn.set(id); openPlace({ name: "work" }); return; }
    if (at) showTabOf(id, at);
    if (wide()) return openPlace({ name: "workspace", id });
    const top = untracked(nav.routes).at(-1);
    if (top?.name !== "workspace" || top.id !== id) nav.push({ name: "workspace", id });
  }
  const openRoom = (id: string) => openWorkspace(id, { tab: "room" });
  function openFromPage(id: string) {
    if (untracked(nav.routes).length > 1) nav.replace({ name: "session", id });
    else openSession(id);
  }
  function openNext(item: YourTurn) {
    if (item.kind === "session") openFromPage(item.session.id);
    else if (item.kind === "mention") { nav.popToRoot(); openRoom(item.workspaceId); }
    else go({ name: "home" });
  }
  function startNew(workspaceId?: string) {
    if (wide()) {
      openPlace({ name: "work" });
      homeWorkspace.set(workspaceId);
      homeKey.update(value => value + 1);
    } else {
      nav.push({ name: "new", ...(workspaceId ? { workspaceId } : {}) });
    }
  }
  function openSettings(section?: string, id?: string) {
    const top = untracked(nav.routes).at(-1);
    if (wide()) {
      settingsAt.set({ ...(section ? { section } : {}), ...(id ? { id } : {}) });
      if (top?.name !== "settings") nav.push({ name: "settings" });
    } else if (section) {
      if (top?.name !== "settings") nav.push({ name: "settings" });
      nav.push({ name: "settings-section", section, ...(id ? { id } : {}) });
    } else {
      nav.push({ name: "settings" });
    }
  }
  function wantTab(section: string | undefined, id: string | undefined, tab: string | undefined) {
    const first = firstTab(section, id);
    if (section && first) showTab(section, id, isTabOf(section, id, tab) ? tab : first);
  }
  function openSettingsAt(wanted: SettingsTarget) {
    const target = resolveTarget(wanted);
    revealSetting(target.setting);
    if (target.section === "workspaces") {
      if (target.id) openWorkspace(target.id, target.at ?? { tab: "room" });
      return;
    }
    wantTab(target.section, target.id, target.tab);
    openSettings(target.section, target.id);
  }
  function leaveSettings() {
    const routes = untracked(nav.routes);
    const at = routes.findIndex(route => route.name === "settings");
    if (at <= 0) return nav.popToRoot();
    for (let count = routes.length - at; count > 0; count--) nav.pop();
  }
  function go(route: PageRoute) {
    switch (route.name) {
      case "home": if (route.workspaceId) workIn.set(route.workspaceId); openPlace({ name: "work" }); break;
      case "workspaces": openPlace({ name: "workspaces" }); break;
      case "session": nav.popToRoot(); openSession(route.sessionId); break;
      case "new": nav.popToRoot(); startNew(route.workspaceId); break;
      case "workspace": nav.popToRoot(); openWorkspace(route.workspaceId, placeAt(route.tab, route.part)); break;
      case "settings": {
        const target = resolveTarget(route);
        wantTab(target.section, target.id, target.tab);
        nav.popToRoot(); openSettings(target.section, target.id); break;
      }
      case "join": nav.popToRoot(); nav.push({ name: "join", token: route.token }); break;
      case "enrol": openPlace({ name: "work" }); break;
      case "shared": break;
    }
  }
  effect(() => {
    const route = pageRoute();
    untracked(() => go(route));
  });
  effect(() => {
    const top = nav.routes().at(-1);
    const here = place();
    const pages = tabs();
    const at = settingsAt();
    const shown = shownTab();
    const shownIn = (section?: string, id?: string) => (shown && section === shown.section && (id ?? "") === (shown.id ?? "") && shown.tab !== firstTab(section, id) ? { tab: shown.tab } : {});
    untracked(() => {
      if (!top) return;
      switch (top.name) {
        case "session": return showRoute({ name: "session", sessionId: top.id });
        case "places": return showRoute(here.name === "workspace" ? { name: "workspace", workspaceId: here.id, ...(pages[here.id] ?? { tab: "room" }) } : here.name === "workspaces" ? { name: "workspaces" } : { name: "home" });
        case "workspace": return showRoute({ name: "workspace", workspaceId: top.id, ...(pages[top.id] ?? { tab: "room" }) });
        case "new": return showRoute(top.workspaceId ? { name: "new", workspaceId: top.workspaceId } : { name: "home" });
        case "settings": return showRoute(wide() ? { name: "settings", ...at, ...shownIn(at.section, at.id) } : { name: "settings" });
        case "settings-section": return showRoute({ name: "settings", section: top.section, ...(top.id ? { id: top.id } : {}), ...shownIn(top.section, top.id) });
        case "join": return showRoute({ name: "join", token: top.token });
        default: return showRoute({ name: "home" });
      }
    });
  });
  effect(() => {
    const isWide = wide();
    untracked(() => {
      const top = nav.routes()[nav.routes().length - 1];
      const here = place();
      if (!isWide && here.name === "workspace") {
        place.set({ name: "workspaces" });
        if (nav.routes().length === 1) nav.push({ name: "workspace", id: here.id });
      } else if (isWide && top?.name === "workspace") {
        openPlace({ name: "workspace", id: top.id });
      } else if (isWide && top?.name === "new") {
        openPlace({ name: "work" });
        homeWorkspace.set(top.workspaceId);
      }
    });
  });

  const currentSession = () => {
    const top = nav.routes().at(-1);
    return top?.name === "session" ? top.id : null;
  };
  const sessionInFront = (id: string) => currentSession() === id;
  function openFromPalette(id: string) {
    const top = untracked(nav.routes).at(-1);
    if (top?.name === "session") {
      if (top.id !== id) nav.replace({ name: "session", id });
    } else {
      if (wide()) nav.popToRoot();
      openSession(id);
    }
  }
  const upNext = () => nextTurn(work.work().yours.filter(item => work.listed(item.workspaceId)), currentSession() ?? "");
  const workspaceName = (id: string) => data.workspaces().find(workspace => workspace.id === id)?.name;
  const mayStartIn = (id: string) => data.workspaces().some(workspace => workspace.id === id && canCreateSessions(workspace.role));
  const paletteSessions = computed((): PaletteSession[] => data.sessions().map(item => ({
    id: item.id, title: item.title, hint: [workspaceName(item.workspaceId), item.status === "archived" ? t("nav.archived") : undefined].filter(Boolean).join(" · ") || undefined,
  })));
  function openById(id: string) {
    const known = untracked(data.sessions).some(item => item.id === id);
    if (known) openFromPalette(id);
    else nav.push({ name: "open", id });
  }
  const allSessions = () => go({ name: "workspaces" });
  const openWork = () => { workIn.set(undefined); go({ name: "home" }); };
  commands.contribute(() => shellCommands({ data, current: currentSession(), startNew, openSession: openFromPalette, openSettings,
    openWork, next: upNext(), openNext, allSessions, openById, openWorkspace: id => (id ? openWorkspace(id) : allSessions()), newWorkspace: () => creatingWorkspace.set(true) }));
  bindCommandKeys(commands);

  const back = () => nav.pop();
  const places = (): PlacesProps => ({
    place: place(), onWork: openWork, onWorkspaces: allSessions, onWorkspace: id => openWorkspace(id), onNewWorkspace: () => creatingWorkspace.set(true),
    onNew: () => startNew(), onCommands: () => commands.open(), onSettings: section => openSettings(section), keys: { create: NEW_SESSION_KEY, commands: COMMANDS_KEY, settings: SETTINGS_KEY },
  });
  const pageActions = () => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
      <IconButton testID="open-commands" icon="search" label={t("nav.find")} shortcut={COMMANDS_KEY} onPress={() => commands.open()} />
      <IconButton testID="new-session" icon="compose" label={t("nav.new_session")} shortcut={NEW_SESSION_KEY} onPress={() => startNew()} />
    </View>
  );
  const compose = () => (
    <If when={wide()}
      else={
        <BaseButton testID="new-work-open" accessibilityLabel={t("nav.new_session")} onPress={() => startNew()}
          style={{ height: 48, justifyContent: "center", paddingHorizontal: 14, borderRadius: radius.large, borderWidth: 1, borderColor: palette().border, backgroundColor: palette().surface }} activeStyle={{ opacity: 0.8 }}>
          <Text style={{ fontSize: text.reading, color: palette().muted }}>Describe new work for an agent</Text>
        </BaseButton>
      }>
      <Each of={[homeKey()]} key={value => String(value)}>
        {() => <NewSessionForm home workspaceId={untracked(homeWorkspace)} onStarted={openFromPage} go={go} />}
      </Each>
    </If>
  );
  const workPage = () => (
    <Work openSession={openSession} openRoom={openRoom} go={go} onAll={allSessions} place={workIn()} onPlace={id => workIn.set(id)} notices={<><HomeUpdate /><RecoveryReminder /></>} compose={compose()} />
  );
  const workspacesPage = () => (
    <SessionList compact={wide()} onOpen={openSession} onNewIn={startNew} onWorkspace={id => openWorkspace(id)} onNewWorkspace={() => creatingWorkspace.set(true)} onJoin={() => joining.set(true)} />
  );
  const workspacePage = (id: string, beside: boolean) => (
    <If when={data.workspaces().find(item => item.id === id)} else={<If when={!data.workspacesLoading()} else={<Loading />}><EmptyState title="Workspace not found">You may have left it, or this device hasn't heard of it yet.</EmptyState></If>}>
      {workspace => (
        <Each of={[workspace().id]} key={value => value}>
          {() => <WorkspacePage workspace={workspace()} at={tabOf(id)} onAt={at => showTabOf(id, at)} wide={beside} openSession={openSession} onSessions={() => go({ name: "home", workspaceId: id })} go={go} />}
        </Each>
      )}
    </If>
  );
  const titleOf = (here: Place) => (here.name === "workspaces" ? t("nav.workspaces") : t("nav.work"));

  return (
    <AppDataContext.Provider value={data}>
      <WorkContext.Provider value={work}>
      <CommandsContext.Provider value={commands}>
      <NavStack state={nav} style={{ flex: 1 }} testID="nav">
        {route => {
          switch (route.name) {
            case "places":
              return (
                <If when={wide()}
                  else={
                    <Page title={titleOf(place())} actions={pageActions()}>
                      <View style={{ flex: 1 }}>
                        <View style={{ flex: 1 }}><If when={place().name === "workspaces"} else={workPage()}>{workspacesPage()}</If></View>
                        <BottomBar {...places()} />
                      </View>
                    </Page>
                  }>
                  <NavPage title="Pikibun" headerVisible={false} header={drawsHeaders ? <View /> : undefined} style={pageStyle()}>
                    <View style={{ flex: 1, backgroundColor: palette().background }}>
                      <TopBar {...places()} />
                      <Each of={[place()]} key={here => (here.name === "workspace" ? `workspace ${here.id}` : here.name)}>
                        {here => { const at = untracked(here); return at.name === "workspace" ? workspacePage(at.id, true) : at.name === "workspaces" ? workspacesPage() : workPage(); }}
                      </Each>
                    </View>
                  </NavPage>
                </If>
              );
            case "session":
              return <SessionView id={route.id} front={() => sessionInFront(route.id)} openSession={openSession} onBack={back} onNext={openNext} go={go} />;
            case "new":
              return (
                <Page title={t("nav.new_session")} onBack={back}>
                  <NewSessionForm workspaceId={route.workspaceId} onStarted={openFromPage} go={go} />
                </Page>
              );
            case "workspace":
              return (
                <Page title={workspaceName(route.id) ?? t("nav.workspaces")} onBack={back}
                  actions={<If when={mayStartIn(route.id)}><IconButton testID="workspace-new-session" icon="compose" label={t("nav.new_session")} onPress={() => startNew(route.id)} /></If>}>
                  {workspacePage(route.id, false)}
                </Page>
              );
            case "open":
              return (
                <Page title={t("nav.open_session")} onBack={back}>
                  <OpenSession onOpen={openFromPage} initial={route.id} />
                </Page>
              );
            case "settings":
              return (
                <If when={wide()}
                  else={
                    <Page title={t("nav.settings")} onBack={back}>
                      <SectionList onOpen={openSettingsAt} />
                    </Page>
                  }>
                  <NavPage title={t("nav.settings")} headerVisible={false} header={drawsHeaders ? <View /> : undefined} style={pageStyle()}>
                    <SettingsPage section={settingsAt().section} id={settingsAt().id} onOpen={openSettingsAt} onBack={leaveSettings} go={go} />
                  </NavPage>
                </If>
              );
            case "settings-section": {
              const section = findSection(route.section);
              return (
                <Page title={section.label} onBack={back}>
                  <section.Component id={route.id} go={go} />
                </Page>
              );
            }
            case "join":
              return (
                <Page title={t("nav.join_workspace")} onBack={back}>
                  <JoinWorkspace token={route.token} onDone={() => nav.popToRoot()} go={go} />
                </Page>
              );
          }
        }}
      </NavStack>
      <NewWorkspaceSheet open={creatingWorkspace()} onClose={() => creatingWorkspace.set(false)} created={created => startNew(created.id)} />
      <JoinSheet open={joining()} close={() => joining.set(false)} go={go} />
      <CommandPalette registry={commands} sessions={paletteSessions} openSession={openFromPalette} openById={openById}
        onSearching={searching => data.searchArchived("palette", searching)} />
      </CommandsContext.Provider>
      </WorkContext.Provider>
    </AppDataContext.Provider>
  );
}

function shellCommands(options: {
  data: ReturnType<typeof createAppData>; current: string | null; startNew: (workspaceId?: string) => void; openSession: (id: string) => void;
  openSettings: (section?: string, id?: string) => void; openWork: () => void; next: YourTurn | undefined; openNext: (item: YourTurn) => void; allSessions: () => void; openById: (id: string) => void; openWorkspace: (id: string) => void; newWorkspace: () => void;
}): AppCommand[] {
  const { data } = options;
  const workspaces = data.workspaces();
  const creatable = workspaces.filter(workspace => canCreateSessions(workspace.role));
  const workspaceName = (id: string) => workspaces.find(workspace => workspace.id === id)?.name;
  const sections = visibleSections();
  return [
    { id: "work", title: t("nav.work"), group: t("nav.sessions"), scope: "global", icon: "list", keywords: ["home", "your turn", "waiting", "inbox"], run: options.openWork },
    { id: "next-turn", title: t("commands.next_turn"), group: t("nav.sessions"), scope: "global", icon: "arrow-down", binding: NEXT_KEY, keywords: ["waiting", "your turn"],
      ...(options.next ? { hint: turnTitle(options.next) } : { disabled: t("commands.nothing_waits") }), run: () => { if (options.next) options.openNext(options.next); } },
    { id: "new-session", title: t("nav.new_session"), group: t("nav.sessions"), scope: "global", icon: "plus", binding: NEW_SESSION_KEY, keywords: ["start", "create"],
      run: () => options.startNew() },
    ...(creatable.length > 1 ? [{
      id: "new-session-in", title: t("commands.new_session_in"), group: t("nav.sessions"), scope: "global", icon: "plus", keywords: ["workspace", "start", "create"],
      input: { kind: "choice", placeholder: t("commands.choose_workspace"), choices: () => creatable.map(workspace => ({ value: workspace.id, label: workspace.name })),
        choose: id => options.startNew(id) },
    } satisfies AppCommand] : []),
    {
      id: "switch-session", title: t("commands.switch_session"), group: t("nav.sessions"), scope: "global", icon: "history", binding: "mod+o", keywords: ["open", "go to"],
      input: { kind: "choice", placeholder: t("commands.type_session_title"), empty: t("commands.no_sessions"),
        choices: () => data.sessions().filter(item => item.status !== "archived").map(item => ({
          value: item.id, label: item.title, hint: workspaceName(item.workspaceId), current: item.id === options.current,
        })),
        choose: id => options.openSession(id) },
    },
    { id: "all-sessions", title: t("nav.all_workspaces"), group: t("nav.sessions"), scope: "global", icon: "history", keywords: ["archived", "search", "history", "all sessions"], run: options.allSessions },
    {
      id: "open-by-id", title: t("nav.open_session_by_id"), group: t("nav.sessions"), scope: "global", icon: "hash", keywords: ["link", "paste"],
      input: { kind: "text", placeholder: t("commands.paste_session_id"), submitLabel: value => t("commands.open_session_named", { id: value }),
        submit: value => options.openById(sessionIdIn(value) ?? value) },
    },
    { id: "settings", title: t("nav.settings"), group: t("nav.settings"), scope: "global", icon: "settings", binding: SETTINGS_KEY, keywords: ["preferences"],
      run: () => options.openSettings() },
    ...sections.map((section): AppCommand => ({
      id: `settings-${section.id}`, title: section.label, group: t("nav.settings"), scope: "global", icon: section.icon, hint: scopeTitle(section.scope),
      ...(section.keywords ? { keywords: section.keywords } : {}), run: () => options.openSettings(section.id),
    })),
    {
      id: "workspaces", title: t("commands.workspaces"), group: t("nav.workspaces"), scope: "global", icon: "users", keywords: ["workspace settings", "members", "room", "go to"],
      input: { kind: "choice", placeholder: t("commands.choose_workspace"), empty: t("commands.no_workspaces"),
        choices: () => [{ value: "", label: t("commands.all_workspaces") }, ...workspaces.map(workspace => ({ value: workspace.id, label: workspace.name, hint: workspace.role }))],
        choose: options.openWorkspace },
    },
    { id: "new-workspace", title: t("commands.new_workspace"), group: t("nav.workspaces"), scope: "global", icon: "plus", keywords: ["create workspace"], run: options.newWorkspace },
  ];
}

function bindCommandKeys(registry: CommandRegistry) {
  effect(() => {
    try {
      return keymap.bind(COMMANDS_KEY, () => (untracked(registry.request) ? registry.close() : registry.open()));
    } catch {
      return undefined;
    }
  });
  const bindings = computed(() => [...new Set(registry.commands().flatMap(command => (command.binding ? [command.binding] : [])))].sort().join("\n"));
  effect(() => {
    const keys = bindings().split("\n").filter(Boolean);
    if (!keys.length) return;
    try {
      return keymap.bind(Object.fromEntries(keys.map(key => [key, () => {
        const command = untracked(registry.commands).find(item => item.binding === key);
        if (command) registry.open(command.id);
      }])));
    } catch {
      return undefined;
    }
  });
}

function SettingsPage(props: { section?: string; id?: string; onOpen: (target: SettingsTarget) => void; onBack: () => void; go: (route: PageRoute) => void }) {
  const current = () => findSection(props.section);
  return (
    <View style={{ flex: 1, flexDirection: "row" }}>
      <SettingsSidebar section={current().id} id={props.id} onOpen={props.onOpen} onBack={props.onBack} />
      <View style={{ flex: 1, paddingTop: headerInPage ? safeArea().top : 0, backgroundColor: palette().background }}>
        <PageHeader title={current().label} subtitle={scopeTitle(current().scope)} testID="settings-header" />
        <Each of={[`${current().id}\u0000${props.id ?? ""}`]} key={value => value}>
          {() => {
            const section = untracked(current);
            return <section.Component id={untracked(() => props.id)} go={props.go} />;
          }}
        </Each>
      </View>
    </View>
  );
}
