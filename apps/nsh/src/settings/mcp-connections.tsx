import { cleanup, effect, openUrl, signal, untracked, UrlScheme, View } from "nsh";
import {
  parseRemoteMcpAppCode, REMOTE_MCP_APP_LINK, remoteMcpLimits, remoteMcpSignInOf, type McpConnection, type RemoteMcpSignInMethod,
} from "../../../../packages/shared/src/remote-mcp";
import { segment } from "../shared";
import { session } from "../lib/auth";
import { openServerLink, opensServerPages } from "../lib/links";
import { rememberMcpSignIn, signInFailedError, signInRefused, takeMcpSignIn, type McpSignInReturn } from "../lib/mcp-sign-in";
import { displayOrigin } from "../lib/server";
import { createAction, createResource } from "../lib/resource";
import { Icon } from "../icons";
import { palette } from "../theme";
import { Field, TextField } from "../form";
import { Badge, Banner, Button, CardBody, CollapsibleRow, confirm, CopyButton, Feedback, FormSheet, InfoTip, Note, ResourceState, Row, Small } from "../ui";
import { Card, GroupTitle } from "./accounts";
import { otherSignInReason, signInForm } from "./workspace-mcp-servers";
import { deviceSignIn } from "./mcp-device-sign-in";
import { createMcpSharing, McpShareRow, McpSharingAbout, sharesOf } from "./mcp-sharing";

interface ChangeOffer { connection: McpConnection; initial?: RemoteMcpSignInMethod; reason?: string }

const base = "/api/mcp-connections";

function connectionHint(connection: McpConnection): string {
  const how = connection.oauth ? "signed in with OAuth" : connection.headerNames.length ? `headers: ${connection.headerNames.join(", ")}` : "no sign-in";
  const used = connection.workspaces.length ? `used in ${connection.workspaces.map(item => item.name).join(", ")}` : "used in no workspace";
  const shared = sharedIn(connection);
  return `${connection.url}\n${connection.error ? connection.error : `${how} · ${used}${shared.length ? ` · shared with ${shared.join(", ")}` : ""}`}`;
}

function sharedIn(connection: McpConnection): string[] {
  return (connection.shares ?? []).filter(item => item.shared).map(item => item.name);
}

export function appSignInFinisher(done: () => void) {
  const finishing = signal<{ name: string; url: string; instead?: () => void } | undefined>(undefined);
  const pasted = signal("");
  const action = createAction();
  async function finish(input: string) {
    const parsed = parseRemoteMcpAppCode(input);
    let listed: McpConnection | undefined;
    const ok = await action.run(async () => {
      if (!parsed) throw new Error("That isn't a sign-in code: copy the code, or the whole pikibun:// link, from the page your browser ended on.");
      if (parsed.server !== null && parsed.server !== "") {
        throw new Error(`That code is for another Pikibun server (${displayOrigin(parsed.server)}): finish it in the app signed in there.`);
      }
      listed = (await session().api<{ connection?: McpConnection }>("/api/mcp-servers/oauth/app/finish", { method: "POST", body: { code: parsed.code } })).connection;
    }, () => listed?.error ? `Signed in, but the server answered: ${listed.error}` : "Signed in.");
    if (ok) {
      finishing.set(undefined);
      pasted.set("");
    }
    done();
  }
  if (!opensServerPages) {
    cleanup(UrlScheme.on("open", ({ url }) => {
      if (url.startsWith(REMOTE_MCP_APP_LINK) && untracked(finishing)) void finish(url);
    }));
  }
  async function start(name: string, path: string, instead?: () => void) {
    await action.run(async () => {
      const { url } = await session().api<{ url: string }>(path, { method: "POST" });
      pasted.set("");
      finishing.set({ name, url, ...(instead ? { instead } : {}) });
      await openUrl(url).catch(() => undefined);
    });
  }
  function Panel() {
    return (
      <If when={finishing()}>
        {current => (
          <CardBody>
            <View testID="mcp-connection-app-sign-in" style={{ gap: 8 }}>
              <Banner tone="info" title={`Signing in to ${current().name}`}
                actions={<Button small variant="ghost" label="Cancel" disabled={action.busy()} onPress={() => finishing.set(undefined)} />}>
                Finish signing in in your browser. Its last page opens Pikibun, which finishes here, or shows a code to paste below.
              </Banner>
              <Field label="Code">
                <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                  <TextField flex monospace value={pasted()} onChange={value => pasted.set(value)} disabled={action.busy()}
                    placeholder="Code or pikibun:// link" autoCapitalize="none" autoCorrect={false} maxLength={512} onSubmit={() => void finish(pasted())} />
                  <Button small variant="primary" label="Finish" disabled={action.busy() || !pasted().trim()} onPress={() => void finish(pasted())} />
                </View>
              </Field>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1 }}><Small>No browser opened? Copy this link into one. It works once, for 10 minutes.</Small></View>
                <CopyButton value={current().url} label="Copy link" />
              </View>
              <If when={current().instead ? { run: current().instead! } : undefined}>
                {other => (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <View style={{ flex: 1 }}><Small>Signing in failed in your browser, or it offers no OAuth?</Small></View>
                    <Button small variant="outline" label="Use a token or password" testID="mcp-connection-app-other-sign-in" disabled={action.busy()}
                      onPress={() => { finishing.set(undefined); other().run(); }} />
                  </View>
                )}
              </If>
            </View>
          </CardBody>
        )}
      </If>
    );
  }
  return { start, Panel, action };
}

export function McpConnectionsGroup() {
  const resource = createResource<{ connections: McpConnection[] }>(() => base);
  const action = createAction();
  const adding = signal(false);
  const changing = signal<ChangeOffer | undefined>(undefined);
  const connections = () => resource.data()?.connections ?? [];
  const sharing = createMcpSharing(() => resource.refresh());
  const app = appSignInFinisher(() => resource.refresh());
  const AppPanel = app.Panel;
  const device = deviceSignIn(() => { action.clear(); resource.refresh(); });
  const DevicePanel = device.Panel;
  const signInWithCode = (connection: McpConnection, clientId: string) => device.start(connection.name, `${base}/${segment(connection.id)}/oauth/device`, clientId);
  async function run(work: () => Promise<unknown>, notice: string) {
    if (await action.run(async () => { await work(); }, notice)) resource.refresh();
  }
  function offerSignIn(connection: McpConnection, reason?: string, other = false) {
    const current = remoteMcpSignInOf(connection);
    const initial: RemoteMcpSignInMethod = other || signInFailedError(connection.error) ? "token" : current === "none" ? "oauth" : current;
    changing.set({ connection, initial, ...(reason ? { reason } : {}) });
  }
  function signIn(connection: McpConnection) {
    if (!opensServerPages) {
      void app.start(connection.name, `${base}/${segment(connection.id)}/oauth/app`, () => {
        resource.refresh();
        changing.set({ connection, initial: "token", reason: otherSignInReason(undefined) });
      });
      return;
    }
    void rememberMcpSignIn("connection", connection.id).then(() => openServerLink(`${base}/${segment(connection.id)}/oauth/start`));
  }
  const returning = signal<McpSignInReturn | null>(null);
  void takeMcpSignIn("connection").then(found => returning.set(found));
  effect(() => {
    const found = returning();
    const listed = resource.data()?.connections;
    if (!found || !listed) return;
    untracked(() => {
      returning.set(null);
      const connection = listed.find(item => item.id === found.id);
      if (!connection) return;
      const failed = signInFailedError(connection.error);
      if (found.offer || failed) offerSignIn(connection, otherSignInReason(failed ? connection.error : undefined), true);
      else if (connection.oauth) void action.run(async () => undefined, connection.error ? `Signed in, but the server answered: ${connection.error}` : `Signed in to ${connection.name}.`);
    });
  });
  async function add(body: Record<string, unknown>, method: RemoteMcpSignInMethod, clientId = "") {
    let added: McpConnection | undefined;
    const refused = () => !!added && signInRefused(added.error);
    const done = await action.run(async () => { added = (await session().api<{ connection: McpConnection }>(base, { method: "POST", body })).connection; },
      () => !refused() ? "Added." : method === "oauth" ? "Added. Now sign in to it." : method === "device" ? "Added. Now sign in with the code."
        : "Added, but the server didn't take its sign-in: change it.");
    if (!done) return;
    adding.set(false);
    resource.refresh();
    if (!added || !refused()) return;
    if (method === "oauth") signIn(added);
    else if (method === "device") void signInWithCode(added, clientId);
    else offerSignIn(added, `The server didn't take ${method === "none" ? "a request without a sign-in" : "this sign-in"}: ${added.error}.`);
  }
  async function remove(connection: McpConnection) {
    if (!await confirm({ title: `Remove ${connection.name}?`, confirmLabel: "Remove", destructive: true,
      message: `Pikibun deletes its sign-in, and ${[...connection.workspaces.map(item => item.name), ...sharedIn(connection)].length
        ? `${[...new Set([...connection.workspaces.map(item => item.name), ...sharedIn(connection)])].join(", ")} stop using it at once` : "no workspace uses it"}.` })) return;
    await run(() => session().api(`${base}/${segment(connection.id)}`, { method: "DELETE" }), "Connection removed.");
  }
  async function signOut(connection: McpConnection) {
    if (!await confirm({ title: `Sign out of ${connection.name}?`, confirmLabel: "Sign out", destructive: true,
      message: "Pikibun deletes the OAuth sign-in it kept for it, in every workspace that uses it." })) return;
    await run(() => session().api(`${base}/${segment(connection.id)}/oauth`, { method: "DELETE" }), "Signed out.");
  }
  async function changeSignIn(connection: McpConnection, method: RemoteMcpSignInMethod, headers: Record<string, string>, clientId = "") {
    const startsOAuth = method === "oauth" && !connection.oauth;
    const signsInWithOAuth = method === "oauth" || method === "device";
    let listed: McpConnection | undefined;
    const done = await action.run(async () => {
      if (!signsInWithOAuth || connection.headerNames.length) {
        listed = (await session().api<{ connection: McpConnection }>(`${base}/${segment(connection.id)}`, { method: "PATCH", body: { headers: Object.keys(headers).length ? headers : null } })).connection;
      }
      if (!signsInWithOAuth && connection.oauth) {
        const signedOut = (await session().api<{ connection?: McpConnection }>(`${base}/${segment(connection.id)}/oauth`, { method: "DELETE" })).connection;
        listed = signedOut ?? (listed ? { ...listed, oauth: undefined } : { ...connection, oauth: undefined });
      }
      if (!signsInWithOAuth && listed && signInRefused(listed.error)) {
        const kept = listed;
        changing.set(untracked(changing) ? { ...untracked(changing)!, connection: kept } : undefined);
        throw new Error(`Saved, but the server didn't take this sign-in: ${kept.error}.`);
      }
    }, startsOAuth ? "Now sign in to it." : method === "device" ? "Now sign in with the code." : "Its new sign-in is kept encrypted.");
    resource.refresh();
    if (!done) return;
    changing.set(undefined);
    if (startsOAuth) signIn(listed ?? connection);
    else if (method === "device") void signInWithCode(listed ?? connection, clientId);
  }
  return (
    <View testID="mcp-connections" style={{ gap: 8 }}>
      <GroupTitle action={connections().length < remoteMcpLimits.connections
        ? <Button small variant="ghost" icon="plus" label="Add" testID="mcp-connection-add" onPress={() => adding.set(true)} /> : undefined}>Remote MCP servers</GroupTitle>
      <Card>
        <ResourceState inline loading={resource.loading() && !resource.data()} error={resource.error()} retry={resource.refresh}>
          <If when={connections().length} else={<Row title="No connections" hint="Sign in to a remote MCP server once, then use it in the workspaces whose servers sign in with each member's own account" />}>
            <Each of={connections()} key={connection => connection.id}>
              {connection => (
                <CollapsibleRow testID={`mcp-connection-${connection().id}`} leading={<Icon name="sparkles" size={16} color={palette().muted} />} title={connection().name}
                  hint={connectionHint(connection())}
                  trailing={<Badge tone={connection().error ? "danger" : connection().workspaces.length || sharedIn(connection()).length ? "success" : "neutral"}>
                    {connection().error ? "Error" : sharedIn(connection()).length ? "Shared" : connection().workspaces.length ? "In use" : "Connected"}</Badge>}>
                  <If when={connection().error}>
                    <Banner tone="danger" title="The server didn't take its sign-in"
                      actions={signInFailedError(connection().error)
                        ? <Button small variant="outline" label="Use a token or password" testID={`mcp-connection-other-sign-in-${connection().id}`} disabled={action.busy()}
                          onPress={() => offerSignIn(connection(), otherSignInReason(connection().error))} />
                        : undefined}>{connection().error!}</Banner>
                  </If>
                  <Each of={connection().workspaces} key={item => item.id}>
                    {item => (
                      <Row title={item().name} hint="Its servers at this address that sign in with each member's own account use this connection for your requests"
                        trailing={<Button small variant="ghost" label="Stop using" disabled={action.busy()}
                          onPress={() => void run(() => session().api(`${base}/${segment(connection().id)}/workspaces/${segment(item().id)}`, { method: "DELETE" }), `${item().name} no longer uses it.`)} />} />
                    )}
                  </Each>
                  <Each of={connection().offeredIn} key={item => item.id}>
                    {item => (
                      <Row title={item().name} hint="Has a server at this address that signs in with each member's own account"
                        trailing={<Button small variant="outline" label="Use here" testID={`mcp-connection-use-${item().id}`} disabled={action.busy()}
                          onPress={() => void run(() => session().api(`${base}/${segment(connection().id)}/workspaces/${segment(item().id)}`, { method: "PUT" }), `${item().name} uses it for your requests from your next message.`)} />} />
                    )}
                  </Each>
                  <If when={sharesOf(connection()).length}>
                    <View testID={`mcp-sharing-${connection().id}`} style={{ gap: 4 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 4 }}>
                        <Small>Share with a whole workspace</Small>
                        <InfoTip><McpSharingAbout /></InfoTip>
                      </View>
                      <Each of={sharesOf(connection())} key={share => share.id}>
                        {share => <McpShareRow connection={connection()} share={share()} sharing={sharing} />}
                      </Each>
                    </View>
                  </If>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    <View style={{ flex: 1 }} />
                    <If when={connection().oauth || !connection().headerNames.length}>
                      <Button small variant="outline" label={connection().oauth ? "Sign in again" : "Sign in"} disabled={action.busy() || app.action.busy()} onPress={() => signIn(connection())} />
                    </If>
                    <If when={connection().oauth}><Button small variant="ghost" label="Sign out" disabled={action.busy()} onPress={() => void signOut(connection())} /></If>
                    <Button small variant="outline" label="Change sign-in" disabled={action.busy()} onPress={() => changing.set({ connection: connection() })} />
                    <Button small variant="outline" icon="refresh" label="Check again" disabled={action.busy()}
                      onPress={() => void run(() => session().api(`${base}/${segment(connection().id)}`, { method: "PATCH", body: { refresh: true } }), "Checked it again.")} />
                    <Button small variant="ghost" icon="trash" label="Remove" disabled={action.busy()} onPress={() => void remove(connection())} />
                  </View>
                </CollapsibleRow>
              )}
            </Each>
          </If>
        </ResourceState>
        <AppPanel />
        <DevicePanel />
        <If when={action.error() || action.notice() || app.action.error() || app.action.notice() || device.action.error() || device.action.notice() || sharing.action.error() || sharing.action.notice()}>
          <CardBody><Feedback error={action.error() || app.action.error() || device.action.error() || sharing.action.error()}
            notice={action.notice() || app.action.notice() || device.action.notice() || sharing.action.notice()} /></CardBody>
        </If>
      </Card>
      <If when={adding()}>
        <ConnectionSheet busy={action.busy()} error={action.error()} close={() => adding.set(false)} save={add} />
      </If>
      <If when={changing()}>
        {offer => (
          <ChangeSignInSheet connection={offer().connection} initial={offer().initial} reason={offer().reason} busy={action.busy()} error={action.error()}
            close={() => changing.set(undefined)} save={(method, headers, clientId) => changeSignIn(offer().connection, method, headers, clientId)} />
        )}
      </If>
    </View>
  );
}

function ChangeSignInSheet(props: {
  connection: McpConnection; initial?: RemoteMcpSignInMethod; reason?: string; busy: boolean; error: string; close: () => void;
  save: (method: RemoteMcpSignInMethod, headers: Record<string, string>, clientId: string) => Promise<void>;
}) {
  const form = signInForm(untracked(() => props.initial ?? remoteMcpSignInOf(props.connection)));
  function submit() {
    const headers = form.headers();
    if (headers) void props.save(form.method(), headers, form.clientId());
  }
  return (
    <FormSheet open title={`Sign-in for ${props.connection.name}`} onClose={() => { if (!props.busy) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={props.busy} onPress={props.close} />
        <Button variant="primary" testID="mcp-connection-sign-in-save" label={props.busy ? "Saving…" : "Save"} disabled={props.busy || !form.headers()} onPress={submit} />
      </>}>
      <If when={props.reason}><Banner tone="warning" title="It needs a sign-in" testID="mcp-connection-sign-in-reason">{props.reason!}</Banner></If>
      {form.fields(() => props.busy)}
      <Note>Saving replaces the sign-in Pikibun keeps for it, in every workspace that uses it.</Note>
      <Feedback error={props.error} />
    </FormSheet>
  );
}

export function ConnectionSheet(props: {
  busy: boolean; error: string; close: () => void; save: (body: Record<string, unknown>, method: RemoteMcpSignInMethod, clientId: string) => Promise<void>; initial?: { name: string; url: string };
}) {
  const name = signal(untracked(() => props.initial?.name ?? ""));
  const url = signal(untracked(() => props.initial?.url ?? ""));
  const form = signInForm("oauth");
  const ready = () => name().trim() && url().startsWith("https://") && !!form.headers();
  function submit() {
    const headers = form.headers();
    if (!ready() || !headers) return;
    void props.save({ name: name().trim(), url: url().trim(), ...(Object.keys(headers).length ? { headers } : {}) }, form.method(), form.clientId());
  }
  return (
    <FormSheet open title="Connect a remote MCP server" onClose={() => { if (!props.busy) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={props.busy} onPress={props.close} />
        <Button testID="mcp-connection-connect" variant="primary" label={props.busy ? "Connecting…" : "Connect"} disabled={props.busy || !ready()} onPress={submit} />
      </>}>
      <Note>Your own account on a remote MCP server, kept encrypted on this Pikibun server. Workspaces use it only once you choose to use it there, and only for your own requests.</Note>
      <Field label="Name"><TextField testID="mcp-connection-name" value={name()} onChange={value => name.set(value)} disabled={props.busy} maxLength={remoteMcpLimits.name} placeholder="Linear" autoFocus /></Field>
      <Field label="Address" hint="The server's https:// address, the same one the workspace's server has">
        <TextField testID="mcp-connection-url" monospace value={url()} onChange={value => url.set(value)} disabled={props.busy || !!props.initial} maxLength={remoteMcpLimits.url}
          placeholder="https://mcp.example.com/mcp" keyboardType="url" autoCapitalize="none" autoCorrect={false} />
      </Field>
      {form.fields(() => props.busy)}
      <Feedback error={props.error} />
    </FormSheet>
  );
}
