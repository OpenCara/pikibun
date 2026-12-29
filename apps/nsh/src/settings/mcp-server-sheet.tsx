import { openUrl, signal, untracked, View } from "nsh";
import {
  remoteMcpLimits, remoteMcpSignInHeaders, remoteMcpSignInMethods, type KeptMcpServer, type RemoteMcpSignIn, type RemoteMcpSignInMethod,
} from "../../../../packages/shared/src/remote-mcp";
import { segment } from "../shared";
import { session } from "../lib/auth";
import type { Action } from "../lib/resource";
import { Checkbox, Field, RadioGroup, TextField } from "../form";
import { Banner, Button, CardBody, CopyButton, Feedback, FormSheet, Note, Small } from "../ui";

export const mcpServersPath = "/api/mcp-connections";
export const mcpServerPath = (server: Pick<KeptMcpServer, "id">) => `${mcpServersPath}/${segment(server.id)}`;

export const awaitsSignIn = (server: Pick<KeptMcpServer, "error" | "discoveredAt">) => !server.error && !server.discoveredAt;

export interface NewMcpServer { name: string; url: string; signIn: RemoteMcpSignIn; ownSessions: boolean }

export async function keepMcpServer(server: NewMcpServer): Promise<KeptMcpServer> {
  return (await session().api<{ connection: KeptMcpServer }>(mcpServersPath, { method: "POST", body: { ...server } })).connection;
}

export function mcpSignIn(action: Action, ended: () => void) {
  const signing = signal<{ server: KeptMcpServer; url: string; redirect: string } | undefined>(undefined);
  const address = signal("");
  function end() {
    signing.set(undefined);
    address.set("");
    ended();
  }
  async function start(server: KeptMcpServer) {
    await action.run(async () => {
      const started = await session().api<{ url: string; redirect: string }>(`${mcpServerPath(server)}/sign-in`, { method: "POST", body: {} });
      address.set("");
      signing.set({ server, url: started.url, redirect: started.redirect });
      await openUrl(started.url).catch(() => undefined);
    });
  }
  async function finish() {
    const current = untracked(signing);
    if (!current || action.busy() || !address().trim()) return;
    if (await action.run(async () => { await session().api(`${mcpServerPath(current.server)}/sign-in/finish`, { method: "POST", body: { address: address().trim() } }); },
      `Signed in to ${current.server.name}.`)) end();
  }
  function Panel() {
    return (
      <If when={signing()}>
        {current => (
          <CardBody>
            <View testID="mcp-sign-in" style={{ gap: 8 }}>
              <Banner tone="info" title={`Signing in to ${current().server.name} on ${current().server.connectorName}`}
                actions={<>
                  <Button small variant="ghost" label="Cancel" disabled={action.busy()} onPress={end} />
                  <Button small variant="outline" label="Done" testID="mcp-sign-in-done" disabled={action.busy()} onPress={end} />
                </>}>
                {`Finish signing in in your browser. Its last page goes to ${current().redirect} on ${current().server.connectorName}: where that page says you're signed in, press Done. Where it couldn't load, because your browser runs on another device, paste its whole address below.`}
              </Banner>
              <Field label="Address">
                <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                  <TextField testID="mcp-sign-in-address" flex monospace value={address()} onChange={value => address.set(value)} disabled={action.busy()}
                    placeholder="http://127.0.0.1:…" autoCapitalize="none" autoCorrect={false} maxLength={4096} onSubmit={() => void finish()} />
                  <Button small variant="primary" label="Finish" testID="mcp-sign-in-finish" disabled={action.busy() || !address().trim()} onPress={() => void finish()} />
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
    );
  }
  return { start, Panel };
}

function signInForm() {
  const method = signal<RemoteMcpSignInMethod>("oauth");
  const token = signal("");
  const username = signal("");
  const password = signal("");
  const headerName = signal("");
  const headerValue = signal("");
  const touched = () => !!(token() || username() || password() || headerName() || headerValue());
  const signIn = (): RemoteMcpSignIn => {
    const chosen = method();
    return chosen === "token" ? { method: chosen, token: token() }
      : chosen === "basic" ? { method: chosen, username: username(), password: password() }
      : chosen === "header" ? { method: chosen, name: headerName(), value: headerValue() }
      : { method: chosen };
  };
  const error = (): string | undefined => {
    try { remoteMcpSignInHeaders(signIn()); return undefined; }
    catch (reason) { return reason instanceof Error ? reason.message : String(reason); }
  };
  const problem = () => (touched() ? error() : undefined);
  function Fields(props: { busy: boolean }) {
    return (
      <View style={{ gap: 12 }}>
        <Field label="Sign-in" hint="Kept by your host: nobody sees a token or password again, and no session ever gets it">
          <RadioGroup<RemoteMcpSignInMethod> value={method()} disabled={props.busy} onChange={next => method.set(next)}
            options={remoteMcpSignInMethods.map(option => ({ value: option.value, label: option.label, hint: option.hint }))} />
        </Field>
        <If when={method() === "token"}>
          <Field label="Token" error={problem()}>
            <TextField masked testID="mcp-server-token" value={token()} onChange={next => token.set(next)} disabled={props.busy} maxLength={remoteMcpLimits.headerValue} placeholder="Token or API key" />
          </Field>
        </If>
        <If when={method() === "basic"}>
          <View style={{ gap: 12 }}>
            <Field label="Username">
              <TextField value={username()} onChange={next => username.set(next)} disabled={props.busy} maxLength={256} autoCapitalize="none" autoCorrect={false} />
            </Field>
            <Field label="Password" error={problem()}>
              <TextField masked value={password()} onChange={next => password.set(next)} disabled={props.busy} maxLength={1024} />
            </Field>
          </View>
        </If>
        <If when={method() === "header"}>
          <Field label="Header" error={problem()}>
            <View style={{ gap: 8 }}>
              <TextField monospace value={headerName()} onChange={next => headerName.set(next)} disabled={props.busy} maxLength={remoteMcpLimits.headerName} placeholder="X-API-Key" />
              <TextField masked value={headerValue()} onChange={next => headerValue.set(next)} disabled={props.busy} maxLength={remoteMcpLimits.headerValue} placeholder="Value" />
            </View>
          </Field>
        </If>
      </View>
    );
  }
  return { signIn, valid: () => error() === undefined, Fields };
}

export function AddMcpServerSheet(props: { workspace?: string; busy: boolean; error: string; close: () => void; save: (server: NewMcpServer) => Promise<void> }) {
  const name = signal("");
  const url = signal("");
  const ownSessions = signal(untracked(() => props.workspace === undefined));
  const form = signInForm();
  const Fields = form.Fields;
  const ready = () => !!name().trim() && url().trim().startsWith("https://") && form.valid();
  function submit() {
    if (ready() && !props.busy) void props.save({ name: name().trim(), url: url().trim(), signIn: form.signIn(), ownSessions: ownSessions() });
  }
  return (
    <FormSheet open title={props.workspace === undefined ? "Add a remote MCP server" : `Add a remote MCP server to ${props.workspace}`} testID="mcp-server-sheet"
      onClose={() => { if (!props.busy) props.close(); }}
      footer={<>
        <Button label="Cancel" disabled={props.busy} onPress={props.close} />
        <Button testID="mcp-server-save" variant="primary" label={props.busy ? "Adding…" : "Add"} disabled={props.busy || !ready()} onPress={submit} />
      </>}>
      <Note>One of your hosts keeps it with what it signs in with, and makes every call to it. No session, and nobody else's host, sees the sign-in.</Note>
      <If when={props.workspace}>
        {workspace => <Note>{`It is lent to ${workspace()}: every member's sessions there have its tools and call them with your account, while your host is on. Use an account made for that where you can. You take it back at any time.`}</Note>}
      </If>
      <Field label="Name" hint="Its tools' names start with it: Linear gives linear_…">
        <TextField testID="mcp-server-name" value={name()} onChange={value => name.set(value)} disabled={props.busy} maxLength={remoteMcpLimits.name} placeholder="Linear" autoFocus />
      </Field>
      <Field label="Address" hint="The server's Streamable HTTP endpoint. A host reaches public https:// addresses only">
        <TextField testID="mcp-server-url" monospace value={url()} onChange={value => url.set(value)} disabled={props.busy} maxLength={remoteMcpLimits.url}
          placeholder="https://mcp.example.com/mcp" keyboardType="url" autoCapitalize="none" autoCorrect={false} />
      </Field>
      <Fields busy={props.busy} />
      <Checkbox label="Use in all my sessions" testID="mcp-server-own-sessions" checked={ownSessions()} disabled={props.busy} onChange={on => ownSessions.set(on)}
        hint={props.workspace === undefined ? "In every workspace. In a session others can read, they see what its tools answer" : `In your other workspaces too. Your sessions in ${props.workspace} have it either way, once it is accepted`} />
      <Feedback error={props.error} />
    </FormSheet>
  );
}
