import { signal, View } from "nsh";
import { mcpPrefix } from "../../../../packages/shared/src/mesh-offers";
import { remoteMcpLimits, type KeptMcpServer, type LentMcpServer } from "../../../../packages/shared/src/remote-mcp";
import { errorMessage, segment, type Workspace } from "../shared";
import { session } from "../lib/auth";
import type { PageRoute } from "../lib/page";
import { createAction, createResource } from "../lib/resource";
import { Icon } from "../icons";
import { palette } from "../theme";
import { CheckControl } from "../form";
import { Badge, Button, CardBody, confirm, EmptyState, Feedback, FormSheet, Note, ResourceState, Row, Section } from "../ui";
import { NotInBrowser, refusal } from "../components/NotInBrowser";
import { AddMcpServerSheet, awaitsSignIn, keepMcpServer, mcpServersPath, mcpSignIn, type NewMcpServer } from "./mcp-server-sheet";

interface LentMcpServers { servers: LentMcpServer[]; answers: boolean }
type Answer = "accepted" | "disabled" | "disallowed";
type Lent = { lent: { offered: boolean; accepted: boolean } };

const hostOf = (address: string) => address.replace(/^https:\/\//, "").replace(/\/.*$/, "");
const accountOf = (server: LentMcpServer) => (server.mine ? "your" : `${server.memberName}'s`);

function standing(server: LentMcpServer, kept?: KeptMcpServer): { label: string; tone: "success" | "warning" | "neutral" | "danger"; hint: string } {
  const by = server.byName ? ` by ${server.byName}` : "";
  if (server.state === "offered") return { label: "Waiting", tone: "warning", hint: "Waiting for an owner or admin to accept it: no session has its tools until then" };
  if (server.state === "disabled") return { label: "Off", tone: "neutral", hint: `Turned off${by}: no session has its tools` };
  if (server.state === "disallowed") return { label: "Disallowed", tone: "danger", hint: `Disallowed${by}: no session has its tools` };
  if (!server.used) {
    return { label: "Not used", tone: "warning", hint: `Accepted, but no session has its tools: another server here starts its tools with ${server.prefix}_ too, or the workspace has ${remoteMcpLimits.servers} servers already` };
  }
  if (kept?.error) return { label: "Error", tone: "danger", hint: `${kept.connectorName} couldn't list its tools: ${kept.error}` };
  if (kept && awaitsSignIn(kept)) return { label: "Not signed in", tone: "warning", hint: "Accepted, but no session has its tools until you sign in to it" };
  return { label: "On", tone: "success", hint: `Every member's sessions have its tools and call them with ${accountOf(server)} account` };
}

export function WorkspaceMcpServers(props: { workspace: Workspace; go?: (route: PageRoute) => void }) {
  const path = () => `/api/workspaces/${segment(props.workspace.id)}`;
  const resource = createResource<LentMcpServers>(() => `${path()}/mcp-servers`);
  const refused = refusal("mcp");
  const action = createAction();
  const kept = createResource<{ connections: KeptMcpServer[] }>(() => (!refused && resource.data()?.servers.some(server => server.mine) ? mcpServersPath : null));
  const keptAs = (server: LentMcpServer) => (server.mine ? kept.data()?.connections.find(item => item.id === server.connectionId) : undefined);
  const unsigned = (server: LentMcpServer) => { const own = keptAs(server); return own && awaitsSignIn(own) ? own : undefined; };
  const refresh = () => { resource.refresh(); kept.refresh(); };
  const signIn = mcpSignIn(action, refresh);
  const SignInPanel = signIn.Panel;
  const adding = signal(false);
  const lending = signal(false);
  const answers = () => resource.data()?.answers === true;
  const servers = () => (resource.data()?.servers ?? []).filter(server => server.state !== "disallowed" || server.mine || answers());
  async function answer(server: LentMcpServer, given: Answer, notice: string) {
    if (await action.run(async () => { await session().api(`${path()}/offers/${segment(server.id)}`, { method: "PUT", body: { answer: given } }); }, notice)) resource.refresh();
  }
  async function accept(server: LentMcpServer) {
    if (!await confirm({ title: `Accept ${server.name}?`, confirmLabel: "Accept",
      message: `Every member's sessions here then have its tools and call them with ${accountOf(server)} account on ${hostOf(server.origin)}, while ${server.mine ? "your" : "their"} host is on. What a server answers was written by whoever runs it. You can turn it off at any time.` })) return;
    await answer(server, "accepted", unsigned(server) ? "Accepted. Sessions have its tools once you sign in to it." : `Accepted. Sessions have ${server.name}'s tools from their next message.`);
  }
  async function disallow(server: LentMcpServer) {
    if (!await confirm({ title: `Disallow ${server.name}?`, confirmLabel: "Disallow", destructive: true,
      message: `No session here has its tools. ${server.mine ? "You keep" : `${server.memberName} keeps`} the server, and an owner or admin can still accept it later.` })) return;
    await answer(server, "disallowed", `${server.name} disallowed.`);
  }
  async function takeBack(server: LentMcpServer) {
    if (!await confirm({ title: `Take back ${server.name}?`, confirmLabel: "Take back", destructive: true,
      message: `${props.workspace.name}'s sessions lose its tools. Your host keeps the server and its sign-in.` })) return;
    if (await action.run(async () => { await session().api(`${path()}/mcp-servers/${segment(server.connectionId)}`, { method: "DELETE" }); },
      `${props.workspace.name} no longer has ${server.name}.`)) resource.refresh();
  }
  async function add(server: NewMcpServer) {
    let added: KeptMcpServer | undefined;
    let accepted = false;
    const done = await action.run(async () => {
      const prefix = mcpPrefix(server.name);
      if (!prefix) throw new Error("Give it a name with a letter from a to z in it: its tools' names start with it.");
      if (resource.data()?.servers.some(item => item.used && item.prefix === prefix)) throw new Error(`This workspace has a server whose tools start with ${prefix}_ already: give this one another name.`);
      if ((resource.data()?.servers.filter(item => item.used).length ?? 0) >= remoteMcpLimits.servers) throw new Error(`This workspace has ${remoteMcpLimits.servers} servers already, the most its sessions use: have one turned off first.`);
      added = await keepMcpServer(server);
      if (added.error) throw new Error(`${added.connectorName} keeps ${added.name}, but its tools couldn't be listed, so it isn't lent here: ${added.error}. See to it under Settings → Profile → Accounts.`);
      try { accepted = (await session().api<Lent>(`${path()}/mcp-servers/${segment(added.id)}`, { method: "PUT" })).lent.accepted; }
      catch (reason) { throw new Error(`${added.connectorName} keeps ${added.name}, but it isn't lent here: ${errorMessage(reason)} Try again with Lend one of mine.`); }
    }, () => `Added.${server.signIn.method === "oauth" ? " Now sign in to it." : ""}${accepted ? "" : " An owner or admin accepts it before sessions have its tools."}`);
    if (!added) return;
    adding.set(false);
    refresh();
    if (done && server.signIn.method === "oauth") await signIn.start(added);
  }
  return (
    <Section title="Remote MCP servers" testID="workspace-mcp-servers" info={<View style={{ gap: 8 }}>
      <Note>A remote MCP server adds tools to this workspace's sessions. A member lends it: one of their hosts keeps its address and sign-in and makes every call, so no session and no other member's host sees the sign-in.</Note>
      <Note>Every member's sessions call it with the lender's account, whoever asks, while the lender's host is on. Its tools' names start with its prefix, and the lender says which of them only read: the others don't run in Read-only messages.</Note>
      <Note>Any member lends one. An owner or admin accepts it, turns it off or disallows it; one lent by an owner or admin is accepted at once. It goes when its lender takes it back, removes it or leaves.</Note>
      <Note>To use a server in your own sessions only, whatever workspace they are in, add it under Settings → Profile → Accounts instead.</Note>
    </View>} action={<>
      <Button small variant="outline" icon="users" label="Lend one of mine" testID="mcp-lend-mine" disabled={Boolean(refused) || action.busy()} onPress={() => { action.clear(); lending.set(true); }} />
      <Button small variant="outline" icon="plus" label="Add server" testID="mcp-add-server" disabled={Boolean(refused) || action.busy() || !resource.data()} onPress={() => { action.clear(); adding.set(true); }} />
    </>}>
      <ResourceState inline loading={resource.loading() && !resource.data()} error={resource.error()} retry={resource.refresh}>
        <If when={servers().length} else={<EmptyState title="No remote MCP servers">Lend one of yours, or add one, to give its tools to every member's sessions here.</EmptyState>}>
          <Each of={servers()} key={server => server.id}>
            {server => (
              <Row testID={`mcp-lent-${server().prefix}`} leading={<Icon name="sparkles" size={16} color={palette().muted} />} title={`${server().name} · ${server().prefix}_`}
                hint={`${hostOf(server().origin)} · lent by ${server().mine ? "you" : server().memberName}\n${standing(server(), keptAs(server())).hint}`}
                trailing={<>
                  <Badge tone={standing(server(), keptAs(server())).tone}>{standing(server(), keptAs(server())).label}</Badge>
                  <If when={unsigned(server())}>
                    {own => <Button small variant="primary" label="Sign in" testID={`mcp-lent-sign-in-${server().prefix}`} disabled={action.busy()} onPress={() => void signIn.start(own())} />}
                  </If>
                  <If when={answers() && server().state !== "accepted"}>
                    <Button small variant={server().state === "offered" ? "primary" : "outline"} label={server().state === "disabled" ? "Turn on" : "Accept"} testID={`mcp-accept-${server().prefix}`}
                      disabled={action.busy()} onPress={() => void accept(server())} />
                  </If>
                  <If when={answers() && server().state === "accepted"}>
                    <Button small variant="ghost" label="Turn off" testID={`mcp-turn-off-${server().prefix}`} disabled={action.busy()}
                      onPress={() => void answer(server(), "disabled", `${server().name} turned off. Sessions lose its tools from their next message.`)} />
                  </If>
                  <If when={answers() && !server().mine && server().state !== "disallowed"}>
                    <Button small variant="ghost" label="Disallow" testID={`mcp-disallow-${server().prefix}`} disabled={action.busy()} onPress={() => void disallow(server())} />
                  </If>
                  <If when={server().mine}>
                    <Button small variant="ghost" label="Take back" testID={`mcp-take-back-${server().prefix}`} disabled={action.busy()} onPress={() => void takeBack(server())} />
                  </If>
                </>} />
            )}
          </Each>
        </If>
      </ResourceState>
      <If when={refused}>{reason => <NotInBrowser testID="mcp-not-in-browser" title="Lending a server" reason={reason()} />}</If>
      <SignInPanel />
      <If when={!adding() && (action.error() || action.notice())}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
      <If when={adding()}>
        <AddMcpServerSheet workspace={props.workspace.name} busy={action.busy()} error={action.error()} close={() => { action.clear(); adding.set(false); }} save={add} />
      </If>
      <If when={lending()}>
        <LendMineSheet workspace={props.workspace} lent={resource.data()?.servers ?? []} close={() => lending.set(false)} changed={refresh} go={props.go} />
      </If>
    </Section>
  );
}

function LendMineSheet(props: { workspace: Workspace; lent: readonly LentMcpServer[]; close: () => void; changed: () => void; go?: (route: PageRoute) => void }) {
  const resource = createResource<{ connections: KeptMcpServer[] }>(() => mcpServersPath);
  const action = createAction();
  const lentAs = (server: KeptMcpServer) => props.lent.find(item => item.mine && item.connectionId === server.id);
  async function toggle(server: KeptMcpServer, on: boolean) {
    if (on && !await confirm({ title: `Lend ${server.name} to ${props.workspace.name}?`, confirmLabel: "Lend",
      message: `Every member's sessions there can then use its tools with your account on ${hostOf(server.url)}: what they do with it is done as you, and may spend what your account pays for. The sign-in stays on ${server.connectorName}, and you can take the server back at any time.` })) return;
    let accepted = false;
    if (await action.run(async () => {
      const answer = await session().api<Partial<Lent>>(`/api/workspaces/${segment(props.workspace.id)}/mcp-servers/${segment(server.id)}`, { method: on ? "PUT" : "DELETE" });
      accepted = answer.lent?.accepted === true;
    }, () => (!on ? `${props.workspace.name} no longer has ${server.name}.` : accepted ? awaitsSignIn(server) ? `Lent. ${props.workspace.name}'s sessions have ${server.name}'s tools once you sign in to it.` : `${props.workspace.name}'s sessions have ${server.name}'s tools from their next message.`
      : `${server.name} is offered to ${props.workspace.name}: an owner or admin accepts it.`))) props.changed();
  }
  return (
    <FormSheet open title={`Lend to ${props.workspace.name}`} onClose={props.close} testID="mcp-lend-sheet" footer={<Button label="Done" onPress={props.close} />}>
      <Note>Every member's sessions there have a lent server's tools and call them with your account, through your host.</Note>
      <ResourceState inline loading={resource.loading() && !resource.data()} error={resource.error()} retry={resource.refresh}>
        <If when={resource.data()?.connections.length}
          else={<EmptyState title="No remote MCP servers of yours"
            action={props.go ? <Button small variant="outline" label="Open Accounts" testID="mcp-lend-accounts" onPress={() => { props.close(); props.go?.({ name: "settings", section: "profile", tab: "accounts" }); }} /> : undefined}>
            None of your hosts that are up keeps one. Add one to this workspace with Add server, or in your profile, under Accounts.
          </EmptyState>}>
          <Each of={resource.data()?.connections ?? []} key={server => server.id}>
            {server => (
              <Row testID={`mcp-lend-${server().id}`} title={`${server().name} · ${hostOf(server().url)}`}
                hint={lentAs(server()) ? standing(lentAs(server())!, server()).hint : server().error ? `Not lent. Its tools couldn't be listed: ${server().error}` : `Not lent · kept by ${server().connectorName}`}
                trailing={<CheckControl testID={`mcp-lend-toggle-${server().id}`} label={`Lend ${server().name} to ${props.workspace.name}`} checked={Boolean(lentAs(server()))} disabled={action.busy()}
                  onChange={on => void toggle(server(), on)} />} />
            )}
          </Each>
        </If>
      </ResourceState>
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </FormSheet>
  );
}
