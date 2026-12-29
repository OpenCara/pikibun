import { effect, signal, Text, untracked, View, type JSX } from "nsh";
import { assignableWorkspaceRoles, type AssignableWorkspaceRole, type UserProfile, type WorkspaceRole } from "../../../../packages/shared/src/types";
import { adminManagedRoles } from "../../../../packages/shared/src/policy";
import {
  gitProviderHasForge, gitProviderNames, repositoryLimits, repositoryUrlHost, repositoryUrlOnHost, type GitAccount, type ProviderRepository, type ProviderRepositoryList, type WorkspaceRepository,
  type WorkspaceRepositoryList,
} from "../../../../packages/shared/src/repositories";
import type { WorkspaceSourceList } from "../../../../packages/shared/src/sources";
import type { WorkspaceConnection } from "../../../../packages/shared/src/workspace-connections";
import { defaultWorkspacePreset, workspacePreset, workspacePresets, type WorkspacePreset } from "../../../../packages/shared/src/workspace-presets";
import {
  canCreateSessions, memberPerson, segment, shortId, toldText, username, type MeshHost, type MeshMember, type MeshTold, type MeshWorkspace, type Workspace, type WorkspaceMember,
} from "../shared";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import { forgetTab, workspaceTabs, type WorkspaceTab } from "../lib/settings-tabs";
import { createAction, createResource } from "../lib/resource";
import { createConnections } from "../hosts";
import { Icon } from "../icons";
import { palette, text, weight, type Tone } from "../theme";
import { Checkbox, Field, Select, TextField } from "../form";
import {
  Badge, Banner, Button, CardBody, confirm, CopyButton, CopyField, DropdownMenu, EmptyState, Feedback, FormSheet, IdentityBadge, Note, ResourceState, Row, Section, Segmented, Small, StatusDot,
} from "../ui";
import type { ConsoleJoinRequest, ConsoleJoinRequests, ConsoleNetwork, ConsoleNetworkDevice } from "../../../../packages/shared/src/mesh-console";
import type { PeerState } from "../../../../packages/shared/src/mesh-peers";
import { meshLinkSummary } from "../../../../packages/shared/src/mesh-network";
import { NewWorkspaceSheet } from "../components/NewWorkspaceSheet";
import { NotInBrowser, refusal } from "../components/NotInBrowser";
import { Card, gitAccountLabel, GroupTitle } from "./accounts";
import { AdvancedSettings, SectionPage, type SectionProps } from "./parts";
import { createTab, TabbedPage } from "./tabs";
import { CodeCard } from "./Profile";
import { parseMeshLink } from "../lib/mesh";
import { exportText, saveExport, savedText } from "../lib/exports";
import { WorkspaceDatabaseHomeSection } from "./workspace-database-home";
import { WorkspaceExtensions } from "./workspace-extensions";
import { WorkspaceAgents } from "./workspace-agents";
import { WorkspaceRoom } from "./workspace-room";
import { WorkspaceAutoModels } from "./workspace-auto-models";
import { WorkspaceMcpServers } from "./workspace-mcp-servers";
import { WorkspaceSchedules } from "./workspace-schedules";
import { ToolGroups } from "./workspace-tool-groups";
import { BuildCaches } from "./workspace-build-caches";
import { AttachmentSettings, CacheWarmingSettings, ChildSessionSettings, GitHubReachSettings, NetworkAccess, PackingSettings, TranscriptSettings } from "./workspace-options";
import { WorkspaceMemorySettings } from "./workspace-memory";
import { WorkspaceRelaysSection } from "./workspace-relays";
import {
  connectionLabel, createWorkspaceConnections, DocumentSources, gitConnectionFor, gitProviderLabel, PushAccess, ReadAsControl, WorkspaceConnections,
} from "./workspace-sources";

const roleLabel: Record<WorkspaceRole, string> = { owner: "Owner", admin: "Admin", collaborator: "Collaborator", member: "Member", viewer: "Viewer" };
const roleHint: Record<AssignableWorkspaceRole, string> = {
  admin: "Collaborator, and manages the workspace: members, models, repositories and settings",
  collaborator: "Starts sessions, and sends messages to any session shared with the workspace",
  member: "Starts sessions, and follows other shared sessions read-only unless granted more",
  viewer: "Follows shared sessions read-only, and can't start sessions",
};
const workspaceRole = (workspace: Workspace, user: UserProfile): WorkspaceRole => (workspace.ownerId === user.id ? "owner" : workspace.role ?? "member");
const assignableRoles = (owner: boolean): AssignableWorkspaceRole[] => assignableWorkspaceRoles.filter(item => owner || adminManagedRoles.includes(item));

export function Workspaces(props: SectionProps) {
  const data = useAppData();
  const creating = signal(false);
  const joining = signal(false);
  const listed = () => data.workspaces().filter(item => !item.personal);
  const workspace = () => listed().find(item => item.id === props.id);
  effect(() => { if (!props.id) forgetTab("workspaces"); });
  const sheet = <NewWorkspaceSheet open={creating()} onClose={() => creating.set(false)} created={created => props.go({ name: "new", workspaceId: created.id })} />;
  const error = <Banner tone="danger" title="Unable to load workspaces" actions={<Button small variant="outline" label="Try again" onPress={data.refreshWorkspaces} />}>{data.workspacesError()}</Banner>;
  const back = () => (
    <View style={{ flexDirection: "row", marginLeft: -8 }}>
      <Button small variant="ghost" icon="chevron-left" label="Workspaces" testID="workspaces-back" onPress={() => props.go({ name: "settings", section: "workspaces" })} />
    </View>
  );
  return (
    <If when={!props.id}
      else={
        <If when={workspace()}
          else={
            <SectionPage testID="settings-workspaces">
              {back()}
              <If when={!data.workspacesLoading()} else={<Small>Loading…</Small>}><If when={data.workspacesError()} else={<EmptyState title="Workspace not found" />}>{error}</If></If>
            </SectionPage>
          }>
          <Each of={[props.id!]} key={id => id}>{() => <WorkspaceDetail workspace={workspace()!} workspaceOf={workspace} others={() => listed().filter(item => item.id !== props.id)} go={props.go} back={back()} />}</Each>
        </If>
      }>
      <SectionPage testID="settings-workspaces">
        <If when={!(data.workspacesLoading() && !data.workspaces().length)} else={<Small>Loading…</Small>}>
          <If when={!(data.workspacesError() && !data.workspaces().length)} else={error}>
            <If when={listed().length > 0}
              else={<EmptyState title="No workspaces yet" action={<>
                <Button variant="primary" icon="plus" label="New workspace" testID="new-workspace" onPress={() => creating.set(true)} />
                <Button variant="outline" icon="key" label="Join by a code" testID="join-workspace-open" onPress={() => joining.set(true)} />
              </>} />}>
              <Section title="Workspaces" info="A shared home for your people and sessions. Each is a log that every member's devices keep: its members, their roles, its name and its settings."
                action={<>
                  <Button small variant="outline" icon="key" label="Join by a code" testID="join-workspace-open" onPress={() => joining.set(true)} />
                  <Button small variant="outline" icon="plus" label="New workspace" testID="new-workspace" onPress={() => creating.set(true)} />
                </>}>
                <Each of={listed()} key={item => item.id}>
                  {item => (
                    <Row testID={`workspace-${item().id}`} leading={<IdentityBadge name={item().name} id={item().id} />} title={item().name}
                      hint={roleLabel[workspaceRole(item(), session().user)]} chevron onPress={() => props.go({ name: "settings", section: "workspaces", id: item().id })} />
                  )}
                </Each>
              </Section>
            </If>
          </If>
        </If>
        <JoinSheet open={joining()} close={() => joining.set(false)} go={props.go} />
        {sheet}
      </SectionPage>
    </If>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function WorkspaceDetail(props: { workspace: Workspace; workspaceOf: () => Workspace | undefined; others: () => Workspace[]; go: SectionProps["go"]; back: JSX.Element }) {
  const workspace = () => props.workspaceOf() ?? props.workspace;
  const user = () => session().user;
  const role = () => workspaceRole(workspace(), user());
  const admin = () => role() === "owner" || role() === "admin";
  const tab = createTab<WorkspaceTab>("workspaces", () => workspace().id, workspaceTabs);
  const repositories = createResource<WorkspaceRepositoryList>(() => `/api/workspaces/${segment(workspace().id)}/repositories`);
  const sources = createResource<WorkspaceSourceList>(() => `/api/workspaces/${segment(workspace().id)}/sources`);
  const connections = createWorkspaceConnections(() => workspace().id);
  const sourcesChanged = () => { repositories.refresh(); sources.refresh(); connections.refresh(); };
  const sourceCount = () => (repositories.data() ? repositories.data()!.sources ?? repositories.data()!.repositories.length : null);
  const overview = () => (
    <>
      <General workspace={workspace()} admin={admin()} role={role()} />
      <If when={canCreateSessions(role())}><Setup workspace={workspace()} admin={admin()} sourceCount={sourceCount()} go={props.go} addSource={() => tab.set("sources")} /></If>
      <WorkspaceRoom workspace={workspace()} go={props.go} />
      <Members workspace={workspace()} admin={admin()} owner={role() === "owner"} />
      <Leaving workspace={workspace()} go={props.go} />
      <AdvancedSettings testID="workspace-overview-advanced" items={admin() ? ["Presets", "Data export"] : ["Data export"]}>
        <If when={admin()}><Presets workspace={workspace()} /></If>
        <WorkspaceExport workspace={workspace()} />
      </AdvancedSettings>
    </>
  );
  const sourcesTab = () => (
    <>
      <Repositories workspace={workspace()} admin={admin()} repositories={repositories.data()?.repositories ?? null} sourceCount={sourceCount()}
        loading={repositories.loading() && !repositories.data()} error={repositories.error()} refresh={repositories.refresh}
        connections={connections.data()?.connections ?? null} changed={sourcesChanged} go={props.go} />
      <DocumentSources workspaceId={workspace().id} workspaceName={workspace().name} admin={admin()} sources={sources.data()?.sources ?? null}
        loading={sources.loading() && !sources.data()} error={sources.error()} refresh={sources.refresh} connections={connections.data()?.connections ?? null}
        changed={sourcesChanged} go={props.go} />
      <AdvancedSettings testID="workspace-sources-advanced" items={["Connections", "Push access"]}>
        <WorkspaceConnections workspaceId={workspace().id} admin={admin()} connections={connections.data()?.connections ?? null}
          loading={connections.loading()} error={connections.error()} refresh={connections.refresh} changed={sourcesChanged} />
        <PushAccess workspace={workspace()} admin={admin()} />
      </AdvancedSettings>
    </>
  );
  const agents = () => (
    <>
      <WorkspaceAgents workspace={workspace()} />
      <NetworkAccess workspace={workspace()} admin={admin()} />
      <GitHubReachSettings workspace={workspace()} />
      <WorkspaceMemorySettings workspace={workspace()} />
      <WorkspaceAutoModels workspace={workspace()} />
      <AdvancedSettings testID="workspace-agents-advanced" items={["Sub-task sessions"]}>
        <ChildSessionSettings workspace={workspace()} admin={admin()} />
      </AdvancedSettings>
    </>
  );
  const tools = () => (
    <>
      <WorkspaceExtensions workspace={workspace()} />
      <WorkspaceMcpServers workspace={workspace()} go={props.go} />
      <AdvancedSettings testID="workspace-tools-advanced" items={["Tool groups"]}>
        <ToolGroups workspace={workspace()} owner={role() === "owner"} />
      </AdvancedSettings>
    </>
  );
  const sessions = () => (
    <>
      <WorkspaceSchedules workspace={workspace()} go={props.go} />
      <TranscriptSettings workspace={workspace()} admin={admin()} />
      <WorkspaceDatabaseHomeSection workspace={workspace()} />
      <AdvancedSettings testID="workspace-sessions-advanced" items={["Attachments", "Prompt cache", "Build caches", "Archived sessions"]}>
        <AttachmentSettings workspace={workspace()} admin={admin()} />
        <CacheWarmingSettings workspace={workspace()} admin={admin()} />
        <BuildCaches workspace={workspace()} />
        <PackingSettings workspace={workspace()} admin={admin()} />
      </AdvancedSettings>
    </>
  );
  const network = () => (
    <>
      <NetworkSection workspace={workspace()} owner={role() === "owner"} />
      <AdvancedSettings testID="workspace-network-advanced" items={["Relays"]}>
        <WorkspaceRelaysSection workspace={workspace()} />
      </AdvancedSettings>
    </>
  );
  const pages: Record<WorkspaceTab, () => JSX.Element> = { overview, sources: sourcesTab, agents, tools, sessions, network };
  const switchTo = (id: string) => props.go({ name: "settings", section: "workspaces", id, ...(tab() !== "overview" ? { tab: tab() } : {}) });
  const header = (
    <>
      {props.back}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <IdentityBadge name={workspace().name} id={workspace().id} />
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Text role="header" testID="workspace-title" style={{ flexShrink: 1, minWidth: 0, numberOfLines: 1, fontSize: text.reading, fontWeight: weight.medium, color: palette().text }}>{workspace().name}</Text>
          <If when={props.others().length}>
            <DropdownMenu label="Switch workspace" icon="chevron-down" testID="workspace-switch"
              items={props.others().map(other => ({ label: other.name, testID: `workspace-switch-${other.id}`, onSelect: () => switchTo(other.id) }))} />
          </If>
        </View>
        <If when={canCreateSessions(role())}>
          <Button small variant="outline" icon="plus" label="New session" testID="workspace-new-session" onPress={() => props.go({ name: "new", workspaceId: workspace().id })} />
        </If>
      </View>
    </>
  );
  return <TabbedPage tab={tab} tabs={workspaceTabs} pages={pages} prefix="workspace" testID="settings-workspaces" header={header} />;
}

function WorkspaceExport(props: { workspace: Workspace }) {
  const action = createAction();
  const saved = signal("");
  const run = () => void action.run(async () => {
    const made = await session().api<{ export: unknown; name: string }>(`/api/workspaces/${segment(props.workspace.id)}/export`);
    saved.set(savedText(await saveExport(made.name, exportText(made.export))));
  }, () => saved());
  return (
    <Section title="Data export" testID="workspace-export" info={<View style={{ gap: 8 }}>
      <Note>Saves this workspace as one JSON file, made on this device: its members and their roles and devices, its settings, what its members offer it and the answers, the history of its log, and the sessions each of its members' hosts lists, as this device keeps and reaches them now.</Note>
      <Note>A host that is off is named in it with no sessions. A session's conversation is in that session's own export. Nothing in it is a secret, and every member reads all of it already.</Note>
      <Note>pikibun mesh import founds a new workspace from it, with its settings and extensions: members join that one by a code each.</Note>
    </View>}>
      <Row leading={<Icon name="archive" size={16} color={palette().muted} />} title="Workspace data" hint={action.busy() ? "Asking its hosts…" : "JSON, without secrets"}
        trailing={<Button small variant="outline" label="Export" testID="workspace-export-button" disabled={action.busy()} onPress={run} />} />
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </Section>
  );
}

function General(props: { workspace: Workspace; admin: boolean; role: WorkspaceRole }) {
  const data = useAppData();
  const action = createAction();
  const renaming = signal(false);
  const name = signal("");
  const open = () => { action.clear(); name.set(props.workspace.name); renaming.set(true); };
  async function rename() {
    const next = name().trim();
    if (action.busy() || !props.admin || !next) return;
    if (next === props.workspace.name) { renaming.set(false); return; }
    const saved = await action.run(async () => {
      await session().api<{ workspace: Workspace }>(`/api/workspaces/${segment(props.workspace.id)}`, { method: "PATCH", body: { name: next } });
      data.refreshWorkspaces();
    }, "Workspace renamed");
    if (saved) renaming.set(false);
  }
  return (
    <Section title="General">
      <Row title="Name" trailing={<>
        <Text style={{ fontSize: text.body, color: palette().muted, textAlign: "right" }}>{props.workspace.name}</Text>
        <If when={props.admin}>
          <Button small variant="outline" icon="pencil" label="Rename" testID="workspace-rename" disabled={action.busy()} onPress={open} />
        </If>
      </>} />
      <Row title="Your role" trailing={<Badge tone={props.admin ? "success" : "neutral"}>{roleLabel[props.role]}</Badge>} />
      <If when={!renaming() && action.notice()}><CardBody><Feedback notice={action.notice()} /></CardBody></If>
      <FormSheet open={renaming()} title="Rename workspace" onClose={() => { if (!action.busy()) renaming.set(false); }} testID="rename-workspace-sheet"
        footer={<>
          <Button label="Cancel" disabled={action.busy()} onPress={() => renaming.set(false)} />
          <Button testID="workspace-rename-save" variant="primary" label={action.busy() ? "Saving…" : "Rename"} disabled={action.busy() || !name().trim()}
            onPress={() => void rename()} />
        </>}>
        <Field label="Name" hint="Everyone in the workspace sees the new name">
          <TextField testID="workspace-rename-name" value={name()} onChange={value => name.set(value)} maxLength={120} autoFocus onSubmit={() => void rename()} />
        </Field>
        <Feedback error={action.error()} />
      </FormSheet>
    </Section>
  );
}

function Presets(props: { workspace: Workspace }) {
  const action = createAction();
  async function apply(id: WorkspacePreset) {
    const preset = workspacePreset(id);
    if (action.busy()) return;
    if (!await confirm({ title: `Apply ${preset.title} to ${props.workspace.name}?`, confirmLabel: "Apply preset", destructive: id !== defaultWorkspacePreset,
      message: `${preset.summary}.\n\nThis sets the workspace's network access and your own GitHub reach, turns on the preset's extensions${id === "open" ? "" : id === "balanced" ? " and turns off third-party packages" : " and turns off every other extension"}. Other members' GitHub reach, and every other setting, stay as they are. Sessions pick it up within a minute.` })) return;
    void action.run(async () => {
      await session().api(`/api/workspaces/${segment(props.workspace.id)}/preset`, { method: "POST", body: { preset: id } });
    }, `${preset.title} applied. See Agents for the network access, GitHub reach and extensions it set.`);
  }
  return (
    <Section title="Presets" testID="workspace-presets" info={<View style={{ gap: 8 }}>
      <Note>A preset sets the settings that decide what agents here can use and reach, in one step: network access, your own GitHub reach and which of the default extensions are on. A new workspace starts as Open unless another is chosen when it is created.</Note>
      <Note>Applying one changes those settings now and nothing else: change any of them afterwards under Agents. Each member's GitHub reach is their own, so a preset sets only yours.</Note>
    </View>}>
      <Each of={workspacePresets.map(id => workspacePreset(id))} key={preset => preset.id}>
        {preset => (
          <Row title={`${preset().title}${preset().id === defaultWorkspacePreset ? " (recommended)" : ""}`} hint={preset().summary}
            trailing={<Button small variant="outline" label="Apply" testID={`workspace-preset-${preset().id}`} disabled={action.busy()} onPress={() => void apply(preset().id)} />} />
        )}
      </Each>
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </Section>
  );
}

function Setup(props: { workspace: Workspace; admin: boolean; sourceCount: number | null; go: SectionProps["go"]; addSource: () => void }) {
  const data = useAppData();
  const { user } = untracked(session);
  const connectors = createConnections(() => `/api/workspaces/${segment(props.workspace.id)}/connectors`);
  const steps = () => [
    { label: "Add a source", done: (props.sourceCount ?? 0) > 0, hint: props.admin ? undefined : "An owner or admin does this", go: props.admin ? props.addSource : undefined },
    { label: "Pair a host", done: (connectors.data()?.connectors ?? []).some(connector => !connector.revokedAt && connector.online && (connector.ownerId === user.id || connector.workspaceIds.includes(props.workspace.id))),
      go: () => props.go({ name: "settings", section: "hosts" }) },
    { label: "Start a session", done: data.sessions().some(item => item.workspaceId === props.workspace.id), go: () => props.go({ name: "new", workspaceId: props.workspace.id }) },
  ];
  const known = () => props.sourceCount !== null && Boolean(connectors.data()) && !data.sessionsLoading();
  return (
    <If when={known() && !steps().every(step => step.done)}>
      <Section title="Setup" testID="workspace-setup" action={<Small>{`${steps().filter(step => step.done).length} / ${steps().length}`}</Small>}>
        <Each of={steps()} key={step => step.label}>
          {step => (
            <Row leading={<StatusDot tone={step().done ? "success" : "neutral"} label={step().done ? "Done" : "To do"} />} title={step().label} hint={step().done ? undefined : step().hint}
              chevron={!step().done && Boolean(step().go)} onPress={!step().done ? step().go : undefined} />
          )}
        </Each>
      </Section>
    </If>
  );
}

const workspaceAccountPrefix = "workspace:";
function connectionAccount(connection: WorkspaceConnection): GitAccount {
  return { id: `${workspaceAccountPrefix}${connection.id}`, provider: connection.provider as GitAccount["provider"], host: connection.host,
    organization: connection.organization, login: connection.name, createdAt: connection.createdAt };
}

function Repositories(props: {
  workspace: Workspace; admin: boolean; repositories: WorkspaceRepository[] | null; sourceCount: number | null; loading: boolean; error: string; refresh: () => void;
  connections: WorkspaceConnection[] | null; changed: () => void; go: SectionProps["go"];
}) {
  const action = createAction();
  const refused = props.admin ? refusal("gitAccounts") : undefined;
  const accounts = createResource<{ accounts: GitAccount[] }>(() => (props.admin && !refused ? "/api/git/accounts" : null));
  const picking = signal(false);
  const gitConnections = () => props.connections?.filter(item => item.family === "git") ?? [];
  const canAdd = () => props.admin && Boolean(accounts.data()?.accounts.length || gitConnections().length);
  async function remove(repository: WorkspaceRepository) {
    if (action.busy() || !props.admin) return;
    const last = props.sourceCount === 1;
    if (!await confirm({ title: "Remove repository", confirmLabel: "Remove", destructive: true,
      message: `Remove ${repository.fullName} from ${props.workspace.name}? Existing sessions keep their pinned snapshots.${last ? " With no sources, new sessions, pairing and sharing will be disabled until an owner or admin adds a source." : " This changes new sessions only."}` })) return;
    void action.run(async () => {
      await session().api(`/api/workspaces/${segment(props.workspace.id)}/repositories/${segment(repository.id)}`, { method: "DELETE" });
      props.refresh();
    }, "Repository removed. Existing sessions keep their pinned snapshots.");
  }
  const put = (repository: WorkspaceRepository, what: string, body: Record<string, unknown>, notice: string) => {
    if (action.busy() || !props.admin) return;
    void action.run(async () => {
      await session().api(`/api/workspaces/${segment(props.workspace.id)}/repositories/${segment(repository.id)}/${what}`, { method: "PUT", body });
      props.refresh();
    }, notice);
  };
  return (
    <Section bare title="Sources" testID="workspace-sources" info={<View style={{ gap: 8 }}>
      <Note>What this workspace's sessions work on: Git repositories, which agents clone, and documents (Notion, Google Drive, Dropbox, OneDrive, Feishu/Lark, Tencent Docs), which agents read. Every session in the workspace gets every source, and reads each with its owner's own accounts.</Note>
      <If when={!props.admin}><Note>Only workspace owners and admins can add or remove sources.</Note></If>
      <Note>Changes apply at once, in running sessions too: a removed source can no longer be read, nor a removed repository pushed. To change a ref, remove and re-add the repository.</Note>
      <Note>Git LFS is off by default, and clones check out LFS pointer files. Turned on, sessions download the repository's LFS files with their owner's own account, where the host has git-lfs installed.</Note>
      <Note>{`Each session starts with an empty worktree, and its agent clones the workspace repositories it needs with Git, through the session's egress proxy: reads use the session owner's access and pushes go only to the session's own branches.`}</Note>
    </View>}>
      <View style={{ gap: 8 }}>
        <GroupTitle action={canAdd() ? <Button small variant="outline" icon="plus" label="Add repository" testID="add-repository"
          disabled={props.loading || Boolean(props.error) || action.busy()} onPress={() => picking.set(true)} /> : undefined}>Git repositories</GroupTitle>
        <Card>
          <ResourceState inline loading={props.loading} error={props.error} retry={props.refresh}>
            <If when={props.repositories?.length}
              else={<CardBody><Small>{props.admin ? "No repositories yet" : "No repositories yet. Ask a workspace owner or admin to bind one"}</Small></CardBody>}>
              <Each of={props.repositories ?? []} key={repository => repository.id}>
                {repository => (
                  <Row title={repository().fullName} hint={`${gitProviderLabel(repository().provider, repository().host)} · ${repository().ref}`} trailing={<>
                    <Checkbox label="Agent pushes to the default branch" checked={!repository().forbidDefaultBranchPush} disabled={!props.admin || action.busy()}
                      onChange={allow => put(repository(), "push-policy", { forbidDefaultBranch: !allow }, "Push policy saved.")} />
                    <Checkbox label="Git LFS" checked={repository().lfs} disabled={!props.admin || action.busy()}
                      onChange={enabled => put(repository(), "lfs", { enabled }, enabled ? "Git LFS turned on. New clones download LFS files." : "Git LFS turned off. Clones check out LFS pointer files.")} />
                    <If when={repository().provider !== "github"}>
                      <ReadAsControl workspaceId={props.workspace.id} sourceId={repository().id} title={repository().fullName} readAs={repository().readAs}
                        connection={gitConnectionFor(props.connections, repository())} admin={props.admin} action={action} changed={props.changed} />
                    </If>
                    <Badge>{repository().private ? "Private" : "Public"}</Badge>
                    <If when={props.admin}><Button small variant="outline" label="Remove" disabled={action.busy()} onPress={() => void remove(repository())} /></If>
                  </>} />
                )}
              </Each>
            </If>
          </ResourceState>
          <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
        </Card>
        <If when={refused && !gitConnections().length ? refused : undefined}>
          {reason => <Card><NotInBrowser testID="repositories-not-in-browser" title="Adding repositories with your Git accounts" reason={reason()} /></Card>}
        </If>
        <If when={props.admin && accounts.error()}>
          <Banner tone="danger" title="Unable to load Git accounts" actions={<Button small variant="outline" label="Try again" onPress={accounts.refresh} />}>{accounts.error()}</Banner>
        </If>
        <If when={props.admin && accounts.data() && !accounts.data()!.accounts.length && !gitConnections().length}>
          <Banner tone="warning" title="No Git accounts connected" actions={<Button small variant="outline" label="Open Accounts" onPress={() => props.go({ name: "settings", section: "profile", tab: "accounts" })} />}>
            Connect GitHub or add a Git account in Settings → Profile before choosing repositories.
          </Banner>
        </If>
      </View>
      <If when={canAdd()}>
        <RepositoryPicker open={picking()} workspace={props.workspace} accounts={[...(accounts.data()?.accounts ?? []), ...gitConnections().map(connectionAccount)]}
          repositories={props.repositories ?? []} disabled={props.loading || Boolean(props.error) || action.busy()} refresh={props.refresh} close={() => picking.set(false)} go={props.go} />
      </If>
    </Section>
  );
}

const urlExamples: Record<GitAccount["provider"], (host: string) => string> = {
  github: host => `https://${host}/owner/name`,
  "github-enterprise": host => `https://${host}/owner/name`,
  gitlab: host => `https://${host}/group/project`,
  bitbucket: host => `https://${host}/workspace/name`,
  "azure-devops": host => `https://${host}/organization/project/_git/name`,
  gitea: host => `https://${host}/owner/name`,
  git: host => `https://${host}/team/project.git`,
};
const explicitUrl = (value: string) => /^[a-z][a-z0-9+.-]*:\/\/|^[^\s@/:]+@[^\s/:]+:/i.test(value.trim());

function RepositoryPicker(props: { open: boolean; workspace: Workspace; accounts: GitAccount[]; repositories: WorkspaceRepository[]; disabled: boolean; refresh: () => void; close: () => void;
  go: SectionProps["go"] }) {
  const accountId = signal("");
  const mode = signal<"url" | "list">("url");
  const selectedId = signal("");
  const ref = signal("");
  const path = signal("");
  const found = signal<ProviderRepository | null>(null);
  const account = () => props.accounts.find(item => item.id === accountId()) ?? props.accounts[0];
  const forge = () => (account() ? gitProviderHasForge(account()!.provider) : false);
  const listed = () => forge() && mode() === "list";
  const isWorkspaceAccount = (item: GitAccount | undefined) => item?.id.startsWith(workspaceAccountPrefix) ?? false;
  const workspaceConnection = () => isWorkspaceAccount(account());
  const repositoriesPath = (current = account()) => {
    if (!current) return null;
    return isWorkspaceAccount(current)
      ? `/api/workspaces/${segment(props.workspace.id)}/connections/${segment(current.id.slice(workspaceAccountPrefix.length))}/repositories`
      : `/api/git/accounts/${segment(current.id)}/repositories`;
  };
  const lookup = createAction();
  const resource = createResource<ProviderRepositoryList>(() => (props.open && listed() ? repositoriesPath() : null));
  const action = createAction();
  const selected = () => (listed() ? resource.data()?.repositories.find(repository => repository.id === selectedId()) : found() ?? undefined);
  const alreadyBound = (repository: ProviderRepository) => props.repositories.some(binding => binding.provider === account()?.provider && binding.host === account()?.host
    && (binding.repositoryId === repository.id || binding.fullName.toLowerCase() === repository.fullName.toLowerCase()));
  const blocked = () => props.disabled || action.busy() || lookup.busy() || (listed() && (resource.loading() || Boolean(resource.error()))) || !account() || !selected()
    || alreadyBound(selected()!);
  const providerName = () => (account() ? gitProviderNames[account()!.provider] : "Git");
  const example = () => (account() ? urlExamples[account()!.provider](account()!.host) : "https://github.com/owner/name");
  const choose = (id: string) => { selectedId.set(id); ref.set(""); };
  const chooseAccount = (id: string) => { accountId.set(id); choose(""); path.set(""); found.set(null); lookup.clear(); };
  const chooseMode = (next: "url" | "list") => { mode.set(next); choose(""); found.set(null); lookup.clear(); };
  function accountFor(value: string): GitAccount | undefined {
    const current = account();
    if (!current || repositoryUrlOnHost(value, current.host) !== false) return current;
    const matches = props.accounts.filter(item => repositoryUrlOnHost(value, item.host));
    const match = matches.find(item => item.provider === current.provider && isWorkspaceAccount(item) === isWorkspaceAccount(current))
      ?? matches.find(item => !isWorkspaceAccount(item)) ?? matches[0];
    if (match) return match;
    if (explicitUrl(value)) {
      throw new Error(`No connected account reads ${repositoryUrlHost(value)}. Connect one in Settings → Profile, or ask an owner to add a workspace connection for it`);
    }
    return current;
  }
  function find() {
    const value = path().trim();
    if (!account() || lookup.busy() || !value) return;
    found.set(null); ref.set("");
    void lookup.run(async () => {
      const target = accountFor(value);
      if (target && target.id !== account()?.id) accountId.set(target.id);
      const result = await session().api<ProviderRepositoryList>(`${repositoriesPath(target)}?path=${encodeURIComponent(value)}`);
      found.set(result.repositories[0] ?? null);
    });
  }
  function dismiss() {
    if (action.busy()) return;
    selectedId.set(""); ref.set(""); path.set(""); found.set(null); lookup.clear();
    props.close();
  }
  function add() {
    const repository = selected();
    const current = account();
    if (blocked() || !repository || !current) return;
    void action.run(async () => {
      await session().api(`/api/workspaces/${segment(props.workspace.id)}/repositories`, { method: "POST", body: {
        provider: current.provider, host: current.host, repositoryId: repository.id, fullName: repository.fullName, ...(ref().trim() ? { ref: ref().trim() } : {}),
        ...(workspaceConnection() ? { readAs: "workspace" } : {}) } });
      props.refresh();
      selectedId.set(""); ref.set(""); path.set(""); found.set(null);
      props.close();
    });
  }
  const refField = () => (
    <Field label="Branch, tag or commit" hint={`Optional. Leave blank to use ${selected() ? `the default branch, ${selected()!.defaultBranch}` : "the repository's default branch"}. New sessions pin this ref to a commit; existing sessions never follow branch changes`}>
      <TextField monospace value={ref()} onChange={value => ref.set(value)} disabled={props.disabled || action.busy() || !selected()} maxLength={255} placeholder={selected()?.defaultBranch ?? "Repository default branch"} />
    </Field>
  );
  return (
    <FormSheet open={props.open} title="Add repository" onClose={dismiss} testID="repository-picker"
      footer={<>
        <Button label="Cancel" disabled={action.busy()} onPress={dismiss} />
        <Button variant="primary" label={action.busy() ? "Binding…" : "Bind repository"} disabled={blocked()} onPress={add} />
      </>}>
      <Field label="Account">
        <Select<string> label="Account" placeholder="Choose an account" value={account()?.id} disabled={props.disabled || action.busy()} onChange={chooseAccount}
          options={props.accounts.map(item => (item.id.startsWith(workspaceAccountPrefix)
            ? { value: item.id, label: `Workspace · ${connectionLabel({ family: "git", provider: item.provider as WorkspaceConnection["provider"], host: item.host, organization: item.organization })}`, hint: item.login }
            : { value: item.id, label: gitAccountLabel(item), hint: item.login }))} />
      </Field>
      <If when={workspaceConnection()}><Note>{`Sessions read this repository with the workspace's connection (${account()?.login}), not their owner's account. Pushes still use the session owner's account or the workspace's push access`}</Note></If>
      <If when={forge()}>
        <Segmented<"url" | "list"> small testID="repository-picker-mode" value={mode()} onChange={chooseMode}
          options={[{ value: "url", label: "By URL", icon: "link" }, { value: "list", label: "Your repositories", icon: "branch" }]} />
      </If>
      <If when={listed()}
        else={<Note>{`Any repository this ${workspaceConnection() ? "connection" : "account"} can read, including public ones you don't maintain. Pikibun reads it with this ${workspaceConnection() ? "connection" : "account"} to check it${workspaceConnection() ? "" : ", and sessions read it with their owner's own account for the same provider"}. Never paste a token`}</Note>}>
        <Note>{`Only repositories this ${providerName()} account can access are listed. Sessions read them with their owner's own account for the same provider. To add another repository, such as a public one you don't maintain, use By URL`}</Note>
      </If>
      <If when={!listed() && account()}>
        <Field label="Repository URL" hint={`Its web or clone URL, such as ${example()}${forge() ? `, or its ${account()!.provider === "azure-devops" ? "organization/project/name" : account()!.provider === "gitlab" ? "group/project" : "owner/name"}` : `, or its path on ${account()?.host}`}. A URL of another connected account's host switches to that account`}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <TextField flex monospace testID="repository-url" value={path()} onChange={value => { path.set(value); found.set(null); }} disabled={props.disabled || action.busy() || lookup.busy()}
              maxLength={600} placeholder={example()} onSubmit={find} />
            <Button small variant="outline" label={lookup.busy() ? "Checking…" : "Look up"} disabled={props.disabled || action.busy() || lookup.busy() || !path().trim()} onPress={find} />
          </View>
        </Field>
        <If when={found()}>
          {repository => <Row leading={<Icon name="branch" size={16} color={palette().muted} />} title={repository().fullName}
            hint={`${repository().private ? "Private" : "Public"} · default branch ${repository().defaultBranch}${alreadyBound(repository()) ? " · Already configured" : ""}`} />}
        </If>
        <Feedback error={lookup.error()} />
        <If when={found()}>{refField()}</If>
      </If>
      <If when={listed()}>
        <ResourceState inline loading={resource.loading()} error={resource.error()} retry={resource.refresh}>
          <If when={resource.data()?.repositories.length} else={<EmptyState title="No repositories found">{`Check your ${providerName()} account and organization access, or add one By URL`}</EmptyState>}>
            <Field label={`${providerName()} repository`}
              hint={resource.data()?.truncated ? `Only the first ${repositoryLimits.pickerRepositories} repositories this account can access are listed` : undefined}>
              <Select<string> label={`${providerName()} repository`} placeholder="Choose a repository" value={selected()?.id} disabled={props.disabled || action.busy()} onChange={choose}
                options={(resource.data()?.repositories ?? []).map(repository => ({ value: repository.id, label: repository.fullName, disabled: alreadyBound(repository),
                  hint: `${repository.private ? "Private" : "Public"}${alreadyBound(repository) ? " · Already configured" : ""}` }))} />
            </Field>
            {refField()}
          </If>
        </ResourceState>
      </If>
      <If when={listed() && resource.error()}>
        <Note>Review your Git accounts and repository access, then retry. An owner or admin with access can also configure this workspace</Note>
        <View style={{ flexDirection: "row" }}><Button small variant="ghost" label="Open Accounts" onPress={() => { props.close(); props.go({ name: "settings", section: "profile", tab: "accounts" }); }} /></View>
      </If>
      <Feedback error={action.error()} />
    </FormSheet>
  );
}

function JoinSheet(props: { open: boolean; close: () => void; go: SectionProps["go"] }) {
  const data = useAppData();
  const typed = signal("");
  const asking = createAction();
  const asked = signal("");
  const found = () => parseMeshLink(typed());
  const network = () => typed().trim().startsWith("mesh-network1.");
  const usable = () => found()?.kind === "join" || network();
  const join = () => {
    if (network()) {
      void asking.run(async () => {
        const answer = await session().api<{ state: "waiting" | "admitted" | "refused"; workspaceId: string }>("/api/workspaces/ask", { method: "POST", body: { link: typed().trim() } });
        if (answer.state !== "admitted") {
          asked.set(answer.state === "waiting" ? "Asked to join. An owner or admin answers: come back and continue with the same link to learn the answer." : "An owner or admin of that workspace refused your request.");
          return;
        }
        await data.refreshWorkspaces();
        typed.set("");
        asked.set("");
        props.close();
        props.go({ name: "settings", section: "workspaces", id: answer.workspaceId });
      });
      return;
    }
    const link = found();
    if (!link || link.kind !== "join") return;
    typed.set("");
    props.close();
    props.go({ name: "join", token: link.code });
  };
  return (
    <FormSheet open={props.open} title="Join a workspace" onClose={props.close} testID="join-workspace-sheet"
      footer={<>
        <Button label="Cancel" onPress={props.close} />
        <Button variant="primary" label={asking.busy() ? "Asking…" : network() ? "Ask to join" : "Continue"} testID="join-workspace-continue" disabled={!usable() || asking.busy()} onPress={join} />
      </>}>
      <Field label="Invitation" hint="An owner or admin of the workspace shows it: a code, its link, or the network's link to ask to join by"
        error={typed().trim() && !usable() ? (found()?.kind === "enrol" ? "That code enrols a device, not a member" : "That isn't an invitation: copy all of it") : undefined}>
        <TextField monospace testID="join-workspace-code" value={typed()} onChange={value => { typed.set(value); asked.set(""); }} placeholder="Code or link" autoFocus onSubmit={join} />
      </Field>
      <Feedback error={asking.error()} notice={asked()} />
    </FormSheet>
  );
}

function Members(props: { workspace: Workspace; admin: boolean; owner: boolean }) {
  const path = () => `/api/workspaces/${segment(props.workspace.id)}/members`;
  const resource = createResource<{ members: MeshMember[] }>(path, 15_000);
  const inviting = signal(false);
  const role = signal<AssignableWorkspaceRole>("member");
  const code = signal<{ code: string; expiresAt: string; role: AssignableWorkspaceRole } | null>(null);
  const changing = signal<WorkspaceMember | null>(null);
  const action = createAction();
  const notice = signal("");
  async function remove(member: MeshMember) {
    if (!await confirm({ title: "Remove member", confirmLabel: "Remove", destructive: true,
      message: `Remove ${member.displayName} from this workspace? Each host stops answering them when it hears of it; one that is off learns of it when it next syncs, and until then still does.` })) return;
    void action.run(async () => {
      const answer = await session().api<MeshTold>(`${path()}/${segment(member.userId)}`, { method: "DELETE" });
      notice.set(`${member.displayName} was removed. ${toldText(answer.told)}`);
      resource.refresh();
    });
  }
  const invite = () => void action.run(async () => {
    notice.set("");
    const made = await session().api<{ code: string; expiresAt: string }>(`/api/workspaces/${segment(props.workspace.id)}/invitations`, { method: "POST", body: { role: role() } });
    code.set({ ...made, role: role() });
    inviting.set(false);
  });
  return (
    <>
      <Section title="Members" testID="workspace-members" info={<View style={{ gap: 8 }}>
        <If when={!props.admin}><Note>Only workspace owners and admins can manage membership.</Note></If>
        <Note>Every role can follow every session in the workspace, which shows prompts, tool output and repository content in the transcript.</Note>
        <Note>Viewer: follows them read-only and can't start sessions, whatever a session grants. Member: starts sessions, and follows other people's read-only unless they grant more. Collaborator: starts sessions, and sends messages to any session. Admin: a collaborator who manages members below admin and the workspace's settings. Owner: manages admins too.</Note>
        <Note>Nobody changes an equal or a senior. A member reads the names and devices of the others, and every host in the workspace decides from its own copy of this list.</Note>
      </View>} action={props.admin && !code() ? <Button small variant="outline" icon="key" label="Invite" testID="invite-member" onPress={() => inviting.set(true)} /> : undefined}>
        <If when={code()}>
          {current => (
            <CodeCard testID="invitation" kind="join" code={current().code} expiresAt={current().expiresAt}
              what={`Give this to the one person you are inviting as ${current().role === "admin" ? "an" : "a"} ${current().role}. They open its link, scan it, or paste the code under Settings → Workspaces → Join by a code; a host joins with pikibun mesh join.`}
              warning="Whoever uses it first becomes that member."
              onUsed={() => { code.set(null); notice.set("Someone joined with the invitation."); resource.refresh(); }} onClose={() => code.set(null)} />
          )}
        </If>
        <ResourceState inline loading={resource.loading() && !resource.data()} error={resource.error()} retry={resource.refresh}>
          <If when={resource.data()?.members.length} else={<CardBody><Small>No members to display</Small></CardBody>}>
            <Each of={resource.data()?.members ?? []} key={member => member.userId}>
              {member => {
                const name = () => member().displayName || username(memberPerson(member()));
                return (
                  <Row testID={`member-${name()}`} leading={<IdentityBadge name={name()} id={member().userId} />} title={`${name()}${member().you ? " (you)" : ""}`}
                    hint={`${plural(member().devices, "device", "devices")} · ${shortId(member().userId)}${member().unconfirmed ? ` · stepped down from ${member().unconfirmed}, not yet confirmed` : ""}`} trailing={<>
                    <Badge tone={member().role === "owner" || member().role === "admin" ? "success" : "neutral"}>{roleLabel[member().role]}</Badge>
                    <If when={props.admin && !member().you && member().userId !== props.workspace.ownerId && (props.owner || adminManagedRoles.includes(member().role))}>
                      <DropdownMenu label={`Actions for ${name()}`} items={[
                        { label: "Change role", icon: "shield", disabled: action.busy(), onSelect: () => changing.set(member()) },
                        { label: "Remove", icon: "trash", destructive: true, disabled: action.busy(), onSelect: () => void remove(member()) },
                      ]} />
                    </If>
                  </>} />
                );
              }}
            </Each>
          </If>
        </ResourceState>
        <If when={refusal("githubNames")}>{reason => <CardBody><Small testID="members-github-names">{reason()}</Small></CardBody>}</If>
        <If when={action.error() || notice()}><CardBody><Feedback error={action.error()} notice={notice()} /></CardBody></If>
      </Section>
      <If when={props.admin}>
        <FormSheet open={inviting()} title="Invite someone" onClose={() => { if (!action.busy()) inviting.set(false); }} testID="invite-sheet"
          footer={<>
            <Button label="Cancel" disabled={action.busy()} onPress={() => inviting.set(false)} />
            <Button variant="primary" label={action.busy() ? "Making the code…" : "Show a code"} testID="invite-show" disabled={action.busy()} onPress={invite} />
          </>}>
          <Note>An invitation is a code for one person. It works once, for fifteen minutes, and this device answers for it, so keep Pikibun open here until they have joined.</Note>
          <Field label="Role" hint={roleHint[role()]}>
            <Select<AssignableWorkspaceRole> label="Role" value={role()} onChange={value => role.set(value)} options={assignableRoles(props.owner).map(item => ({ value: item, label: roleLabel[item] }))} />
          </Field>
          <Feedback error={action.error()} />
        </FormSheet>
        <If when={changing()}>
          {member => <ChangeRole member={member()} path={path()} owner={props.owner} close={() => changing.set(null)} saved={resource.refresh} />}
        </If>
      </If>
    </>
  );
}

const peerLabel: Record<PeerState, string> = { inactive: "Turned off", deleted: "Deleted" };
const kindLabel: Record<string, string> = { host: "Host", app: "App", browser: "Browser" };

function NetworkSection(props: { workspace: Workspace; owner: boolean }) {
  const base = () => `/api/workspaces/${segment(props.workspace.id)}/network`;
  const resource = createResource<{ network: ConsoleNetwork }>(base, 15_000);
  const members = createResource<{ members: MeshMember[] }>(() => `/api/workspaces/${segment(props.workspace.id)}/members`, 15_000);
  const waiting = signal<ConsoleJoinRequests | null>(null);
  const link = signal("");
  const admitAs = signal<AssignableWorkspaceRole>("member");
  const action = createAction();
  const notice = signal("");
  const network = () => resource.data()?.network;
  const connections = createConnections(() => `/api/workspaces/${segment(props.workspace.id)}/connectors`);
  const hostOf = (device: string) => connections.data()?.connectors.find(item => item.id === device) as MeshHost | undefined;
  const reach = (device: ConsoleNetworkDevice): string => {
    if (device.kind !== "host") return "Dials out: only a host is reached";
    const found = hostOf(device.device);
    if (!found) return connections.loading() ? "Checking…" : "Not reached from here";
    if (found.online) return `Online${found.mesh?.link ? ` · ${meshLinkSummary(found.mesh.link)}` : ""}`;
    return found.mesh?.state === "asking" ? "Checking…" : found.mesh?.state === "unaddressed" ? "Hasn't said where it is reached" : found.mesh?.state === "refused" ? "Answers, but refused this device" : "Offline";
  };
  const reachTone = (device: ConsoleNetworkDevice): Tone => {
    const found = device.kind === "host" ? hostOf(device.device) : undefined;
    return found?.online ? "success" : found?.mesh?.state === "unreachable" ? "danger" : found ? "warning" : "neutral";
  };
  const names = () => new Map((members.data()?.members ?? []).map(member => [member.userId, member.displayName || shortId(member.userId)]));
  const nameOf = (person: string) => names().get(person) ?? shortId(person);
  const sharedText = (device: ConsoleNetworkDevice): string => device.shared
    ? ` · Listed by ${device.shared.map(item => `${nameOf(item.person)}, ${item.signed ? "where the key has signed" : "where it hasn't"}`).join("; ")} · ${device.holder ? `taken as ${nameOf(device.holder)}'s` : "taken as nobody's: an owner or admin removes the member who listed a key that isn't theirs"}`
    : "";
  const done = (said: string) => { notice.set(said); resource.refresh(); };
  const setPeer = async (device: ConsoleNetworkDevice, state: PeerState | null) => {
    if (state === "deleted" && !await confirm({ title: `Delete ${device.name}?`, confirmLabel: "Delete", destructive: true,
      message: `${device.name} is deleted from ${props.workspace.name}: its hosts stop answering it here once they hear of it, until an owner or admin allows it again. Its person keeps it, and their other workspaces still answer it.` })) return;
    void action.run(async () => {
      const answer = await session().api<MeshTold>(`${base()}/devices/${segment(device.device)}`, { method: "PUT", body: { state } });
      done(`${device.name} ${state === "inactive" ? "is turned off here" : state === "deleted" ? "is deleted from here" : "is on here again"}. ${toldText(answer.told)}`);
    });
  };
  const takeRequests = (on: boolean) => void action.run(async () => {
    const answer = await session().api<MeshTold>(`${base()}/requests`, { method: "PUT", body: { on } });
    link.set("");
    waiting.set(null);
    done(`${on ? "Anyone with the workspace's link can now ask to join, and an owner or admin answers here." : "Nobody asks to join by the link now."} ${toldText(answer.told)}`);
  });
  const showLink = () => void action.run(async () => { link.set((await session().api<{ link: string }>(`${base()}/link`)).link); });
  const check = () => void action.run(async () => {
    const found = await session().api<ConsoleJoinRequests>(`${base()}/requests`);
    waiting.set(found);
    notice.set(found.requests.length ? "" : `Nobody is waiting to join. Asked ${found.answered} of ${found.asked} hosts of its owners and admins.`);
  });
  const asker = (request: ConsoleJoinRequest) => request.name ? `${request.name} (${shortId(request.person)})` : shortId(request.person);
  const admit = (request: ConsoleJoinRequest) => void action.run(async () => {
    const answer = await session().api<MeshTold>(`${base()}/requests/${segment(request.person)}`, { method: "POST", body: { role: admitAs() } });
    waiting.set(null);
    members.refresh();
    done(`${asker(request)} joined as ${roleLabel[admitAs()].toLowerCase()}. ${toldText(answer.told)}`);
  });
  const refuse = (request: ConsoleJoinRequest) => void action.run(async () => {
    await session().api(`${base()}/requests/${segment(request.person)}`, { method: "DELETE" });
    const current = waiting();
    waiting.set(current && { ...current, requests: current.requests.filter(item => item.person !== request.person) });
    notice.set(`Refused ${asker(request)}: they learn it the next time they ask.`);
  });
  return (
    <Section title="Network" testID="workspace-mesh-network" info={<View style={{ gap: 8 }}>
      <Note>A workspace is a network, named by its ID. Its devices are its members' devices, which their own logs list.</Note>
      <Note>Anyone can list a key in their own log, but only the key itself signs in a log it is in. Where more than one member's log lists a key, it is the device of the member in whose log the key has signed, and nobody's where it has signed in none of them or in more than one: the list says who lists it and where it has signed, so an owner or admin knows whom to remove.</Note>
      <Note>An owner or admin turns a device off in it, or deletes it from it: its hosts stop answering it here once they hear of it. Only someone above the device's person does: an admin for a collaborator's, a member's or a viewer's, an owner for an admin's. Only its person removes it from their devices.</Note>
      <Note>With requests to join on, anyone with the workspace's link asks to join, and an owner or admin lets them in or refuses. The link isn't secret and lets nobody in by itself.</Note>
    </View>}>
      <Row title="Network ID" hint={props.workspace.id} selectableHint trailing={<CopyButton value={props.workspace.id} label="Copy ID" />} />
      <ResourceState inline loading={resource.loading() && !resource.data()} error={resource.error()} retry={resource.refresh}>
        <If when={network()?.manages}>
          <Row title="Requests to join" hint={network()?.joinRequests ? "Anyone with the link asks, and an owner or admin answers" : "Off: people join by an invitation only"} trailing={<>
            <If when={network()?.joinRequests}>
              <Button small variant="outline" label="Link" testID="network-link" disabled={action.busy()} onPress={showLink} />
              <Button small variant="outline" label="Who waits" testID="network-requests" disabled={action.busy()} onPress={check} />
            </If>
            <Button small variant="outline" label={network()?.joinRequests ? "Turn off" : "Turn on"} testID="network-requests-toggle" disabled={action.busy()} onPress={() => takeRequests(!network()?.joinRequests)} />
          </>} />
          <If when={link()}>{value => <CardBody><Field label="Link to ask to join" hint="On a host: pikibun mesh join followed by the link"><CopyField testID="network-link-value" value={value()} label="Copy link" /></Field></CardBody>}</If>
          <If when={waiting()?.requests.length}>
            <CardBody>
              <Field label="Admit as" hint={roleHint[admitAs()]}>
                <Select<AssignableWorkspaceRole> label="Admit as" value={admitAs()} onChange={value => admitAs.set(value)} options={assignableRoles(props.owner).map(item => ({ value: item, label: roleLabel[item] }))} />
              </Field>
            </CardBody>
            <Each of={waiting()?.requests ?? []} key={request => request.person}>
              {request => (
                <Row testID={`network-request-${request().person}`} leading={<IdentityBadge name={request().name ?? request().person} id={request().person} />} title={asker(request())}
                  hint={`${request().name ? "A name they chose, not verified · " : ""}Asked ${new Date(request().at).toLocaleString()} from device ${shortId(request().device)}`} trailing={<>
                    <Button small variant="primary" label="Admit" disabled={action.busy()} onPress={() => admit(request())} />
                    <Button small variant="outline" label="Refuse" disabled={action.busy()} onPress={() => refuse(request())} />
                  </>} />
              )}
            </Each>
          </If>
        </If>
        <Each of={network()?.devices ?? []} key={device => `${device.person}:${device.device}`}>
          {device => (
            <Row testID={`network-device-${device().name}`} title={device().name}
              leading={<StatusDot tone={reachTone(device())} label={reach(device())} testID={`network-device-${device().name}-status`} />}
              hint={`${reach(device())} · ${kindLabel[device().kind] ?? device().kind} · ${nameOf(device().person)} · ${shortId(device().device)}${device().set ? " · a change by someone not above its person, which hosts ignore" : ""}${sharedText(device())}`} trailing={<>
                <If when={device().state}>{state => <Badge tone="danger">{peerLabel[state()]}</Badge>}</If>
                <If when={device().changeable}>
                  <DropdownMenu label={`Actions for ${device().name}`} items={device().state ? [
                    { label: device().state === "deleted" ? "Allow again" : "Turn on", icon: "check", disabled: action.busy(), onSelect: () => void setPeer(device(), null) },
                  ] : [
                    { label: "Turn off here", icon: "shield", disabled: action.busy(), onSelect: () => void setPeer(device(), "inactive") },
                    { label: "Delete from here", icon: "trash", destructive: true, disabled: action.busy(), onSelect: () => void setPeer(device(), "deleted") },
                  ]} />
                </If>
              </>} />
          )}
        </Each>
      </ResourceState>
      <If when={action.error() || notice()}><CardBody><Feedback error={action.error()} notice={notice()} /></CardBody></If>
    </Section>
  );
}

function Leaving(props: { workspace: Workspace; go: SectionProps["go"] }) {
  const data = useAppData();
  const action = createAction();
  const mine = () => props.workspace as MeshWorkspace;
  const members = createResource<{ members: MeshMember[] }>(() => (mine().first ? `/api/workspaces/${segment(props.workspace.id)}/members` : null));
  const heir = signal("");
  const others = () => (members.data()?.members ?? []).filter(member => !member.you);
  const leave = async () => {
    if (action.busy()) return;
    if (!await confirm({ title: `Leave ${props.workspace.name}?`, confirmLabel: "Leave workspace", destructive: true,
      message: "You stop being a member: its hosts stop answering you once they hear of it. An owner or admin invites you again if you want to come back." })) return;
    const left = await action.run(async () => { await session().api(`/api/workspaces/${segment(props.workspace.id)}/members/${segment(session().user.id)}`, { method: "DELETE" }); });
    if (!left) return;
    props.go({ name: "settings", section: "workspaces" });
    void data.refreshWorkspaces();
  };
  const handOver = async () => {
    const member = others().find(item => item.userId === heir());
    if (action.busy() || !member) return;
    if (!await confirm({ title: `Hand ${props.workspace.name} to ${member.displayName}?`, confirmLabel: "Hand over", destructive: true,
      message: `${member.displayName} becomes its first owner, whom nobody removes, and you stay as an admin. The workspace continues as a new log, which its hosts and members follow; this can't be taken back.` })) return;
    const handed = await action.run(async () => {
      await session().api(`/api/workspaces/${segment(props.workspace.id)}/hand-over`, { method: "POST", body: { member: member.userId, former: "admin" } });
      await data.refreshWorkspaces();
    });
    if (handed) props.go({ name: "settings", section: "workspaces" });
  };
  const follow = (successor: string) => void action.run(async () => {
    await session().api(`/api/workspaces/${segment(props.workspace.id)}/follow`, { method: "PUT", body: { successor } });
    await data.refreshWorkspaces();
  });
  return (
    <Section title={mine().first ? "Hand over" : "Leave"} testID="workspace-leaving"
      info="Nobody deletes a workspace: it is a log that every member's devices keep. A member leaves it. Its first owner, whom nothing removes, hands it to another member.">
      <If when={mine().successors?.length}>
        <CardBody>
          <Banner tone="warning" title="This workspace was handed over twice">Its first owner named more than one log it continues as, which only a key used twice does. Choose the one this device follows.</Banner>
        </CardBody>
        <Each of={mine().successors ?? []} key={id => id}>
          {id => <Row title={`Continues as ${shortId(id())}`} trailing={<Button small variant="outline" label="Follow" disabled={action.busy()} onPress={() => follow(id())} />} />}
        </Each>
      </If>
      <If when={mine().first}
        else={<Row title="Leave workspace" hint="You stop being a member"
          trailing={<Button small variant="danger" label={action.busy() ? "Leaving…" : "Leave…"} testID="workspace-leave" disabled={action.busy()} onPress={() => void leave()} />} />}>
        <CardBody>
          <Field label="Hand this workspace to" hint={others().length ? "They become its first owner, and you stay as an admin" : "Invite someone first: a workspace is handed to one of its members"}>
            <Select<string> label="Member" value={heir()} onChange={value => heir.set(value)} disabled={action.busy() || !others().length}
              options={[{ value: "", label: "Choose a member" }, ...others().map(member => ({ value: member.userId, label: `${member.displayName} (${roleLabel[member.role]})` }))]} />
          </Field>
          <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
            <Button small variant="danger" label={action.busy() ? "Handing over…" : "Hand over…"} testID="workspace-hand-over" disabled={action.busy() || !heir()} onPress={() => void handOver()} />
          </View>
        </CardBody>
      </If>
      <If when={action.error()}><CardBody><Feedback error={action.error()} /></CardBody></If>
    </Section>
  );
}

function ChangeRole(props: { member: WorkspaceMember; path: string; owner: boolean; close: () => void; saved: () => void }) {
  const current = untracked(() => (props.member.role === "owner" ? null : props.member.role as AssignableWorkspaceRole));
  const role = signal<AssignableWorkspaceRole>(current ?? "member");
  const action = createAction();
  const name = () => props.member.displayName || username(memberPerson(props.member));
  function save() {
    if (action.busy() || role() === current) return;
    void action.run(async () => {
      await session().api(`${props.path}/${segment(props.member.userId)}`, { method: "PATCH", body: { role: role() } });
      props.saved();
      props.close();
    });
  }
  return (
    <FormSheet open title={`Change role of ${name()}`} onClose={() => { if (!action.busy()) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={action.busy()} onPress={props.close} />
        <Button variant="primary" label={action.busy() ? "Saving…" : "Save"} disabled={action.busy() || role() === current} onPress={save} />
      </>}>
      <Field label="Role" hint={`${roleHint[role()]}. Takes effect at once, in their open sessions too`}>
        <Select<AssignableWorkspaceRole> label="Role" value={role()} onChange={value => role.set(value)}
          options={assignableRoles(props.owner).map(item => ({ value: item, label: `${roleLabel[item]}${item === current ? " (current)" : ""}` }))} />
      </Field>
      <Feedback error={action.error()} />
    </FormSheet>
  );
}
