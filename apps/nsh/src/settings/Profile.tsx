import { effect, openUrl, platform, signal, untracked, View } from "nsh";
import type { UserProfile } from "../../../../packages/shared/src/types";
import { encodeQr } from "../lib/qr";
import { segment, toldText, type MeshDeviceRow, type MeshDevices, type MeshTold } from "../shared";
import { refreshIdentity, session, updateUser } from "../lib/auth";
import { timestamp } from "../lib/format";
import { meshLink } from "../lib/mesh";
import { pageOrigin } from "../lib/page";
import { createAction, createResource } from "../lib/resource";
import { saveTextFile, type SavedFile } from "../lib/files";
import { Field, TextField } from "../form";
import { Badge, Banner, Button, CardBody, confirm, CopyButton, CopyField, Feedback, ResourceState, Row, Section, Small } from "../ui";
import { SettingsActions } from "./parts";
import { QrCode } from "../components/QrCode";
import { NotInBrowser, refusal } from "../components/NotInBrowser";

const POLL_MS = 2_000;
const kinds: Record<MeshDeviceRow["kind"], string> = { host: "Host", app: "App", browser: "Browser" };

function remaining(until: string, now: number): string {
  const seconds = Math.max(0, Math.round((Date.parse(until) - now) / 1000));
  return seconds >= 60 ? `${Math.ceil(seconds / 60)} min` : `${seconds} s`;
}

function drawable(value: string): boolean {
  try { encodeQr(value); return true; } catch { return false; }
}

export function CodeCard(props: { code: string; expiresAt: string; kind: "enrol" | "join"; for?: "any" | "app" | "browser"; what: string | ((linked: boolean) => string); warning: string; testID: string; onUsed: () => void; onClose: () => void }) {
  const now = signal(Date.now());
  const origin = signal<string | undefined>(undefined);
  void pageOrigin().then(value => origin.set(value));
  const opener = () => props.for ?? "any";
  const webLink = () => (origin() && opener() !== "app" ? meshLink({ kind: props.kind, code: props.code }, origin()) : undefined);
  const appLink = () => (opener() === "browser" ? webLink() ?? "" : meshLink({ kind: props.kind, code: props.code }));
  effect(() => {
    const { api } = untracked(session);
    const timer = setInterval(() => now.set(Date.now()), 1000);
    const poll = setInterval(() => {
      void api<{ open: boolean }>("/api/codes/open", { method: "POST", body: { code: props.code } }).then(answer => { if (!answer.open) props.onUsed(); }, () => undefined);
    }, POLL_MS);
    return () => { clearInterval(timer); clearInterval(poll); };
  });
  const expired = () => now() >= Date.parse(props.expiresAt);
  return (
    <CardBody testID={props.testID}>
      <If when={!expired()} else={<Banner tone="warning" actions={<Button small variant="ghost" label="Close" onPress={props.onClose} />}>The code ran out before anyone used it. Show a new one.</Banner>}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "center" }}>
          <If when={appLink() && drawable(appLink())}><QrCode value={appLink()} testID={`${props.testID}-qr`} label="QR code of the link" /></If>
          <View style={{ flex: 1, minWidth: 220, gap: 10 }}>
            <Small testID={`${props.testID}-what`}>{typeof props.what === "function" ? props.what(Boolean(appLink())) : props.what}</Small>
            <Field label="Code"><CopyField testID={`${props.testID}-code`} value={props.code} label="Copy code" /></Field>
            <If when={webLink()}>{link => <Field label="Link for a browser"><CopyField testID={`${props.testID}-link`} value={link()} label="Copy link" /></Field>}</If>
            <Small tone="warning" testID={`${props.testID}-expiry`}>{`Works once, for ${remaining(props.expiresAt, now())} more, and only while this device stays open: it is this device that answers for it. ${props.warning}`}</Small>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <If when={platform.os === "web" && opener() !== "browser"}>
                <Button small variant="outline" icon="external-link" label="Open in the Pikibun app" onPress={() => void openUrl(appLink()).catch(() => undefined)} />
              </If>
              <Button testID={`${props.testID}-close`} small variant="ghost" label="Close" onPress={props.onClose} />
            </View>
          </View>
        </View>
      </If>
    </CardBody>
  );
}

export function DevicesSection() {
  const devices = createResource<MeshDevices>(() => "/api/me/devices", 15_000);
  const action = createAction();
  const code = signal<{ code: string; expiresAt: string; enrols: "device" | "browser" } | null>(null);
  const notice = signal("");
  const show = (enrols: "device" | "browser") => void action.run(async () => {
    notice.set("");
    const made = await session().api<{ code: string; expiresAt: string }>("/api/me/devices/codes", { method: "POST", body: { enrols } });
    code.set({ ...made, enrols });
  });
  async function remove(device: MeshDeviceRow) {
    if (action.busy()) return;
    if (!await confirm({ title: device.you ? "Remove this device?" : `Remove ${device.name}?`, destructive: true, confirmLabel: "Remove device",
      message: device.you ? "This device stops being one of yours, and Pikibun asks whose device it is again. Your other devices keep everything."
        : `${device.name} stops acting as you on every host that hears of it. A host that is off learns of it when it next syncs, and until then still answers that device.` })) return;
    void action.run(async () => {
      const answer = await session().api<MeshTold>(`/api/me/devices/${segment(device.id)}`, { method: "DELETE" });
      notice.set(`${device.name} was removed. ${toldText(answer.told)}`);
      await devices.refresh();
      await refreshIdentity();
    });
  }
  const hint = (device: MeshDeviceRow) => [kinds[device.kind], device.expiresAt ? `enrolled until ${timestamp(device.expiresAt)}` : null,
    device.reached ? null : "hasn't said where it is reached", device.you || device.removable ? null : "enrolled before this device, which can't remove it"].filter(Boolean).join(" · ");
  return (
    <Section title="Devices" testID="devices"
      info="You are your devices: every host, app and browser that acts as you. Any of them but a browser enrols another, and a device removes the ones enrolled after it."
      action={code() || !devices.data()?.enrols ? undefined : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button testID="enrol-code-start" small variant="outline" icon="key" label="Enrol a device" disabled={action.busy()} onPress={() => show("device")} />
          <Button testID="enrol-browser-code-start" small variant="outline" icon="key" label="Enrol a browser" disabled={action.busy()} onPress={() => show("browser")} />
        </View>
      )}>
      <If when={code()}>
        {current => (
          <If when={current().enrols === "browser"}
            else={
              <CodeCard testID="enrol-code" kind="enrol" for="app" code={current().code} expiresAt={current().expiresAt}
                what="On the host or app to enrol, open Pikibun and scan this, open its link, or paste the code. On a host: pikibun mesh join, then the code. It enrols no browser: for one, close this and choose Enrol a browser."
                warning="Whoever uses it becomes one of your devices, so show it to nobody."
                onUsed={() => { code.set(null); notice.set("A device was enrolled with the code."); void devices.refresh(); }} onClose={() => code.set(null)} />
            }>
            <CodeCard testID="enrol-code" kind="enrol" for="browser" code={current().code} expiresAt={current().expiresAt}
              what={linked => `${linked ? "In the browser to enrol, scan this or open its link, or open Pikibun's page there and paste the code." : "In the browser to enrol, open Pikibun's page and paste the code."} The browser is enrolled for seven days, and enrols no other device.`}
              warning="Whoever uses it becomes one of your browsers for seven days, so show it to nobody."
              onUsed={() => { code.set(null); notice.set("A browser was enrolled with the code."); void devices.refresh(); }} onClose={() => code.set(null)} />
          </If>
        )}
      </If>
      <ResourceState inline loading={devices.loading() && !devices.data()} error={devices.error()} retry={devices.refresh}>
        <Each of={devices.data()?.devices ?? []} key={device => device.id}>
          {device => (
            <Row testID={`device-${device().name}`} title={device().name} hint={hint(device())}
              trailing={<View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <If when={device().you}><Badge tone="success">This device</Badge></If>
                <If when={device().removable}>
                  <Button testID={`device-remove-${device().name}`} small variant="outline" label="Remove" disabled={action.busy()} onPress={() => void remove(device())} />
                </If>
              </View>} />
          )}
        </Each>
      </ResourceState>
      <If when={action.error() || notice()}><CardBody><Feedback error={action.error()} notice={notice()} /></CardBody></If>
    </Section>
  );
}

export function RecoverySection(props: { onForgotten?: () => unknown }) {
  const recovery = createResource<{ made: boolean; kept: boolean }>(() => "/api/me/recovery");
  const action = createAction();
  const shown = signal("");
  const show = () => void action.run(async () => { shown.set((await session().api<{ code?: string }>("/api/me/recovery?show=1")).code ?? ""); });
  const forget = () => void action.run(async () => {
    await session().api("/api/me/recovery", { method: "DELETE" });
    shown.set("");
    await recovery.refresh();
    await props.onForgotten?.();
    await refreshIdentity();
  }, "This device forgot the recovery code.");
  return (
    <Section title="Recovery code" testID="recovery"
      info="The one thing that outranks every device: with it you enrol a new device when the others are lost, and remove any of them. It was made with you and can't be made or changed later.">
      <ResourceState inline loading={recovery.loading() && !recovery.data()} error={recovery.error()} retry={recovery.refresh}>
        <If when={recovery.data()?.kept}
          else={<Row title={recovery.data()?.made ? "Not kept on this device" : "You have none"}
            hint={recovery.data()?.made ? "It is where you wrote it down, or still on the device that made you" : "You were made without one, so nobody removes your oldest device"} />}>
          <Row title="This device still keeps it" hint="Write it down, then have it forgotten here: until then whoever reads this device's storage has it too"
            trailing={<View style={{ flexDirection: "row", gap: 8 }}>
              <Button testID="recovery-show" small variant="outline" label={shown() ? "Hide" : "Show"} disabled={action.busy()} onPress={() => (shown() ? shown.set("") : show())} />
              <Button testID="recovery-forget" small variant="outline" label="Forget it here" disabled={action.busy()} onPress={forget} />
            </View>} />
          <If when={shown()}>{value => <CardBody><CopyField testID="recovery-code" value={value()} label="Copy recovery code" /></CardBody>}</If>
        </If>
      </ResourceState>
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </Section>
  );
}

interface BackupState { recovery: boolean; kept: boolean; workspaces: number; preferences: boolean }
interface AccountState {
  account: { host: string; hostName: string; origin: string; expiresAt: string | null; user: { id?: string; username?: string; displayName?: string } | null; backup: { size: number; savedAt: string } | null; backupError?: string } | null;
  hosts: number;
  unreachable: string[];
}
interface MadeBackup { backup: string; name: string; madeAt: string; bytes: number; holds: { workspaces: number; people: number; preferences: boolean; backupKeys?: number }; unanswered?: string[]; leftOut?: string[]; unclaimed?: number }
interface KeyHosts { keys: number; unanswered: { device: string; name: string }[]; leftOut: { device: string; name: string }[]; unclaimed?: number }

const hostNames = (names: readonly string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

export function keysLeftOut(leftOut: readonly string[], unanswered: readonly string[], unclaimed = 0): string {
  const held = unanswered.filter(name => !leftOut.includes(name));
  return [
    leftOut.length ? `It may hold no backup key of ${hostNames(leftOut)}, which didn't answer, and none of your hosts that did says it holds ${leftOut.length === 1 ? "its key" : "theirs"}: the session backups ${leftOut.length === 1 ? "that host" : "those hosts"} saved in a folder or a bucket may not be brought back from it.` : "",
    leftOut.length && unclaimed ? `It holds ${unclaimed} backup key${unclaimed === 1 ? "" : "s"} whose host your hosts weren't told, which may be ${leftOut.length === 1 ? "its" : "theirs"}: a host that is gone for good is removed under Devices, and is then named no more.` : "",
    held.length ? `${hostNames(held)} didn't answer, and ${held.length === 1 ? "its key is" : "their keys are"} held by your hosts that did.` : "",
  ].filter(Boolean).join(" ");
}

const PASSPHRASE_SHORTEST = 12;

function savedText(saved: SavedFile): string {
  if (saved.how === "downloaded") return `Your browser saved ${saved.name}, in its downloads.`;
  if (saved.how === "shared") return `${saved.name} was handed to where you chose.${saved.path ? ` A copy is kept in this app's data folder: ${saved.path}` : ""}`;
  if (saved.how === "kept") return `${saved.name} was written to this app's data folder: ${saved.path}. Copy it somewhere that isn't this device.`;
  if (saved.how === "chosen") return `${saved.name} was saved as ${saved.path}. Keep it somewhere that isn't this device.`;
  if (saved.cancelled) return `${saved.name} wasn't saved, as no place was chosen for it: make a new backup, or copy it, and keep it as a file named so.`;
  if (saved.why) return `Saving ${saved.name} failed (${saved.why}): copy it, and keep it as a file named so.`;
  return `This app has no folder to write ${saved.name} to, and nothing to hand it to: copy it, and keep it as a file named so.`;
}

export function BackupSection() {
  const state = createResource<BackupState>(() => "/api/me/backup");
  const accountRefused = refusal("accountBackup");
  const account = createResource<AccountState>(() => (accountRefused ? null : "/api/me/backup/account"));
  const action = createAction();
  const passphrase = signal("");
  const again = signal("");
  const code = signal("");
  const made = signal<{ text: string; holds: MadeBackup["holds"]; unsaved?: string; keys: string } | null>(null);
  const problem = () => {
    if (!passphrase()) return "";
    if ([...passphrase().normalize("NFC")].length < PASSPHRASE_SHORTEST) return `A passphrase is at least ${PASSPHRASE_SHORTEST} characters long.`;
    if (again() && again() !== passphrase()) return "The two passphrases differ.";
    return "";
  };
  const ready = () => !!passphrase() && again() === passphrase() && !problem() && (state.data()?.kept || !!code().trim());
  const make = () => {
    if (!ready() || action.busy()) return;
    void action.run(async () => {
      made.set(null);
      const answer = await session().api<MadeBackup>("/api/me/backup", { method: "POST", body: { passphrase: passphrase(), ...(state.data()?.kept ? {} : { recoveryCode: code() }) } });
      let saved: SavedFile;
      try { saved = await saveTextFile(answer.name, answer.backup); }
      catch (error) { saved = { how: "unsaved", name: answer.name, text: answer.backup, why: error instanceof Error ? error.message : String(error) }; }
      passphrase.set("");
      again.set("");
      code.set("");
      made.set({ text: savedText(saved), holds: answer.holds, keys: keysLeftOut(answer.leftOut ?? [], answer.unanswered ?? [], answer.unclaimed ?? 0), ...(saved.how === "unsaved" ? { unsaved: saved.text } : {}) });
    });
  };
  const keep = () => {
    const kept = account.data()?.account;
    if (!kept || kept.backupError || !ready() || action.busy()) return;
    let told = "";
    void action.run(async () => {
      const hosts = kept.backup ? await session().api<KeyHosts>("/api/me/backup/keys") : undefined;
      const leftOut = hosts?.leftOut ?? [];
      const lost = leftOut.length
        ? ` ${keysLeftOut(leftOut.map(host => host.name), hosts!.unanswered.map(host => host.name), hosts!.unclaimed ?? 0)} If the one it replaces holds ${leftOut.length === 1 ? "that key" : "those keys"}, they are lost with it: start ${leftOut.length === 1 ? "that host" : "those hosts"} first to keep ${leftOut.length === 1 ? "it" : "them"}.`
        : hosts?.unanswered.length ? ` ${keysLeftOut([], hosts.unanswered.map(host => host.name))}` : "";
      if (kept.backup && !await confirm({ title: leftOut.length ? `Replace it, maybe without the backup key of ${hostNames(leftOut.map(host => host.name))}?` : "Replace the backup your account keeps?",
        confirmLabel: "Replace it", destructive: true,
        message: `${kept.origin} keeps a backup saved on ${timestamp(kept.backup.savedAt)}. This one takes its place, and that one can't be restored afterwards.${lost}` })) return;
      made.set(null);
      let saved: { origin: string; savedAt: string };
      try {
        saved = await session().api<{ origin: string; savedAt: string }>("/api/me/backup/account", { method: "POST",
          body: { host: kept.host, passphrase: passphrase(), ...(state.data()?.kept ? {} : { recoveryCode: code() }), ...(kept.backup ? { replace: true } : {}), ...(leftOut.length ? { leaveOut: leftOut.map(host => host.device) } : {}) } });
      } catch (error) {
        await account.refresh();
        throw error;
      }
      passphrase.set("");
      again.set("");
      code.set("");
      await account.refresh();
      told = `${saved.origin} keeps your backup now, saved on ${timestamp(saved.savedAt)}. It can't open it: keep the passphrase yourself.`;
    }, () => told);
  };
  const accountName = (kept: NonNullable<AccountState["account"]>) => kept.user?.username ?? kept.user?.displayName ?? kept.user?.id ?? "your account";
  const holds = (what: MadeBackup["holds"]) => [
    "your recovery code and your log",
    `${what.workspaces} workspace${what.workspaces === 1 ? "" : "s"} with ${what.people} other member${what.people === 1 ? "" : "s"}`,
    what.preferences ? "your private preferences" : null,
    what.backupKeys ? `the backup key${what.backupKeys === 1 ? "" : "s"} of your hosts that open the session backups they saved in a folder or a bucket` : null,
  ].filter(Boolean).join(", ");
  return (
    <Section title="Backup" testID="backup"
      info="One file that brings you back on a new device when every other one is lost: your recovery code, your log, your workspaces' logs and your private preferences, sealed with a passphrase on this device. Whoever opens it can act as you, so keep the file and the passphrase apart.">
      <ResourceState inline loading={state.loading() && !state.data()} error={state.error()} retry={state.refresh}>
        <If when={state.data()?.recovery}
          else={<Row testID="backup-none" title="You have no recovery code" hint="A backup is restored by its recovery code, and you were made without one" />}>
          <CardBody>
            <View style={{ gap: 12 }}>
              <Field label="Passphrase" hint={`At least ${PASSPHRASE_SHORTEST} characters. Nobody can open the file without it, Pikibun included, and it can't be changed afterwards: make a new backup instead.`}>
                <TextField testID="backup-passphrase" value={passphrase()} onChange={value => passphrase.set(value)} masked autoCapitalize="none" autoCorrect={false} />
              </Field>
              <Field label="The passphrase again">
                <TextField testID="backup-passphrase-again" value={again()} onChange={value => again.set(value)} masked autoCapitalize="none" autoCorrect={false} onSubmit={make} />
              </Field>
              <If when={!state.data()?.kept}>
                <Field label="Your recovery code" hint="This device doesn't keep it, and a backup holds it: type it as you wrote it down.">
                  <TextField testID="backup-recovery-code" value={code()} onChange={value => code.set(value)} masked monospace autoCapitalize="characters" autoCorrect={false} onSubmit={make} />
                </Field>
              </If>
              <If when={problem()}>{text => <Small tone="danger" testID="backup-problem">{text()}</Small>}</If>
              <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                <Button testID="backup-make" small variant="primary" icon="download" label={action.busy() ? "Sealing" : platform.os === "web" ? "Make and download" : "Make and save"}
                  busy={action.busy()} disabled={action.busy() || !ready()} onPress={make} />
              </View>
            </View>
          </CardBody>
        </If>
        <If when={!accountRefused} else={<NotInBrowser testID="backup-account" title="Keep it in your account" reason={accountRefused!} />}>
          <If when={account.data()?.account}
            else={<Row testID="backup-account" title="Keep it in your account"
              hint={account.loading() && !account.data() ? "Asking your hosts whether one is signed in to an account"
                : `None of your hosts${account.data()?.unreachable.length ? ` that answered (${account.data()!.unreachable.join(", ")} didn't)` : ""} is signed in to an account service. On one, "pikibun mesh account sign-in URL" signs it in, and this device can then keep a backup there through it.`} />}>
            {kept => (
              <Row testID="backup-account" title={`In your account at ${kept().origin}`}
                hint={`Through ${kept().hostName}, signed in as ${accountName(kept())}. ${kept().backupError ? `Whether it keeps a backup couldn't be read (${kept().backupError}), so this device keeps none there until it can.` : kept().backup ? `It keeps a backup saved on ${timestamp(kept().backup!.savedAt)}.` : "It keeps no backup yet."} The service never sees the passphrase: don't make it your account's password.`}
                trailing={<Button testID="backup-keep" small variant="outline" label={kept().backup ? "Replace it with a new one" : "Keep one there"}
                  disabled={action.busy() || !ready() || !!kept().backupError} onPress={keep} />} />
            )}
          </If>
        </If>
      </ResourceState>
      <If when={made()}>
        {current => (
          <CardBody>
            <Feedback notice={`A backup of ${holds(current().holds)} was made.${current().keys ? ` ${current().keys}` : ""} ${current().text}`} />
            <If when={current().unsaved}>{text => <CopyButton testID="backup-copy" value={text()} label="Copy the backup" />}</If>
          </CardBody>
        )}
      </If>
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </Section>
  );
}

export function environmentText(env: Readonly<Record<string, string>> | undefined): string {
  return Object.entries(env ?? {}).map(([name, value]) => `${name}=${value}`).join("\n");
}

export function parseEnvironment(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const at = line.indexOf("=");
    const name = at > 0 ? line.slice(0, at).trim() : "";
    if (!name) throw new Error(`Line ${index + 1} isn't NAME=value.`);
    if (Object.hasOwn(env, name)) throw new Error(`${name} is set twice.`);
    env[name] = line.slice(at + 1);
  }
  return env;
}

export function ProfileDetails() {
  const user = () => session().user;
  const displayName = signal(user().displayName);
  const gitName = signal(user().gitName ?? "");
  const gitEmail = signal(user().gitEmail ?? "");
  const action = createAction();
  function save() {
    void action.run(async () => {
      if (!displayName().trim()) throw new Error("Enter your name.");
      const body = { displayName: displayName(), gitName: gitName().trim(), gitEmail: gitEmail().trim() };
      const response = await session().api<{ user: UserProfile }>("/api/me", { method: "PATCH", body });
      updateUser(response.user);
      gitName.set(response.user.gitName ?? "");
      gitEmail.set(response.user.gitEmail ?? "");
    }, "Saved. Everyone you share a workspace with reads your name and what your commits are made with.");
  }
  return (
    <View style={{ gap: 32 }}>
      <Section title="You" info="Your name, and the name and address your commits are made with, are settings in your own log, which everyone you share a workspace with reads. Nothing private goes in it.">
        <CardBody>
          <View style={{ gap: 12 }}>
            <Field label="Name"><TextField testID="profile-display-name" value={displayName()} onChange={value => displayName.set(value)} maxLength={100} onSubmit={save} /></Field>
            <Field label="Commit as" hint="The name your sessions' commits are made with. Left as your name, it follows your name.">
              <TextField testID="profile-git-name" value={gitName()} onChange={value => gitName.set(value)} maxLength={100} autoCorrect={false} onSubmit={save} />
            </Field>
            <Field label="Commit email" hint="The address your sessions' commits are made with.">
              <TextField testID="profile-git-email" value={gitEmail()} onChange={value => gitEmail.set(value)} maxLength={254} autoCapitalize="none" autoCorrect={false} onSubmit={save} />
            </Field>
          </View>
        </CardBody>
      </Section>
      <SettingsActions action={action} label={action.busy() ? "Saving…" : "Save"} onPress={save} testID="profile-save" />
    </View>
  );
}

export function SessionDefaults() {
  const user = () => session().user;
  const env = signal(environmentText(user().env));
  const instructions = signal(user().instructions ?? "");
  const action = createAction();
  function save() {
    void action.run(async () => {
      const response = await session().api<{ user: UserProfile }>("/api/me", { method: "PATCH", body: { env: parseEnvironment(env()), instructions: instructions() } });
      updateUser(response.user);
      env.set(environmentText(response.user.env));
      instructions.set(response.user.instructions ?? "");
    }, "Saved. Your hosts give them to the sessions they run for you, and nobody else sees them.");
  }
  return (
    <View style={{ gap: 32 }}>
      <Section title="What they are told" testID="profile-sessions" info="Your environment and instructions are private preferences: your hosts give them to the sessions they run for you, and nobody else sees them. A session of yours on somebody else's machine runs without them.">
        <CardBody>
          <View style={{ gap: 12 }}>
            <Field label="Instructions" hint="Your own AGENTS.md: what every session of yours should know or do, in every workspace, after the workspace's own instructions. Others' sessions never get it.">
              <TextField testID="profile-instructions" value={instructions()} onChange={value => instructions.set(value)} multiline maxLength={8000} placeholder="Answer in British English. Run the tests before every commit." />
            </Field>
            <Field label="Environment" hint="One NAME=value a line, for the sessions your hosts start for you from now on. Names start with APP_. Not for secrets: names with TOKEN, SECRET, PASSWORD, PRIVATE_KEY or API_KEY are refused, as a session's commands read every value.">
              <TextField testID="profile-environment" value={env()} onChange={value => env.set(value)} multiline monospace autoCapitalize="none" autoCorrect={false} placeholder="APP_TEAM=platform" />
            </Field>
          </View>
        </CardBody>
      </Section>
      <SettingsActions action={action} label={action.busy() ? "Saving…" : "Save"} onPress={save} testID="session-defaults-save" />
    </View>
  );
}

export function PersonSection() {
  const user = () => session().user;
  return (
    <Section title="Person" testID="profile-person">
      <Row title="ID" hint={user().id} hintTestID="settings-user-id" selectableHint trailing={<CopyButton value={user().id} label="Copy ID" />} />
      <Row title="This device's key" hint={session().device} selectableHint trailing={<CopyButton value={session().device} label="Copy key" />} />
    </Section>
  );
}
