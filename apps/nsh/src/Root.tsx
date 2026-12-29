import { cleanup, computed, effect, keymap, safeArea, setTheme, signal, Storage, untracked, View, windowSize } from "nsh";
import { createNavStack, NavPage, NavStack } from "nsh/base";
import { t } from "nsh/i18n";
import "./font-files";
import { HomeUpdate } from "./components/AppUpdate";
import { CommandPalette } from "./components/CommandPalette";
import { NewWorkspaceSheet } from "./components/NewWorkspaceSheet";
import { AppDataContext, createAppData, useAppData } from "./lib/app-data";
import { startUpdateChecks } from "./lib/app-update";
import { CommandsContext, createCommandRegistry, type AppCommand, type CommandRegistry } from "./lib/commands";
import { auth, restore, session } from "./lib/auth";
import { followNetwork } from "./lib/mesh";
import { createNotificationDelivery } from "./lib/notifications";
import { newSessionDraftId, readDraft } from "./lib/drafts";
import { pageRead, pageRoute, sessionIdIn, showRoute, startPage, type PageRoute } from "./lib/page";
import { firstTab, isTabOf, revealSetting, shownTab, showTab } from "./lib/settings-tabs";
import { JoinWorkspace } from "./screens/JoinWorkspace";
import { NewSessionForm } from "./screens/NewSession";
import { OpenSession } from "./screens/OpenSession";
import { drawsHeaders, headerInPage, Page, PageHeader, pageStyle } from "./screens/PageHeader";
import { Room } from "./screens/Room";
import { SessionList } from "./screens/SessionList";
import { Sessions } from "./screens/Sessions";
import { SessionView } from "./screens/SessionView";
import { Enrol, madeRecoveryCode, RecoveryCode, RecoveryReminder } from "./screens/Enrol";
import { applyStoredLanguage } from "./lib/language";
import { appearanceAppliers, applyStoredAppearance } from "./settings/Appearance";
import { followPreferences } from "./lib/preferences";
import { translationPreference } from "./lib/translation";
import { resumeThisComputer } from "./lib/this-computer";
import { findSection, resolveTarget, scopeTitle, SectionList, SettingsSidebar, visibleSections, type SettingsTarget } from "./settings";
import { canCreateSessions, shortId, type PaletteSession } from "./shared";
import { SharedSession } from "./screens/SharedSession";
import { componentTheme, layout, palette, themePreference } from "./theme";
import { Logo } from "./logo";
import { IconButton, IdentityBadge, Loading, NavItem } from "./ui";

const LAST_WORKSPACE_KEY = "pikibun.lastWorkspace";
const NEW_SESSION_KEY = "mod+shift+o";
const COMMANDS_KEY = "mod+k";
const SETTINGS_KEY = "mod+,";

type Route =
  | { name: "sessions" }
  | { name: "session"; id: string }
  | { name: "new"; workspaceId?: string }
  | { name: "room"; workspaceId: string }
  | { name: "open"; id?: string }
  | { name: "all-sessions" }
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
  createNotificationDelivery(untracked(session).user.id);
  followPreferences({
    current: { ...appearanceAppliers.current, chat: () => untracked(data.lastChat) ?? null, translation: () => untracked(translationPreference) },
    apply: { ...appearanceAppliers.apply, chat: value => data.followChat(value), translation: value => translationPreference.set(value ?? null) },
    pushed: ["theme", "language"],
  });
  cleanup(() => translationPreference.set(null));
  resumeThisComputer();
  const nav = createNavStack<Route>([{ name: "sessions" }]);
  const wide = () => windowSize().width >= WIDE;
  const selected = signal<string | null>(null);
  const room = signal<string | null>(null);
  const select = (id: string | null) => { selected.set(id); room.set(null); };
  const homeWorkspace = signal<string | undefined>(undefined);
  const homeKey = signal(0);
  const settingsAt = signal<{ section?: string; id?: string }>({});
  const creatingWorkspace = signal(false);
  const commands = createCommandRegistry();

  function openSession(id: string) {
    if (wide()) {
      select(id);
      nav.popToRoot();
    } else {
      nav.push({ name: "session", id });
    }
  }
  function openRoom(workspaceId: string) {
    if (wide()) {
      nav.popToRoot();
      select(null);
      room.set(workspaceId);
    } else {
      nav.push({ name: "room", workspaceId });
    }
  }
  function openFromPage(id: string) {
    if (wide()) {
      nav.popToRoot();
      select(id);
    } else {
      nav.replace({ name: "session", id });
    }
  }
  function startNew(workspaceId?: string) {
    if (wide()) {
      nav.popToRoot();
      homeWorkspace.set(workspaceId);
      select(null);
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
    wantTab(target.section, target.id, target.tab);
    revealSetting(target.setting);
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
      case "home": nav.popToRoot(); select(null); break;
      case "sessions": nav.popToRoot(); nav.push({ name: "all-sessions" }); break;
      case "session": nav.popToRoot(); openSession(route.sessionId); break;
      case "new": nav.popToRoot(); startNew(route.workspaceId); break;
      case "room": nav.popToRoot(); openRoom(route.workspaceId); break;
      case "settings": {
        const target = resolveTarget(route);
        wantTab(target.section, target.id, target.tab);
        nav.popToRoot(); openSettings(target.section, target.id); break;
      }
      case "join": nav.popToRoot(); nav.push({ name: "join", token: route.token }); break;
      case "enrol": nav.popToRoot(); select(null); break;
      case "shared": break;
    }
  }
  effect(() => {
    const route = pageRoute();
    untracked(() => go(route));
  });
  effect(() => {
    const top = nav.routes().at(-1);
    const beside = selected();
    const besideRoom = room();
    const at = settingsAt();
    const shown = shownTab();
    const tabOf = (section?: string, id?: string) => (shown && section === shown.section && (id ?? "") === (shown.id ?? "") && shown.tab !== firstTab(section, id) ? { tab: shown.tab } : {});
    untracked(() => {
      if (!top) return;
      switch (top.name) {
        case "session": return showRoute({ name: "session", sessionId: top.id });
        case "sessions": return showRoute(beside && wide() ? { name: "session", sessionId: beside } : besideRoom && wide() ? { name: "room", workspaceId: besideRoom } : { name: "home" });
        case "room": return showRoute({ name: "room", workspaceId: top.workspaceId });
        case "new": return showRoute(top.workspaceId ? { name: "new", workspaceId: top.workspaceId } : { name: "home" });
        case "settings": return showRoute(wide() ? { name: "settings", ...at, ...tabOf(at.section, at.id) } : { name: "settings" });
        case "settings-section": return showRoute({ name: "settings", section: top.section, ...(top.id ? { id: top.id } : {}), ...tabOf(top.section, top.id) });
        case "join": return showRoute({ name: "join", token: top.token });
        case "all-sessions": return showRoute({ name: "sessions" });
        default: return showRoute({ name: "home" });
      }
    });
  });
  effect(() => {
    const isWide = wide();
    untracked(() => {
      const top = nav.routes()[nav.routes().length - 1];
      if (!isWide && selected()) {
        const id = selected()!;
        select(null);
        nav.push({ name: "session", id });
      } else if (!isWide && room()) {
        const workspaceId = room()!;
        select(null);
        nav.push({ name: "room", workspaceId });
      } else if (isWide && top?.name === "session") {
        nav.popToRoot();
        select(top.id);
      } else if (isWide && top?.name === "room") {
        nav.popToRoot();
        select(null);
        room.set(top.workspaceId);
      } else if (isWide && top?.name === "new") {
        nav.popToRoot();
        homeWorkspace.set(top.workspaceId);
        select(null);
      }
    });
  });

  let placed: string | undefined;
  effect(() => {
    const top = nav.routes().at(-1);
    const shown = selected() ?? (top?.name === "session" ? top.id : null);
    const place = room() ?? (top?.name === "room" ? top.workspaceId : shown ? data.sessions().find(item => item.id === shown)?.workspaceId : undefined);
    if (!place || place === placed) return;
    placed = place;
    Storage.setItem(LAST_WORKSPACE_KEY, place).catch(() => undefined);
  });
  const last = signal<string | null | undefined>(undefined);
  Storage.getItem(LAST_WORKSPACE_KEY).then(value => last.set(value ?? null), () => last.set(null));
  let begun = false;
  effect(() => {
    const asked = last();
    const workspaces = data.workspaces();
    if (begun || asked === undefined || !pageRead() || data.workspacesLoading() || !windowSize().width) return;
    begun = true;
    untracked(() => {
      if (!wide() || nav.routes().length > 1 || selected() || room() || homeKey() || pageRoute().name !== "home" || workspaces.some(item => readDraft(newSessionDraftId(item.id)))) return;
      const first = workspaces.find(item => item.id === asked) ?? workspaces.find(item => !item.personal && !item.hidden);
      if (first?.room) openRoom(first.id);
    });
  });

  const currentSession = () => {
    const top = nav.routes().at(-1);
    if (wide()) return nav.routes().length === 1 ? selected() : null;
    return top?.name === "session" ? top.id : null;
  };
  const sessionInFront = (id: string) => currentSession() === id;
  function openFromPalette(id: string) {
    const top = untracked(nav.routes).at(-1);
    if (!wide() && top?.name === "session") {
      if (top.id !== id) nav.replace({ name: "session", id });
    } else {
      openSession(id);
    }
  }
  const workspaceName = (id: string) => data.workspaces().find(workspace => workspace.id === id)?.name;
  const paletteSessions = computed((): PaletteSession[] => data.sessions().map(item => ({
    id: item.id, title: item.title, hint: [workspaceName(item.workspaceId), item.status === "archived" ? t("nav.archived") : undefined].filter(Boolean).join(" · ") || undefined,
  })));
  function openById(id: string) {
    const known = untracked(data.sessions).some(item => item.id === id);
    if (known) openFromPalette(id);
    else nav.push({ name: "open", id });
  }
  const allSessions = () => go({ name: "sessions" });
  commands.contribute(() => shellCommands({ data, current: currentSession(), startNew, openSession: openFromPalette, openSettings,
    allSessions, openById, newWorkspace: () => creatingWorkspace.set(true) }));
  bindCommandKeys(commands);

  const back = () => nav.pop();
  const workspaceSettings = (workspaceId: string) => openSettings("workspaces", workspaceId);
  const listActions = () => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
      <IconButton testID="all-sessions" icon="history" label={t("nav.all_sessions")} onPress={allSessions} />
      <IconButton testID="open-commands" icon="command" label={t("nav.commands")} shortcut={COMMANDS_KEY} onPress={() => commands.open()} />
      <IconButton testID="new-session" icon="plus" label={t("nav.new_session")} shortcut={NEW_SESSION_KEY} onPress={() => startNew()} />
    </View>
  );
  const settingsButton = () => <IconButton testID="open-settings" icon="settings" label={t("nav.settings")} shortcut={SETTINGS_KEY} onPress={() => openSettings()} />;
  const toolbar = (home: boolean) => (
    <MainToolbar home={home} onNew={() => startNew()} onAll={allSessions} onCommands={() => commands.open()} />
  );

  return (
    <AppDataContext.Provider value={data}>
      <CommandsContext.Provider value={commands}>
      <NavStack state={nav} style={{ flex: 1 }} testID="nav">
        {route => {
          switch (route.name) {
            case "sessions":
              return (
                <If when={wide()}
                  else={
                    <Page title={t("nav.sessions")} leading={drawsHeaders ? <Logo size={22} /> : settingsButton()} actions={drawsHeaders ? <>{listActions()}{settingsButton()}</> : listActions()}>
                      <View style={{ flex: 1 }}>
                        <HomeUpdate style={{ paddingHorizontal: 16, paddingTop: 12 }} />
                        <RecoveryReminder style={{ paddingHorizontal: 16, paddingTop: 12 }} />
                        <SessionList onOpen={openSession} onNew={() => startNew()} onNewIn={startNew} onRoom={openRoom} onWorkspaceSettings={workspaceSettings}
                          onNewWorkspace={() => creatingWorkspace.set(true)} />
                      </View>
                    </Page>
                  }>
                  <NavPage title="Pikibun" headerVisible={false} header={drawsHeaders ? <View /> : undefined} style={pageStyle()}>
                    <View style={{ flex: 1, flexDirection: "row" }}>
                      <Sidebar selectedId={selected()} roomId={room()} onRoom={openRoom} onOpen={openSession} onNew={() => startNew()} onSettings={section => openSettings(section)}
                        onNewIn={startNew} onWorkspaceSettings={workspaceSettings} onNewWorkspace={() => creatingWorkspace.set(true)} />
                      <View style={{ flex: 1, paddingTop: headerInPage ? safeArea().top : 0, backgroundColor: palette().background }}>
                        <If when={selected()}
                          else={
                            <If when={room() ? data.workspaces().find(item => item.id === room()) : undefined}
                              else={
                            <>
                              <View testID="home-toolbar" desktop={{ windowDrag: true }}
                                style={{ flexDirection: "row", alignItems: "center", minHeight: 48, paddingLeft: 16, paddingRight: 12 }}>
                                {toolbar(true)}
                              </View>
                              <HomeUpdate style={{ width: "100%", maxWidth: 760, alignSelf: "center", paddingHorizontal: 20, paddingTop: 20 }} />
                              <RecoveryReminder style={{ width: "100%", maxWidth: 760, alignSelf: "center", paddingHorizontal: 20, paddingTop: 20 }} />
                              <Each of={[homeKey()]} key={value => String(value)}>
                                {() => <NewSessionForm home workspaceId={untracked(homeWorkspace)} onStarted={openFromPage} go={go} />}
                              </Each>
                            </>
                              }>
                              {workspace => (
                                <>
                                  <PageHeader title="Room" subtitle={workspace().name} testID="room-header" actions={toolbar(false)} />
                                  <Each of={[workspace()]} key={item => item.id}>{item => <Room workspace={item()} openSession={openSession} go={go} />}</Each>
                                </>
                              )}
                            </If>
                          }>
                          <Each of={selected() ? [selected()!] : []} key={id => id}>
                            {id => <SessionView id={id()} page={false} front={() => sessionInFront(id())} openSession={openSession} go={go} toolbar={toolbar(false)} />}
                          </Each>
                        </If>
                      </View>
                    </View>
                  </NavPage>
                </If>
              );
            case "session":
              return <SessionView id={route.id} page front={() => sessionInFront(route.id)} openSession={openSession} onBack={back} go={go} />;
            case "new":
              return (
                <Page title={t("nav.new_session")} onBack={back}>
                  <NewSessionForm workspaceId={route.workspaceId} onStarted={openFromPage} go={go} />
                </Page>
              );
            case "room":
              return (
                <Page title="Room" subtitle={workspaceName(route.workspaceId)} onBack={back}>
                  <If when={data.workspaces().find(item => item.id === route.workspaceId)} else={<Loading />}>
                    {workspace => <Room workspace={workspace()} openSession={openSession} go={go} />}
                  </If>
                </Page>
              );
            case "all-sessions":
              return (
                <Page title={t("nav.sessions")} onBack={back}>
                  <Sessions onOpen={openFromPage} onOpenById={() => commands.open("open-by-id")} onNew={() => startNew()} />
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
      <CommandPalette registry={commands} sessions={paletteSessions} openSession={openFromPalette} openById={openById}
        onSearching={searching => data.searchArchived("palette", searching)} />
      </CommandsContext.Provider>
    </AppDataContext.Provider>
  );
}

function shellCommands(options: {
  data: ReturnType<typeof createAppData>; current: string | null; startNew: (workspaceId?: string) => void; openSession: (id: string) => void;
  openSettings: (section?: string, id?: string) => void; allSessions: () => void; openById: (id: string) => void; newWorkspace: () => void;
}): AppCommand[] {
  const { data } = options;
  const workspaces = data.workspaces();
  const creatable = workspaces.filter(workspace => canCreateSessions(workspace.role));
  const workspaceName = (id: string) => workspaces.find(workspace => workspace.id === id)?.name;
  const sections = visibleSections().filter(section => section.id !== "workspaces");
  return [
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
    { id: "all-sessions", title: t("nav.all_sessions"), group: t("nav.sessions"), scope: "global", icon: "history", keywords: ["archived", "search", "history"], run: options.allSessions },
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
      id: "workspaces", title: t("commands.workspaces"), group: t("nav.settings"), scope: "global", icon: "users", keywords: ["workspace settings", "members"],
      input: { kind: "choice", placeholder: t("commands.choose_workspace"), empty: t("commands.no_workspaces"),
        choices: () => [{ value: "", label: t("commands.all_workspaces") }, ...workspaces.map(workspace => ({ value: workspace.id, label: workspace.name, hint: workspace.role }))],
        choose: id => options.openSettings("workspaces", id || undefined) },
    },
    { id: "new-workspace", title: t("commands.new_workspace"), group: t("nav.settings"), scope: "global", icon: "plus", keywords: ["create workspace"], run: options.newWorkspace },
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

function MainToolbar(props: { home: boolean; onNew: () => void; onAll: () => void; onCommands: () => void }) {
  return (
    <View testID="main-toolbar" style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
      <IconButton testID="new-session" icon="compose" label={t("nav.new_session")} shortcut={NEW_SESSION_KEY} active={props.home} onPress={props.onNew} />
      <IconButton testID="all-sessions" icon="history" label={t("nav.all_sessions")} onPress={props.onAll} />
      <IconButton testID="open-commands" icon="command" label={t("nav.commands")} shortcut={COMMANDS_KEY} onPress={props.onCommands} />
      <If when={!props.home}>
        <View style={{ width: 1, height: 20, marginLeft: 6, marginRight: 2, backgroundColor: palette().border }} />
      </If>
    </View>
  );
}

function Sidebar(props: {
  selectedId: string | null; roomId: string | null; onRoom: (workspaceId: string) => void; onOpen: (id: string) => void; onNew: () => void; onSettings: (section?: string) => void;
  onNewIn: (workspaceId: string) => void; onWorkspaceSettings: (workspaceId: string) => void; onNewWorkspace: () => void;
}) {
  const user = () => session().user;
  return (
    <View testID="sidebar" style={{ width: layout.sidebar, paddingTop: safeArea().top, backgroundColor: palette().sidebar, borderRightWidth: 1, borderColor: palette().border }}>
      <View desktop={{ windowDrag: true }} style={{ gap: 2, paddingTop: 12, paddingHorizontal: 8, paddingBottom: 4 }}>
        <NavItem label="Pikibun" strong leading={<Logo size={20} />} />
      </View>
      <SessionList compact selectedId={props.selectedId} roomId={props.roomId} onRoom={props.onRoom} onOpen={props.onOpen} onNew={props.onNew} onNewIn={props.onNewIn} onWorkspaceSettings={props.onWorkspaceSettings}
        onNewWorkspace={props.onNewWorkspace} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2, borderTopWidth: 1, borderColor: palette().border, padding: 8, paddingBottom: Math.max(8, safeArea().bottom) }}>
        <NavItem testID="open-profile" style={{ flex: 1 }} label={user().displayName || shortId(user().id)}
          leading={<IdentityBadge name={user().displayName || "?"} id={user().id} />} onPress={() => props.onSettings("profile")} />
        <IconButton testID="open-settings" icon="settings" label={t("nav.settings")} shortcut={SETTINGS_KEY} onPress={() => props.onSettings()} />
      </View>
    </View>
  );
}

function SettingsPage(props: { section?: string; id?: string; onOpen: (target: SettingsTarget) => void; onBack: () => void; go: (route: PageRoute) => void }) {
  const data = useAppData();
  const current = () => findSection(props.section);
  const subtitle = () => {
    const workspace = current().id === "workspaces" && props.id ? data.workspaces().find(item => item.id === props.id)?.name : undefined;
    return workspace ?? scopeTitle(current().scope);
  };
  return (
    <View style={{ flex: 1, flexDirection: "row" }}>
      <SettingsSidebar section={current().id} id={props.id} onOpen={props.onOpen} onBack={props.onBack} />
      <View style={{ flex: 1, paddingTop: headerInPage ? safeArea().top : 0, backgroundColor: palette().background }}>
        <PageHeader title={current().label} subtitle={subtitle()} testID="settings-header" />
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
