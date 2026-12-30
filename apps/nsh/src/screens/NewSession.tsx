import { computed, effect, Scroll, signal, Text, untracked, View, type JSX } from "nsh";
import { Switch } from "nsh/base";
import {
  autoChatOptionsBody, canCreateSessions, chatOptionsBody, effectiveLevel, fallbackTitle, findModel, levelLabels, preferredSelection, segment, type ChatSelection, type ConnectorInfo, type ModelDefinition,
  type SessionRecord, type Workspace, type WorkspaceRepositoryList,
} from "../shared";
import { hostDirectoryRule, validHostDirectory } from "../../../../packages/shared/src/host-directory";
import { SMALL_CONTEXT_WINDOW } from "../../../../packages/shared/src/connector";
import { chooseAgentRun, type WorkspaceAgentList } from "../../../../packages/shared/src/workspace-agents";
import { ChatOptionsBar } from "../components/ChatOptionsBar";
import { HostDirectoryPicker } from "../components/HostDirectoryPicker";
import { Checkbox, TextField } from "../form";
import { Composer } from "../components/Composer";
import { NewWorkspaceSheet } from "../components/NewWorkspaceSheet";
import { RoomHint } from "../components/RoomHint";
import { createConnections, hostAsking, HostDetails, UnsandboxedHost } from "../hosts";
import { agentHosts } from "../lib/agent-hosts";
import { useAppData, type AutoPreference } from "../lib/app-data";
import { createAutoMode } from "../lib/auto-mode";
import { createAttachments, createFileOptions, encodeImages, handOverAttachments, imagesUnavailable, withFilesNote } from "../lib/attachments";
import { session } from "../lib/auth";
import { createDraft, forgetSentDraft, newSessionDraftId, saveDraft } from "../lib/drafts";
import { formatTokens, modelWindow, randomId } from "../lib/format";
import type { PageRoute } from "../lib/page";
import { createAction, createResource } from "../lib/resource";
import { thisComputerDevices } from "../lib/this-computer";
import { control, palette, radius, text, weight } from "../theme";
import { Logo } from "../logo";
import { Banner, Button, Chip, EmptyState, Feedback, IconButton, Loading, Note, Picker, Small } from "../ui";

function deriveTitle(content: string, fallback: string): string {
  return fallbackTitle(content) || fallback;
}

const sameModel = (a: { provider: string; modelId: string }, b: { provider: string; modelId: string }) => a.provider === b.provider && a.modelId === b.modelId;

function Frame(props: { home?: boolean; children?: JSX.Element }) {
  return (
    <If when={props.home}
      else={
        <Scroll style={{ flex: 1 }} contentStyle={{ flexGrow: 1, paddingHorizontal: 20, paddingVertical: 24 }}>
          <View style={{ gap: 12, width: "100%", maxWidth: 720, alignSelf: "center" }}>{props.children}</View>
        </Scroll>
      }>
      <View testID="new-work" style={{ gap: 10 }}>{props.children}</View>
    </If>
  );
}

export function NewSessionForm(props: { onStarted: (sessionId: string, unsent: boolean) => void; openSession: (sessionId: string) => void; workspaceId?: string; home?: boolean; go?: (route: PageRoute) => void }) {
  const data = useAppData();
  const workspaces = () => data.workspaces().filter(item => canCreateSessions(item.role));
  const chosen = signal(props.workspaceId ?? "");
  const workspace = () => workspaces().find(item => item.id === (chosen() || data.lastWorkspaceId())) ?? workspaces()[0];
  const creating = signal(false);
  const workspacePicker = (current: Workspace) => (
    <Picker<string> title="Workspace" value={current.id} onSelect={value => chosen.set(value)} placement="bottom"
      trigger={<Chip small testID="new-workspace" icon="users" label={current.name} disabled={workspaces().length < 2} />}
      options={workspaces().map(item => ({ value: item.id, label: item.name, hint: item.role, icon: "users" }))} />
  );
  return (
    <If when={!data.workspacesLoading()} else={<Loading />}>
      <If when={!data.workspacesError()}
        else={
          <View style={{ padding: 20 }}>
            <Banner tone="danger" title="Unable to load workspaces" actions={<Button small variant="outline" label="Retry" onPress={data.refreshWorkspaces} />}>{data.workspacesError()}</Banner>
          </View>
        }>
        <If when={workspace()}
          else={
            <If when={data.workspaces().length > 0}
              else={
                <Frame home={props.home}>
                  <View style={{ gap: 14, paddingVertical: 48, width: "100%", maxWidth: 520, alignSelf: "center", alignItems: "center" }}>
                    <Logo size={40} />
                    <Text role="header" style={{ fontSize: text.heading, fontWeight: weight.semibold, color: palette().text, textAlign: "center" }}>Welcome to Pikibun</Text>
                    <Text style={{ fontSize: text.reading, lineHeight: 22, color: palette().muted, textAlign: "center" }}>
                      Create a workspace for your team, add a repository and pair a host to start your first session.
                    </Text>
                    <Button testID="home-new-workspace" variant="primary" large label="New workspace" onPress={() => creating.set(true)} />
                    <Small center>Joining a team? Open the invite link an owner or admin shared, or ask them to add you with your User ID from Settings.</Small>
                  </View>
                  <NewWorkspaceSheet open={creating()} onClose={() => creating.set(false)} created={created => chosen.set(created.id)} />
                </Frame>
              }>
              <EmptyState title="Viewer only">You're a viewer in every workspace you belong to, so you can follow their shared sessions but not start one. Ask a workspace owner or admin for the member role.</EmptyState>
            </If>
          }>
          {current => (
            <Each of={[current()]} key={item => item.id}>
              {item => <Form workspace={item()} onStarted={props.onStarted} openSession={props.openSession} home={props.home} workspacePicker={workspacePicker(item())} go={props.go} />}
            </Each>
          )}
        </If>
      </If>
    </If>
  );
}

function Form(props: { workspace: Workspace; onStarted: (sessionId: string, unsent: boolean) => void; openSession: (sessionId: string) => void; home?: boolean; workspacePicker: JSX.Element; go?: (route: PageRoute) => void }) {
  const { user } = untracked(session);
  const data = useAppData();
  const workspacePath = `/api/workspaces/${segment(props.workspace.id)}`;
  let modelsAsking: () => boolean = () => false;
  const models = createResource<{ models: ModelDefinition[]; asking?: string[] }>(() => `${workspacePath}/models`, () => (modelsAsking() ? 2_000 : 10_000), {
    kept: true,
    complete: value => !value.asking?.length,
    merge: (next, previous) => (next.asking?.length
      ? { ...next, models: [...next.models, ...previous.models.filter(model => model.connectorId !== undefined && next.asking!.includes(model.connectorId) && !next.models.some(item => item.id === model.id))] }
      : next),
  });
  modelsAsking = computed(() => Boolean(models.data()?.asking?.length));
  const connections = createConnections(() => `${workspacePath}/connectors`);
  const repos = createResource<WorkspaceRepositoryList>(() => `${workspacePath}/repositories`);
  const extensionHosts = createResource<{ extensions: { source: string; enabled: boolean }[]; hosts: { id: string; availability?: Record<string, { status: string }> }[] }>(
    () => (props.workspace.personal ? null : `${workspacePath}/extensions`), 30_000);
  const agentList = createResource<WorkspaceAgentList>(() => (props.workspace.personal ? null : `${workspacePath}/agents`), 30_000);
  const agentName = signal("");
  const agents = () => agentList.data()?.agents ?? [];
  const agent = () => agents().find(item => item.name === agentName());
  const choice = signal("");
  const draftId = newSessionDraftId(props.workspace.id);
  const content = createDraft(draftId);
  const trustedHost = signal("");
  const onHost = signal<boolean | null>(null);
  const personal = () => props.workspace.personal === true;
  const action = createAction();
  const startedSession = signal<{ id: string; title: string } | null>(null);

  const modelList = () => models.data()?.models;
  const connectors = () => connections.data()?.connectors;
  const repositories = () => repos.data()?.repositories ?? null;
  const repositoriesRequired = () => repos.data()?.required ?? true;
  const pickedRepositories = signal<Record<string, string>>({});
  const pickRepository = (id: string, on: boolean) => pickedRepositories.update(current => {
    const next = { ...current };
    if (on) next[id] = next[id] ?? ""; else delete next[id];
    return next;
  });
  const startRepositories = () => Object.entries(pickedRepositories()).filter(([id]) => (repositories() ?? []).some(repository => repository.id === id))
    .map(([id, ref]) => ({ id, ...(ref.trim() ? { ref: ref.trim() } : {}) }));
  const refError = () => (startRepositories().some(item => item.ref && !/^(?![-/])(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/.test(item.ref)) ? "A branch, tag or commit is letters, digits, dots, dashes, underscores and slashes." : "");
  const hosts = computed(() => {
    const offering = new Set([...(modelList() ?? []).map(model => model.connectorId), ...(models.data()?.asking ?? [])]);
    return (connectors() ?? []).filter(host => offering.has(host.id) && !host.revokedAt)
      .sort((a, b) => Number(b.ownerId === user.id) - Number(a.ownerId === user.id));
  });
  const thisComputerHost = () => { const ids = personal() ? thisComputerDevices() : []; return ids.length ? hosts().find(item => ids.includes(item.id) && item.online) : undefined; };
  const manualHost = () => hosts().find(item => item.id === choice()) ?? thisComputerHost()
    ?? hosts().find(item => item.id === data.lastChat()?.connectorId && !hostAsking(item))
    ?? hosts().find(item => item.online) ?? hosts().find(item => !hostAsking(item)) ?? hosts()[0];
  const autoMode = createAutoMode(() => props.workspace.id);
  const autoPick = signal<AutoPreference | null>(null);
  const autoModel = () => !agent() && autoMode.enabled() && (autoPick() ?? data.lastAuto()).model;
  const setAuto = (model: boolean) => { const value = { host: false, model }; autoPick.set(value); data.rememberAuto(value); };
  const agentChoice = computed(() => { const current = agent(); return current ? chooseAgentRun(current, agentHosts(connectors() ?? [], data.sessions(), user.id)) : undefined; });
  const agentRun = () => { const chosen = agentChoice(); return chosen && "host" in chosen ? chosen : undefined; };
  const host = () => (agent() ? hosts().find(item => item.id === agentRun()?.host) : manualHost());
  const hostModel = (wanted?: { provider: string; modelId: string }) => {
    const current = host();
    return wanted && current && current.models.some(item => sameModel(item, wanted)) ? modelList()?.find(item => item.connectorId === current.id && sameModel(item, wanted)) : undefined;
  };
  const chat = signal<{ key: string; value: ChatSelection } | null>(null);
  const manualSelection = (): ChatSelection => {
    const current = host();
    const picked = chat();
    return current && picked?.key === current.id ? picked.value
      : preferredSelection(current, data.lastChat(), current?.models.map(item => hostModel(item)).find(Boolean), item => Boolean(hostModel(item)));
  };
  const selection = (): ChatSelection => {
    if (!agent()) return manualSelection();
    const run = agentRun();
    return run ? { model: { provider: run.provider, modelId: run.modelId }, thinkingLevel: run.thinkingLevel, access: "auto" } : { access: "auto" };
  };
  const changeSelection = (value: ChatSelection) => {
    if (agent()) return;
    const current = host();
    if (current) chat.set({ key: current.id, value });
  };
  const model = () => hostModel(selection().model);
  const foreign = () => Boolean(host() && host()!.ownerId !== user.id);
  const availableModel = () => Boolean(model() && host()?.models.some(item => sameModel(item, model()!)));
  const available = () => {
    const current = host();
    return Boolean(current?.online && !current.revokedAt && availableModel() && (current.ownerId === user.id || current.workspaceIds.includes(props.workspace.id)));
  };
  const sourceCount = () => { const list = repos.data(); return list ? list.sources ?? list.repositories.length : 0; };
  const repositoriesReady = () => repos.waits() || Boolean(repositories() && !repos.error() && !repos.loading() && (sourceCount() || !repositoriesRequired()));
  const trusted = () => !foreign() || Boolean(host() && trustedHost() === host()!.id);
  const hostSessions = () => Boolean(host()?.hostSessions);
  const runOnHost = () => hostSessions() && (personal() || (onHost() ?? (data.environmentChosen(host()?.id) ?? (foreign() ? "sandbox" : "host")) === "host"));
  const hostDirectory = signal("");
  const choosesDirectory = () => runOnHost() && host()?.capabilities.hostDirectories === true;
  const directory = () => (choosesDirectory() ? hostDirectory().trim() : "");
  const browsesDirectories = () => choosesDirectory() && host()?.capabilities.hostDirectoryBrowser === true && host()?.online === true;
  const browsing = signal(false);
  const directoryError = () => (directory() && !validHostDirectory(directory()) ? `The working directory is ${hostDirectoryRule}.` : "");
  const canStart = () => Boolean(model() && host() && available() && repositoriesReady() && trusted() && !directoryError() && !refError() && !action.busy());
  const attachments = createAttachments({ imagesUnavailable: () => imagesUnavailable(host()), fileOptions: createFileOptions(() => props.workspace.id, host) });
  let trustKey: string | undefined;
  effect(() => {
    const key = JSON.stringify([host()?.id ?? null, host()?.ownerId ?? null, (repositories() ?? []).map(repository => repository.id)]);
    if (trustKey !== undefined && key !== trustKey) trustedHost.set("");
    trustKey = key;
  });
  let environmentHost: string | null | undefined;
  effect(() => {
    const id = host()?.id ?? null;
    if (environmentHost !== undefined && id !== environmentHost) onHost.set(null);
    environmentHost = id;
  });

  async function start() {
    const current = host();
    const picked = model();
    if (!canStart() || !picked || !current) return;
    const typed = content();
    const message = typed.trim();
    const pasted = untracked(attachments.images);
    const attached = untracked(attachments.files);
    const chosenByAuto = autoModel() && current.capabilities.chatOptions === true;
    const options = chosenByAuto ? autoChatOptionsBody(current, selection(), "submit") : chatOptionsBody(current, selection(), "submit");
    const hostEnvironment = runOnHost();
    const chosenDirectory = hostEnvironment ? directory() : "";
    const started = agent()?.name;
    startedSession.set(null);
    void action.run(async () => {
      const { api } = session();
      const images = await encodeImages(pasted);
      const result = await api<{ session: SessionRecord }>("/api/sessions", { method: "POST", body: {
        workspaceId: props.workspace.id, modelId: picked.id, title: deriveTitle(typed, picked.name), generateTitle: true,
        ...(foreign() ? { trustedConnectorId: current.id } : {}), ...(hostEnvironment ? { hostEnvironment: true } : {}),
        ...(chosenDirectory ? { hostDirectory: chosenDirectory } : {}), ...(startRepositories().length ? { repositories: startRepositories() } : {}),
        ...(started ? { agent: started } : {}),
      } });
      const sessionId = result.session.id;
      data.setLastWorkspaceId(props.workspace.id);
      if (!chosenByAuto && !started) data.rememberChat(current, selection());
      let unsent = false;
      if (message || images.length || attached.length) {
        try {
          const note = await attachments.upload(sessionId, attached);
          await api(`/api/sessions/${segment(sessionId)}/submit`, { method: "POST", body: {
            content: withFilesNote(message, note), requestId: randomId(), ...(options ? { options } : {}), ...(images.length ? { images } : {}),
          } });
        } catch {
          unsent = true;
          saveDraft(sessionId, message);
          handOverAttachments(sessionId, pasted, attached);
        }
      }
      forgetSentDraft(draftId, typed);
      attachments.sent(pasted, attached);
      data.refreshSessions();
      if (!unsent) startedSession.set({ id: sessionId, title: result.session.title });
      props.onStarted(sessionId, unsent);
    });
  }

  const loading = () => models.loading() || connections.loading();
  const refreshHost = () => <Button small variant="outline" label="Refresh host status" onPress={connections.refresh} />;
  const settings = (route: PageRoute, label: string, testID: string) => (props.go ? <Button testID={testID} small variant="outline" label={label} onPress={() => props.go!(route)} /> : undefined);
  const workspacePage = { name: "workspace", workspaceId: props.workspace.id } as const;
  const hostState = (item: ConnectorInfo) => item.revokedAt ? "Revoked" : hostAsking(item) ? "Checking" : !item.online ? "Offline" : item.capabilities.unsandboxed ? "Unsandboxed"
    : !item.capabilities.sandbox ? "Sandbox unverified" : "Online";
  const blocking = (): { tone: "danger" | "warning" | "info"; title: string; text: string; retry?: () => void; refresh?: boolean; trust?: ConnectorInfo; action?: JSX.Element } | null => {
    if (repos.error() && !repos.waits()) return { tone: "warning", title: "Unable to load sources", text: repos.error(), retry: repos.refresh };
    if (repositories() && !sourceCount() && repositoriesRequired()) {
      return { tone: "warning", title: "No sources in this workspace", text: "Sessions need at least one source, such as a repository or a Notion page. Workspace owners and admins add them in workspace settings.",
        action: settings({ ...workspacePage, tab: "tools", part: "sources" }, "Add a source", "new-add-source") };
    }
    if (models.error()) return { tone: "danger", title: "Unable to load models", text: models.error(), retry: models.refresh };
    if (connections.error()) return { tone: "warning", title: "Unable to check host", text: connections.error(), refresh: true };
    if (loading() || !modelList() || !connectors()) return null;
    if (!hosts().length) {
      return { tone: "info", title: "No host takes sessions from you here yet", text: "Enrol a host of your own as one of your devices, or ask a member to share theirs with this workspace under Machines, and an owner or admin to accept it.",
        action: settings({ name: "machines" }, "Machines", "new-pair-host") };
    }
    const chosen = agentChoice();
    if (chosen && !("host" in chosen)) {
      return chosen.checking ? { tone: "info", title: `Checking where @${agentName()} can run`, text: "A host it runs on hasn't answered yet. It is asked again every two seconds." }
        : { tone: "warning", title: `@${agentName()} can't run now`, text: `${chosen.lacks.join(". ")}. Its choices are under the workspace's Agents.`, refresh: true };
    }
    const current = host();
    if (!current) return null;
    if (hostAsking(current)) {
      return { tone: "info", title: `Checking ${current.name}`, text: `${current.name} hasn't answered yet. It is asked again every two seconds, and its models show once it answers.` };
    }
    if (!model()) return { tone: "warning", title: `No model on ${current.name}`, text: `${current.name} offers no model you can use in this workspace.`, refresh: true };
    if (!availableModel()) return { tone: "warning", title: "Model no longer offered", text: `This model is no longer offered by ${current.name}. Ask the host owner to restore it; no substitute will be chosen.`, refresh: true };
    if (!available()) return { tone: "warning", title: `${current.name} is unavailable`, text: current.revokedAt ? "This host was revoked." : !current.online ? "It must reconnect before work can run." : "This host isn't shared with this workspace.", refresh: true };
    if (foreign()) return { tone: "warning", title: `Hosted by ${current.ownerName}`, text: "", trust: current };
    if (repos.waits()) return { tone: "info", title: "The session starts with an empty worktree", text: repos.error() };
    return null;
  };

  const missingOnHost = () => {
    const current = host();
    const found = extensionHosts.data();
    const availability = current ? found?.hosts.find(item => item.id === current.id)?.availability : undefined;
    if (!availability) return [];
    return found!.extensions.filter(item => item.enabled && ["missing", "other-version"].includes(availability[item.source]?.status ?? "")).map(item => item.source);
  };

  const smallWindow = () => {
    if (autoModel() || !available()) return undefined;
    const offered = findModel(host(), selection().model);
    return offered?.contextWindow !== undefined && offered.contextWindow < SMALL_CONTEXT_WINDOW ? offered : undefined;
  };

  const hostLabel = () => {
    const current = host();
    return current ? current.name : loading() ? "Loading…" : "No host";
  };
  const hostPicker = () => (
    <Picker<string> title="Host" value={host()?.id} onSelect={value => choice.set(value)} placement="bottom"
      trigger={<Chip small testID="new-host" icon="monitor" label={hostLabel()} disabled={Boolean(agent()) || hosts().length < 2 || action.busy()}
        tone={host() && !host()!.online ? "warning" : undefined} />}
      options={hosts().map(item => ({ value: item.id, label: item.name, icon: "monitor" as const, hint: `${item.ownerId === user.id ? "Your host" : `${item.ownerName}'s host`} · ${hostState(item)}` }))} />
  );
  const agentPicker = () => (
    <Picker<string> title="Agent" value={agent()?.name ?? ""} onSelect={value => agentName.set(value)} placement="bottom"
      trigger={<Chip small testID="new-agent" icon="sparkles" label={agent() ? `@${agent()!.name}` : "No agent"} disabled={action.busy()} />}
      options={[{ value: "", label: "No agent", hint: "You choose the host, the model and the reasoning" },
        ...agents().map(item => ({ value: item.name, label: `@${item.name}`, icon: "sparkles" as const, hint: item.description || undefined }))]} />
  );
  const agentModel = () => {
    const offered = findModel(host(), selection().model);
    const level = effectiveLevel(offered, selection().thinkingLevel);
    return offered ? `${offered.name}${level && level !== "off" ? ` · ${levelLabels[level]}` : ""}` : "";
  };
  const autoModelOption = () => (autoMode.enabled() ? {
    selected: autoModel(), perMessage: true,
    hint: "A model on the host judges each message and picks the model and reasoning for it, as Anthropic's model guide suggests",
    onSelect: () => setAuto(true),
    onLeave: () => setAuto(false),
  } : undefined);
  const environmentPicker = () => (
    <Picker<"sandbox" | "host"> title="Where it runs" value={runOnHost() ? "host" : "sandbox"} placement="bottom"
      onSelect={value => { onHost.set(value === "host"); const current = host(); if (current) data.rememberEnvironment(current.id, value === "host", foreign()); }}
      trigger={<Chip small testID="new-environment" icon={runOnHost() ? "server" : "shield"} label={runOnHost() ? "On host" : "Sandbox"} disabled={action.busy()} />}
      options={[
        { value: "host", label: "On this host", icon: "server", hint: `No sandbox: runs on ${host()?.name ?? "the host"} as its user, with its files, credentials and network` },
        { value: "sandbox", label: "Sandbox", icon: "shield", hint: "Isolated, with the workspace's network access. For code or pages you don't trust" },
      ]} />
  );

  const trustSwitch = (trustHost: ConnectorInfo) => (
    <Switch testID="new-trust" checked={trustedHost() === trustHost.id} disabled={action.busy()}
      onChange={event => trustedHost.set(event.checked ? trustHost.id : "")}
      style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 }}
      trackClass="w-10 h-6 rounded-full bg-muted checked:bg-primary" thumbClass="w-5 h-5 m-0.5 rounded-full bg-background checked:translate-x-4">
      <Text style={{ flex: 1, minWidth: 0, fontSize: text.small, lineHeight: 19, color: palette().text }}>
        {`I trust ${trustHost.ownerName}'s host (${trustHost.name}) to process this session's prompts and repository files, including private repository snapshots; its operator can read them. Repository access uses my GitHub identity, not the host owner's or a workspace admin's. I remain the session owner.`}
      </Text>
    </Switch>
  );
  const repositoryCount = () => { const count = repositories()?.length ?? 0; return count ? count === 1 ? "1 repository" : `${count} repositories` : ""; };
  const showDetails = signal(false);
  const showStart = signal(!untracked(() => props.home));
  const startsFrom = () => {
    const picked = startRepositories().length;
    return directory() || (picked ? picked === 1 ? "1 repository" : `${picked} repositories` : choosesDirectory() ? repositoryCount() ? "Repositories or a folder" : "A folder" : repositoryCount());
  };

  return (
    <Frame home={props.home}>
        <If when={!props.home}>
          <Text role="header" style={{ fontSize: 22, fontWeight: weight.semibold, color: palette().text, paddingBottom: 10 }}>What should we work on?</Text>
        </If>
        <Composer testID="new-message" sendTestID="new-start" value={content()} onChange={value => content.set(value)} onSubmit={() => void start()}
          busy={action.busy()} ready={canStart()} minHeight={props.home ? 44 : 72} sendLabel="Start session" attachments={attachments}
          placeholder="Describe a task, or start without one"
          hint=""
          tools={<If when={agent()} else={<ChatOptionsBar host={host()} value={selection()} onChange={changeSelection} auto={autoModelOption()} />}>
            <Text testID="new-agent-model" style={{ fontSize: text.small, color: palette().muted, paddingHorizontal: 8, numberOfLines: 1 }}>{agentModel()}</Text>
          </If>} />
        <View testID="new-context" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", rowGap: 4, columnGap: 2, paddingHorizontal: 4 }}>
          {props.workspacePicker}
          <If when={agents().length}>{agentPicker()}</If>
          {hostPicker()}
          <If when={hostSessions() && !personal()}>{environmentPicker()}</If>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 2, marginLeft: "auto" }}>
            <If when={props.home ? startsFrom() : ""}
              else={<If when={repositoryCount()}>{count => <Text style={{ fontSize: text.small, color: palette().faint, paddingHorizontal: 8 }}>{count()}</Text>}</If>}>
              {label => <Chip small testID="new-start-from" icon="folder" label={label()} expanded={showStart()} onPress={() => showStart.update(open => !open)} />}
            </If>
            <If when={host()}>
              <Chip small testID="new-host-details" label="Host details" expanded={showDetails()} onPress={() => showDetails.update(open => !open)} />
            </If>
            <If when={props.go && !personal()}>
              <IconButton testID="new-workspace-settings" icon="settings" label="Workspace settings" size={control.xsmall} onPress={() => props.go!({ ...workspacePage, tab: "settings" })} />
            </If>
          </View>
        </View>
        <If when={showStart() && (repositories() ?? []).length > 0}>
          <View testID="new-repositories" style={{ gap: 4, paddingHorizontal: 4 }}>
            <Small>Clone before the first message (optional): the session starts on these, at the branch, tag or commit you name</Small>
            <Each of={repositories() ?? []} key={repository => repository.id}>
              {repository => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Checkbox label={repository().fullName} testID={`new-repository-${repository().id}`} checked={pickedRepositories()[repository().id] !== undefined}
                    disabled={action.busy()} onChange={on => pickRepository(repository().id, on)} />
                  <If when={pickedRepositories()[repository().id] !== undefined}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <TextField compact monospace testID={`new-repository-ref-${repository().id}`} value={pickedRepositories()[repository().id] ?? ""} disabled={action.busy()} maxLength={200}
                        accessibilityLabel={`Branch, tag or commit of ${repository().fullName}`} placeholder="Branch, tag or commit (optional)"
                        onChange={value => pickedRepositories.update(current => ({ ...current, [repository().id]: value }))} />
                    </View>
                  </If>
                </View>
              )}
            </Each>
            <If when={refError()}>{error => <Text role="alert" style={{ fontSize: text.caption, color: palette().tones.danger.text }}>{error()}</Text>}</If>
          </View>
        </If>
        <If when={showStart() && choosesDirectory()}>
          <View testID="new-host-directory" style={{ gap: 4, paddingHorizontal: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <TextField compact monospace testID="new-host-directory-input" value={hostDirectory()} onChange={value => hostDirectory.set(value)} disabled={action.busy()}
                  maxLength={1024} accessibilityLabel="Working directory on the host"
                  placeholder={`Working directory on ${host()?.name ?? "the host"} (optional), such as ~/projects/app`} />
              </View>
              <If when={browsesDirectories()}>
                <Button testID="new-host-directory-browse" small variant="outline" icon="folder" label="Browse" disabled={action.busy()} onPress={() => browsing.set(true)} />
              </If>
            </View>
            <If when={browsing() && browsesDirectories() ? host() : undefined}>
              {current => (
                <HostDirectoryPicker host={current()} start={directory()} onClose={() => browsing.set(false)}
                  onChoose={path => { hostDirectory.set(path); browsing.set(false); }} />
              )}
            </If>
            <If when={directoryError()} else={<Small>{directory() ? "The session works in this directory of the host, with the files already in it" : "Left empty, the session works in a new, empty directory of its own"}</Small>}>
              {error => <Text role="alert" style={{ fontSize: text.caption, color: palette().tones.danger.text }}>{error()}</Text>}
            </If>
          </View>
        </If>
        <If when={showDetails() && !action.busy() ? host() : undefined}>
          {current => (
            <View testID="new-host-details-panel" style={{ gap: 10, padding: 16, borderWidth: 1, borderColor: palette().border, borderRadius: radius.large }}>
              <Note>{`${current().name}: ${hostState(current())} · ${foreign() ? `Hosted by ${current().ownerName}` : "Your host"}, ${current().workspaceIds.includes(props.workspace.id) ? "shared with this workspace" : "private"}${model() ? ` · ${model()!.name}` : ""}.`}</Note>
              <HostDetails connector={current()} />
            </View>
          )}
        </If>
        <If when={blocking()}>
          {alert => (
            <Banner tone={alert().tone} title={alert().title}
              actions={alert().trust ? trustSwitch(alert().trust!) : alert().retry ? <Button small variant="outline" label="Retry" onPress={alert().retry!} /> : alert().refresh ? refreshHost() : alert().action}>
              {alert().trust ? undefined : <Text>{alert().text}</Text>}
            </Banner>
          )}
        </If>
        <If when={!blocking() ? smallWindow() : undefined}>
          {small => (
            <Banner testID="new-small-window" tone="warning" title={`${small().name} has a small context window`}>
              <Text>{`${modelWindow(small())}. A session's instructions and tools take a good part of that before any work, so its conversation compacts often and a long task may lose track or fail. For anything beyond a short task, pick a model with at least ${formatTokens(SMALL_CONTEXT_WINDOW)} tokens.`}</Text>
            </Banner>
          )}
        </If>
        <If when={!blocking() && missingOnHost().length ? missingOnHost() : null}>
          {missing => (
            <Banner testID="new-missing-extensions" tone="warning" title={`${host()?.name ?? "This host"} lacks ${missing().length === 1 ? "an extension" : `${missing().length} extensions`} of this workspace`}
              actions={settings({ ...workspacePage, tab: "tools", part: "extensions" }, "Extensions", "new-missing-extensions-settings")}>
              <Text>{`${missing().join(", ")}: a session started there runs without ${missing().length === 1 ? "it" : "them"} until the host's owner installs ${missing().length === 1 ? "it" : "them"} from the workspace's Extensions, or with pikibun extensions on the host, or updates its connector for Pikibun's own.`}</Text>
            </Banner>
          )}
        </If>
        <If when={foreign() && !action.busy() ? host() : undefined}>{current => <UnsandboxedHost connector={current()} />}</If>
        <Feedback error={action.error()} />
        <If when={props.home ? startedSession() : null}>
          {item => (
            <Banner testID="new-started" tone="success" title="Session started"
              actions={<Button testID="new-started-open" small variant="outline" label="Open session" onPress={() => { const { id } = item(); startedSession.set(null); props.openSession(id); }} />}>
              <Text>{item().title}</Text>
            </Banner>
          )}
        </If>
        <If when={props.home}><RoomHint workspace={props.workspace} go={props.go} /></If>
        <If when={action.busy()}>
          <Small>Resolving repository commits and downloading snapshots to the Pi host's private session cache. The agent starts once every repository is ready.</Small>
        </If>
    </Frame>
  );
}
