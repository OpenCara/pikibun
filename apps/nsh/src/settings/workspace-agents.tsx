import { signal, untracked, View } from "nsh";
import { canonicalGroupTools, groupTools, type GroupTool } from "../../../../packages/shared/src/tool-groups";
import { thinkingLevels } from "../../../../packages/shared/src/types";
import {
  REGULAR_SESSION, validAgentName, workspaceAgentLimits, workspaceAgentNameRule, type ListedWorkspaceAgent, type WorkspaceAgentList, type WorkspaceAgentRun,
} from "../../../../packages/shared/src/workspace-agents";
import { levelLabels, modelKey, segment, shortId, type ConnectorInfo, type ThinkingLevel, type Workspace } from "../shared";
import { createConnections } from "../hosts";
import { session } from "../lib/auth";
import { createAction, createResource } from "../lib/resource";
import { Checkbox, Field, Select, TextField } from "../form";
import { Button, CardBody, confirm, DropdownMenu, Feedback, FormSheet, IconButton, Note, ResourceState, Row, Section, Small } from "../ui";
import { ToolChecklist, toolSummary } from "./workspace-tool-groups";

const ANY = "";

function runText(run: WorkspaceAgentRun, hosts: readonly ConnectorInfo[]): string {
  const host = run.host === undefined ? "any host" : hosts.find(item => item.id === run.host)?.name ?? `a host no longer here (${shortId(run.host)})`;
  const model = hosts.flatMap(item => item.models).find(item => modelKey(item) === modelKey(run))?.name ?? run.modelId;
  return `${model}${run.thinkingLevel ? `, ${levelLabels[run.thinkingLevel].toLowerCase()} reasoning` : ""}, on ${host}`;
}

export function WorkspaceAgents(props: { workspace: Workspace }) {
  const base = () => `/api/workspaces/${segment(props.workspace.id)}`;
  const resource = createResource<WorkspaceAgentList>(() => `${base()}/agents`);
  const connections = createConnections(() => `${base()}/connectors`);
  const hosts = () => (connections.data()?.connectors ?? []).filter(item => !item.revokedAt);
  const action = createAction();
  const editing = signal<ListedWorkspaceAgent | "new" | null>(null);
  const agents = () => resource.data()?.agents ?? [];
  const admin = () => resource.data()?.admin === true;
  async function remove(agent: ListedWorkspaceAgent) {
    if (!await confirm({ title: `Remove @${agent.name}?`, message: "Nobody starts a session as it any more. Sessions started as it before keep its instructions and tools.", confirmLabel: "Remove agent", destructive: true })) return;
    void action.run(async () => {
      await session().api(`${base()}/agents/${segment(agent.name)}`, { method: "DELETE" });
      resource.refresh();
    }, `@${agent.name} removed.`);
  }
  return (
    <>
      <Section title="Agents" testID="workspace-agents" info={<View style={{ gap: 8 }}>
        <Note>An agent is a name for instructions, tools, and the models, reasoning and hosts it runs on. Members choose one when they start a session, which then runs as them, with their own Git account.</Note>
        <Note>Its tools only narrow: a message runs a tool where the agent, the session's owner and the message's sender all have it. A session keeps the agent as it was when it started.</Note>
        <Note>Every member can read an agent, its instructions included. Never put a secret in them.</Note>
      </View>} action={admin() ? <Button small variant="outline" icon="plus" label="New agent" testID="new-agent" disabled={agents().length >= workspaceAgentLimits.agents} onPress={() => editing.set("new")} /> : undefined}>
        <ResourceState inline loading={resource.loading() && !resource.data()} error={resource.error()} retry={resource.refresh}>
          <If when={agents().length} else={<Row title="No agents yet" hint={admin() ? "Add one, and members can start sessions as it" : "This workspace's owners and admins add them"} />}>
            <Each of={agents()} key={agent => agent.name}>
              {agent => (
                <Row title={`@${agent().name}`} testID={`agent-${agent().name}`}
                  hint={<View style={{ gap: 2 }}>
                    <If when={agent().description}><Small>{agent().description}</Small></If>
                    <Small>{`${agent().runs.map(run => runText(run, hosts())).join("; then ")} · ${agent().tools ? toolSummary(agent().tools!) : "Every tool its session's people have"}`}</Small>
                    <If when={agent().tools && agent().starts?.length}><Small testID={`agent-starts-${agent().name}`}>{`May start ${(agent().starts ?? []).map(name => name === REGULAR_SESSION ? "regular sessions" : `@${name}`).join(", ")}`}</Small></If>
                  </View>}
                  trailing={admin() ? <DropdownMenu label={`Actions for @${agent().name}`} testID={`agent-menu-${agent().name}`} items={[
                    { label: "Edit", icon: "pencil", testID: `agent-edit-${agent().name}`, disabled: action.busy(), onSelect: () => editing.set(agent()) },
                    { label: "Remove", icon: "trash", testID: `agent-remove-${agent().name}`, destructive: true, disabled: action.busy(), onSelect: () => void remove(agent()) },
                  ]} /> : undefined} />
              )}
            </Each>
          </If>
        </ResourceState>
        <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
      </Section>
      <If when={editing()}>
        {agent => <AgentEditor path={`${base()}/agents`} workspace={props.workspace} hosts={hosts()} others={agents().map(item => item.name)} agent={agent() === "new" ? null : agent() as ListedWorkspaceAgent} close={() => editing.set(null)} saved={resource.refresh} />}
      </If>
    </>
  );
}

interface DraftRun { id: number; model: string; host: string; level: ThinkingLevel | "" }

function AgentEditor(props: { path: string; workspace: Workspace; hosts: ConnectorInfo[]; others: string[]; agent: ListedWorkspaceAgent | null; close: () => void; saved: () => void }) {
  const given = untracked(() => props.agent);
  const name = signal(given?.name ?? "");
  const description = signal(given?.description ?? "");
  const instructions = signal(given?.instructions ?? "");
  const everyTool = signal(given?.tools === undefined);
  const tools = signal<ReadonlySet<GroupTool>>(new Set(canonicalGroupTools(given?.tools ?? groupTools)));
  const unknownTools = (given?.tools ?? []).filter(tool => !(groupTools as readonly string[]).includes(tool));
  const starts = signal<ReadonlySet<string>>(new Set(given?.starts ?? []));
  const startable = () => [...new Set([...props.others.filter(other => other !== given?.name), ...(given?.starts ?? []).filter(other => other !== REGULAR_SESSION)])].sort();
  const allow = (other: string, on: boolean) => starts.update(current => {
    const chosen = new Set(current);
    if (on) chosen.add(other); else chosen.delete(other);
    return chosen;
  });
  let next = 0;
  const draft = (run?: WorkspaceAgentRun): DraftRun => ({ id: next++, model: run ? modelKey(run) : "", host: run?.host ?? ANY, level: run?.thinkingLevel ?? "" });
  const runs = signal<DraftRun[]>(given ? given.runs.map(draft) : [draft()]);
  const action = createAction();

  const offered = () => {
    const found = new Map<string, { provider: string; modelId: string; name: string }>();
    for (const host of props.hosts) for (const model of host.models) if (!found.has(modelKey(model))) found.set(modelKey(model), { provider: model.provider, modelId: model.modelId, name: model.name });
    for (const run of given?.runs ?? []) if (!found.has(modelKey(run))) found.set(modelKey(run), { provider: run.provider, modelId: run.modelId, name: `${run.modelId} (no host offers it now)` });
    return found;
  };
  const offering = (run: DraftRun) => props.hosts.filter(host => host.models.some(model => modelKey(model) === run.model));
  const hostOptions = (run: DraftRun) => [
    { value: ANY, label: "Any host that offers it", hint: "The one with the fewest sessions at work" },
    ...offering(run).map(host => ({ value: host.id, label: host.name, hint: host.workspaceIds.includes(props.workspace.id) ? `${host.ownerName}'s host` : `${host.ownerName}'s host, not shared with this workspace: it takes only their own sessions` })),
    ...(run.host !== ANY && !offering(run).some(host => host.id === run.host)
      ? [{ value: run.host, label: props.hosts.find(host => host.id === run.host)?.name ?? `A host no longer here (${shortId(run.host)})`, hint: "It doesn't offer this model now" }] : []),
  ];
  const levels = (run: DraftRun) => {
    const from = offering(run).filter(host => run.host === ANY || host.id === run.host);
    const has = new Set(from.flatMap(host => host.models.filter(model => modelKey(model) === run.model).flatMap(model => model.thinkingLevels ?? [])));
    if (run.level) has.add(run.level);
    return thinkingLevels.filter(level => has.has(level));
  };
  const change = (id: number, part: Partial<DraftRun>) => runs.update(current => current.map(run => (run.id === id ? { ...run, ...part } : run)));
  const drop = (id: number) => runs.update(current => current.filter(run => run.id !== id));
  const raise = (index: number) => runs.update(current => {
    const moved = [...current];
    [moved[index - 1], moved[index]] = [moved[index]!, moved[index - 1]!];
    return moved;
  });
  const toggle = (tool: GroupTool, on: boolean) => tools.update(current => {
    const chosen = new Set(current);
    if (on) chosen.add(tool); else chosen.delete(tool);
    return chosen;
  });
  const nameError = () => (name() && !validAgentName(name()) ? `A name is ${workspaceAgentNameRule}.` : "");
  const instructionsError = () => (new TextEncoder().encode(instructions()).length > workspaceAgentLimits.instructionsBytes ? `Instructions are at most ${workspaceAgentLimits.instructionsBytes / 1024} KiB.` : "");
  const ready = () => validAgentName(name()) && !instructionsError() && runs().length > 0 && runs().every(run => offered().has(run.model)) && !action.busy();

  function save() {
    if (!ready()) return;
    const models = offered();
    const body = {
      description: description().trim(), instructions: instructions().trim(), tools: everyTool() ? null : [...tools(), ...unknownTools],
      ...(everyTool() || !starts().size ? {} : { starts: [...starts()].sort() }),
      runs: runs().map(run => { const model = models.get(run.model)!; return { provider: model.provider, modelId: model.modelId, ...(run.level ? { thinkingLevel: run.level } : {}), ...(run.host !== ANY ? { host: run.host } : {}) }; }),
    };
    void action.run(async () => {
      if (props.agent) await session().api(`${props.path}/${segment(props.agent.name)}`, { method: "PUT", body: { ...(name() !== props.agent.name ? { name: name() } : {}), ...body } });
      else await session().api(props.path, { method: "POST", body: { name: name(), ...body } });
      props.saved();
      props.close();
    });
  }
  return (
    <FormSheet open wide title={given ? `Edit @${given.name}` : "New agent"} testID="agent-editor" onClose={() => { if (!action.busy()) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={action.busy()} onPress={props.close} />
        <Button variant="primary" testID="agent-save" label={action.busy() ? "Saving…" : "Save"} disabled={!ready()} onPress={save} />
      </>}>
      <Field label="Name" hint={given ? "Lowercase letters, digits and dashes. Sessions started before a change keep the old name" : "Lowercase letters, digits and dashes"} error={nameError()}>
        <TextField testID="agent-name" value={name()} onChange={value => name.set(value)} placeholder="reviewer" autoCapitalize="none" autoCorrect={false} autoFocus={!given} maxLength={workspaceAgentLimits.name} />
      </Field>
      <Field label="Description" hint="One line, shown where members choose an agent">
        <TextField testID="agent-description" value={description()} onChange={value => description.set(value.replace(/[\r\n]+/g, " "))} placeholder="Reviews pull requests" maxLength={workspaceAgentLimits.description} />
      </Field>
      <Field label="Instructions" hint="What it is told in every message, before the workspace's memory. Every member can read them, so never put a secret here" error={instructionsError()}>
        <TextField testID="agent-instructions" multiline minHeight={140} value={instructions()} onChange={value => instructions.set(value)} placeholder="Review only: read the change, run its tests, and say what you didn't check." />
      </Field>
      <Field label="Runs on" hint="In order: the first that can run when a session starts is used. If its model then fails, the session goes on with the next one its host offers">
        <View style={{ gap: 10 }}>
          <Each of={runs()} key={run => run.id}>
            {(run, index) => (
              <View testID={`agent-run-${index()}`} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <View style={{ flexGrow: 1, flexBasis: 170, minWidth: 0 }}>
                  <Select<string> compact testID={`agent-run-model-${index()}`} label="Model" placeholder="Model" value={run().model || undefined} disabled={action.busy()}
                    options={[...offered()].map(([value, model]) => ({ value, label: model.name, hint: model.provider }))} onChange={model => change(run().id, { model, host: ANY, level: "" })} />
                </View>
                <View style={{ flexGrow: 1, flexBasis: 170, minWidth: 0 }}>
                  <Select<string> compact testID={`agent-run-host-${index()}`} label="Host" value={run().host} disabled={action.busy() || !run().model} options={hostOptions(run())} onChange={host => change(run().id, { host })} />
                </View>
                <View style={{ flexGrow: 1, flexBasis: 120, minWidth: 0 }}>
                  <Select<ThinkingLevel | ""> compact testID={`agent-run-level-${index()}`} label="Reasoning" value={run().level} disabled={action.busy() || !run().model}
                    options={[{ value: "" as const, label: "Host's default" }, ...levels(run()).map(level => ({ value: level, label: levelLabels[level] }))]} onChange={level => change(run().id, { level })} />
                </View>
                <IconButton testID={`agent-run-up-${index()}`} icon="chevron-up" label="Try this one earlier" size={28} disabled={action.busy() || index() === 0} onPress={() => raise(index())} />
                <IconButton testID={`agent-run-remove-${index()}`} icon="trash" label="Remove this choice" size={28} disabled={action.busy() || runs().length < 2} onPress={() => drop(run().id)} />
              </View>
            )}
          </Each>
          <If when={!offered().size}><Small>No host here offers a model yet: share one with this workspace under Machines.</Small></If>
          <View style={{ flexDirection: "row" }}>
            <Button small variant="outline" icon="plus" label="Add a fallback" testID="agent-run-add" disabled={action.busy() || runs().length >= workspaceAgentLimits.runs} onPress={() => runs.update(current => [...current, draft()])} />
          </View>
        </View>
      </Field>
      <Field label="Tools">
        <Checkbox testID="agent-every-tool" label="Every tool" hint="Whatever its session's owner and the message's sender have" checked={everyTool()} disabled={action.busy()} onChange={on => everyTool.set(on)} />
      </Field>
      <If when={!everyTool()}>
        <Note testID="agent-tools-note">These are Pikibun's own tools. The tools of other extensions and of MCP servers stay on for every agent, so one that looks read-only here may still have one that writes: they are switched under Extensions.</Note>
        <ToolChecklist tools={tools()} onToggle={toggle} disabled={action.busy()} />
        <Field label="May start" hint="Its sessions can hand work to these, on any host they run on, though they have tools it lacks. Any other agent it starts is held to its tools too">
          <View style={{ gap: 6 }}>
            <Checkbox testID="agent-start-regular" label="Regular sessions" hint="Sessions of no agent, on the model it picks, with every tool their people have. Left off, a session it starts without naming an agent is this agent again"
              checked={starts().has(REGULAR_SESSION)} disabled={action.busy()} onChange={on => allow(REGULAR_SESSION, on)} />
            <Each of={startable()} key={other => other}>
              {other => <Checkbox testID={`agent-start-${other()}`} label={`@${other()}`} hint={props.others.includes(other()) ? undefined : "No agent of this workspace has this name now"}
                checked={starts().has(other())} disabled={action.busy()} onChange={on => allow(other(), on)} />}
            </Each>
            <If when={!startable().length}><Small>This workspace has no other agent yet.</Small></If>
          </View>
        </Field>
      </If>
      <Feedback error={action.error()} />
    </FormSheet>
  );
}
