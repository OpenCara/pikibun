import { Scroll, signal, Text, View } from "nsh";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import { parseMeshLink } from "../lib/mesh";
import type { PageRoute } from "../lib/page";
import { createAction } from "../lib/resource";
import { palette, text, weight } from "../theme";
import { Logo } from "../logo";
import { Banner, Button, Feedback } from "../ui";

export function JoinWorkspace(props: { token: string; onDone: () => void; go?: (route: PageRoute) => void }) {
  const data = useAppData();
  const action = createAction();
  const joined = signal<{ workspaceId: string; role: string } | null>(null);
  const link = () => parseMeshLink(props.token);
  const invitation = () => { const found = link(); return found?.kind === "join" ? found : null; };
  function join() {
    const found = invitation();
    if (!found || action.busy()) return;
    void action.run(async () => {
      joined.set(await session().api<{ workspaceId: string; role: string }>("/api/workspaces/join", { method: "POST", body: { code: found.code } }));
      await data.refreshWorkspaces();
    });
  }
  const opened = (id: string): PageRoute => (data.workspaces().find(item => item.id === id)?.room ? { name: "room", workspaceId: id } : { name: "settings", section: "workspaces", id });
  const name = () => data.workspaces().find(item => item.id === joined()?.workspaceId)?.name ?? "the workspace";
  const heading = (value: string) => <Text role="header" style={{ fontSize: text.heading, fontWeight: weight.semibold, textAlign: "center", color: palette().text }}>{value}</Text>;
  const paragraph = (value: string) => <Text style={{ fontSize: text.body, lineHeight: 21, textAlign: "center", color: palette().muted }}>{value}</Text>;
  return (
    <View testID="join-workspace" style={{ flex: 1, backgroundColor: palette().background }}>
      <Scroll style={{ flex: 1 }} contentStyle={{ flexGrow: 1, justifyContent: "center", alignItems: "center", paddingVertical: 40, paddingHorizontal: 24 }}>
        <View style={{ width: "100%", maxWidth: 420, alignItems: "stretch", gap: 20 }}>
          <View style={{ alignItems: "center" }}><Logo size={40} /></View>
          {heading("Join a workspace")}
          <If when={joined()}
            else={
              <If when={invitation()}
                else={
                  <>
                    <Banner testID="join-invalid" tone="danger" title="That isn't an invitation">
                      {link()?.kind === "enrol" ? "This code enrols a device as its person. An invitation to a workspace is another code, which an owner or admin of it shows."
                        : "An invitation is a code that an owner or admin of the workspace shows: copy all of it, or open its link."}
                    </Banner>
                    <Button block label="Go to Pikibun" onPress={props.onDone} />
                  </>
                }>
                {found => (
                  <>
                    {paragraph(`An owner or admin showed this invitation on the device whose key starts with ${found().device.slice(0, 8)}. It admits one person, once, with the role they chose, `
                      + "and that device has to be open to answer. Joining shows your name and your devices to the workspace's members.")}
                    <Button testID="join-ask" block large variant="primary" label={action.busy() ? "Joining…" : "Join"} busy={action.busy()} disabled={action.busy()} onPress={join} />
                    <Button block variant="ghost" label="Not now" disabled={action.busy()} onPress={props.onDone} />
                  </>
                )}
              </If>
            }>
            {done => (
              <>
                <Banner testID="join-done" tone="success" title="You're a member">{`You joined ${name()} as ${done().role === "admin" ? "an" : "a"} ${done().role}.`}</Banner>
                <Button testID="join-open" block variant="primary" label="Open workspace"
                  onPress={() => (props.go ? props.go(opened(done().workspaceId)) : props.onDone())} />
              </>
            )}
          </If>
          <Feedback error={action.error()} />
        </View>
      </Scroll>
    </View>
  );
}
