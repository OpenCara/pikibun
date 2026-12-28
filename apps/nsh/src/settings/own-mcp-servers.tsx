import { openUrl, signal, Text, untracked, View } from "nsh";
import { remoteMcpLimits, type KeptMcpServer, type RemoteMcpSignIn } from "../../../../packages/shared/src/remote-mcp";
import { descriptionSummary } from "../../../../packages/shared/src/workspace-tools";
import { segment } from "../shared";
import { session } from "../lib/auth";
import { createAction, createResource } from "../lib/resource";
import { Icon } from "../icons";
import { monospace, palette, text } from "../theme";
import { Checkbox, Field, TextField } from "../form";
import { Badge, Banner, Button, CardBody, CollapsibleRow, confirm, CopyButton, Feedback, FormSheet, Note, ResourceState, Row, Small } from "../ui";
import { Card, GroupTitle } from "./accounts";
import { signInForm } from "./workspace-mcp-servers";

const base = "/api/mcp-connections";
const pathOf = (server: KeptMcpServer) => `${base}/${segment(server.id)}`;

interface SignIn { server: KeptMcpServer; url: string; redirect: string }
interface NewServer { name: string; url: string; signIn: RemoteMcpSignIn; ownSessions: boolean }

const awaitsSignIn = (server: KeptMcpServer) => !server.error && !server.discoveredAt;

function hintOf(server: KeptMcpServer): string {
  const how = server.signIn === "oauth" ? "signed in with OAuth" : server.signIn === "none" ? "no sign-in" : `signs in with ${server.headerNames.join(", ")}`;
  const tools = `${server.tools.length} ${server.tools.length === 1 ? "tool" : "tools"}`;
  return `${server.url}\n${awaitsSignIn(server) ? "not signed in to yet" : `${how} · ${tools}`} · kept by ${server.connectorName}`;
}

export function OwnMcpServersGroup() {
  const resource = createResource<{ connections: KeptMcpServer[] }>(() => base);
  const servers = () => resource.data()?.connections ?? [];
  const action = createAction();
  const adding = signal(false);
  const signing = signal<SignIn | undefined>(undefined);
  const address = signal("");
  async function run(work: () => Promise<unknown>, notice: string) {
    if (await action.run(async () => { await work(); }, notice)) resource.refresh();
  }
  function endSignIn() {
    signing.set(undefined);
    address.set("");
    resource.refresh();
  }
  async function signIn(server: KeptMcpServer) {
    await action.run(async () => {
      const started = await session().api<{ url: string; redirect: string }>(`${pathOf(server)}/sign-in`, { method: "POST", body: {} });
      address.set("");
      signing.set({ server, url: started.url, redirect: started.redirect });
      await openUrl(started.url).catch(() => undefined);
    });
  }
  async function finishSignIn() {
    const current = untracked(signing);
    if (!current || action.busy() || !address().trim()) return;
    if (await action.run(async () => { await session().api(`${pathOf(current.server)}/sign-in/finish`, { method: "POST", body: { address: address().trim() } }); },
      `Signed in to ${current.server.name}.`)) endSignIn();
  }
  async function add(server: NewServer) {
    let added: KeptMcpServer | undefined;
    const done = await action.run(async () => { added = (await session().api<{ connection: KeptMcpServer }>(base, { method: "POST", body: { ...server } })).connection; },
      () => (added?.error ? "Added, but its tools couldn't be listed." : server.signIn.method === "oauth" ? "Added. Now sign in to it." : "Added."));
    if (!done) return;
    adding.set(false);
    resource.refresh();
    if (added && server.signIn.method === "oauth") await signIn(added);
  }
  async function remove(server: KeptMcpServer) {
    if (!await confirm({ title: `Remove ${server.name}?`, confirmLabel: "Remove", destructive: true,
      message: `${server.connectorName} forgets it and what it signs in with. Your sessions, and the workspaces it is lent to, lose its tools.` })) return;
    await run(() => session().api(pathOf(server), { method: "DELETE" }), `${server.name} removed.`);
  }
  const use = (server: KeptMcpServer, on: boolean) => run(() => session().api(`${pathOf(server)}/own-sessions`, { method: "PUT", body: { on } }),
    on ? `Your sessions get ${server.name}'s tools, in every workspace.` : `Your sessions no longer use ${server.name}.`);
  const reads = (server: KeptMcpServer, tool: string, on: boolean) => run(() => session().api(`${pathOf(server)}/read-only`, { method: "PUT",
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
                        onPress={() => void signIn(server())} />
                    </If>
                    <Button small variant="outline" icon="refresh" label="List tools again" testID={`own-mcp-discover-${server().id}`} disabled={action.busy()}
                      onPress={() => void run(() => session().api(`${pathOf(server())}/discover`, { method: "POST", body: {} }), "Asked it for its tools again.")} />
                    <Button small variant="ghost" icon="trash" label="Remove" testID={`own-mcp-remove-${server().id}`} disabled={action.busy()} onPress={() => void remove(server())} />
                  </View>
                </CollapsibleRow>
              )}
            </Each>
          </If>
        </ResourceState>
        <If when={signing()}>
          {current => (
            <CardBody>
              <View testID="own-mcp-sign-in" style={{ gap: 8 }}>
                <Banner tone="info" title={`Signing in to ${current().server.name} on ${current().server.connectorName}`}
                  actions={<>
                    <Button small variant="ghost" label="Cancel" disabled={action.busy()} onPress={endSignIn} />
                    <Button small variant="outline" label="Done" testID="own-mcp-sign-in-done" disabled={action.busy()} onPress={endSignIn} />
                  </>}>
                  {`Finish signing in in your browser. Its last page goes to ${current().redirect} on ${current().server.connectorName}: where that page says you're signed in, press Done. Where it couldn't load, because your browser runs on another device, paste its whole address below.`}
                </Banner>
                <Field label="Address">
                  <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                    <TextField testID="own-mcp-sign-in-address" flex monospace value={address()} onChange={value => address.set(value)} disabled={action.busy()}
                      placeholder="http://127.0.0.1:…" autoCapitalize="none" autoCorrect={false} maxLength={4096} onSubmit={() => void finishSignIn()} />
                    <Button small variant="primary" label="Finish" testID="own-mcp-sign-in-finish" disabled={action.busy() || !address().trim()} onPress={() => void finishSignIn()} />
                  </View>
                </Field>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View style={{ flex: 1 }}><Small>No browser opened? Copy this link into one. It works for 10 minutes.</Small></View>
                  <CopyButton value={current().url} label="Copy link" />
                </View>
              </View>
            </CardBody>
          )}
        </If>
        <If when={!adding() && (action.error() || action.notice())}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
      </Card>
      <If when={adding()}><AddServerSheet busy={action.busy()} error={action.error()} close={() => { action.clear(); adding.set(false); }} save={add} /></If>
    </View>
  );
}

function AddServerSheet(props: { busy: boolean; error: string; close: () => void; save: (server: NewServer) => Promise<void> }) {
  const name = signal("");
  const url = signal("");
  const ownSessions = signal(true);
  const form = signInForm("oauth", ["device"]);
  const ready = () => !!name().trim() && url().trim().startsWith("https://") && !!form.headers();
  function submit() {
    if (ready() && !props.busy) void props.save({ name: name().trim(), url: url().trim(), signIn: form.signIn(), ownSessions: ownSessions() });
  }
  return (
    <FormSheet open title="Add a remote MCP server" testID="own-mcp-sheet" onClose={() => { if (!props.busy) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={props.busy} onPress={props.close} />
        <Button testID="own-mcp-save" variant="primary" label={props.busy ? "Adding…" : "Add"} disabled={props.busy || !ready()} onPress={submit} />
      </>}>
      <Note>One of your hosts keeps it with what it signs in with, and makes every call to it. No session, and nobody else's host, sees the sign-in.</Note>
      <Field label="Name" hint="Its tools' names start with it: Linear gives linear_…">
        <TextField testID="own-mcp-name" value={name()} onChange={value => name.set(value)} disabled={props.busy} maxLength={remoteMcpLimits.name} placeholder="Linear" autoFocus />
      </Field>
      <Field label="Address" hint="The server's Streamable HTTP endpoint. A host reaches public https:// addresses only">
        <TextField testID="own-mcp-url" monospace value={url()} onChange={value => url.set(value)} disabled={props.busy} maxLength={remoteMcpLimits.url}
          placeholder="https://mcp.example.com/mcp" keyboardType="url" autoCapitalize="none" autoCorrect={false} />
      </Field>
      {form.fields(() => props.busy)}
      <Checkbox label="Use in all my sessions" testID="own-mcp-own-sessions" checked={ownSessions()} disabled={props.busy} onChange={on => ownSessions.set(on)}
        hint="In every workspace. In a session others can read, they see what its tools answer" />
      <Feedback error={props.error} />
    </FormSheet>
  );
}
