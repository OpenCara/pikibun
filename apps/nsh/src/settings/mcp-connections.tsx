import { cleanup, openUrl, signal, untracked, UrlScheme, View } from "nsh";
import { parseRemoteMcpAppCode, REMOTE_MCP_APP_LINK, remoteMcpLimits, type McpConnection, type RemoteMcpSignInMethod } from "../../../../packages/shared/src/remote-mcp";
import { session } from "../lib/auth";
import { opensServerPages } from "../lib/links";
import { displayOrigin } from "../lib/server";
import { createAction } from "../lib/resource";
import { Field, TextField } from "../form";
import { Banner, Button, CardBody, CopyButton, Feedback, FormSheet, Note, Small } from "../ui";
import { signInForm } from "./workspace-mcp-servers";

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
