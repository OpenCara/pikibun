import { cleanup, openUrl, signal, Text, View } from "nsh";
import type { McpDeviceSignIn } from "../../../../packages/shared/src/remote-mcp";
import { ApiError, segment } from "../shared";
import { session } from "../lib/auth";
import { createAction } from "../lib/resource";
import { monospace, palette, radius } from "../theme";
import { Banner, Button, CardBody, CopyButton, Small } from "../ui";

type Polled = { status: "pending"; interval: number } | { status: "signed-in"; server?: { error?: string }; connection?: { error?: string } };

interface Under { name: string; path: string; signIn: McpDeviceSignIn }

export function deviceSignIn(done: () => void, signedInNotice: (name: string) => string = name => `Signed in to ${name}.`) {
  const current = signal<Under | undefined>(undefined);
  const action = createAction();
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    generation++;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    current.set(undefined);
  }
  cleanup(stop);
  function later(seconds: number, run: () => void) {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(run, Math.max(1, seconds) * 1000);
  }
  async function poll(token: number, under: Under) {
    if (token !== generation) return;
    let answer: Polled;
    try { answer = await session().api<Polled>(`${under.path}/${segment(under.signIn.id)}`, { method: "POST" }); }
    catch (reason) {
      if (token !== generation) return;
      if (reason instanceof ApiError && reason.status === 503) {
        later(under.signIn.interval, () => void poll(token, under));
        return;
      }
      stop();
      await action.run(async () => { throw reason; });
      done();
      return;
    }
    if (token !== generation) return;
    if (answer.status === "pending") {
      later(answer.interval, () => void poll(token, under));
      return;
    }
    stop();
    const error = answer.server?.error ?? answer.connection?.error;
    await action.run(async () => undefined, error ? `Signed in, but the server answered: ${error}` : signedInNotice(under.name));
    done();
  }
  async function start(name: string, path: string, clientId: string) {
    stop();
    let signIn: McpDeviceSignIn | undefined;
    await action.run(async () => {
      signIn = (await session().api<{ signIn: McpDeviceSignIn }>(path, { method: "POST", body: { clientId } })).signIn;
    });
    if (!signIn) return;
    const under = { name, path, signIn };
    const token = generation;
    current.set(under);
    void openUrl(signIn.verificationUriComplete ?? signIn.verificationUri).catch(() => undefined);
    later(signIn.interval, () => void poll(token, under));
  }
  function Panel() {
    return (
      <If when={current()}>
        {under => (
          <CardBody>
            <View testID="mcp-device-sign-in" style={{ gap: 8 }}>
              <Banner tone="info" title={`Signing in to ${under().name} with a code`}
                actions={<Button small variant="ghost" label="Cancel" testID="mcp-device-cancel" onPress={stop} />}>
                {`Sign in on its page, which opened in your browser, and enter this code there if it asks. This finishes by itself once you approve, until ${new Date(under().signIn.expiresAt).toLocaleTimeString()}.`}
              </Banner>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <View selectable style={{ borderRadius: radius.medium, backgroundColor: palette().code, paddingHorizontal: 10, paddingVertical: 6 }}>
                  <Text testID="mcp-device-code" style={{ fontFamily: monospace, fontSize: 22, letterSpacing: 2, color: palette().text }}>{under().signIn.userCode}</Text>
                </View>
                <CopyButton value={under().signIn.userCode} label="Copy code" testID="mcp-device-copy-code" />
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1, minWidth: 180 }}><Small>{`No page opened? Open ${under().signIn.verificationUri} and enter the code.`}</Small></View>
                <Button small variant="outline" label="Open page" testID="mcp-device-open"
                  onPress={() => void openUrl(under().signIn.verificationUriComplete ?? under().signIn.verificationUri).catch(() => undefined)} />
              </View>
            </View>
          </CardBody>
        )}
      </If>
    );
  }
  return { start, Panel, action, active: () => !!current() };
}
