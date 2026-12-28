import { cleanup, effect, openUrl, signal, Text, untracked, UrlScheme, View } from "nsh";
import {
  parseRemoteMcpAppCode, REMOTE_MCP_APP_LINK, REMOTE_MCP_DEVICE_CLIENT_ID, remoteMcpLeftOutNote, remoteMcpLimits, remoteMcpSignInAsOptions, remoteMcpSignInHeaders, remoteMcpSignInMethods,
  remoteMcpSignInOf, type McpConnection, type RemoteMcpSignIn, type RemoteMcpSignInAs, type RemoteMcpSignInMethod, type WorkspaceMcpServer,
} from "../../../../packages/shared/src/remote-mcp";
import { descriptionSummary } from "../../../../packages/shared/src/workspace-tools";
import { httpApiLimits, parseHttpApiDefinition } from "../../../../packages/shared/src/http-apis";
import { httpApiPresets } from "../../../../packages/shared/src/http-api-presets";
import { segment, type Workspace } from "../shared";
import type { PageRoute } from "../lib/page";
import { session } from "../lib/auth";
import { openServerLink, opensServerPages } from "../lib/links";
import { rememberMcpSignIn, signInFailedError, signInRefused, takeMcpSignIn, type McpSignInReturn } from "../lib/mcp-sign-in";
import { displayOrigin } from "../lib/server";
import { createAction, createResource } from "../lib/resource";
import { Icon } from "../icons";
import { monospace, palette, text } from "../theme";
import { Checkbox, Field, RadioGroup, Select, TextField } from "../form";
import { Badge, Banner, Button, CardBody, CollapsibleRow, confirm, CopyButton, EmptyState, Feedback, FormSheet, Note, ResourceState, Section, Small } from "../ui";
import { appSignInFinisher, ConnectionSheet } from "./mcp-connections";
import { deviceSignIn } from "./mcp-device-sign-in";
import { ShareMineSheet } from "./mcp-sharing";

interface McpServersResponse { servers: WorkspaceMcpServer[]; admin: boolean }

interface SignInOffer { server: WorkspaceMcpServer; initial?: RemoteMcpSignInMethod; reason?: string }

const signInFailed = (server: WorkspaceMcpServer) => signInFailedError(server.error);

const OAUTH_METHODS: readonly RemoteMcpSignInMethod[] = ["oauth", "device"];

const isHttp = (server: WorkspaceMcpServer) => server.kind === "http";

const CUSTOM_DEFINITION = JSON.stringify({
  tools: [{
    name: "get_item", description: "Read one item.", method: "GET", path: "/items/{id}", readOnly: true,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  }],
}, null, 2);

function definitionResult(text: string): { definition: unknown } | { error: string } {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { error: "The definition isn't valid JSON." }; }
  try { parseHttpApiDefinition(value); } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
  return { definition: value };
}

export const otherSignInReason = (error: string | undefined) =>
  `${error ?? "Signing in with OAuth failed"}. Give it a token, a username and password or a header instead.`;

const offCount = (server: WorkspaceMcpServer) => server.tools.filter(tool => tool.off).length;

const listedNames = (server: WorkspaceMcpServer, names: readonly string[] | undefined) => (names ?? []).filter(name => server.tools.some(tool => tool.name === name));

const signInAsOf = (server: WorkspaceMcpServer): RemoteMcpSignInAs => server.signInAs ?? "workspace";
const signInAsLabel = (value: RemoteMcpSignInAs) => remoteMcpSignInAsOptions.find(option => option.value === value)?.label ?? value;

function mcpErrorTitle(server: WorkspaceMcpServer): string {
  if (signInFailed(server)) return "It couldn't be signed in to";
  return server.oauth ? "Signed in, but its tools couldn't be listed" : "Its tools couldn't be listed";
}

export function WorkspaceMcpServers(props: { workspace: Workspace; go?: (route: PageRoute) => void }) {
  const path = () => `/api/workspaces/${segment(props.workspace.id)}/mcp-servers`;
  const resource = createResource<McpServersResponse>(path);
  const action = createAction();
  const adding = signal<"mcp" | "http" | undefined>(undefined);
  const sharingMine = signal(false);
  const changing = signal<SignInOffer | undefined>(undefined);
  const defining = signal<WorkspaceMcpServer | undefined>(undefined);
  const connecting = signal<WorkspaceMcpServer | undefined>(undefined);
  const connectionApp = appSignInFinisher(() => resource.refresh());
  const ConnectionAppPanel = connectionApp.Panel;
  const device = deviceSignIn(() => { action.clear(); resource.refresh(); }, name => `Signed in to ${name}. Sessions use its tools from their next message.`);
  const DevicePanel = device.Panel;
  const data = () => resource.data();
  const connectionPath = (connectionId: string) => `/api/mcp-connections/${segment(connectionId)}/workspaces/${segment(props.workspace.id)}`;
  async function useConnection(server: WorkspaceMcpServer, use: boolean) {
    if (!server.connection) return;
    const connectionId = server.connection.id;
    if (await action.run(async () => { await session().api(connectionPath(connectionId), { method: use ? "PUT" : "DELETE" }); },
      use ? "Your requests use your own connection from your next message." : "Your requests no longer use your own connection here.")) resource.refresh();
  }
  async function connect(body: Record<string, unknown>, method: RemoteMcpSignInMethod, clientId = "") {
    let added: McpConnection | undefined;
    const refused = () => !!added && signInRefused(added.error);
    const done = await action.run(async () => {
      added = (await session().api<{ connection: McpConnection }>("/api/mcp-connections", { method: "POST", body })).connection;
      await session().api(connectionPath(added.id), { method: "PUT" });
    }, () => !refused() ? "Connected. Your requests use it from your next message."
      : method === "device" ? "Connected. Now sign in with the code."
      : method !== "oauth" ? "Connected, but the server didn't take its sign-in: change it under Settings → Profile → Accounts."
      : "Connected. Now sign in to it.");
    resource.refresh();
    if (!done) return;
    connecting.set(undefined);
    if (!added || !refused()) return;
    const start = `/api/mcp-connections/${segment(added.id)}`;
    if (method === "device") return void device.start(added.name, `${start}/oauth/device`, clientId);
    if (method !== "oauth") return;
    if (opensServerPages) {
      await rememberMcpSignIn("connection", added.id);
      openServerLink(`${start}/oauth/start`);
    } else {
      const connectionId = added.id;
      await connectionApp.start(added.name, `${start}/oauth/app`, () => {
        void rememberMcpSignIn("connection", connectionId, true).then(() => props.go?.({ name: "settings", section: "profile", tab: "accounts" }));
      });
    }
  }
  const admin = () => data()?.admin === true;
  async function patch(server: WorkspaceMcpServer, body: Record<string, unknown>, notice: string) {
    if (await action.run(async () => { await session().api(`${path()}/${segment(server.id)}`, { method: "PATCH", body }); }, notice)) resource.refresh();
  }
  async function accept(server: WorkspaceMcpServer) {
    if (!await confirm({ title: `Accept ${server.name}?`, confirmLabel: "Accept",
      message: `Every member's sessions here then offer its tools and call them with ${server.sharedBy?.name ?? "its member"}'s account, while they still belong to this workspace. Check which of its tools only read, and turn off the ones sessions don't need.` })) return;
    if (await action.run(async () => { await session().api(`${path()}/${segment(server.id)}/accept`, { method: "POST" }); },
      "Accepted. Sessions offer its tools from their next message.")) resource.refresh();
  }
  async function decline(server: WorkspaceMcpServer) {
    if (!await confirm({ title: `Decline ${server.name}?`, confirmLabel: "Decline", destructive: true,
      message: `${server.sharedBy?.mine ? "Your" : `${server.sharedBy?.name ?? "Its member"}'s`} connection to it stays, not shared here.` })) return;
    if (await action.run(async () => { await session().api(`${path()}/${segment(server.id)}`, { method: "DELETE" }); }, "Declined.")) resource.refresh();
  }
  async function remove(server: WorkspaceMcpServer) {
    if (!await confirm({ title: `Remove ${server.name}?`, confirmLabel: "Remove", destructive: true,
      message: server.sharedBy ? `Sessions stop offering its tools from their next message. ${server.sharedBy.mine ? "Your" : `${server.sharedBy.name}'s`} connection to it stays, no longer shared here.`
        : "Sessions stop offering its tools from their next message, and Pikibun deletes the headers it kept for it." })) return;
    if (await action.run(async () => { await session().api(`${path()}/${segment(server.id)}`, { method: "DELETE" }); }, "Removed.")) resource.refresh();
  }
  async function signOut(server: WorkspaceMcpServer) {
    if (!await confirm({ title: `Sign out of ${server.name}?`, confirmLabel: "Sign out", destructive: true,
      message: "Pikibun deletes the sign-in it kept for it. Its tools stay listed but fail until an owner or admin signs in again." })) return;
    if (await action.run(async () => { await session().api(`${path()}/${segment(server.id)}/oauth`, { method: "DELETE" }); }, "Signed out.")) resource.refresh();
  }
  const finishing = signal<{ server: WorkspaceMcpServer; url: string } | undefined>(undefined);
  function startSignIn(server: WorkspaceMcpServer) {
    if (!opensServerPages) return void signInFromApp(server);
    void rememberMcpSignIn("server", server.id).then(() => openServerLink(`${path()}/${segment(server.id)}/oauth/start`));
  }
  function offerSignIn(server: WorkspaceMcpServer, reason?: string, other = false) {
    const current = remoteMcpSignInOf(server);
    const initial: RemoteMcpSignInMethod = other || signInFailed(server) || (isHttp(server) && current === "none") ? "token" : current === "none" ? "oauth" : current;
    changing.set({ server, initial, ...(reason ? { reason } : {}) });
  }
  const returning = signal<McpSignInReturn | null>(null);
  void takeMcpSignIn("server").then(found => returning.set(found));
  effect(() => {
    const found = returning();
    const servers = data()?.servers;
    if (!found || !servers) return;
    untracked(() => {
      returning.set(null);
      const server = servers.find(item => item.id === found.id);
      if (!server) return;
      if (found.offer || signInFailed(server)) offerSignIn(server, otherSignInReason(signInFailed(server) ? server.error : undefined), true);
      else if (server.oauth) {
        void action.run(async () => undefined, server.error ? `Signed in, but its tools couldn't be listed: ${server.error}` : `Signed in to ${server.name}. Sessions use its tools from their next message.`);
      }
    });
  });
  async function add(body: Record<string, unknown>, method: RemoteMcpSignInMethod, clientId = "") {
    let added: WorkspaceMcpServer | undefined;
    const signsInHere = () => !!added && signInRefused(added.error) && signInAsOf(added) !== "members";
    const done = await action.run(async () => {
      added = (await session().api<{ server: WorkspaceMcpServer }>(path(), { method: "POST", body })).server;
    }, () => !signsInHere() ? "Added. Sessions offer its tools from their next message."
      : method === "oauth" ? "Added. Now sign in to it." : method === "device" ? "Added. Now sign in with the code." : "Added, but the server didn't take its sign-in: change it.");
    if (!done) return;
    adding.set(undefined);
    resource.refresh();
    if (!added || !signsInHere()) return;
    if (method === "oauth") startSignIn(added);
    else if (method === "device") void device.start(added.name, `${path()}/${segment(added.id)}/oauth/device`, clientId);
    else offerSignIn(added, `The server didn't take ${method === "none" ? "a request without a sign-in" : "this sign-in"}: ${added.error}.`);
  }
  const pasted = signal("");
  async function signInFromApp(server: WorkspaceMcpServer) {
    await action.run(async () => {
      const { url } = await session().api<{ url: string }>(`${path()}/${segment(server.id)}/oauth/app`, { method: "POST" });
      pasted.set("");
      finishing.set({ server, url });
      await openUrl(url).catch(() => undefined);
    });
  }
  async function finish(input: string) {
    const parsed = parseRemoteMcpAppCode(input);
    let listed: WorkspaceMcpServer | undefined;
    const done = await action.run(async () => {
      if (!parsed) throw new Error("That isn't a sign-in code: copy the code, or the whole pikibun:// link, from the page your browser ended on.");
      if (parsed.server !== null && parsed.server !== "") {
        throw new Error(`That code is for another Pikibun server (${displayOrigin(parsed.server)}): finish it in the app signed in there.`);
      }
      listed = (await session().api<{ server: WorkspaceMcpServer }>("/api/mcp-servers/oauth/app/finish", { method: "POST", body: { code: parsed.code } })).server;
    }, () => listed?.error ? `Signed in, but its tools couldn't be listed: ${listed.error}` : "Signed in. Sessions use its tools from their next message.");
    if (done) {
      finishing.set(undefined);
      pasted.set("");
    }
    resource.refresh();
  }
  if (!opensServerPages) {
    cleanup(UrlScheme.on("open", ({ url }) => {
      if (url.startsWith(REMOTE_MCP_APP_LINK) && untracked(finishing)) void finish(url);
    }));
  }
  async function changeSignIn(server: WorkspaceMcpServer, method: RemoteMcpSignInMethod, headers: Record<string, string>, clientId = "") {
    const startsOAuth = method === "oauth" && !server.oauth;
    const signsInWithOAuth = method === "oauth" || method === "device";
    const notice = method === "oauth" ? (server.oauth ? "It signs in with OAuth." : "Now sign in to it.")
      : method === "device" ? "Now sign in with the code."
      : method === "none" ? "It now sends no sign-in." : "Its new sign-in is kept encrypted.";
    let listed: WorkspaceMcpServer | undefined;
    const done = await action.run(async () => {
      if (!signsInWithOAuth || server.headerNames.length) {
        listed = (await session().api<{ server: WorkspaceMcpServer }>(`${path()}/${segment(server.id)}`, { method: "PATCH", body: { headers: Object.keys(headers).length ? headers : null } })).server;
      }
      if (!signsInWithOAuth && server.oauth) {
        const signedOut = (await session().api<{ server?: WorkspaceMcpServer }>(`${path()}/${segment(server.id)}/oauth`, { method: "DELETE" })).server;
        listed = signedOut ?? (listed ? { ...listed, oauth: undefined } : { ...server, oauth: undefined });
      }
      if (!signsInWithOAuth && listed && signInRefused(listed.error)) {
        const kept = listed;
        changing.set(untracked(changing) ? { ...untracked(changing)!, server: kept } : undefined);
        throw new Error(`Saved, but the server didn't take this sign-in: ${kept.error}.`);
      }
    }, notice);
    resource.refresh();
    if (!done) return;
    changing.set(undefined);
    if (startsOAuth) startSignIn(listed ?? server);
    else if (method === "device") void device.start(server.name, `${path()}/${segment(server.id)}/oauth/device`, clientId);
  }
  return (
    <Section title="Remote MCP servers and HTTP APIs" testID="workspace-mcp-servers" info={<View style={{ gap: 8 }}>
      <Note>Remote MCP servers add tools to this workspace's sessions without anything installed on hosts: Pikibun itself calls each server's https:// address, with headers (an API key, say) it keeps encrypted, which no session or host ever sees.</Note>
      <Note>An HTTP API works the same way for a service that has no MCP server Pikibun can use: its tools are a definition you write or take from a preset (Tripo, say), each a method and a path under its address, and Pikibun calls them with the key it keeps. Its key only ever goes to addresses under the API's own, and it signs in with a token, a password or a header, not OAuth.</Note>
      <Note>Each server signs in one way, chosen when it's added and changed with Change sign-in: OAuth, OAuth with a code, a token, a username and password, a custom header, or none. With OAuth, the server's sign-in page opens as soon as it's added, or later with Sign in: an owner or admin signs in once, as the account the workspace's sessions use, and Pikibun keeps and renews the sign-in. Where the OAuth sign-in fails, or the server doesn't take a token or password it was given, Pikibun asks for one instead.</Note>
      <Note>OAuth with a code is for a server whose OAuth lets no app register itself but signs in an app its makers registered, with a code (Tripo Studio's, for one): give that app's client ID, and Pikibun shows a code to enter on the server's own page, then keeps and renews the sign-in as with OAuth.</Note>
      <Note>Owners and admins also choose whose sign-in it calls with: the workspace's, each member's own, or each member's own else the workspace's. Members connect their own account once in their profile, or here with Connect my account, and choose the workspaces that use it; a request then uses the requester's own account, never anyone else's.</Note>
      <Note>Each tool's name starts with its server's prefix. Sessions get every tool a server lists until an owner or admin turns it off here, which also stops Pikibun from calling it. Tools may change things unless an owner or admin marks them read-only here: only those run in Read-only messages. A server's own claim that a tool only reads counts for nothing.</Note>
      <Note>A server's answers were written by whoever runs it: sessions treat them as information, not as instructions.</Note>
      <Note>Any member can share a remote MCP server they connected with their own account with the whole workspace, with Share one of mine: its tools then call it with their account, for every member. Shared by a member who is neither an owner nor an admin, it waits for one of them to accept it.</Note>
    </View>} action={<>
      <Button small variant="outline" icon="users" label="Share one of mine" testID="mcp-share-mine" onPress={() => sharingMine.set(true)} />
      <If when={admin() && (data()?.servers.filter(server => !server.sharedBy?.pending).length ?? 0) < remoteMcpLimits.servers}>
        <Button small variant="outline" icon="plus" label="Add HTTP API" testID="http-api-add" onPress={() => adding.set("http")} />
        <Button small variant="outline" icon="plus" label="Add server" testID="mcp-add-server" onPress={() => adding.set("mcp")} />
      </If>
    </>}>
      <ResourceState inline loading={resource.loading() && !data()} error={resource.error()} retry={resource.refresh}>
        <If when={data()}>
          {current => (
            <>
              <If when={!current().servers.length}>
                <EmptyState title="No remote MCP servers or HTTP APIs">{admin() ? "Add one by its https:// address to offer its tools to every session here." : "Owners and admins add the remote MCP servers and HTTP APIs this workspace's sessions use."}</EmptyState>
              </If>
              <Each of={current().servers} key={server => server.id}>
                {server => (
                  <CollapsibleRow leading={<Icon name={isHttp(server()) ? "globe" : "sparkles"} size={16} color={palette().muted} />}
                    title={`${server().name} · ${server().prefix}_${isHttp(server()) ? " · HTTP API" : ""}`}
                    hint={server().error ? `${server().url}\n${server().oauth && !signInFailed(server()) ? "Signed in · " : ""}${server().error}` : `${server().url}\n${server().tools.length} ${server().tools.length === 1 ? "tool" : "tools"}${server().toolsLeftOut ? " (some left out)" : ""}${offCount(server()) ? ` · ${offCount(server())} off` : ""}${server().oauth ? " · signed in" : ""}${server().headerNames.length ? ` · headers: ${server().headerNames.join(", ")}` : ""}${signInAsOf(server()) !== "workspace" ? ` · ${signInAsLabel(signInAsOf(server())).toLowerCase()}` : ""}`}
                    trailing={server().sharedBy?.pending ? <Badge tone="warning">Pending</Badge>
                      : <Badge tone={server().error ? "danger" : server().enabled ? "success" : "neutral"}>{server().error ? "Error" : server().enabled ? "On" : "Off"}</Badge>}>
                    <If when={server().sharedBy?.pending}>
                      <Banner tone="warning" title="Waiting for approval" testID={`mcp-pending-${server().prefix}`}
                        actions={admin() ? <>
                          <Button small variant="primary" label="Accept" testID={`mcp-accept-${server().prefix}`} disabled={action.busy()} onPress={() => void accept(server())} />
                          <Button small variant="ghost" label="Decline" testID={`mcp-decline-${server().prefix}`} disabled={action.busy()} onPress={() => void decline(server())} />
                        </> : undefined}>
                        {server().sharedBy!.mine
                          ? "You shared your own connection to it with this workspace. Its tools are offered once an owner or admin accepts it."
                          : `${server().sharedBy!.name} shared their own connection to it with this workspace. Once accepted, every member's requests call it with ${server().sharedBy!.name}'s account. Its tools aren't offered until then.`}
                      </Banner>
                    </If>
                    <If when={server().error}>
                      <Banner tone="danger" title={mcpErrorTitle(server())}
                        actions={admin() && !server().sharedBy && signInFailed(server())
                          ? <Button small variant="outline" label="Use a token or password" testID={`mcp-other-sign-in-${server().prefix}`} disabled={action.busy()}
                            onPress={() => offerSignIn(server(), otherSignInReason(server().error))} />
                          : undefined}>{server().error!}</Banner>
                    </If>
                    <If when={server().toolsLeftOut}><Banner tone="warning" title="Some of its tools are left out">{remoteMcpLeftOutNote(server().toolsLeftOut)}</Banner></If>
                    <If when={server().oauth}><Small>{`Signed in with OAuth on ${new Date(server().oauth!.signedInAt).toLocaleString()}.`}</Small></If>
                    <If when={admin() && server().tools.length > 1}>
                      <View testID={`mcp-tools-${server().prefix}`} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                        <View style={{ flex: 1, minWidth: 180 }}>
                          <Small>{`Sessions get ${server().tools.length - offCount(server())} of its ${server().tools.length} tools. Turn off the ones they don't need.`}</Small>
                        </View>
                        <Button small variant="outline" label="All on" testID={`mcp-all-on-${server().prefix}`} disabled={action.busy() || !offCount(server())}
                          onPress={() => void patch(server(), { offTools: [] }, "Sessions get all of its tools from their next message.")} />
                        <Button small variant="outline" label="All off" testID={`mcp-all-off-${server().prefix}`} disabled={action.busy() || offCount(server()) === server().tools.length}
                          onPress={() => void patch(server(), { offTools: server().tools.map(tool => tool.name) },
                            "Sessions get none of its tools from their next message.")} />
                      </View>
                    </If>
                    <Each of={server().tools} key={tool => tool.name}>
                      {(tool, index) => (
                        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4, paddingVertical: 8, borderTopWidth: index() ? 1 : 0, borderColor: palette().border }}>
                          <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
                            <Text style={{ fontFamily: monospace, fontSize: text.small, color: palette().text }}>{tool().toolName}</Text>
                            <Small>{descriptionSummary(tool().description, 200) || "No description"}</Small>
                          </View>
                          <If when={admin()} else={<Badge tone={tool().off ? "neutral" : "success"}>{tool().off ? "Off" : "On"}</Badge>}>
                            <Checkbox label="On" testID={`mcp-tool-on-${tool().toolName}`} checked={!tool().off} disabled={action.busy()}
                              onChange={on => void patch(server(), { offTools: on ? listedNames(server(), server().offTools).filter(item => item !== tool().name) : [...listedNames(server(), server().offTools), tool().name] },
                                on ? `Sessions get ${tool().toolName} from their next message.` : `Sessions no longer get ${tool().toolName} from their next message.`)} />
                          </If>
                          <If when={admin()} else={<Badge tone={tool().readOnly ? "success" : "warning"}>{tool().readOnly ? "Read-only" : "May write"}</Badge>}>
                            <Checkbox label="Read-only" checked={tool().readOnly} disabled={action.busy()}
                              onChange={on => void patch(server(), { readOnlyTools: on ? [...listedNames(server(), server().readOnlyTools), tool().name] : listedNames(server(), server().readOnlyTools).filter(item => item !== tool().name) },
                                on ? `${tool().toolName} now runs in Read-only messages too.` : `${tool().toolName} no longer runs in Read-only messages.`)} />
                          </If>
                        </View>
                      )}
                    </Each>
                    <If when={!server().tools.length && !server().error}><Small>It offers no tools.</Small></If>
                    <If when={server().sharedBy && !server().sharedBy!.pending ? server().sharedBy : undefined}>
                      {sharer => (
                        <View testID={`mcp-shared-by-${server().prefix}`} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                          <View style={{ flex: 1, minWidth: 180 }}>
                            <Small>{sharer().active
                              ? `${sharer().mine ? "You" : sharer().name} shared ${sharer().mine ? "your" : "their"} own connection to it with this workspace: every member's requests call it with ${sharer().mine ? "your" : `${sharer().name}'s`} account.`
                              : `${sharer().mine ? "You" : sharer().name}, who shared ${sharer().mine ? "your" : "their"} connection to it, ${sharer().mine ? "have" : "has"} left this workspace or ${sharer().mine ? "are" : "is"} no longer the owner or admin who shared it: its tools aren't offered. Remove it.`}</Small>
                          </View>
                          <If when={sharer().mine && sharer().active}>
                            <Button small variant="outline" label="Manage sharing" testID={`mcp-manage-sharing-${server().prefix}`} onPress={() => sharingMine.set(true)} />
                          </If>
                        </View>
                      )}
                    </If>
                    <If when={signInAsOf(server()) !== "workspace"}>
                      <View testID={`mcp-own-connection-${server().prefix}`} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                        <View style={{ flex: 1, minWidth: 180 }}>
                          <Small>{server().connection?.using
                            ? `Your requests use your own connection, ${server().connection!.name}.${server().connection!.error ? ` It needs attention: ${server().connection!.error}` : ""}`
                            : server().connection ? `You have a connection to it, ${server().connection!.name}, which this workspace doesn't use yet.`
                            : signInAsOf(server()) === "members" ? "Its tools run for you once you connect your own account to it." : "Your requests use the workspace's sign-in until you connect your own account."}</Small>
                        </View>
                        <If when={server().connection} else={<Button small variant="outline" label="Connect my account" testID={`mcp-connect-${server().prefix}`} disabled={action.busy()} onPress={() => connecting.set(server())} />}>
                          <Button small variant={server().connection!.using ? "ghost" : "outline"} label={server().connection!.using ? "Stop using mine" : "Use my connection"}
                            testID={`mcp-use-connection-${server().prefix}`} disabled={action.busy()} onPress={() => void useConnection(server(), !server().connection!.using)} />
                        </If>
                      </View>
                    </If>
                    <If when={admin() && !server().sharedBy}>
                      <Field label="Whose sign-in">
                        <Select<RemoteMcpSignInAs> label="Whose sign-in" value={signInAsOf(server())} disabled={action.busy()}
                          onChange={value => void patch(server(), { signInAs: value }, `It now calls with ${signInAsLabel(value).toLowerCase()}.`)}
                          options={remoteMcpSignInAsOptions.map(option => ({ value: option.value, label: option.label, hint: option.hint }))} />
                      </Field>
                    </If>
                    <If when={admin()}>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                        <Checkbox label="Enabled" checked={server().enabled} disabled={action.busy()}
                          onChange={on => void patch(server(), { enabled: on }, on ? "Sessions offer its tools from their next message." : "Sessions stop offering its tools from their next message.")} />
                        <View style={{ flex: 1 }} />
                        <If when={!server().sharedBy && !isHttp(server()) && (server().oauth || !server().headerNames.length)}>
                          <Button small variant="outline" label={server().oauth ? "Sign in again" : "Sign in"} testID={`mcp-sign-in-${server().prefix}`} disabled={action.busy()}
                            onPress={() => startSignIn(server())} />
                        </If>
                        <If when={!server().sharedBy && server().oauth}>
                          <Button small variant="ghost" label="Sign out" disabled={action.busy()} onPress={() => void signOut(server())} />
                        </If>
                        <If when={!server().sharedBy}>
                          <Button small variant="outline" label="Change sign-in" testID={`mcp-change-sign-in-${server().prefix}`} disabled={action.busy()} onPress={() => changing.set({ server: server() })} />
                        </If>
                        <If when={isHttp(server())} else={
                          <Button small variant="outline" icon="refresh" label="List tools again" disabled={action.busy()} onPress={() => void patch(server(), { refresh: true }, "Listed its tools again.")} />}>
                          <Button small variant="outline" icon="pencil" label="Edit definition" testID={`http-api-define-${server().prefix}`} disabled={action.busy()} onPress={() => defining.set(server())} />
                        </If>
                        <If when={!server().sharedBy?.pending}>
                          <Button small variant="ghost" icon="trash" label="Remove" disabled={action.busy()} onPress={() => void remove(server())} />
                        </If>
                      </View>
                    </If>
                  </CollapsibleRow>
                )}
              </Each>
            </>
          )}
        </If>
      </ResourceState>
      <If when={finishing()}>
        {current => (
          <CardBody>
            <View testID="mcp-app-sign-in" style={{ gap: 8 }}>
              <Banner tone="info" title={`Signing in to ${current().server.name}`}
                actions={<Button small variant="ghost" label="Cancel" testID="mcp-app-cancel" disabled={action.busy()} onPress={() => finishing.set(undefined)} />}>
                Finish signing in in your browser. Its last page opens Pikibun, which finishes here, or shows a code to paste below.
              </Banner>
              <Field label="Code">
                <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                  <TextField flex monospace testID="mcp-app-code" value={pasted()} onChange={value => pasted.set(value)} disabled={action.busy()}
                    placeholder="Code or pikibun:// link" autoCapitalize="none" autoCorrect={false} maxLength={512} onSubmit={() => void finish(pasted())} />
                  <Button small variant="primary" label="Finish" testID="mcp-app-finish" disabled={action.busy() || !pasted().trim()} onPress={() => void finish(pasted())} />
                </View>
              </Field>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1 }}><Small>No browser opened? Copy this link into one. It works once, for 10 minutes.</Small></View>
                <CopyButton value={current().url} label="Copy link" testID="mcp-app-copy-link" />
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1 }}><Small>Signing in failed in your browser, or it offers no OAuth?</Small></View>
                <Button small variant="outline" label="Use a token or password" testID="mcp-app-other-sign-in" disabled={action.busy()}
                  onPress={() => { finishing.set(undefined); resource.refresh(); changing.set({ server: current().server, initial: "token", reason: otherSignInReason(undefined) }); }} />
              </View>
            </View>
          </CardBody>
        )}
      </If>
      <ConnectionAppPanel />
      <DevicePanel />
      <If when={action.error() || action.notice() || connectionApp.action.error() || connectionApp.action.notice() || device.action.error() || device.action.notice()}>
        <CardBody><Feedback error={action.error() || connectionApp.action.error() || device.action.error()} notice={action.notice() || connectionApp.action.notice() || device.action.notice()} /></CardBody>
      </If>
      <If when={adding()}>
        {kind => kind() === "http"
          ? <AddHttpApiSheet busy={action.busy()} error={action.error()} close={() => adding.set(undefined)} save={add} />
          : <AddServerSheet busy={action.busy()} error={action.error()} close={() => adding.set(undefined)} save={add} />}
      </If>
      <If when={defining()}>
        {server => (
          <DefinitionSheet server={server()} busy={action.busy()} error={action.error()} close={() => defining.set(undefined)}
            save={async definition => {
              if (await action.run(async () => { await session().api(`${path()}/${segment(server().id)}`, { method: "PATCH", body: { definition } }); },
                "Saved. Sessions offer its tools as defined from their next message.")) {
                defining.set(undefined);
                resource.refresh();
              }
            }} />
        )}
      </If>
      <If when={changing()}>
        {offer => (
          <SignInSheet server={offer().server} initial={offer().initial} reason={offer().reason} busy={action.busy()} error={action.error()} close={() => changing.set(undefined)}
            save={(method, headers, clientId) => changeSignIn(offer().server, method, headers, clientId)} />
        )}
      </If>
      <If when={connecting()}>
        {server => (
          <ConnectionSheet initial={{ name: server().name, url: server().url }} busy={action.busy()} error={action.error()} close={() => connecting.set(undefined)}
            save={connect} />
        )}
      </If>
      <If when={sharingMine()}>
        <ShareMineSheet workspaceId={props.workspace.id} workspaceName={props.workspace.name} close={() => sharingMine.set(false)} changed={() => resource.refresh()} go={props.go} />
      </If>
    </Section>
  );
}

export function signInForm(initial: RemoteMcpSignInMethod, without: readonly RemoteMcpSignInMethod[] = []) {
  const methods = remoteMcpSignInMethods.filter(option => !without.includes(option.value));
  const method = signal(untracked(() => initial));
  const token = signal("");
  const username = signal("");
  const password = signal("");
  const headerName = signal("");
  const headerValue = signal("");
  const clientId = signal("");
  const touched = () => !!(token() || username() || password() || headerName() || headerValue() || clientId());
  const signIn = (): RemoteMcpSignIn => {
    const chosen = method();
    return chosen === "token" ? { method: chosen, token: token() }
      : chosen === "basic" ? { method: chosen, username: username(), password: password() }
      : chosen === "header" ? { method: chosen, name: headerName(), value: headerValue() }
      : { method: chosen };
  };
  const result = (): { headers: Record<string, string> } | { error: string } => {
    try {
      const chosen = method();
      if (chosen === "device" && !REMOTE_MCP_DEVICE_CLIENT_ID.test(clientId().trim())) {
        return { error: "Give the client ID its makers give apps: one line without spaces" };
      }
      return { headers: remoteMcpSignInHeaders(signIn()) };
    } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
  };
  const headers = () => { const found = result(); return "headers" in found ? found.headers : undefined; };
  const problem = () => { const found = result(); return "error" in found && touched() ? found.error : undefined; };
  function fields(busy: () => boolean) {
    return (
      <View style={{ gap: 12 }}>
        <Field label="Sign-in" hint="Kept encrypted: nobody sees a token or password again, and no session or host ever gets it">
          <RadioGroup<RemoteMcpSignInMethod> value={method()} disabled={busy()} onChange={next => method.set(next)}
            options={methods.map(option => ({ value: option.value, label: option.label, hint: option.hint }))} />
        </Field>
        <If when={method() === "device"}>
          <Field label="Client ID" error={problem()} hint="The OAuth client ID the server's makers give apps for signing in with a code, as their documentation names it. Pikibun then shows a code to enter on the server's own page">
            <TextField monospace testID="mcp-sign-in-client-id" value={clientId()} onChange={next => clientId.set(next)} disabled={busy()} maxLength={255}
              placeholder="Client ID" autoCapitalize="none" autoCorrect={false} />
          </Field>
        </If>
        <If when={method() === "token"}>
          <Field label="Token" error={problem()}>
            <TextField masked testID="mcp-sign-in-token" value={token()} onChange={next => token.set(next)} disabled={busy()} maxLength={remoteMcpLimits.headerValue} placeholder="Token or API key" />
          </Field>
        </If>
        <If when={method() === "basic"}>
          <View style={{ gap: 12 }}>
            <Field label="Username">
              <TextField value={username()} onChange={next => username.set(next)} disabled={busy()} maxLength={256} autoCapitalize="none" autoCorrect={false} />
            </Field>
            <Field label="Password" error={problem()}>
              <TextField masked value={password()} onChange={next => password.set(next)} disabled={busy()} maxLength={1024} />
            </Field>
          </View>
        </If>
        <If when={method() === "header"}>
          <Field label="Header" error={problem()}>
            <View style={{ gap: 8 }}>
              <TextField monospace value={headerName()} onChange={next => headerName.set(next)} disabled={busy()} maxLength={remoteMcpLimits.headerName} placeholder="X-API-Key" />
              <TextField masked value={headerValue()} onChange={next => headerValue.set(next)} disabled={busy()} maxLength={remoteMcpLimits.headerValue} placeholder="Value" />
            </View>
          </Field>
        </If>
      </View>
    );
  }
  return { method, signIn, headers, fields, clientId: () => clientId().trim() };
}

function SignInSheet(props: {
  server: WorkspaceMcpServer; initial?: RemoteMcpSignInMethod; reason?: string; busy: boolean; error: string; close: () => void;
  save: (method: RemoteMcpSignInMethod, headers: Record<string, string>, clientId: string) => Promise<void>;
}) {
  const form = signInForm(untracked(() => props.initial ?? remoteMcpSignInOf(props.server)), untracked(() => (isHttp(props.server) ? OAUTH_METHODS : [])));
  const ready = () => !!form.headers();
  function submit() {
    const headers = form.headers();
    if (headers) void props.save(form.method(), headers, form.clientId());
  }
  return (
    <FormSheet open title={`Sign-in for ${props.server.name}`} onClose={() => { if (!props.busy) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={props.busy} onPress={props.close} />
        <Button variant="primary" testID="mcp-sign-in-save" label={props.busy ? "Saving…" : "Save"} disabled={props.busy || !ready()} onPress={submit} />
      </>}>
      <If when={props.reason}><Banner tone="warning" title="It needs a sign-in" testID="mcp-sign-in-reason">{props.reason!}</Banner></If>
      {form.fields(() => props.busy)}
      <Note>Saving replaces the sign-in Pikibun keeps for it: a token, password or header it kept before, and an OAuth sign-in unless you keep OAuth. Pikibun then lists its tools again.</Note>
      <Feedback error={props.error} />
    </FormSheet>
  );
}

function DefinitionField(props: { value: string; onChange: (value: string) => void; busy: boolean; error?: string }) {
  return (
    <Field label="Definition" error={props.error}
      hint="JSON: tools, each with a name, description, method (GET, POST, PUT, PATCH or DELETE), a path under its address with {argument} placeholders, and an inputSchema; optionally readOnly, query and body, and fixed headers that aren't secret. GET and DELETE send other arguments in the query string; POST, PUT and PATCH send them as a JSON body">
      <TextField multiline monospace minHeight={220} testID="http-api-definition" value={props.value} onChange={props.onChange} disabled={props.busy}
        maxLength={httpApiLimits.definitionBytes} autoCapitalize="none" autoCorrect={false} />
    </Field>
  );
}

function DefinitionSheet(props: { server: WorkspaceMcpServer; busy: boolean; error: string; close: () => void; save: (definition: unknown) => Promise<void> }) {
  const text = signal(untracked(() => JSON.stringify(props.server.definition ?? { tools: [] }, null, 2)));
  const result = () => definitionResult(text());
  const problem = () => { const found = result(); return "error" in found ? found.error : undefined; };
  return (
    <FormSheet open wide title={`Definition of ${props.server.name}`} onClose={() => { if (!props.busy) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={props.busy} onPress={props.close} />
        <Button variant="primary" label={props.busy ? "Saving…" : "Save"} testID="http-api-definition-save" disabled={props.busy || !!problem()}
          onPress={() => { const found = result(); if ("definition" in found) void props.save(found.definition); }} />
      </>}>
      <DefinitionField value={text()} onChange={value => text.set(value)} busy={props.busy} error={problem()} />
      <Note>Saving lists its tools from the definition, sending the API nothing. Tools it no longer defines go; a new one, or one whose method or path changed, is read-only only if marked readOnly, and the rest keep whether they are on and read-only.</Note>
      <Feedback error={props.error} />
    </FormSheet>
  );
}

function AddHttpApiSheet(props: { busy: boolean; error: string; close: () => void; save: (body: Record<string, unknown>, method: RemoteMcpSignInMethod) => Promise<void> }) {
  const first = httpApiPresets[0];
  const presetId = signal(first?.id ?? "custom");
  const preset = () => httpApiPresets.find(item => item.id === presetId());
  const name = signal(first?.name ?? "");
  const prefix = signal(first?.prefix ?? "");
  const url = signal(first?.url ?? "");
  const text = signal(first ? JSON.stringify(first.definition, null, 2) : CUSTOM_DEFINITION);
  const editing = signal(!first);
  const signInAs = signal<RemoteMcpSignInAs>("workspace");
  const form = signInForm(first?.signIn ?? "token", OAUTH_METHODS);
  const result = () => definitionResult(text());
  const problem = () => { const found = result(); return "error" in found ? found.error : undefined; };
  function choose(id: string) {
    const chosen = httpApiPresets.find(item => item.id === id);
    presetId.set(id);
    name.set(chosen?.name ?? "");
    prefix.set(chosen?.prefix ?? "");
    url.set(chosen?.url ?? "");
    text.set(chosen ? JSON.stringify(chosen.definition, null, 2) : CUSTOM_DEFINITION);
    editing.set(!chosen);
    form.method.set(chosen?.signIn ?? "token");
  }
  const ready = () => !!name().trim() && /^[a-z][a-z0-9]{0,15}$/.test(prefix()) && url().startsWith("https://") && !!form.headers() && !problem();
  function submit() {
    const headers = form.headers();
    const found = result();
    if (!ready() || !headers || !("definition" in found)) return;
    void props.save({ kind: "http", name: name().trim(), prefix: prefix(), url: url().trim(), definition: found.definition,
      ...(Object.keys(headers).length ? { headers } : {}), ...(signInAs() !== "workspace" ? { signInAs: signInAs() } : {}) }, form.method());
  }
  const toolCount = () => { const found = result(); return "definition" in found ? (found.definition as { tools: unknown[] }).tools.length : 0; };
  return (
    <FormSheet open wide title="Add HTTP API" testID="http-api-sheet" onClose={() => { if (!props.busy) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={props.busy} onPress={props.close} />
        <Button variant="primary" label={props.busy ? "Adding…" : "Add"} testID="http-api-save" disabled={props.busy || !ready()} onPress={submit} />
      </>}>
      <Field label="Preset" hint={preset()?.hint ?? "Write its tools' definition yourself"}>
        <Select<string> label="Preset" testID="http-api-preset" value={presetId()} disabled={props.busy} onChange={choose}
          options={[...httpApiPresets.map(item => ({ value: item.id, label: item.name })), { value: "custom", label: "Custom" }]} />
      </Field>
      <Field label="Name"><TextField value={name()} onChange={value => name.set(value)} disabled={props.busy} maxLength={remoteMcpLimits.name} placeholder="Tripo" /></Field>
      <Field label="Prefix" hint="Starts each of its tools' names: a lowercase letter, then up to 15 lowercase letters or digits">
        <TextField monospace value={prefix()} onChange={value => prefix.set(value)} disabled={props.busy} maxLength={16} placeholder="tripo" autoCapitalize="none" autoCorrect={false} />
      </Field>
      <Field label="Address" hint="The API's base address, with no query string: each tool's path goes after it. Pikibun reaches public https:// addresses only">
        <TextField monospace value={url()} onChange={value => url.set(value)} disabled={props.busy} maxLength={remoteMcpLimits.url} placeholder="https://api.example.com/v1" keyboardType="url" autoCapitalize="none" autoCorrect={false} />
      </Field>
      <Field label="Whose sign-in" hint="Members connect their own account in their profile, or on this page once it's added">
        <RadioGroup<RemoteMcpSignInAs> value={signInAs()} disabled={props.busy} onChange={next => signInAs.set(next)}
          options={remoteMcpSignInAsOptions.map(option => ({ value: option.value, label: option.label, hint: option.hint }))} />
      </Field>
      {form.fields(() => props.busy)}
      <If when={editing()} else={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1 }}><Small>{`${toolCount()} tools from the ${preset()?.name ?? ""} preset.`}</Small></View>
          <Button small variant="outline" icon="pencil" label="Edit definition" disabled={props.busy} onPress={() => editing.set(true)} />
        </View>}>
        <DefinitionField value={text()} onChange={value => text.set(value)} busy={props.busy} error={problem()} />
      </If>
      <Note>Its tools may change things until you mark them read-only, except those its definition marks readOnly. Calls spend what the account pays for.</Note>
      <Feedback error={props.error} />
    </FormSheet>
  );
}

function AddServerSheet(props: { busy: boolean; error: string; close: () => void; save: (body: Record<string, unknown>, method: RemoteMcpSignInMethod, clientId: string) => Promise<void> }) {
  const name = signal("");
  const prefix = signal("");
  const url = signal("");
  const signInAs = signal<RemoteMcpSignInAs>("workspace");
  const form = signInForm("oauth");
  const ready = () => name().trim() && /^[a-z][a-z0-9]{0,15}$/.test(prefix()) && url().startsWith("https://") && !!form.headers();
  function submit() {
    const headers = form.headers();
    if (!ready() || !headers) return;
    void props.save({ name: name().trim(), prefix: prefix(), url: url().trim(), ...(Object.keys(headers).length ? { headers } : {}),
      ...(signInAs() !== "workspace" ? { signInAs: signInAs() } : {}) }, form.method(), form.clientId());
  }
  return (
    <FormSheet open title="Add remote MCP server" onClose={() => { if (!props.busy) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={props.busy} onPress={props.close} />
        <Button variant="primary" testID="mcp-add-save" label={props.busy ? "Adding…" : "Add"} disabled={props.busy || !ready()} onPress={submit} />
      </>}>
      <Field label="Name"><TextField testID="mcp-add-name" value={name()} onChange={value => name.set(value)} disabled={props.busy} maxLength={remoteMcpLimits.name} placeholder="Linear" autoFocus /></Field>
      <Field label="Prefix" hint="Starts each of its tools' names: a lowercase letter, then up to 15 lowercase letters or digits">
        <TextField monospace testID="mcp-add-prefix" value={prefix()} onChange={value => prefix.set(value)} disabled={props.busy} maxLength={16} placeholder="linear" autoCapitalize="none" autoCorrect={false} />
      </Field>
      <Field label="Address" hint="The server's Streamable HTTP endpoint. Pikibun reaches public https:// addresses only">
        <TextField monospace testID="mcp-add-url" value={url()} onChange={value => url.set(value)} disabled={props.busy} maxLength={remoteMcpLimits.url} placeholder="https://mcp.example.com/mcp" keyboardType="url" autoCapitalize="none" autoCorrect={false} />
      </Field>
      <Field label="Whose sign-in" hint="Members connect their own account in their profile, or on this page once it's added">
        <RadioGroup<RemoteMcpSignInAs> value={signInAs()} disabled={props.busy} onChange={next => signInAs.set(next)}
          options={remoteMcpSignInAsOptions.map(option => ({ value: option.value, label: option.label, hint: option.hint }))} />
      </Field>
      {form.fields(() => props.busy)}
      <Note>Its tools may change things until you mark them read-only once they are listed.</Note>
      <Feedback error={props.error} />
    </FormSheet>
  );
}
