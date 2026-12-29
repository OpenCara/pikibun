import { signal, Text, View } from "nsh";
import type { KeptMcpServer } from "../../../../packages/shared/src/remote-mcp";
import { descriptionSummary } from "../../../../packages/shared/src/workspace-tools";
import { session } from "../lib/auth";
import { createAction, createResource } from "../lib/resource";
import { Icon } from "../icons";
import { monospace, palette, text } from "../theme";
import { Checkbox } from "../form";
import { Badge, Banner, Button, CardBody, CollapsibleRow, confirm, Feedback, ResourceState, Row, Small } from "../ui";
import { Card, GroupTitle } from "./accounts";
import { AddMcpServerSheet, keepMcpServer, mcpServerPath, mcpServersPath, mcpSignIn, type NewMcpServer } from "./mcp-server-sheet";

const awaitsSignIn = (server: KeptMcpServer) => !server.error && !server.discoveredAt;

function hintOf(server: KeptMcpServer): string {
  const how = server.signIn === "oauth" ? "signed in with OAuth" : server.signIn === "none" ? "no sign-in" : `signs in with ${server.headerNames.join(", ")}`;
  const tools = `${server.tools.length} ${server.tools.length === 1 ? "tool" : "tools"}`;
  return `${server.url}\n${awaitsSignIn(server) ? "not signed in to yet" : `${how} · ${tools}`} · kept by ${server.connectorName}`;
}

export function OwnMcpServersGroup() {
  const resource = createResource<{ connections: KeptMcpServer[] }>(() => mcpServersPath);
  const servers = () => resource.data()?.connections ?? [];
  const action = createAction();
  const adding = signal(false);
  const signIn = mcpSignIn(action, () => resource.refresh());
  const SignInPanel = signIn.Panel;
  async function run(work: () => Promise<unknown>, notice: string) {
    if (await action.run(async () => { await work(); }, notice)) resource.refresh();
  }
  async function add(server: NewMcpServer) {
    let added: KeptMcpServer | undefined;
    const done = await action.run(async () => { added = await keepMcpServer(server); },
      () => (added?.error ? "Added, but its tools couldn't be listed." : server.signIn.method === "oauth" ? "Added. Now sign in to it." : "Added."));
    if (!done) return;
    adding.set(false);
    resource.refresh();
    if (added && server.signIn.method === "oauth") await signIn.start(added);
  }
  async function remove(server: KeptMcpServer) {
    if (!await confirm({ title: `Remove ${server.name}?`, confirmLabel: "Remove", destructive: true,
      message: `${server.connectorName} forgets it and what it signs in with. Your sessions, and the workspaces it is lent to, lose its tools.` })) return;
    await run(() => session().api(mcpServerPath(server), { method: "DELETE" }), `${server.name} removed.`);
  }
  const use = (server: KeptMcpServer, on: boolean) => run(() => session().api(`${mcpServerPath(server)}/own-sessions`, { method: "PUT", body: { on } }),
    on ? `Your sessions get ${server.name}'s tools, in every workspace.` : `Your sessions no longer use ${server.name}.`);
  const reads = (server: KeptMcpServer, tool: string, on: boolean) => run(() => session().api(`${mcpServerPath(server)}/read-only`, { method: "PUT",
    body: { tools: server.tools.filter(item => (item.name === tool ? on : item.readOnly)).map(item => item.name) } }),
    on ? `${tool} now runs in Read-only messages too.` : `${tool} no longer runs in Read-only messages.`);
  return (
    <View testID="own-mcp-servers" style={{ gap: 8 }}>
      <GroupTitle action={<Button small variant="ghost" icon="plus" label="Add" testID="own-mcp-add" onPress={() => { action.clear(); adding.set(true); }} />}>Remote MCP servers</GroupTitle>
      <Card>
        <ResourceState inline loading={resource.loading() && !resource.data()} error={resource.error()} retry={resource.refresh}>
          <If when={servers().length} else={<Row title="No remote MCP servers" hint="Add one to use its tools in your own sessions, in every workspace" />}>
            <Each of={servers()} key={server => server.id}>
              {server => (
                <CollapsibleRow testID={`own-mcp-${server().id}`} leading={<Icon name="sparkles" size={16} color={palette().muted} />} title={server().name} hint={hintOf(server())}
                  trailing={<Badge tone={server().error ? "danger" : server().ownSessions ? "success" : "neutral"}>{server().error ? "Error" : server().ownSessions ? "In your sessions" : "Kept"}</Badge>}>
                  <If when={server().error}><Banner tone="danger" title="Its tools couldn't be listed">{server().error!}</Banner></If>
                  <Checkbox label="Use in all my sessions" testID={`own-mcp-use-${server().id}`} checked={server().ownSessions === true} disabled={action.busy()}
                    hint="In every workspace, on each of your hosts. Only messages you send run its tools; other people's sessions never get them"
                    onChange={on => void use(server(), on)} />
                  <Each of={server().tools} key={tool => tool.name}>
                    {tool => (
                      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4, paddingVertical: 8, borderTopWidth: 1, borderColor: palette().border }}>
                        <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
                          <Text style={{ fontFamily: monospace, fontSize: text.small, color: palette().text }}>{tool().name}</Text>
                          <Small>{descriptionSummary(tool().description, 200) || "No description"}</Small>
                        </View>
                        <Checkbox label="Read-only" testID={`own-mcp-reads-${server().id}-${tool().name}`} checked={tool().readOnly} disabled={action.busy()}
                          onChange={on => void reads(server(), tool().name, on)} />
                      </View>
                    )}
                  </Each>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    <View style={{ flex: 1 }} />
                    <If when={server().signIn === "oauth" || server().signIn === "none"}>
                      <Button small variant="outline" label={server().signIn === "oauth" ? "Sign in again" : "Sign in"} testID={`own-mcp-sign-in-${server().id}`} disabled={action.busy()}
                        onPress={() => void signIn.start(server())} />
                    </If>
                    <Button small variant="outline" icon="refresh" label="List tools again" testID={`own-mcp-discover-${server().id}`} disabled={action.busy()}
                      onPress={() => void run(() => session().api(`${mcpServerPath(server())}/discover`, { method: "POST", body: {} }), "Asked it for its tools again.")} />
                    <Button small variant="ghost" icon="trash" label="Remove" testID={`own-mcp-remove-${server().id}`} disabled={action.busy()} onPress={() => void remove(server())} />
                  </View>
                </CollapsibleRow>
              )}
            </Each>
          </If>
        </ResourceState>
        <SignInPanel />
        <If when={!adding() && (action.error() || action.notice())}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
      </Card>
      <If when={adding()}><AddMcpServerSheet busy={action.busy()} error={action.error()} close={() => { action.clear(); adding.set(false); }} save={add} /></If>
    </View>
  );
}
