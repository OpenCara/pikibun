import { cleanup, computed, effect, Keyboard, keyboardFrame, List, platform, safeArea, Scroll, signal, Text, untracked, View, windowSize, createAnimatedValue, type Accessor, type JSX, type ListRef, type Signal } from "nsh";
import { Button as BaseButton, NavPage } from "nsh/base";
import { writeClipboard } from "../lib/clipboard";
import {
  activeStatuses, ApiError, autoChatOptionsBody, browserUnavailableText, chatOptionsBody, choosableEntry, compactRefusal, CONNECTOR_UPDATE_HINT, copyText, excerptText, findModel,
  hostCommand, hostCommands, initialSelection, lastSharedEntry, levelLabels, managesSession, messageCut, modelUnavailable, offeredLevels, pairToolResults, parseSlashDraft, preparingRepositories,
  REDACTED, redactSecrets, resendText, rewindable, seesEntryImages, segment, selectModel, slashCommand, slashLevel, slashModel, slashSuggestions, suggestedReplies,
  type ChatSelection, type ConnectorInfo, type EntryView, type SessionRecord, type SlashCommandName, type SubmitResult, type YourTurn,
} from "../shared";
import { RenameSheet, sessionLink } from "../components/SessionMenu";
import { CommandsContext, useCommands, type AppCommand } from "../lib/commands";
import { ChatOptionsBar } from "../components/ChatOptionsBar";
import { OfflineHostBanner } from "../components/OfflineHost";
import { hostAsking } from "../hosts";
import { SudoPrompt } from "../components/SudoPrompt";
import { SuggestedReplies } from "../components/SuggestedReplies";
import { Composer } from "../components/Composer";
import { PullRequestLink } from "../components/PullRequest";
import { RepositoryPreparationCard } from "../components/RepositoryPreparation";
import { TranscriptEntry, type MessageActions } from "../components/TranscriptEntry";
import { createAttachments, createFileOptions, encodeImages, imageBlobs, imagesUnavailable, restoreImages, withFilesNote } from "../lib/attachments";
import type { ChatImage } from "../../../../packages/shared/src/chat-images";
import { createAutoMode } from "../lib/auto-mode";
import type { WithdrawResult } from "../../../../packages/shared/src/types";
import { useAppData } from "../lib/app-data";
import { sessionArtifacts } from "../lib/artifacts";
import { session } from "../lib/auth";
import { createDraft, forgetSentDraft, restoreDraft, saveDraft } from "../lib/drafts";
import { readScrollPosition, restoredScroll, saveScrollPosition } from "../lib/scroll-positions";
import { randomId, relativeTime, usageStatus } from "../lib/format";
import { createLiveSession, type LiveSessionState } from "../lib/live-session";
import { createUsername, createWorkspacePeople, PeopleContext } from "../lib/people";
import { createAction, createResource } from "../lib/resource";
import { Icon } from "../icons";
import { palette, radius, text } from "../theme";
import { Badge, Banner, Button, Chip, confirm, DropdownMenu, EmptyState, Feedback, IconButton, Loading, phoneWidth, Picker, Small, type MenuAction } from "../ui";
import { drawsHeaders, headerInPage, PageFrame, PageHeader, pageStyle } from "./PageHeader";
import type { PageRoute } from "../lib/page";
import { SessionStage, stageTabs, StageTabs } from "../session-panel";
import { createStage } from "../session-panel/stage";
import { NextTurn } from "../components/NextTurn";
import { maySetAside, useWork } from "../lib/work";
import { createSessionActions } from "../lib/session-actions";
import { createTranslations } from "../lib/translation";
import { isPikiExtensionSource } from "../../../../packages/shared/src/host-extensions";
import { excerptLimits, type SessionExcerptLink } from "../../../../packages/shared/src/sharing";
import { CheckControl } from "../form";
import { shareSheet } from "../lib/share";

const BESIDE = 1000;
const COMPACT = 700;
const LEAST = { talk: 380, work: 360 } as const;
const share = signal(0.52);

const releaseChatBox = platform.desktop ? () => Keyboard.dismiss() : undefined;

function missingExtensionsText(missing: readonly string[], host: string): string {
  const own = missing.filter(isPikiExtensionSource);
  const packages = missing.filter(source => !isPikiExtensionSource(source));
  const them = (items: readonly string[]) => (items.length === 1 ? "it" : "them");
  return [
    `This workspace runs ${missing.join(", ")}, which ${host} doesn't have at that version, so this session runs without ${them(missing)}.`,
    ...(packages.length ? [`The host's owner installs ${own.length ? packages.join(", ") : them(packages)} from the workspace's Extensions, or with pikibun extensions on the host.`] : []),
    ...(own.length ? [`${own.length === packages.length + own.length ? (own.length === 1 ? "It comes" : "They come") : `${own.join(", ")} ${own.length === 1 ? "comes" : "come"}`} with newer connectors: the host's owner updates its connector (npx pikibun@latest connect).`] : []),
  ].join(" ");
}

export function SessionView(props: {
  id: string; front?: () => boolean; openSession: (id: string) => void; onBack: () => void; onNext: (item: YourTurn) => void; go: (route: PageRoute) => void;
}) {
  const { user } = untracked(session);
  const data = useAppData();
  const commands = CommandsContext();
  const front = () => props.front?.() ?? true;
  const live = createLiveSession(props.id);
  const beside = () => windowSize().width >= BESIDE && live.session() !== null;
  const stage = createStage({ session: live.session, view: live.view, beside });
  const mode = signal<"write" | "ask">("write");
  const compact = () => windowSize().width > 0 && windowSize().width < COMPACT;
  const shown = () => beside() && stage.working();
  const full = () => shown() && stage.full();
  const stageWidth = () => Math.round(Math.max(LEAST.work, Math.min(windowSize().width - LEAST.talk, windowSize().width * share())));
  const working = () => !beside() && stage.working();
  const holds = () => full() || working() || (shown() && stage.backs.holds());
  function stepBack() {
    if (!untracked(holds)) return;
    if (untracked(full)) stage.setFull(false);
    else if (!stage.backs.back()) stage.talk();
  }
  const work = useWork();
  const turn = () => work.work().yours.find(item => item.kind === "session" && item.session.id === props.id);
  const setAside = () => { const item = turn(); return item && maySetAside(item) ? item : undefined; };
  const permissions = () => live.session()?.permissions ?? [];
  const archived = () => live.session()?.status === "archived";
  const readOnly = () => archived() || live.session()?.frozen === true;
  const isOwner = () => live.session()?.ownerId === user.id;
  const hosts = createResource<{ connectors: ConnectorInfo[] }>(() => {
    const current = live.session();
    return current?.connectorId ? `/api/workspaces/${segment(current.workspaceId)}/connectors` : null;
  }, 10_000);
  const host = () => {
    const found = hosts.data()?.connectors.find(item => item.id === live.session()?.connectorId);
    return found && !hostAsking(found) ? found : undefined;
  };
  let previousOnline: boolean | undefined;
  effect(() => {
    const online = host()?.online;
    if (previousOnline === false && online) live.refresh();
    previousOnline = online;
  });
  const action = createAction();
  const known = () => live.session() ?? data.sessions().find(item => item.id === props.id);
  const people = createWorkspacePeople(() => known()?.workspaceId ?? null);
  const title = () => known()?.title ?? "Session";
  const workspace = () => {
    const current = known();
    return current ? data.workspaces().find(item => item.id === current.workspaceId) : undefined;
  };
  const manages = () => {
    const current = live.session();
    return Boolean(current && managesSession(user.id, current.ownerId, workspace()?.role));
  };
  const offlineHost = () => {
    const current = host();
    return !archived() && !live.session()?.frozen && workspace()?.personal === true && current && !current.online && current.ownerId === user.id ? current : undefined;
  };
  const backupBlocked = () => {
    const current = live.view();
    return readOnly() || !current || Boolean(live.error()) || current.busy || (current.queue ?? []).some(item => activeStatuses.includes(item.status));
  };
  const actions = createSessionActions({ session: live.session, manages, backupBlocked, sessions: data.sessions,
    onChange: () => { live.refresh(); data.refreshSessions(); } });
  const actionsFeedback = () => (stage.part() === "details" && stage.working() || renaming() ? { error: "", notice: "" } : { error: actions.action.error(), notice: actions.action.notice() });
  const pullRequest = () => data.sessions().find(item => item.id === props.id)?.pullRequest ?? live.session()?.pullRequest;
  const renaming = signal(false);
  const menu = (): (MenuAction | "separator")[] => {
    const current = live.session();
    const aside = setAside();
    const items: (MenuAction | "separator")[] = [...(aside ? [{ label: "Put aside", icon: "check" as const, testID: "session-aside", onSelect: () => void action.run(() => work.putAside([aside]), "Put aside until it stops again") }] : []),
      { label: "Copy session ID", icon: "copy", testID: "session-copy-id", onSelect: copyId }];
    if (current && manages() && !archived()) {
      items.push({ label: "Rename", icon: "pencil", testID: "session-rename", disabled: actions.action.busy(), onSelect: () => renaming.set(true) });
      if (isOwner() && !current.frozen) {
        items.push({ label: "Create backup", icon: "archive", disabled: actions.backupsOff() || actions.backupsPending() || backupBlocked() || actions.action.busy(),
          hint: actions.backupsOff() ? "Backups are off" : backupBlocked() ? "Session busy" : undefined, onSelect: () => actions.createBackup() });
        items.push({ label: "Back up conversation only", icon: "archive",
          disabled: actions.backupsOff() || actions.backupsPending() || backupBlocked() || actions.conversationOnlyOff() || actions.action.busy(),
          hint: actions.backupsOff() ? "Backups are off" : backupBlocked() ? "Session busy" : actions.conversationOnlyOff() ? "Update the host's connector" : undefined,
          onSelect: () => actions.createBackup({ conversationOnly: true }) });
      }
      items.push({ label: "Archive", icon: "archive", testID: "session-archive", disabled: actions.action.busy(), onSelect: actions.archive });
    }
    if (current && manages() && archived()) {
      items.push({ label: "Unarchive", icon: "archive", disabled: actions.action.busy(), onSelect: actions.unarchive });
      if (isOwner() && !current.packed && !current.frozen && !current.hostEnvironment) items.push({ label: "Pack files", icon: "archive", disabled: actions.action.busy(), onSelect: actions.pack });
    }
    const workspaceId = known()?.workspaceId;
    if (workspaceId && !workspace()?.personal) items.push("separator", { label: "Open its workspace", icon: "users", testID: "session-workspace", onSelect: () => props.go({ name: "workspace", workspaceId }) });
    return items;
  };
  const browserWarning = () => (readOnly() ? undefined
    : live.view()?.extensions?.unavailable?.find(item => item.source === "piki:browser" && ["missing", "failed", "downloading"].includes(item.reason)));
  const dismissedBrowser = signal(false);
  const missingExtensions = () => (readOnly() ? [] : live.view()?.extensions?.missing ?? []);
  const dismissedMissing = signal("");

  effect(() => {
    const activity = live.view()?.activity;
    data.setLiveActivity(activity ? { sessionId: props.id, activity } : null);
  });
  cleanup(() => { data.setLiveActivity(null); data.refreshSessions(); });

  function unarchive() {
    const packed = Boolean(live.session()?.packed);
    void action.run(async () => {
      await session().api(`/api/sessions/${segment(props.id)}/unarchive`, { method: "POST" });
      live.refresh();
      data.refreshSessions();
    }, packed ? "Session unarchived, its files unpacked" : "Session unarchived");
  }
  const archivedText = () => {
    const current = live.session();
    if (current?.detached) {
      return "This session moved to another server its host is paired with, and carries on there. Its history here is read-only.";
    }
    if (current?.packed) {
      return manages() ? "This session is read-only. Its files are packed on its host. Unarchiving unpacks them and clones its repositories again, so its host must be online."
        : "This session is read-only. Its files are packed on its host. Only its owner, or the workspace's owner or an admin, can unarchive it.";
    }
    return `This session is read-only. ${manages() ? "Unarchive it to continue the work." : "Only its owner, or the workspace's owner or an admin, can unarchive it."}`;
  };

  const copyId = () => void action.run(() => writeClipboard(props.id), "Session ID copied");
  const copyLink = () => void action.run(() => writeClipboard(sessionLink(props.id)), "Link copied");

  const sessionCommands = (): AppCommand[] => {
    const current = live.session();
    if (!current) return [];
    const list: AppCommand[] = [];
    const add = (command: Omit<AppCommand, "scope">) => list.push({ ...command, scope: "session" });
    const busy = actions.action.busy() ? "Another action on this session is running" : undefined;
    const frozen = current.frozen === true;
    if (manages()) {
      add({ id: "session-rename", title: "Rename…", group: "Session", icon: "pencil", keywords: ["title", "name"],
        disabled: archived() ? "The session is archived" : frozen ? "The session is read-only" : busy,
        input: { kind: "text", placeholder: "The session's new title", initial: current.title, submitLabel: value => `Rename to “${value}”`,
          submit: value => void actions.rename(value) } });
      if (!archived()) add({ id: "session-archive", title: "Archive", group: "Session", icon: "archive", disabled: busy, run: actions.archive });
      else add({ id: "session-unarchive", title: "Unarchive", group: "Session", icon: "archive",
        disabled: current.detached ? "The session moved to another server" : busy, run: actions.unarchive });
    }
    if (isOwner() && !frozen && !archived()) {
      const backupReason = actions.backupsOff() ? "Backups are off" : backupBlocked() ? "Wait until the session is idle" : actions.backupsPending() ? "Checking backups…" : busy;
      add({ id: "session-backup", title: "Create backup", group: "Session", icon: "archive", keywords: ["backup"], disabled: backupReason,
        run: () => actions.createBackup() });
      add({ id: "session-backup-conversation", title: "Back up conversation only", group: "Session", icon: "archive", keywords: ["backup"],
        disabled: backupReason ?? (actions.conversationOnlyOff() ? "Update the host's connector" : undefined), run: () => actions.createBackup({ conversationOnly: true }) });
    }
    if (isOwner() && archived() && !current.packed && !frozen && !current.hostEnvironment) {
      add({ id: "session-pack", title: "Pack files", group: "Session", icon: "archive", disabled: busy, run: actions.pack });
    }
    add({ id: "session-copy-id", title: "Copy session ID", group: "Session", icon: "copy", run: copyId });
    add({ id: "session-workspace", title: "Open its workspace", group: "Session", icon: "users",
      run: () => props.go({ name: "workspace", workspaceId: current.workspaceId }) });
    for (const { label, parts } of stageTabs) {
      for (const part of parts) {
        add({ id: `panel-${part.id}`, title: parts.length > 1 ? `${label}: ${part.label}` : label, group: "The work", icon: "panel-right", keywords: ["panel", "tab"], run: () => stage.open(part.id) });
      }
    }
    const aside = setAside();
    if (aside) add({ id: "session-aside", title: "Put aside", group: "Session", icon: "check", keywords: ["done", "dismiss"], run: () => void action.run(() => work.putAside([aside]), "Put aside until it stops again") });
    add({ id: "sharing-copy-link", title: "Copy link", group: "Sharing", icon: "link", keywords: ["url", "share"], run: copyLink });
    if (isOwner() || current.linkShared) {
      add({ id: "sharing-link", title: "Share link…", group: "Sharing", icon: "link", hint: current.linkShared ? "Anyone with the link can view" : "Link sharing off",
        keywords: ["public", "anyone"], run: () => stage.open("details") });
    }
    return list;
  };
  useCommands(sessionCommands, front);

  const startFailed = () => !live.view() && Boolean(live.session() && (live.session()!.status === "error" || live.session()!.status === "provisioning"));
  const badge = (): { tone?: "danger" | "running" | "warning" | "success"; text: string; dot: boolean } => {
    if (archived()) return { text: "Archived", dot: false };
    if (startFailed()) return live.session()?.status === "error" ? { tone: "danger", text: "Not started", dot: true } : { tone: "running", text: "Starting", dot: true };
    if (!live.view() && live.error()) return { tone: "warning", text: "Unavailable", dot: true };
    if (live.kept() !== null && live.error()) return { tone: "warning", text: "Kept copy", dot: true };
    switch (live.status()) {
      case "online": return { tone: "success", text: "Live", dot: true };
      case "reconnecting": return { tone: "warning", text: "Reconnecting", dot: true };
      case "offline": return { tone: "danger", text: "Disconnected", dot: true };
      default: return { text: "Connecting", dot: true };
    }
  };

  const headerActions = () => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <If when={!compact()}><Badge testID="session-connection" tone={badge().tone} dot={badge().dot}>{badge().text}</Badge></If>
      <If when={live.session() ? pullRequest() : undefined}>
        {pull => <PullRequestLink pull={pull()} compact={compact()} />}
      </If>
      <NextTurn sessionId={props.id} compact={compact()} onNext={props.onNext} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        <If when={beside()}>
          <IconButton testID="session-work" icon="panel-right" label={shown() ? "Hide the work" : "Show the work"} onPress={() => (shown() ? stage.hide() : stage.show(stage.tab()))} />
        </If>
        <If when={commands}>
          {registry => <IconButton testID="session-commands" icon="command" label="Commands" shortcut="mod+k" onPress={() => registry().open()} />}
        </If>
        <DropdownMenu label="Session actions" testID="session-actions" items={menu()} />
      </View>
    </View>
  );
  const subtitle = () => {
    const current = live.session();
    const parts = [workspace()?.name, host() ? `${host()!.name}${host()!.online ? "" : " (offline)"}` : undefined];
    if (current) {
      parts.push(...(current.linkShared ? ["Link shared"] : []), ...(current.packed ? ["Files packed"] : []));
    }
    return parts.filter(Boolean).join(" · ");
  };

  const pinned = (
    <View style={{ gap: 10, paddingTop: 4 }}>
      <If when={live.view()?.repositories}>
        {preparation => (
          <RepositoryPreparationCard sessionId={props.id} preparation={preparation()}
            canRestart={isOwner() && !archived() && permissions().includes("manage")} onRestarted={() => { live.refresh(); data.refreshSessions(); }} />
        )}
      </If>
      <If when={browserWarning() && permissions().includes("write") && !dismissedBrowser() ? browserWarning() : null}>
        {warning => (
          <Banner tone={warning().reason === "downloading" ? "info" : "warning"} title={warning().reason === "downloading" ? "The browser isn't ready yet" : "No browser on this host"}
            actions={<Button small variant="outline" label="Dismiss" onPress={() => dismissedBrowser.set(true)} />}>
            {`The workspace has the browser tool on, but this session can't use it. ${browserUnavailableText(warning().reason)}`}
          </Banner>
        )}
      </If>
      <If when={missingExtensions().length && permissions().includes("write") && dismissedMissing() !== missingExtensions().join("\n") ? missingExtensions() : null}>
        {missing => (
          <Banner testID="session-missing-extensions" tone="warning" title={missing().length === 1 ? "An extension is missing on this host" : `${missing().length} extensions are missing on this host`}
            actions={<Button small variant="outline" label="Dismiss" onPress={() => dismissedMissing.set(missing().join("\n"))} />}>
            {missingExtensionsText(missing(), host()?.name ?? "this session's host")}
          </Banner>
        )}
      </If>
      <If when={live.session()?.hostUnsandboxed && !live.session()?.hostEnvironment && live.session()?.connectorOwnerId !== user.id && permissions().includes("write")}>
        <Banner testID="session-unsandboxed-host" collapsible tone="warning" title="Unsandboxed host">This session's host runs without a sandbox. Its commands and commits run directly on the host owner's machine with their full user permissions, network access and no resource limits.</Banner>
      </If>
    </View>
  );

  const sudoDock = (
    <If when={!readOnly() ? live.view()?.sudo : undefined}>
      {prompt => (
        <View style={{ paddingHorizontal: 16, paddingTop: 8, backgroundColor: palette().background }}>
          <View style={{ width: "100%", maxWidth: 800, alignSelf: "center" }}>
            <Each of={[prompt()]} key={item => item.id}>
              {item => <SudoPrompt sessionId={props.id} prompt={item()} hostName={host()?.name}
                canAnswer={live.session()?.ownerId === user.id && live.session()?.connectorOwnerId === user.id} privateWorkspace={workspace()?.personal === true || workspace()?.members === 1}
                readsOnly={workspace()?.personal === true && workspace()?.role === "viewer"} />}
            </Each>
          </View>
        </View>
      )}
    </If>
  );

  const dragged = createAnimatedValue(0);
  const askToMerge = () => {
    const pull = pullRequest();
    if (!pull || readOnly() || !permissions().includes("write")) return undefined;
    return () => { restoreDraft(props.id, `Merge ${pull.number === undefined ? "the pull request" : `#${pull.number}`} once its checks pass.`); mode.set("write"); stage.talk(); };
  };
  const seen = signal(false);
  effect(() => { if (stage.working()) seen.set(true); });

  const content = (
    <PeopleContext.Provider value={people}>
      <View style={{ flex: 1, backgroundColor: palette().background }}>
        <If when={!beside() && live.session()}><StageTabs stage={stage} chat /></If>
        <If when={action.error() || action.notice() || actionsFeedback().error || actionsFeedback().notice}>
          <View testID="session-feedback" style={{ paddingHorizontal: 16, paddingTop: 10, width: "100%", maxWidth: 800, alignSelf: "center" }}>
            <Feedback error={action.error() || actionsFeedback().error} notice={action.notice() || actionsFeedback().notice} />
          </View>
        </If>
        <View style={{ flex: 1 }}>
        <View testID="session-talk" style={{ flex: 1, marginRight: shown() ? stageWidth() : 0, ...(working() || full() ? { display: "none" as const } : {}) }}>
        <If when={compact() && live.session()}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 6, borderBottomWidth: 1, borderColor: palette().border }}>
            <Badge testID="session-connection" tone={badge().tone} dot={badge().dot}>{badge().text}</Badge>
            <Text style={{ flex: 1, numberOfLines: 1, fontSize: text.caption, color: palette().muted }}>{subtitle()}</Text>
          </View>
        </If>
        <If when={archived() || live.session()?.frozen || live.session()?.cloneUnavailable || offlineHost() || (live.error() && !startFailed())}>
          <View style={{ gap: 8, paddingHorizontal: 16, paddingTop: 10, width: "100%", maxWidth: 800, alignSelf: "center" }}>
            <If when={offlineHost()}>
              {offline => <OfflineHostBanner host={offline()} openSettings={() => props.go({ name: "machines", tab: "here" })} />}
            </If>
            <If when={live.session()?.frozen && !archived()}>
              <Banner testID="session-frozen" title="Read-only">
                This session pinned its repositories when it started, which sessions no longer do. Its conversation and backups stay viewable, but it no longer runs. Start a new session to continue the work.
              </Banner>
            </If>
            <If when={!live.session()?.frozen ? live.session()?.cloneUnavailable : undefined}>
              {reason => <Banner testID="session-clone-unavailable" tone="warning" title="Can't clone repositories">{reason()}</Banner>}
            </If>
            <If when={archived()}>
              <Banner title={live.session()?.detached ? "Moved to another server" : "Archived"}
                actions={<If when={manages() && !live.session()?.detached}><Button small variant="outline" label="Unarchive" disabled={action.busy()} onPress={unarchive} /></If>}>
                {archivedText()}
              </Banner>
            </If>
            <If when={live.error() && !startFailed()}>
              <If when={live.view() && live.session() ? live.kept() : null}
                else={
                  <Banner tone="danger" title={live.session() ? "Live updates interrupted" : "Unable to open session"} actions={<Button small variant="outline" label="Reconnect and check access" onPress={live.reconnect} />}>
                    {live.error()}
                  </Banner>
                }>
                {at => (
                  <Banner testID="session-kept-copy" tone="warning" title="Showing the copy kept on this device" actions={<Button small variant="outline" label="Reconnect" onPress={live.reconnect} />}>
                    {`Its host last confirmed it ${relativeTime(new Date(at()).toISOString())} and can't be reached now, so the session is shown as it was then. This device keeps a session it opened for an hour. ${live.error()}`}
                  </Banner>
                )}
              </If>
            </If>
          </View>
        </If>
        <If when={live.view() && live.session()}
          else={
            <If when={live.error()} else={<Loading />}>
              <If when={live.session()} else={<View style={{ flex: 1 }} />}>
                {current => <UnavailableConversation id={props.id} session={current()} error={live.error()} recovered={() => { live.reconnect(); data.refreshSessions(); }} />}
              </If>
            </If>
          }>
          <Conversation id={props.id} live={live} host={host} pinned={pinned} dock={sudoDock} docked={() => Boolean(!readOnly() && live.view()?.sudo)} front={front}
            openSession={target => { data.refreshSessions(); props.openSession(target); }}
            go={props.go} manages={manages} mode={mode} onTalk={stage.talk} onDetails={() => stage.open("details")} onRename={() => renaming.set(true)} />
        </If>
        </View>
        <If when={seen() && live.session()}>
          <View style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: beside() && !full() ? stageWidth() : "100%", ...(stage.working() ? {} : { display: "none" as const }),
            backgroundColor: palette().background, borderLeftWidth: beside() && !full() ? 1 : 0, borderColor: palette().border }}>
            <If when={beside()}><StageTabs stage={stage} expandable /></If>
            <SessionStage stage={stage} full={full} askToMerge={askToMerge()} sessionId={props.id} session={live.session} view={live.view} refresh={() => { live.refresh(); data.refreshSessions(); }} go={props.go}
              actions={actions} hosts={() => hosts.data()?.connectors ?? null} hostsLoading={hosts.loading} />
          </View>
          <If when={shown() && !full()}>
            <View testID="stage-resize" accessibilityLabel="Drag to give the work more or less room" pan={{ x: dragged }}
              onPanEnd={event => {
                dragged.set(0);
                if (!event.cancelled) share.set(untracked(() => Math.max(LEAST.work, Math.min(windowSize().width - LEAST.talk, stageWidth() - event.translation.x)) / windowSize().width));
              }}
              style={{ position: "absolute", top: 0, bottom: 0, right: stageWidth() - 4, width: 9, alignItems: "center", cursor: "col-resize", transform: [{ translateX: dragged }] }}
              hoverStyle={{ backgroundColor: palette().hoverStrong }} />
          </If>
        </If>
        </View>
        <RenameSheet open={renaming()} title={live.session()?.title ?? ""} busy={actions.action.busy()} error={actions.action.error()} onClose={() => renaming.set(false)}
          onSave={title => void actions.rename(title).then(saved => { if (saved) renaming.set(false); })} />
      </View>
    </PeopleContext.Provider>
  );

  const header = () => <PageHeader title={title()} subtitle={compact() ? undefined : subtitle()} onBack={props.onBack} actions={headerActions()} testID="session-header" />;
  if (headerInPage) {
    return (
      <NavPage title={title()} headerVisible={false} style={pageStyle()} popOnBack={!holds()} onBackPress={stepBack}>
        <PageFrame>
          {header()}
          {content}
        </PageFrame>
      </NavPage>
    );
  }
  return (
    <NavPage title={title()} style={pageStyle()} headerRight={drawsHeaders ? undefined : headerActions()} header={drawsHeaders ? header() : undefined} popOnBack={!holds()} onBackPress={stepBack}>
      {content}
    </NavPage>
  );
}

function Conversation(props: {
  id: string; live: LiveSessionState; host: Accessor<ConnectorInfo | undefined>; pinned: JSX.Element; dock: JSX.Element; docked: () => boolean; front: () => boolean; openSession: (id: string) => void;
  go: (route: PageRoute) => void; manages: Accessor<boolean>; mode: Signal<"write" | "ask">; onTalk: () => void; onDetails: () => void; onRename: () => void;
}) {
  const { user } = untracked(session);
  const data = useAppData();
  const current = () => props.live.session()!;
  const view = () => props.live.view()!;
  const owner = () => current().ownerId === user.id;
  const selection = signal<ChatSelection>(untracked(() => initialSelection(view())));
  const mode = untracked(() => props.mode);
  const content = createDraft(props.id);
  const conversationId = signal("");
  const queueOpen = signal(false);
  let request: { key: string; id: string; images?: ChatImage[] } | null = null;
  const autoMode = createAutoMode(() => current().workspaceId);
  const autoChat = signal(false);
  const autoChatOn = () => autoMode.enabled() && autoChat();
  const autoChosen = () => {
    const agent = view().agent;
    return agent ? props.host()?.models.find(item => item.provider === agent.provider && item.modelId === agent.modelId)?.name : undefined;
  };
  const submission = createAction();
  const stopping = createAction();
  const rewinding = createAction();
  const copying = createAction();
  const commanding = createAction();
  const sharing = createAction();
  const receipt = signal<SubmitResult | null>(null);
  const list = signal<ListRef>();
  const expanded = signal<ReadonlySet<string>>(new Set());
  const permissions = () => current().permissions ?? [];
  const canWrite = () => permissions().includes("write");
  const canAsk = () => permissions().includes("ask");
  const imagesOf = () => (seesEntryImages(current()) ? current().id : undefined);
  const fileOptions = createFileOptions(() => current().workspaceId, props.host, canWrite);
  const attachments = createAttachments({ imagesUnavailable: () => imagesUnavailable(props.host()), fileOptions, sessionId: props.id });
  const withdrawing = createAction();
  const withdrawNotice = signal("");
  const actualMode = () => (mode() === "ask" && !canAsk() ? "write" : mode());
  const readOnly = () => current().status === "archived" || current().frozen === true;
  const permitted = () => !readOnly() && (actualMode() === "write" ? canWrite() || canAsk() : canAsk());
  const asks = () => actualMode() === "ask" || !canWrite();
  const queue = () => view().queue ?? [];
  const activeQueue = computed(() => queue().filter(item => activeStatuses.includes(item.status)));
  const recentSubmissions = () => queue().filter(item => !activeStatuses.includes(item.status)).slice(-5).reverse();
  const canStop = () => Boolean(view().stoppable) && current().status !== "archived" && canWrite() && activeQueue().length > 0;
  const stopPending = () => queue().some(item => item.status === "stopping");
  const editable = computed(() => (view().withdrawable && !readOnly()
    ? activeQueue().filter(item => item.actorId === user.id && item.status === "queued" && (item.mode === "ask" ? canAsk() : canWrite())) : []));
  const editBlocked = () => attachments.images().length > 0;
  const sideConversations = computed(() => view().conversations.filter(item => item.mode === "ask" && (!item.actorId || item.actorId === user.id)));
  const shownConversation = (conversation: { id: string; mode?: string; actorId?: string } | undefined) => (actualMode() === "ask"
    ? conversation?.mode === "ask" && (!conversation.actorId || conversation.actorId === user.id) && (!conversationId() || conversation.id === conversationId())
    : conversation?.mode !== "ask");
  const transcript = computed(() => {
    const conversations = view().conversations;
    return pairToolResults(view().entries.filter(entry => {
      if (entry.role === "system" && !entry.text.trim()) return false;
      return shownConversation(conversations.find(item => item.id === entry.conversationId));
    }));
  });
  const entries = () => transcript().entries;
  const olderConversations = () => view().conversations.filter(conversation => (conversation.olderEntries ?? 0) > 0 && shownConversation(conversation));
  const olderCount = () => olderConversations().reduce((total, conversation) => total + (conversation.olderEntries ?? 0), 0);
  const loadingOlder = signal(false);
  function loadEarlier() {
    if (loadingOlder() || !olderConversations().length) return;
    loadingOlder.set(true);
    void Promise.all(olderConversations().map(conversation => props.live.loadOlder(conversation.id))).finally(() => loadingOlder.set(false));
  }
  let scrolledFor: { list: ListRef; thread: string } | undefined;
  const thread = () => `${props.id}:${actualMode()}:${conversationId()}`;
  effect(() => {
    const ref = list();
    const place = thread();
    if (!ref || (scrolledFor?.list === ref && scrolledFor.thread === place)) return;
    scrolledFor = { list: ref, thread: place };
    const target = restoredScroll(readScrollPosition(place), untracked(entries).map(entry => entry.id));
    if (target === "end") ref.scrollToEnd({ animated: false });
    else ref.scrollToIndex({ ...target, animated: false });
  });
  function rememberScroll(atEnd: boolean) {
    const ref = list();
    const place = untracked(thread);
    if (!ref || scrolledFor?.list !== ref || scrolledFor.thread !== place) return;
    if (atEnd) { saveScrollPosition(place, { atEnd: true }); return; }
    void ref.measureScrollPosition().then(position => {
      const key = position && untracked(entries)[position.index]?.id;
      if (key && scrolledFor?.thread === place) saveScrollPosition(place, { atEnd: false, key, offset: position.offset });
    });
  }

  const answered = signal("");
  const lastEntry = () => lastSharedEntry(view())?.id ?? "";
  const suggested = computed(() => (actualMode() === "write" && permitted() && canWrite() && activeQueue().length === 0 && answered() !== lastEntry() ? suggestedReplies(view()) : []));

  async function submit(aside = false, reply?: string) {
    const text = reply ?? content();
    const pasted = reply === undefined ? untracked(attachments.images) : [];
    const attached = reply === undefined ? untracked(attachments.files) : [];
    const last = untracked(lastEntry);
    if (!permitted() || (!text.trim() && !pasted.length && !attached.length) || submission.busy()) return;
    commanding.clear();
    const command = aside ? null : slashCommand(text);
    if (command) { runCommand(command.command.name, command.argument, text); return; }
    const uncompactable = compactRefusal(text, view().commands);
    if (uncompactable) { void commanding.run(async () => { throw new Error(uncompactable); }); return; }
    const message = hostCommand(text, hostedCommands())?.text ?? text;
    const host = props.host();
    const kind = aside || asks() ? "ask" : "submit";
    const auto = autoChatOn() && host?.capabilities.chatOptions === true;
    const options = auto ? autoChatOptionsBody(host, selection(), kind) : chatOptionsBody(host, selection(), kind);
    const unavailable = auto ? undefined : modelUnavailable(host, selection());
    receipt.set(null);
    withdrawNotice.set("");
    const sent = text;
    const key = `${kind}:${auto ? `auto:${selection().access}` : JSON.stringify(options ?? null)}:${[...pasted, ...attached].map(item => item.id).join(",")}:${sent}`;
    if (request?.key !== key) request = { key, id: randomId() };
    const pending = request;
    void submission.run(async () => {
      if (unavailable) throw new Error(unavailable);
      const chosen = selection();
      const sending = options;
      const images = pending.images ??= await encodeImages(pasted);
      const note = await attachments.upload(props.id, attached);
      const result = await session().api<SubmitResult>(`/api/sessions/${segment(props.id)}/${kind}`, { method: "POST",
        body: { content: withFilesNote(message, note), requestId: pending.id, ...(sending ? { options: sending } : {}), ...(images.length ? { images } : {}) } });
      receipt.set(result);
      if (kind === "submit") answered.set(last);
      if (sending && !auto) data.rememberChat(host, chosen, view().agent);
      if (kind === "ask") { mode.set("ask"); conversationId.set(result.conversationId); void data.refreshSessions(); }
      if (reply === undefined) forgetSentDraft(props.id, sent);
      attachments.sent(pasted, attached);
      request = null;
      props.live.refresh();
      list()?.scrollToEnd({ animated: true });
    });
  }

  function askAside() {
    if (untracked(content).trim() || untracked(attachments.count)) void submit(true);
    else { conversationId.set(""); mode.set("ask"); }
  }

  function edit(submissionId: string) {
    if (withdrawing.busy() || submission.busy() || editBlocked()) return;
    withdrawNotice.set("");
    void withdrawing.run(async () => {
      const result = await session().api<WithdrawResult>(`/api/sessions/${segment(props.id)}/withdraw`, { method: "POST", body: { submissionId } });
      restoreDraft(props.id, result.content);
      restoreImages(props.id, imageBlobs(result.images ?? []));
      if (result.imagesLost) withdrawNotice.set("Its images were no longer on the host: attach them again before sending.");
      mode.set(result.mode);
      props.live.refresh();
    });
  }
  const recall = () => {
    const latest = untracked(editable).at(-1);
    if (latest) edit(latest.submissionId);
  };

  const scrolledUp = signal(false);
  function jumpToLatest() {
    scrolledUp.set(false);
    list()?.scrollToEnd({ animated: true });
  }

  function stop() {
    if (!canStop() || stopping.busy()) return;
    void stopping.run(async () => {
      await session().api(`/api/sessions/${segment(props.id)}/stop`, { method: "POST", body: {} });
      props.live.refresh();
    });
  }

  const working = () => view().busy || activeQueue().length > 0;

  async function copyMessage(entry: EntryView) {
    commanding.clear();
    if (!await copying.run(() => writeClipboard(copyText(entry)), "Message copied")) throw new Error("Not copied");
  }

  const choosing = signal(false);
  const chosen = signal<ReadonlySet<string>>(new Set());
  const chosenEntries = computed(() => entries().filter(entry => chosen().has(entry.id) && choosableEntry(entry)));
  const choosable = computed(() => entries().filter(choosableEntry));
  const allChosen = () => choosable().length > 0 && chosenEntries().length === choosable().length;
  const toggleChosen = (id: string) => chosen.update(set => { const next = new Set(set); if (!next.delete(id)) next.add(id); return next; });
  function startChoosing(entry?: EntryView) {
    sharing.clear();
    copying.clear();
    commanding.clear();
    chosen.set(new Set(entry ? [entry.id] : []));
    choosing.set(true);
  }
  function stopChoosing() {
    choosing.set(false);
    chosen.set(new Set());
  }
  let choosingIn: string | undefined;
  effect(() => {
    const thread = `${actualMode()}:${conversationId()}`;
    if (thread === choosingIn) return;
    choosingIn = thread;
    untracked(stopChoosing);
  });
  const excerptRefusal = () => (!owner() ? "Only the session's owner shares messages by link. Copy them to share them yourself."
    : current().status === "archived" ? "An archived session gets no new share link."
    : actualMode() === "ask" ? "Side asks aren't shared by link. Copy them to share them yourself." : undefined);
  const linkRefusal = () => excerptRefusal()
    ?? (chosenEntries().length > excerptLimits.messages ? `A link shares at most ${excerptLimits.messages} messages: choose fewer, or share the whole session from its details.` : undefined);
  const speaker = (entry: EntryView) => (entry.role === "assistant" ? "Agent" : entry.actorId ? name(entry.actorId) : "User");
  function copyChosen() {
    const picked = untracked(chosenEntries);
    if (!picked.length) return;
    const text = excerptText(picked, speaker);
    void sharing.run(async () => {
      if (!text) throw new Error("The chosen messages have no text to copy: share them by link instead.");
      await writeClipboard(text);
      stopChoosing();
    }, picked.length === 1 ? "Message copied" : `${picked.length} messages copied`);
  }
  async function shareChosen() {
    const ids = untracked(chosenEntries).map(entry => entry.id);
    if (!ids.length || untracked(linkRefusal) || untracked(sharing.busy)) return;
    const them = ids.length === 1 ? "this message" : `these ${ids.length} messages`;
    if (!await confirm({
      title: ids.length === 1 ? "Share this message by link?" : `Share ${ids.length} messages by link?`, confirmLabel: "Create link",
      message: `Anyone with the link will be able to view ${them}, with the agent's tool calls and their output under ${ids.length === 1 ? "it" : "them"}, read-only, without signing in. The session title and your display name are shown with ${ids.length === 1 ? "it" : "them"}, but not the rest of the conversation, side asks, who sent each message, or the host. Values that look like passwords, tokens or keys are hidden, but anyone who has the link can pass it on, so check ${ids.length === 1 ? "it" : "them"} for other sensitive content first. You can turn the link off at any time in the session's details.`,
    })) return;
    let notice = "";
    await sharing.run(async () => {
      let made: SessionExcerptLink;
      try {
        made = (await session().api<{ excerpt: SessionExcerptLink }>(`/api/sessions/${segment(props.id)}/link/excerpts`, { method: "POST", body: { entries: ids } })).excerpt;
      } catch (reason) {
        if (reason instanceof ApiError && reason.status === 400 && /is read, made or turned off/.test(reason.message)) {
          throw new Error("This session's host can't share chosen messages by link yet: its owner updates its connector (npx pikibun@latest connect).");
        }
        throw reason;
      }
      stopChoosing();
      const sheet = await shareSheet();
      const shown = sheet ? await sheet.show({ title: current().title, url: made.url }).catch(() => undefined) : undefined;
      if (shown?.action === "shared") { notice = `Link shared. Anyone who has it can view ${them}.`; return; }
      const copied = await writeClipboard(made.url).then(() => true, () => false);
      notice = copied ? `Link copied. Anyone who has it can view ${them}. Turn it off in the session's details.` : `Link created: ${made.url}`;
    }, () => notice);
  }

  const messageActions: MessageActions = entry => {
    const cut = rewindable(view()) && !readOnly() ? messageCut(entry) : undefined;
    if (!cut) return {};
    const busy = rewinding.busy();
    const mayFork = owner() || (canWrite() && view().memberForks === true);
    if (actualMode() === "ask") {
      const side = view().askForks === true && view().conversations.some(item => item.mode === "ask" && item.id === entry.conversationId);
      return side && mayFork ? { fork: { label: "Continue in a new session from here", disabled: busy, run: () => void fork(entry, cut.entryId, cut.before, undefined, true) } } : {};
    }
    return {
      ...(canWrite() ? { revert: { label: cut.before ? "Go back to before this message" : "Go back to this reply", disabled: busy, run: () => void revert(entry, cut.entryId, cut.before) } } : {}),
      ...(mayFork ? { fork: { label: "Fork a new session from here", disabled: busy, run: () => void fork(entry, cut.entryId, cut.before) } } : {}),
    };
  };

  async function revert(entry: EntryView, entryId: string, before: boolean) {
    if (working()) { void rewinding.run(async () => { throw new Error("Stop the session's work to go back to an earlier message."); }); return; }
    const confirmed = await confirm({
      title: before ? "Go back to before this message?" : "Go back to this reply?",
      message: `${before ? "This message and everything after it leave" : "Everything after this reply leaves"} the shared conversation, for everyone, and the agent continues from there.${before ? " The message goes back into your chat box, below anything typed there, to edit and send again." : ""} Only the conversation goes back: files, commits and pushes stay as they are.`,
      confirmLabel: "Go back", destructive: true,
    });
    if (!confirmed) return;
    void rewinding.run(async () => {
      await session().api(`/api/sessions/${segment(props.id)}/revert`, { method: "POST", body: { entryId } });
      if (before) restoreDraft(props.id, resendText(entry));
      props.live.refresh();
    });
  }

  async function fork(entry: EntryView, entryId: string, before: boolean, point = before ? "just before this message, which goes into its chat box" : "this reply", side = false) {
    const host = props.host();
    const hostOwner = host && host.ownerId !== user.id ? ` The host is ${host.ownerName}'s: it can access the new session, as it does this one.` : "";
    const confirmed = await confirm(side ? {
      title: "Continue in a new session?",
      message: `A new session of yours starts under this one, on the same host and model, with the shared conversation as it was when you asked and this side ask up to ${point}, visible to the workspace's members. Unlike a side ask, its agent can act: edit, run commands, commit and push. This session and its work stay as they are.${hostOwner} Like every new session, its worktree starts empty: its agent clones the workspace's repositories again, so only what was pushed is there.`,
      confirmLabel: "Start session",
    } : {
      title: "Fork a new session from here?",
      message: `A new session of yours starts on the same host and model with this conversation up to ${point}, visible to the workspace's members. This session stays as it is.${hostOwner} Like every new session, the fork's worktree starts empty: its agent clones the workspace's repositories again.`,
      confirmLabel: "Fork session",
    });
    if (!confirmed) return false;
    return rewinding.run(async () => {
      const result = await session().api<{ session: SessionRecord }>(`/api/sessions/${segment(props.id)}/fork`, { method: "POST", body: { entryId } });
      if (before) saveDraft(result.session.id, resendText(entry));
      props.openSession(result.session.id);
    });
  }

  const translations = createTranslations({ sessionId: props.id, allowed: () => view().translates === true && canWrite() && !readOnly(),
    models: () => props.host()?.models ?? [], openSettings: () => props.go({ name: "you", tab: "preferences" }) });

  const hostedCommands = computed(() => hostCommands(view().commands));
  const hostModels = () => (props.host()?.capabilities.chatOptions ? props.host()!.models : []);
  const chosenModel = () => findModel(props.host(), selection().model);
  const reasoningLevels = () => (autoChatOn() ? [] : offeredLevels(chosenModel()));
  const latestReply = () => [...entries()].reverse().find(entry => entry.role === "assistant" && copyText(entry).trim() !== "");
  const cloneRefusal = () => (!rewindable(view()) ? "This session's host can't fork sessions yet: update its connector (npx pikibun@latest connect)."
    : !owner() && !canWrite() ? "Forking someone else's session needs write permission on it."
    : !owner() && view().memberForks !== true ? "On this session's host only the session's owner can fork it, until its connector is updated."
    : undefined);
  const clonePoint = () => {
    if (readOnly() || cloneRefusal()) return undefined;
    const asks = new Set(view().conversations.filter(item => item.mode === "ask").map(item => item.id));
    return [...view().entries].reverse().find(entry => !(entry.conversationId && asks.has(entry.conversationId)) && messageCut(entry)?.before === false);
  };
  const offeredCommands = (): SlashCommandName[] => [
    ...(hostModels().length ? ["model" as const] : []),
    ...(reasoningLevels().length ? ["thinking" as const] : []),
    ...(props.manages() ? ["name" as const] : []),
    "new",
    ...(clonePoint() ? ["clone" as const] : []),
    ...(latestReply() ? ["copy" as const] : []),
    "session", "settings",
  ];
  const suggestCommands = (draft: string) => (parseSlashDraft(draft)
    ? slashSuggestions(draft, { commands: offeredCommands(), models: hostModels(), levels: reasoningLevels(), host: hostedCommands() }) : []);

  const talking = (run: () => void) => () => { props.onTalk(); run(); };
  const chatCommands = (): AppCommand[] => {
    const list: AppCommand[] = [];
    const add = (command: Omit<AppCommand, "scope">) => list.push({ ...command, scope: "session" });
    const refusal = current().status === "archived" ? "The session is archived" : readOnly() ? "The session is read-only"
      : !canWrite() && actualMode() === "write" ? "Directing the work needs write permission" : undefined;
    if (hostModels().length) {
      add({ id: "chat-model", title: "Model…", group: "Chat", icon: "sparkles", keywords: ["model"], disabled: refusal,
        hint: autoChatOn() ? "Auto" : chosenModel()?.name,
        input: { kind: "choice", placeholder: "Choose the model for your next messages",
          choices: () => hostModels().map(model => ({ value: `${model.provider}/${model.modelId}`, label: model.name, hint: `${model.provider}/${model.modelId}`,
            current: !autoChatOn() && chosenModel()?.provider === model.provider && chosenModel()?.modelId === model.modelId })),
          choose: value => {
            const model = hostModels().find(item => `${item.provider}/${item.modelId}` === value);
            if (!model) return;
            props.onTalk();
            autoChat.set(false);
            selection.set(selectModel(selection(), model));
            void commanding.run(async () => {}, `Model set to ${model.name}, from your next message.`);
          } } });
    }
    if (reasoningLevels().length || autoChatOn()) {
      add({ id: "chat-reasoning", title: "Reasoning…", group: "Chat", icon: "zap", keywords: ["thinking", "effort"],
        disabled: autoChatOn() ? "Auto picks the reasoning level for each message" : refusal,
        hint: autoChatOn() ? undefined : levelLabels[selection().thinkingLevel ?? "off"],
        input: { kind: "choice", placeholder: "Choose the reasoning level for your next messages",
          choices: () => reasoningLevels().map(level => ({ value: level, label: levelLabels[level], current: selection().thinkingLevel === level })),
          choose: value => {
            const level = reasoningLevels().find(item => item === value);
            if (!level) return;
            props.onTalk();
            selection.set({ ...selection(), thinkingLevel: level });
            void commanding.run(async () => {}, `Reasoning set to ${levelLabels[level]}, from your next message.`);
          } } });
    }
    if (canAsk()) {
      add(actualMode() === "ask"
        ? { id: "chat-shared", title: "Back to the conversation", group: "Chat", icon: "message", keywords: ["mode", "write", "side ask"], run: talking(() => mode.set("write")) }
        : { id: "chat-side-ask", title: "Side asks", group: "Chat", icon: "message-question", keywords: ["mode", "side ask", "question"], run: talking(() => mode.set("ask")) });
    }
    if (canWrite() && !readOnly()) {
      add({ id: "chat-stop", title: "Stop", group: "Chat", icon: "stop", keywords: ["cancel", "interrupt"],
        disabled: stopPending() ? "Already stopping" : !canStop() ? "Nothing is running" : undefined, run: talking(stop) });
    }
    add({ id: "chat-copy-reply", title: "Copy latest reply", group: "Chat", icon: "copy",
      disabled: latestReply() ? undefined : "The agent hasn't replied yet",
      run: talking(() => { const reply = latestReply(); if (reply) void copying.run(() => writeClipboard(copyText(reply)), "Reply copied"); }) });
    add({ id: "chat-share-messages", title: "Share messages…", group: "Sharing", icon: "share", keywords: ["select", "choose", "copy", "link", "excerpt"],
      disabled: choosing() ? "Already choosing messages" : choosable().length ? undefined : "There are no messages to share yet", run: talking(() => startChoosing()) });
    if (!readOnly() && (owner() || canWrite())) {
      add({ id: "chat-fork", title: "Fork from the latest reply", group: "Chat", icon: "git-fork", keywords: ["clone"],
        disabled: cloneRefusal() ?? (clonePoint() ? undefined : "The agent has no finished reply to fork from yet"),
        run: talking(() => { const reply = clonePoint(); if (reply) void fork(reply, reply.id, false, "the agent's latest finished reply"); }) });
    }
    const draft = content();
    const occupied = draft.trim() !== "" && !draft.startsWith("/") ? "The chat box has a message in it" : undefined;
    for (const item of slashSuggestions("/", { commands: offeredCommands(), models: hostModels(), levels: reasoningLevels(), host: hostedCommands() })) {
      add({ id: `slash-${item.key}`, title: item.label, group: "Slash commands", icon: "terminal", keywords: ["slash"], hint: refusal ?? occupied ?? item.hint,
        disabled: refusal ?? occupied, run: talking(() => content.set(item.draft)) });
    }
    return list;
  };
  useCommands(chatCommands, props.front);

  function runCommand(name: SlashCommandName, argument: string, sent: string) {
    copying.clear();
    withdrawNotice.set("");
    const refuse = (message: string) => void commanding.run(async () => { throw new Error(message); });
    const ran = (notice?: string) => {
      forgetSentDraft(props.id, sent);
      if (notice) void commanding.run(async () => {}, notice);
    };
    switch (name) {
      case "model": {
        const host = props.host();
        if (!host?.capabilities.chatOptions) return refuse(CONNECTOR_UPDATE_HINT);
        if (!host.models.length) return refuse(`${host.name} offers no models right now.`);
        const found = slashModel(host.models, argument);
        if ("error" in found) return refuse(found.error);
        autoChat.set(false);
        selection.set(selectModel(selection(), found.model));
        return ran(`Model set to ${found.model.name}, from your next message.`);
      }
      case "thinking": {
        if (autoChatOn()) return refuse("Auto picks the reasoning level for each message. To set it yourself, choose a model first, with /model.");
        const model = chosenModel();
        const levels = offeredLevels(model);
        if (!model || !levels.length) return refuse(model ? `${model.name} has no reasoning levels.` : "Choose a model first, with /model.");
        const level = slashLevel(levels, argument);
        if (!level) return refuse(`${argument ? `${model.name} has no "${argument}" reasoning level` : "Name a level after /thinking"}. It offers: ${levels.join(", ")}.`);
        selection.set({ ...selection(), thinkingLevel: level });
        return ran(`Reasoning set to ${levelLabels[level]}, from your next message.`);
      }
      case "name": {
        if (!props.manages()) return refuse("Only the session's owner, or the workspace's owner or an admin, can rename it.");
        if (!argument) { ran(); return props.onRename(); }
        if (argument.length > 200) return refuse("A session's title has at most 200 characters.");
        return void commanding.run(async () => {
          await session().api(`/api/sessions/${segment(props.id)}`, { method: "PATCH", body: { title: argument } });
          forgetSentDraft(props.id, sent);
          props.live.refresh();
          data.refreshSessions();
        }, "Session renamed");
      }
      case "new": ran(); return props.go({ name: "new", workspaceId: current().workspaceId });
      case "clone": {
        const reply = clonePoint();
        if (!reply) return refuse(cloneRefusal() ?? "The agent has no finished reply to fork from yet.");
        return void fork(reply, reply.id, false, "the agent's latest finished reply").then(forked => { if (forked) ran(); });
      }
      case "copy": {
        const reply = latestReply();
        if (!reply) return refuse("The agent hasn't replied yet.");
        return void copying.run(() => writeClipboard(copyText(reply)), "Reply copied").then(copied => { if (copied) ran(); });
      }
      case "session": ran(); return props.onDetails();
      case "settings": ran(); return props.go({ name: "you" });
    }
  }

  const draftHasSecret = () => Boolean(content().trim()) && redactSecrets(content()) !== content();
  const queueLabel = () => {
    const queued = activeQueue().length > 0 ? ` · ${activeQueue().length} queued` : "";
    return preparingRepositories(view()) ? `Preparing repositories…${queued}`
      : stopPending() ? `Stopping…${queued}`
      : view().busy ? `${view().sudo ? "Waiting for sudo's password" : view().activity === "waiting" ? "Waiting for a decision" : "Working"}…${queued}`
      : activeQueue().length ? `${activeQueue().length} queued` : "Idle";
  };
  const name = createUsername();
  const sideIndex = () => sideConversations().findIndex(item => item.id === conversationId());
  const hint = () => current().status === "archived" ? "Read-only · this session is archived"
    : current().frozen ? "Read-only · this session pinned its repositories when it started"
    : !permitted() ? "Read-only · submitting needs write permission"
    : actualMode() === "write" && !canWrite() ? "You can read this session and ask aside. Directing its work needs write permission"
    : actualMode() === "ask" ? "Read-only · anyone who can view this session can see side asks"
    : `Runs as ${view().owner.displayName}${view().owner.id === user.id ? " (you)" : ""}`;
  const runsAsYou = () => hint().startsWith("Runs as") && view().owner.id === user.id;
  const bottomInset = () => (platform.desktop ? 12 : Math.max(keyboardFrame().height, safeArea().bottom, 12));

  const statusShown = () => working() || activeQueue().length > 0 || queueOpen();
  const statusLine = () => usageStatus(view());
  const statusTone = () => (stopPending() ? "warning" : view().busy && view().activity === "waiting" ? "warning" : "running");

  return (
    <View style={{ flex: 1 }} captureKeys={props.docked() ? "none" : "text"}>
      <If when={actualMode() === "ask"}>
        <View testID="side-ask-bar" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4, paddingHorizontal: 16, paddingVertical: 6, borderBottomWidth: 1, borderColor: palette().border, backgroundColor: palette().hover }}>
          <Icon name="message-question" size={14} color={palette().muted} />
          <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, fontSize: text.small, color: palette().text }}>Asked aside: the agent answers and changes nothing</Text>
          <If when={sideConversations().length > 0}>
            <Picker<string> title="Side conversation" value={conversationId()} onSelect={value => conversationId.set(value)} placement="bottom"
              trigger={<Chip small testID="side-ask-pick" label={sideIndex() < 0 ? "All my side asks" : `Side ask ${sideIndex() + 1}`} />}
              options={[{ value: "", label: "All my side asks" }, ...sideConversations().map((conversation, index) => ({ value: conversation.id, label: `Side ask ${index + 1}`, hint: conversation.id.slice(0, 8) }))]} />
          </If>
          <Button small variant="outline" label="Back to the conversation" testID="side-ask-back" onPress={() => mode.set("write")} />
        </View>
      </If>
      <View style={{ flex: 1 }} onTouchStart={releaseChatBox}>
      <List each={entries()} keyExtractor={entry => entry.id} ref={list} style={{ flex: 1 }} contentStyle={{ paddingHorizontal: 20, paddingTop: 20, paddingBottom: 8 }}
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 80 }} testID="transcript"
        accessibilityLabel={actualMode() === "ask" ? "Side ask history" : "Shared session history"}
        scrollEventThrottle={100}
        onScroll={event => {
          const below = event.contentSize.height - event.offset.y - event.size.height;
          const up = below > 240;
          if (up !== untracked(scrolledUp)) scrolledUp.set(up);
          rememberScroll(below <= 80);
        }}
        onLoadMoreAtStart={() => { if (olderCount() > 0) loadEarlier(); }}
        header={() => (
          <If when={olderCount() > 0}>
            <View style={{ alignItems: "center", paddingBottom: 16 }}>
              <Button small variant="ghost" icon="chevron-up" busy={loadingOlder()} onPress={loadEarlier} label={`Show earlier messages (${olderCount()})`} testID="load-earlier" />
            </View>
          </If>
        )}
        empty={() => (
          <EmptyState title={actualMode() === "ask" ? "A question on the side" : "The conversation begins here"}>
            {actualMode() === "ask" ? "Ask about the work without changing it. Only you, and people who can view this session, see side asks." : "Messages, the agent's replies and its tool calls appear here."}
          </EmptyState>
        )}
        footer={() => <View style={{ width: "100%", maxWidth: 760, alignSelf: "center" }}>{props.pinned}</View>}>
        {entry => {
          const shown = () => (
            <TranscriptEntry entry={entry()} userId={user.id} imagesOf={imagesOf()} expanded={id => expanded().has(id)}
              onCopy={choosing() ? undefined : copyMessage} onShare={choosing() ? undefined : startChoosing} translations={choosing() ? undefined : translations} actions={choosing() ? undefined : messageActions}
              results={transcript().results.get(entry().id)} artifacts={sessionArtifacts(props.id)}
              toggle={id => expanded.update(set => { const next = new Set(set); if (!next.delete(id)) next.add(id); return next; })} />
          );
          const picked = () => chosen().has(entry().id);
          return (
            <View style={{ width: "100%", maxWidth: 760, alignSelf: "center" }}>
              <If when={choosing() && choosableEntry(entry())} else={shown()}>
                <BaseButton testID={`message-choose-${entry().id.replace(/[^\w-]/g, "-")}`} accessibilityLabel={picked() ? "Leave this message out" : "Choose this message"}
                  onPress={() => toggleChosen(entry().id)}
                  style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, marginHorizontal: -8, paddingHorizontal: 8, paddingTop: 8, borderRadius: radius.large,
                    backgroundColor: picked() ? palette().selection : "transparent" }}
                  hoverStyle={picked() ? undefined : { backgroundColor: palette().hover }}>
                  <View style={{ paddingTop: 2 }}>
                    <CheckControl label={picked() ? "Leave this message out" : "Choose this message"} checked={picked()} onChange={() => toggleChosen(entry().id)} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>{shown()}</View>
                </BaseButton>
              </If>
            </View>
          );
        }}
      </List>
      <If when={scrolledUp()}>
        <View style={{ position: "absolute", bottom: 12, left: 0, right: 0, alignItems: "center" }}>
          <BaseButton testID="jump-to-latest" accessibilityLabel="Jump to the latest message" onPress={jumpToLatest}
            style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: palette().borderStrong,
              backgroundColor: palette().surfaceRaised }}
            hoverStyle={{ backgroundColor: palette().hoverStrong }} activeStyle={{ opacity: 0.8 }}>
            <Icon name="arrow-down" size={16} color={palette().text} />
          </BaseButton>
        </View>
      </If>
      </View>
      {props.dock}
      <View style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: bottomInset(), backgroundColor: palette().background }}>
        <View style={{ gap: 6, width: "100%", maxWidth: 800, alignSelf: "center" }}>
          <If when={statusShown() || statusLine()}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4, minHeight: 26 }}>
              <If when={statusShown()}>
                <BaseButton testID="queue-line" accessibilityLabel={`${queueLabel()}, ${queueOpen() ? "hide details" : "show details"}`} onPress={() => queueOpen.update(open => !open)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0, paddingHorizontal: 8, height: 26, borderRadius: radius.pill,
                    backgroundColor: palette().tones[statusTone()].background }}
                  hoverStyle={{ opacity: 0.85 }}>
                  <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: palette().tones[statusTone()].text }} />
                  <Text style={{ fontSize: text.caption, color: palette().tones[statusTone()].text }}>{queueLabel()}</Text>
                  <Icon name={queueOpen() ? "chevron-up" : "chevron-down"} size={12} color={palette().tones[statusTone()].text} />
                </BaseButton>
              </If>
              <If when={statusLine()}>
                {line => <Text testID="usage-line" accessibilityLabel={line().label}
                  style={{ marginLeft: "auto", flexShrink: 0, maxWidth: "100%", numberOfLines: 1, fontSize: text.caption, color: palette().muted }}>{line().text}</Text>}
              </If>
            </View>
          </If>
          <If when={queueOpen()}>
            <View style={{ gap: 6, padding: 12, borderRadius: radius.large, borderWidth: 1, borderColor: palette().border, backgroundColor: palette().surface }}>
              <Small>Submissions run one at a time; side asks start at once, beside them. Permissions are checked again before work runs. You can leave this screen: accepted work continues while the host is online and authorized.</Small>
              <If when={props.live.error()}><Small>This is the last received queue view; live host status is not confirmed.</Small></If>
              <If when={receipt()}>
                {last => <Small>{`Last receipt ${last().submissionId} · ${last().status}${last().queuePosition !== undefined ? ` · queue position ${last().queuePosition}` : ""}`}</Small>}
              </If>
              <Each of={activeQueue()} key={item => item.submissionId}>
                {(item, index) => (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    <View style={{ flex: 1, minWidth: 200 }}>
                      <Small>{`${index() + 1}. ${item().mode === "ask" ? "Read-only side ask" : "Shared submission"} · ${item().status} · by ${name(item().actorId, true)} · receipt ${item().submissionId}`}</Small>
                    </View>
                    <If when={editable().some(candidate => candidate.submissionId === item().submissionId)}>
                      <Button testID="queue-edit" small variant="outline" icon="pencil" label="Edit" disabled={withdrawing.busy() || submission.busy() || editBlocked()}
                        onPress={() => edit(item().submissionId)} />
                    </If>
                  </View>
                )}
              </Each>
              <If when={editable().length > 0 && editBlocked()}>
                <Small>Remove the images from your chat box to edit a queued message there.</Small>
              </If>
              <Each of={recentSubmissions()} key={item => item.submissionId}>
                {item => <Small>{`${item().status} · ${item().mode === "ask" ? "Side ask" : "Shared submission"} · by ${name(item().actorId, true)} · receipt ${item().submissionId}`}</Small>}
              </Each>
              <View style={{ flexDirection: "row" }}><Button small icon="refresh" label="Refresh queue" onPress={props.live.refresh} /></View>
            </View>
          </If>
          <If when={choosing()}>
            <View testID="message-selection" style={{ gap: 8, padding: 12, borderRadius: radius.large, borderWidth: 1, borderColor: palette().border, backgroundColor: palette().surface }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <Text testID="message-selection-count" style={{ fontSize: text.body, color: palette().text }}>
                  {chosenEntries().length === 0 ? "Choose messages to share" : chosenEntries().length === 1 ? "1 message chosen" : `${chosenEntries().length} messages chosen`}
                </Text>
                <View style={{ flex: 1 }} />
                <Button small variant="ghost" testID="message-selection-all" label={allChosen() ? "Choose none" : "Choose all"} disabled={!choosable().length || sharing.busy()}
                  onPress={() => chosen.set(allChosen() ? new Set() : new Set(choosable().map(entry => entry.id)))} />
                <Button small variant="outline" icon="copy" testID="message-selection-copy" label="Copy" disabled={!chosenEntries().length || sharing.busy()} onPress={copyChosen} />
                <If when={owner()}>
                  <Button small variant="primary" icon="link" testID="message-selection-link" label="Share link" busy={sharing.busy()}
                    disabled={!chosenEntries().length || Boolean(linkRefusal())} onPress={() => void shareChosen()} />
                </If>
                <Button small variant="ghost" testID="message-selection-cancel" label="Cancel" disabled={sharing.busy()} onPress={stopChoosing} />
              </View>
              <Small>{linkRefusal() ?? "Anyone with the link sees only the messages you choose, with the agent's tool calls under them, read-only, without signing in."}</Small>
            </View>
          </If>
          <If when={!choosing()}>
          <SuggestedReplies replies={suggested()} testID="suggested-replies" disabled={submission.busy()} onPick={reply => void submit(false, reply)} />
          <Composer value={content()} onChange={value => content.set(value)} onSubmit={() => void submit()} busy={submission.busy()} disabled={!permitted()}
            onStop={canStop() ? stop : undefined} stopping={stopping.busy()} attachments={attachments}
            onRecall={permitted() && editable().length > 0 && !editBlocked() ? recall : undefined} suggestions={suggestCommands}
            placeholder={!permitted() ? "Read-only" : editable().length && !editBlocked() ? (platform.desktop ? "Press ↑ to edit your queued message" : "Edit your queued message from the queue above")
              : asks() ? "Ask without changing anything" : "Message the agent, or / for commands"}
            sendLabel={asks() ? "Ask aside" : "Submit to session"}
            aside={permitted() && !asks() && canAsk() ? { label: "Ask aside", testID: "composer-aside", onPress: askAside } : undefined}
            hint={hint()}
            phoneHint={runsAsYou() ? "" : undefined}
            tools={
              <If when={canAsk() || permitted()}>
                <If when={actualMode() === "write" && sideConversations().length > 0}>
                  <Chip testID="composer-side-asks" dense={phoneWidth()} icon="message-question" label={sideConversations().length === 1 ? "1 side ask" : `${sideConversations().length} side asks`} expanded={false}
                    onPress={() => { conversationId.set(""); mode.set("ask"); }} />
                </If>
                <If when={permitted()}>
                  <ChatOptionsBar host={props.host()} value={selection()} onChange={value => selection.set(value)}
                    auto={autoMode.enabled() ? { selected: autoChat(), chosen: autoChosen(), perMessage: true,
                      hint: "A model on this session's host judges each message and picks the model and reasoning for it, as Anthropic's model guide suggests",
                      onSelect: () => autoChat.set(true), onLeave: () => autoChat.set(false) } : undefined} />
                </If>
              </If>
            } />
          </If>
          <If when={draftHasSecret() && !choosing()}>
            <Small testID="draft-secret" tone="warning">{`This message looks like it holds a secret. Everyone, you included, sees it as ${REDACTED} in the transcript, but the agent and its host receive it as typed.`}</Small>
          </If>
          <Feedback error={submission.error() || stopping.error() || withdrawing.error() || rewinding.error() || copying.error() || commanding.error() || sharing.error()}
            notice={withdrawNotice() || rewinding.notice() || copying.notice() || commanding.notice() || sharing.notice()} />
        </View>
      </View>
    </View>
  );
}

function UnavailableConversation(props: { id: string; session: SessionRecord; error: string; recovered: () => void }) {
  const { user } = untracked(session);
  const content = createDraft(props.id);
  let request: { content: string; id: string } | null = null;
  const action = createAction();
  const failed = () => props.session.status === "error" || props.session.status === "provisioning";
  const canRestart = () => failed() && props.session.ownerId === user.id && Boolean(props.session.permissions?.includes("manage"));
  const canWrite = () => Boolean(props.session.permissions?.includes("write"));
  function send() {
    const sent = content();
    if (request?.content !== sent) request = { content: sent, id: randomId() };
    const requestId = request.id;
    void action.run(async () => {
      const { api } = session();
      await api(`/api/sessions/${segment(props.id)}/restart`, { method: "POST" });
      try {
        await api<SubmitResult>(`/api/sessions/${segment(props.id)}/submit`, { method: "POST", body: { content: sent, requestId } });
      } catch (reason) {
        saveDraft(props.id, sent);
        props.recovered();
        throw reason;
      }
      request = null;
      forgetSentDraft(props.id, sent);
      props.recovered();
    });
  }
  const title = () => props.session.status === "error" ? "This session didn't start" : props.session.status === "provisioning" ? "This session is still starting" : "This session can't be reached";
  const body = () => canRestart() ? "Send a message to start it again on its host. Your message runs once it's ready."
    : failed() ? "Only the session owner can start it again."
    : canWrite() ? "Messages can be sent once the host is back online."
    : "The conversation appears once the host is back online.";
  return (
    <>
      <Scroll style={{ flex: 1 }} contentStyle={{ flexGrow: 1 }}>
        <EmptyState title={title()}>{body()}</EmptyState>
        <If when={failed() && props.error}>
          <Small center>{props.error}</Small>
        </If>
      </Scroll>
      <View style={{ gap: 8, paddingHorizontal: 16, paddingTop: 8, paddingBottom: platform.desktop ? 12 : Math.max(keyboardFrame().height, safeArea().bottom, 12), width: "100%", maxWidth: 800, alignSelf: "center" }}>
        <Composer value={content()} onChange={value => content.set(value)} onSubmit={send} busy={action.busy()} disabled={!canRestart()}
          placeholder={canRestart() ? "Message the agent to start the session again" : "Message the agent"}
          sendLabel={canRestart() ? "Restart and send" : "Sending is unavailable"}
          hint={action.busy() ? "Starting the session and preparing repositories..." : canRestart() ? "Restarts the session, then sends" : failed() ? "Only the owner can restart this session" : canWrite() ? "Waiting for the host" : "Read-only — submitting needs write permission"} />
        <Feedback error={action.error()} />
      </View>
    </>
  );
}
