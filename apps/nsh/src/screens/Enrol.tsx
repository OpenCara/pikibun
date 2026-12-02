import { cleanup, effect, platform, Scroll, signal, Text, untracked, UrlScheme, View, type JSX } from "nsh";
import { Input } from "nsh/base";
import { NearbyHosts } from "../components/NearbyHosts";
import { auth, enrolByToken, enrolDevice, foundPerson, refreshIdentity, restore, session } from "../lib/auth";
import { writeClipboard } from "../lib/clipboard";
import { parseMeshLink, type MeshLink } from "../lib/mesh";
import { pageRoute } from "../lib/page";
import { createAction } from "../lib/resource";
import { Logo } from "../logo";
import { palette, radius, text } from "../theme";
import { Banner, Button, Small } from "../ui";

const inputStyle = () => ({
  borderWidth: 1, borderRadius: radius.medium, paddingHorizontal: 12, height: 40, fontSize: text.reading,
  backgroundColor: palette().surface, borderColor: palette().borderStrong, color: palette().text, placeholderColor: palette().faint,
});

export const madeRecoveryCode = signal<string | null>(null);

const shownBy = (link: MeshLink) => `the device whose key starts with ${link.device.slice(0, 8)}`;

function Frame(props: { title: string; children?: JSX.Element }) {
  return (
    <Scroll style={{ flex: 1 }} contentStyle={{ flexGrow: 1, justifyContent: "center", gap: 14, padding: 24, width: "100%", maxWidth: 440, alignSelf: "center" }}>
      <View style={{ gap: 10, alignItems: "center", paddingBottom: 8 }}>
        <Logo size={56} />
        <Text testID="enrol-title" style={{ fontSize: 26, fontWeight: "300", color: palette().text, textAlign: "center" }}>{props.title}</Text>
      </View>
      {props.children}
    </Scroll>
  );
}

export function Enrol() {
  const state = () => auth();
  const mesh = () => { const current = state(); return current.status === "nobody" ? current.mesh : null; };
  const action = createAction();
  const typed = signal("");
  const opened = signal<MeshLink | null>(null);
  const founding = signal(false);
  const link = () => opened() ?? parseMeshLink(typed());
  const hint = () => {
    const value = typed().trim();
    const found = link();
    if (opened()) return null;
    if (!value) return null;
    if (!found) return { tone: "danger" as const, text: "That isn't a code that enrols a device. One of your devices shows one: copy all of it." };
    if (found.kind === "join") return { tone: "danger" as const, text: "That is an invitation to a workspace. Enrol this device first, with a code from one of your own devices, then join with it." };
    return { tone: undefined, text: `Shown by ${shownBy(found)}.` };
  };
  const usable = () => link()?.kind === "enrol";

  function take(found: MeshLink | null) {
    if (!found || found.kind !== "enrol" || untracked(action.busy)) return;
    typed.set("");
    opened.set(found);
    action.clear();
  }
  effect(() => {
    const route = pageRoute();
    if (route.name === "enrol") untracked(() => take(parseMeshLink(route.code)));
  });
  if (platform.os !== "web") cleanup(UrlScheme.on("open", ({ url }) => take(parseMeshLink(url))));

  const enrol = () => {
    const found = link();
    if (!found || found.kind !== "enrol") return;
    void action.run(() => enrolDevice(found.code));
  };
  const found = () => void action.run(async () => { madeRecoveryCode.set(await foundPerson()); });

  return (
    <If when={state().status !== "unavailable"}
      else={
        <Frame title="Pikibun can't reach the mesh">
          <Banner testID="mesh-unavailable" tone="danger">{(state() as { error?: string }).error ?? ""}</Banner>
          <Button testID="mesh-retry" variant="primary" large block label="Try again" onPress={() => void restore()} />
        </Frame>
      }>
      <Frame title="Whose device is this?">
        <If when={(state() as { notice?: string }).notice}>{notice => <Banner testID="enrol-notice" tone="warning">{notice()}</Banner>}</If>
        <View testID="enrol-form" style={{ gap: 8 }}>
          <If when={opened()}>
            {found => (
              <Banner testID="enrol-link-confirm" tone="info" title="Enrol this device?"
                actions={<Button testID="enrol-cancel" small variant="ghost" label="Cancel" disabled={action.busy()} onPress={() => opened.set(null)} />}>
                {`A link opened Pikibun with a code from ${shownBy(found())}. Enrol only if you made that code yourself, on one of your own devices: this device then acts as you.`}
              </Banner>
            )}
          </If>
          <Small>
            {`Pikibun has no account to sign in to. This ${mesh()?.kind === "browser" ? "browser" : "device"} becomes one of your devices by a code that another of them shows: `
              + "in the app under Settings → Profile → Devices → Enrol a device, or on a host with pikibun mesh enrol. Open its link here, scan its QR code, or paste it."
              + (mesh()?.kind === "browser" ? " A browser is enrolled for seven days." : "")}
          </Small>
          <If when={!opened()}>
            <Input testID="enrol-code" value={typed()} onChange={event => typed.set(event.value)} autoCapitalize="none" autoCorrect={false} masked autoComplete="off"
              placeholder="Code or link" accessibilityLabel="Code or link that enrols this device" style={inputStyle()} onSubmit={enrol} />
          </If>
          <If when={hint()}>{current => <Small tone={current().tone} testID="enrol-hint">{current().text}</Small>}</If>
          <Button testID="enrol-device" variant="primary" large block icon="key" label={action.busy() && !founding() ? "Enrolling" : "Enrol this device"} busy={action.busy() && !founding()}
            disabled={action.busy() || !usable()} onPress={enrol} />
        </View>
        <If when={mesh()?.kind === "app" && mesh()?.nearby && !opened()}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={{ flex: 1, height: 1, backgroundColor: palette().border }} />
            <Small>or connect to a host nearby</Small>
            <View style={{ flex: 1, height: 1, backgroundColor: palette().border }} />
          </View>
          <NearbyHosts mesh={mesh()!} mode="enrol" connect={(host, token) => enrolByToken(host.address, token)} />
        </If>
        <If when={mesh()?.kind === "app"}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={{ flex: 1, height: 1, backgroundColor: palette().border }} />
            <Small>or</Small>
            <View style={{ flex: 1, height: 1, backgroundColor: palette().border }} />
          </View>
          <If when={founding()}
            else={<Button testID="found-open" block variant="outline" icon="user" label="Start as a new person" disabled={action.busy()} onPress={() => { founding.set(true); action.clear(); }} />}>
            <Banner testID="found-confirm" tone="warning" title="Start as a new person?"
              actions={<>
                <Button testID="found-cancel" small variant="ghost" label="Cancel" disabled={action.busy()} onPress={() => founding.set(false)} />
                <Button testID="found-person" small variant="primary" label={action.busy() ? "Starting" : "Start"} busy={action.busy()} disabled={action.busy()} onPress={found} />
              </>}>
              Do this only if you have no other device with Pikibun. It makes a new person with this device as its first, who is in no workspace: someone you already are elsewhere is not found again by it.
            </Banner>
          </If>
        </If>
        <If when={action.error()}>{problem => <Banner testID="enrol-problem" tone="danger">{problem()}</Banner>}</If>
      </Frame>
    </If>
  );
}

export function RecoveryCode(props: { code: string; onDone: () => void }) {
  const action = createAction();
  const copied = signal(false);
  const forget = () => void action.run(async () => {
    await session().api("/api/me/recovery", { method: "DELETE" });
    await refreshIdentity();
    props.onDone();
  });
  return (
    <Frame title="Write down your recovery code">
      <Small>
        This code is the one thing that outranks every device you have. With it you enrol a new device when the others are lost, and remove one that was stolen. It was made with you and can't be made again, and nobody can show it to you later.
      </Small>
      <View style={{ borderWidth: 1, borderColor: palette().borderStrong, borderRadius: radius.medium, backgroundColor: palette().surface, padding: 14 }}>
        <Text testID="recovery-code" style={{ fontSize: text.reading, fontFamily: "monospace", color: palette().text, textAlign: "center" }}>{props.code}</Text>
      </View>
      <Button testID="recovery-copy" small variant="outline" icon={copied() ? "check" : "copy"} label={copied() ? "Copied" : "Copy"}
        onPress={() => void writeClipboard(props.code).then(() => copied.set(true), () => undefined)} />
      <Small tone="warning">Until this device forgets the code, whoever reads this device's storage has it too.</Small>
      <If when={action.error()}>{problem => <Banner tone="danger">{problem()}</Banner>}</If>
      <Button testID="recovery-forget" variant="primary" large block label="I wrote it down: forget it on this device" busy={action.busy()} disabled={action.busy()} onPress={forget} />
      <Button testID="recovery-later" variant="ghost" block label="Not yet: keep it here and remind me" disabled={action.busy()} onPress={props.onDone} />
    </Frame>
  );
}

export function RecoveryReminder(props: { style?: Record<string, unknown> }) {
  const action = createAction();
  const shown = signal<string | null>(null);
  const show = () => void action.run(async () => {
    shown.set((await session().api<{ code?: string }>("/api/me/recovery?show=1")).code ?? null);
  });
  return (
    <If when={session().recoveryKept}>
      <View style={props.style}>
        <If when={shown()}
          else={
            <Banner testID="recovery-reminder" tone="warning" title="This device still keeps your recovery code"
              actions={<Button testID="recovery-show" small variant="outline" label="Show it" busy={action.busy()} disabled={action.busy()} onPress={show} />}>
              Write it down, then have it forgotten here: until then it protects nothing this device's own key doesn't.
            </Banner>
          }>
          {code => <RecoveryCode code={code()} onDone={() => shown.set(null)} />}
        </If>
      </View>
    </If>
  );
}
