import { HostSettings } from "./host-settings.js";
import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { decodeMeshAddress, decodeMeshCode, decodeNetworkLink, invitedRoles } from "../../../../packages/shared/src/mesh.js";
import { ConsoleCore, parseConsoleAction } from "../../../../packages/shared/src/mesh-console-core.js";
import type { ConsoleAction } from "../../../../packages/shared/src/mesh-console.js";
import type { Json } from "../../../../packages/shared/src/log-rules.js";
import { MeshError } from "../../../../packages/shared/src/mesh-endpoint.js";
import { recoverySigner } from "../../../../packages/shared/src/mesh-keys.js";
import type { DescriptionAnswer } from "../../../../packages/shared/src/mesh-logs.js";
import { backupLimits } from "../../../../packages/shared/src/mesh-backup.js";
import { OPERATION_ID } from "../../../../packages/shared/src/mesh-log.js";
import { parseKeptPreferences, type KeptPreferences } from "../../../../packages/shared/src/mesh-preferences.js";
import { parseHostDefaults } from "../../../../packages/shared/src/host-config.js";
import { offeredBundle, offeredMcp, offeredSource, type LentCredential } from "../../../../packages/shared/src/mesh-offers.js";
import type { BundleFile, BundleKind } from "../../../../packages/shared/src/mesh-bundles.js";
import { servedHostKey, servedHosts, trustedHostKey, trustedHosts } from "../../../../packages/shared/src/mesh-trust.js";
import { repositoryFromAddress, sameRepository, workspaceRepositories } from "../../../../packages/shared/src/mesh-workspace.js";
import { gitProviders, type GitProvider } from "../../../../packages/shared/src/repositories.js";
import { offerAnswers, type MemberRole, type OfferAnswer } from "../../../../packages/shared/src/workspace-log.js";
import { FailureLog, type LogLine } from "../failure-log.js";
import { createFilled, writePrivate } from "../private-file.js";
import { checkSessionExport, workspaceExport, workspaceHosts, type CopiedWorkspace, type ExportedHost, type SessionExport, type WorkspaceHostRef } from "../../../../packages/shared/src/mesh-exports.js";
import { ImportedMembers } from "../imported-members.js";
import type { HostLogs } from "./logs.js";
import { MeshSessions } from "./sessions.js";
import { RunnerError } from "../protocol.js";

const CONTROL_DIRECTORY = "control";
const POLL_MS = 400;
const STALE_MS = 10 * 60_000;
const ASK_STALE_MS = 2 * 60_000;
const FILE_LIMIT = 2 * 1024 * 1024;
export const ANSWER_LIMIT = 32 * 1024 * 1024;
const ASK = /^([A-Za-z0-9_-]{22})\.ask\.json$/;
const LISTED_MS = 10_000;
const EXPORT_MS = 75_000;

export type MeshCommand =
  | { type: "host" }
  | { type: "host-config"; change: Record<string, Json> }
  | { type: "host-model"; provider: string; modelId: string; enabled: boolean }
  | { type: "host-grant"; workspace: string; person?: string; hostSessions?: boolean; expiresAt?: string; remove?: boolean }
  | { type: "enrol-code"; browser?: boolean }
  | { type: "host-token"; change?: "new" | "off"; keep?: boolean }
  | { type: "join"; code: string }
  | { type: "recover"; code: string; person: string; from: string }
  | { type: "restore"; code: string; person: string; workspaces: string[]; skipped: string[]; preferences?: KeptPreferences }
  | { type: "remove-device"; device: string; recovery?: string }
  | { type: "name"; name: string }
  | { type: "create"; name: string }
  | { type: "invite"; workspace: string; role?: string; member?: string }
  | { type: "imported"; workspace: string; member: string; person: string | null }
  | { type: "adopt"; workspace?: string; give?: boolean }
  | { type: "former" }
  | { type: "former-bring"; workspace: string; sessions: string[] }
  | { type: "role"; workspace: string; member: string; role: string }
  | { type: "rename"; workspace: string; name: string }
  | { type: "hand-over"; workspace: string; member: string; former: string }
  | { type: "follow"; workspace: string; successor: string }
  | { type: "import"; name: string; source: { server: string; workspace: string; exportedAt: string }; sections?: Record<string, Json> }
  | { type: "setting"; workspace: string; key: string; value: Json }
  | { type: "share"; workspace: string; shared: boolean }
  | { type: "describe"; text: string | null }
  | { type: "describe-in"; workspace: string; device: string; answer: DescriptionAnswer }
  | { type: "repository"; workspace: string; add?: { address: string; provider?: string; ref?: string; lfs?: boolean }; remove?: string }
  | { type: "network"; workspace: string; policy: Json }
  | { type: "lend"; workspace: string; credential: LentCredential | { id: string }; lent: boolean }
  | { type: "extension"; workspace: string; extension: Json; offered: boolean }
  | { type: "bundle"; workspace: string; kind: BundleKind; name: string; files?: BundleFile[]; offered: boolean }
  | { type: "library"; action: "library" | "library-add" | "library-remove"; body?: Json }
  | { type: "templates"; action: "templates" | "template-save" | "template-remove" | "template-use"; body?: Json }
  | { type: "mcp"; action: "mcp" | "mcp-add" | "mcp-remove" | "mcp-discover" | "mcp-read-only" | "mcp-use" | "mcp-sign-in" | "mcp-sign-in-finish"; body?: Json }
  | { type: "mcp-lend"; workspace: string; name: string; lent: boolean }
  | { type: "source"; action: "sources" | "source-connect" | "source-remove" | "source-resolve"; body?: Json }
  | { type: "source-lend"; workspace: string; provider: string; target: string; lent: boolean }
  | { type: "claim"; gist?: string; remove?: boolean }
  | { type: "claims"; people: string[] }
  | { type: "storage"; storage?: Json }
  | { type: "backups" }
  | { type: "backups-bring" }
  | { type: "trust"; device?: string; trusted: boolean }
  | { type: "serve"; device: string; served: boolean }
  | { type: "forget"; credential: string }
  | { type: "credentials-sync" }
  | { type: "model-key-forget"; key: string }
  | { type: "model-key-lend"; workspace: string; key: string; lent: boolean }
  | { type: "offers"; workspace: string }
  | { type: "answer"; workspace: string; offer: string; answer: string | null }
  | { type: "hosted"; workspace: string; host?: string }
  | { type: "export"; workspace: string; file: string; session?: string; host?: string }
  | { type: "copy"; name: string; settings: Record<string, Json>; extensions: CopiedWorkspace["extensions"] }
  | { type: "allowed"; forget?: boolean; all?: boolean }
  | { type: "console"; action: ConsoleAction }
  | { type: "join-ask"; link: string }
  | { type: "sync" };

export type MeshCommandAnswer = { ok: true; value: unknown } | { ok: false; status: number; error: string };

const ROLES: readonly string[] = ["owner", "admin", "collaborator", "member", "viewer", "none"];
async function consoleCommand(logs: HostLogs, command: Extract<MeshCommand, { type: "console" }>): Promise<unknown> {
  const action = parseConsoleAction(command.action);
  if (!action) throw new MeshError(400, "That isn't a change to a workspace's network");
  const core = new ConsoleCore({ logs, name: logs.device, address: () => logs.address(), ping: (address, timeoutMs) => logs.ping(address, timeoutMs), sync: () => logs.sync() });
  const done = await core.act(action);
  return done.requests ?? { ...(done.code ? { code: done.code } : {}), ...(done.link ? { link: done.link } : {}), ...(done.reached ? { reached: done.reached } : {}) };
}

async function hosted(logs: HostLogs, sessions: MeshSessions, workspace: string, host: string | undefined): Promise<unknown> {
  if (host === undefined) {
    if (!sessions.serving) throw new MeshError(409, "This host lists its sessions while it runs (\"pikibun connect\", or the app's host)");
    return { sessions: await sessions.hosted(workspace), device: logs.device };
  }
  const found = (await logs.peers([workspace])).filter(address => address.device === host || (host.length >= 4 && address.device.startsWith(host)));
  if (found.length !== 1) throw new MeshError(404, found.length ? "More than one host of that workspace's members matches: give more of its device key" : "No host of that workspace's members matches that device key, or it has signed no address yet");
  const listed = await sessions.listAt(found[0]!, workspace);
  return { sessions: listed.sessions, creates: listed.creates, models: listed.models, device: found[0]!.device };
}

async function hostListing(logs: HostLogs, sessions: MeshSessions, workspace: string, host: WorkspaceHostRef): Promise<ExportedHost> {
  const base = { device: host.device, name: host.name, person: host.person };
  if (host.device === logs.device) return sessions.serving ? { ...base, state: "listed", sessions: await sessions.hosted(workspace) } : { ...base, state: "stopped", sessions: [] };
  if (!host.address) return { ...base, state: "unaddressed", sessions: [] };
  try {
    return { ...base, state: "listed", sessions: (await sessions.listAt(host.address, workspace, { timeoutMs: LISTED_MS })).sessions };
  } catch (error) {
    if (!(error instanceof MeshError)) throw error;
    return { ...base, state: error.status === 502 || error.status === 503 || error.status === 504 ? "unreachable" : "refused", said: error.message, sessions: [] };
  }
}

async function exported(logs: HostLogs, sessions: MeshSessions, command: Extract<MeshCommand, { type: "export" }>): Promise<unknown> {
  const workspace = await logs.current(command.workspace);
  let text: string;
  let summary: Record<string, unknown>;
  if (command.session !== undefined) {
    const named = command.host;
    let made: SessionExport;
    if (named === undefined || named === logs.device) {
      if (!sessions.serving) throw new MeshError(409, "This host exports its own sessions while it runs (\"pikibun connect\", or the app's host): name another host that keeps the session with --host");
      made = await sessions.exportSession((await logs.me()).person, command.session);
    } else {
      const found = (await workspaceHosts(logs, workspace)).filter(host => host.device === named || (named.length >= 4 && host.device.startsWith(named)));
      if (found.length !== 1) throw new MeshError(404, found.length ? "More than one host of that workspace's members matches: give more of its device key" : "No host of that workspace's members matches that device key");
      if (!found[0]!.address) throw new MeshError(502, "That host hasn't said where it is reached");
      const answer = await sessions.actAt(found[0]!.address, command.session, "export", undefined, { timeoutMs: EXPORT_MS });
      const said = answer.body && typeof answer.body === "object" ? (answer.body as { error?: unknown }).error : undefined;
      if (answer.status >= 400) throw new MeshError(answer.status, typeof said === "string" ? said : "The session's host refused that");
      const checked = checkSessionExport(answer.body, command.session);
      if (!checked) throw new MeshError(502, "The session's host answered with something that isn't its export");
      made = checked;
    }
    text = `${JSON.stringify(made, null, 2)}\n`;
    summary = { kind: "session", title: made.session.title, host: made.host.device, entries: made.entries.length, left: made.left };
  } else {
    const hosts = await Promise.all((await workspaceHosts(logs, workspace)).map(host => hostListing(logs, sessions, workspace, host)));
    const made = await workspaceExport(logs, workspace, hosts);
    text = `${JSON.stringify(made, null, 2)}\n`;
    summary = {
      kind: "workspace", name: made.workspace.name, members: made.members.length, operations: made.history.length, hosts: hosts.length,
      listed: hosts.filter(host => host.state === "listed").length, sessions: hosts.reduce((sum, host) => sum + host.sessions.length, 0),
    };
  }
  try { await writePrivate(command.file, text, "replace"); }
  catch { throw new MeshError(400, `${command.file} can't be written`); }
  return { ...summary, file: command.file, bytes: Buffer.byteLength(text) };
}

export async function runMeshCommand(logs: HostLogs, command: MeshCommand, given?: MeshSessions): Promise<unknown> {
  if (command.type === "host" || command.type === "host-config" || command.type === "host-model" || command.type === "host-grant") {
    const host = given?.host;
    const settings = new HostSettings(logs.directory);
    settings.follow(async () => parseHostDefaults((await logs.preferences.kept(await logs.person())).hostDefaults?.value) ?? {});
    if (command.type === "host-grant") {
      const followed = (await logs.workspaces()).find(item => item.id === command.workspace || item.name === command.workspace);
      if (!followed) throw new MeshError(404, "This host keeps no such workspace");
      const named = { workspace: followed.id, ...(command.person ? { person: command.person } : {}) };
      if (command.remove) return { grants: await (host ? host.revoke(named) : settings.revoke(named)) };
      const grant = { ...named, ...(command.hostSessions ? { hostSessions: true } : {}), ...(command.expiresAt ? { expiresAt: command.expiresAt } : {}) };
      return { grants: await (host ? host.grant(grant) : settings.grant(grant)) };
    }
    if (command.type === "host-config") return { config: host ? await host.configure(command.change) : await settings.change(command.change) };
    if (command.type === "host-model") {
      await (host ? host.model(command.provider, command.modelId, command.enabled) : settings.setModel(command.provider, command.modelId, command.enabled));
      return { provider: command.provider, modelId: command.modelId, enabled: command.enabled };
    }
    if (host) return host.describe();
    const profile = await settings.profile();
    return { config: await settings.config(), disabled: [...await settings.disabled()].map(key => (JSON.parse(key) as string[]).join("/")), grants: await settings.grants(), ...(profile ? { profile } : {}) };
  }
  if (command.type === "setting") return logs.setWorkspace(command.workspace, command.key, command.value);
  if (command.type === "describe") return { description: await logs.describeDevice(logs.device, command.text) };
  if (command.type === "describe-in") return logs.answerDescription(command.workspace, command.device, command.answer);
  if (command.type === "export") return exported(logs, given ?? new MeshSessions(logs.directory, logs, undefined), command);
  if (command.type === "copy") return logs.foundCopy(command.name, command.settings, command.extensions);
  if (command.type === "share" || command.type === "hosted" || command.type === "allowed" || command.type === "adopt" || command.type === "former" || command.type === "former-bring") {
    const sessions = given ?? new MeshSessions(logs.directory, logs, undefined);
    if (command.type === "adopt") return command.workspace === undefined ? sessions.serverMade() : sessions.adoption(command.workspace, command.give === true);
    if (command.type === "former") return sessions.formerSessions();
    if (command.type === "former-bring") return sessions.bringFormer(command.workspace, command.sessions);
    if (command.type === "share") return sessions.share(command.workspace, command.shared);
    if (command.type === "hosted") return hosted(logs, sessions, command.workspace, command.host);
    if (command.forget) return { forgotten: await sessions.forgetAllowed() };
    const allowed = await sessions.allowed();
    return command.all ? { allowed, kept: await sessions.keptAllowed() } : { allowed };
  }
  if (command.type === "repository") {
    if (command.add) {
      const provider = command.add.provider;
      if (provider !== undefined && !(gitProviders as readonly string[]).includes(provider)) throw new MeshError(400, `A provider is one of ${gitProviders.join(", ")}`);
      const found = repositoryFromAddress(command.add.address, provider as GitProvider | undefined);
      if (!found) throw new MeshError(400, "That isn't a repository's address: give its HTTPS address, such as https://github.com/owner/name, and --provider where the host isn't a forge Pikibun knows");
      return logs.addRepository(command.workspace, { ...found, ...(command.add.ref !== undefined ? { ref: command.add.ref } : {}), ...(command.add.lfs ? { lfs: true as const } : {}) });
    }
    const listed = workspaceRepositories((await logs.store.workspace(command.workspace))?.settings ?? {});
    if (command.remove === undefined) return { repositories: listed };
    const named = command.remove;
    const address = repositoryFromAddress(named);
    const matching = listed.filter(item => item.id === named || (named.length >= 4 && item.id.startsWith(named)) || item.fullName.toLowerCase() === named.toLowerCase()
      || (address !== undefined && sameRepository(item, address)));
    if (matching.length !== 1) throw new MeshError(404, matching.length ? "More than one repository matches: give its ID" : "That workspace has no such repository");
    return { repository: matching[0], ...await logs.removeRepository(command.workspace, matching[0]!.id) };
  }
  if (command.type === "network") return logs.setNetwork(command.workspace, command.policy);
  if (command.type === "lend") return logs.lendCredential(command.workspace, command.credential, command.lent);
  if (command.type === "extension") return logs.offerExtension(command.workspace, command.extension, command.offered);
  if (command.type === "bundle") return (given ?? new MeshSessions(logs.directory, logs, undefined)).offerBundle(command.workspace, command.kind, command.name, command.files, command.offered);
  if (command.type === "library") {
    try { return await (given ?? new MeshSessions(logs.directory, logs, undefined)).library.perform(command.action, command.body ?? {}, logs.device); }
    catch (error) {
      if (error instanceof RunnerError) throw new MeshError(error.status, error.message);
      throw error;
    }
  }
  if (command.type === "templates") {
    try { return await (given ?? new MeshSessions(logs.directory, logs, undefined)).templates.perform(command.action, command.body ?? {}, logs.device); }
    catch (error) {
      if (error instanceof RunnerError) throw new MeshError(error.status, error.message);
      throw error;
    }
  }
  if (command.type === "mcp" || command.type === "mcp-lend" || command.type === "source" || command.type === "source-lend") {
    const sessions = given ?? new MeshSessions(logs.directory, logs, undefined);
    if (command.type === "mcp-lend") return sessions.lendMcp(command.workspace, command.name, command.lent);
    if (command.type === "source-lend") return sessions.lendSource(command.workspace, command.provider, command.target, command.lent);
    try { return command.type === "source" ? await sessions.ownSources(command.action, command.body ?? {}) : await sessions.ownMcp(command.action, command.body ?? {}); }
    catch (error) {
      if (error instanceof RunnerError) throw new MeshError(error.status, error.message);
      throw error;
    }
  }
  if (command.type === "claim" || command.type === "claims") {
    const sessions = given ?? new MeshSessions(logs.directory, logs, undefined);
    try {
      if (command.type === "claims") return { claims: await sessions.claims.check(command.people) };
      return await sessions.claims.claim({ ...(command.gist === undefined ? {} : { gist: command.gist }), ...(command.remove ? { remove: true } : {}) });
    } catch (error) {
      if (error instanceof RunnerError) throw new MeshError(error.status, error.message);
      throw error;
    }
  }
  if (command.type === "storage" || command.type === "backups" || command.type === "backups-bring") {
    const sessions = given ?? new MeshSessions(logs.directory, logs, undefined);
    if (command.type === "backups") return { backups: await sessions.backups.list(), storage: await sessions.backups.storage() };
    try {
      if (command.type === "backups-bring") return { ...await sessions.backups.bring(), storage: await sessions.backups.storage() };
      return { storage: command.storage === undefined ? await sessions.backups.storage() : await sessions.backups.setStorage(command.storage) };
    }
    catch (error) {
      if (error instanceof RunnerError) throw new MeshError(error.status, error.message);
      throw error;
    }
  }
  if (command.type === "serve") {
    const { person } = await logs.me();
    let known = !command.served;
    for (const workspace of known ? [] : await logs.workspaces()) {
      for (const member of await logs.people(workspace.id)) {
        if (member !== person && (await logs.store.user(member))?.devices.some(item => item.key === command.device && item.kind === "host")) known = true;
      }
    }
    if (!known) throw new MeshError(404, "That isn't a host of someone you share a workspace with. Your own hosts need no leave: they use the credentials they keep");
    await logs.set(servedHostKey(command.device), command.served ? true : null);
    return { served: servedHosts((await logs.me()).state) };
  }
  if (command.type === "model-key-forget" || command.type === "model-key-lend") {
    const sessions = given ?? new MeshSessions(logs.directory, logs, undefined);
    try { return command.type === "model-key-lend" ? await sessions.lendModelKey(command.workspace, command.key, command.lent) : await sessions.own.forgetModelKey(command.key); }
    catch (error) {
      if (error instanceof RunnerError) throw new MeshError(error.status, error.message);
      throw error;
    }
  }
  if (command.type === "trust" || command.type === "forget" || command.type === "credentials-sync") {
    const sessions = given ?? new MeshSessions(logs.directory, logs, undefined);
    if (command.type === "forget") return sessions.own.forget(command.credential);
    if (command.type === "trust") {
      const { state } = await logs.me();
      const device = command.device ?? logs.device;
      if (!state.devices.some(item => item.key === device && item.kind === "host")) throw new MeshError(404, "That isn't one of your hosts");
      await logs.set(trustedHostKey(device), command.trusted ? true : null);
    }
    await sessions.own.sync();
    return { trusted: trustedHosts((await logs.me()).state) };
  }
  if (command.type === "offers") {
    const state = await logs.store.workspace(command.workspace);
    if (!state) throw new MeshError(404, "This host doesn't keep that workspace");
    const names = new Map((await logs.members(command.workspace)).map(member => [member.person, member.name]));
    return { offers: state.offers.map(offer => ({ ...offer, memberName: names.get(offer.member) ?? null, ...(offer.by ? { byName: names.get(offer.by) ?? null } : {}) })) };
  }
  if (command.type === "answer") {
    if (command.answer !== null && !(offerAnswers as readonly string[]).includes(command.answer)) throw new MeshError(400, "An offer is accepted, disabled or disallowed");
    const state = await logs.store.workspace(command.workspace);
    const found = (state?.offers ?? []).filter(offer => offer.id === command.offer || (command.offer.length >= 4 && offer.id.startsWith(command.offer)) || offer.name === command.offer
      || (command.offer === "host." && offer.name.startsWith("host.")) || (command.offer.length >= 4 && offer.name.startsWith(`credential.${command.offer}`))
      || (command.offer.length >= 4 && offer.name.startsWith(`model-key.${command.offer}`))
      || offeredBundle(offer)?.name === command.offer || offeredMcp(offer)?.name.toLowerCase() === command.offer.toLowerCase() || offer.name === `mcp.${command.offer}`
      || offer.name === `source.${command.offer}` || offeredSource(offer)?.title.toLowerCase() === command.offer.toLowerCase());
    if (found.length !== 1) throw new MeshError(404, found.length ? "More than one offer matches: give more of its ID" : "That workspace has no such offer");
    return { offer: found[0], ...await logs.answerOffer(command.workspace, found[0]!.id, command.answer as OfferAnswer | null) };
  }
  if (command.type === "console") return consoleCommand(logs, command);
  if (command.type === "join-ask") {
    const link = decodeNetworkLink(command.link);
    if (!link) throw new MeshError(400, "That isn't a network's link: an owner or admin of the workspace shows one, and it starts with mesh-network1.");
    return logs.askToJoin(link);
  }
  if (command.type === "enrol-code") return { code: await logs.enrolCode(command.browser === true ? "browser" : "device") };
  if (command.type === "host-token") {
    if (command.change === "off") await logs.setHostToken("off");
    else if (command.change === "new" || command.keep) await logs.setHostToken("new", { keep: command.keep === true });
    const info = command.change === "off" ? undefined : await logs.hostTokenInfo(true);
    const code = info && logs.reachable ? await logs.hostTokenCode(info.token).catch(() => undefined) : undefined;
    return { token: info?.token ?? null, ...(info?.expiresAt ? { expiresAt: info.expiresAt } : {}), ...(code ? { code } : {}) };
  }
  if (command.type === "join") {
    const code = decodeMeshCode(command.code);
    if (!code) throw new MeshError(400, "That isn't a code from \"pikibun mesh enrol\" or \"pikibun mesh invite\"");
    if (code.kind !== "enrol") return logs.join(code);
    const person = await logs.known() === code.person ? code.person : await logs.enrolWith(code);
    await logs.syncWith(code.address).catch((error: unknown) => { if (!(error instanceof MeshError)) throw error; });
    return { person, introduced: await logs.introduce(code.address) };
  }
  if (command.type === "recover") {
    const from = decodeMeshAddress(command.from);
    if (!from) throw new MeshError(400, "That isn't a mesh address");
    return { person: await logs.recover(command.code, command.person, from) };
  }
  if (command.type === "restore") {
    const ids = (items: unknown) => Array.isArray(items) && items.length <= backupLimits.logs && items.every(item => typeof item === "string" && OPERATION_ID.test(item));
    const preferences = command.preferences === undefined ? undefined : parseKeptPreferences(command.preferences);
    if (!OPERATION_ID.test(command.person) || !ids(command.workspaces) || !ids(command.skipped) || (command.preferences !== undefined && !preferences)) throw new MeshError(400, "That isn't what a backup restores");
    const restored = await logs.restored(command.code, command.person, { workspaces: command.workspaces, skipped: command.skipped });
    if (preferences) await logs.preferences.merge(command.person, preferences);
    return restored;
  }
  if (command.type === "remove-device") return logs.removeDevice(command.device, command.recovery === undefined ? undefined : await recoverySigner(command.recovery));
  if (command.type === "name") return logs.set("name", command.name);
  if (command.type === "create") return { workspace: await logs.foundWorkspace(command.name) };
  if (command.type === "imported") return new ImportedMembers(logs).set(command.workspace, command.member, command.person);
  if (command.type === "invite") {
    if (command.member !== undefined) return new ImportedMembers(logs).invite(command.workspace, command.role, command.member);
    const role = command.role ?? "member";
    if (!(invitedRoles as readonly string[]).includes(role)) throw new MeshError(400, `A role to invite to is one of ${invitedRoles.join(", ")}`);
    return { code: await logs.inviteCode(command.workspace, role as (typeof invitedRoles)[number]) };
  }
  if (command.type === "role") {
    if (!ROLES.includes(command.role)) throw new MeshError(400, `A role is one of ${ROLES.join(", ")}`);
    return logs.setRole(command.workspace, command.member, command.role as MemberRole);
  }
  if (command.type === "rename") return logs.rename(command.workspace, command.name);
  if (command.type === "hand-over") {
    if (!ROLES.includes(command.former)) throw new MeshError(400, `A role is one of ${ROLES.join(", ")}`);
    return logs.handOver(command.workspace, command.member, command.former as MemberRole);
  }
  if (command.type === "follow") return logs.follow(command.workspace, command.successor);
  if (command.type === "import") return { workspace: await logs.importWorkspace(command.name, command.source, command.sections ?? {}) };
  if (command.type === "sync") return logs.sync();
  const unknown: never = command;
  throw new MeshError(400, `This host doesn't know the command "${String((unknown as { type?: unknown }).type)}": run the same version of pikibun as the host`);
}

async function controlDirectory(directory: string): Promise<string> {
  const path = join(directory, CONTROL_DIRECTORY);
  await mkdir(path, { recursive: true, mode: 0o700 });
  const found = await lstat(path);
  if (!found.isDirectory() || found.isSymbolicLink()) throw new Error(`${path} must be a directory`);
  if (process.platform !== "win32") await chmod(path, 0o700);
  return path;
}

async function readControl(path: string, most: number, what: string): Promise<unknown> {
  const found = await lstat(path);
  if (!found.isFile()) throw new Error("Not a control file");
  if (found.size > most) throw new MeshError(413, `${what} is larger than ${most / 1024 / 1024} MiB, the most that is read`);
  return JSON.parse(await readFile(path, "utf8"));
}

export async function askHost(directory: string, command: MeshCommand, timeoutMs = 90_000): Promise<unknown> {
  const folder = await controlDirectory(directory);
  const id = randomBytes(16).toString("base64url");
  const asked = join(folder, `${id}.ask.json`);
  const answered = join(folder, `${id}.answer.json`);
  await createFilled(asked, JSON.stringify(command), true);
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      await delay(POLL_MS / 2);
      let answer: MeshCommandAnswer;
      try { answer = await readControl(answered, ANSWER_LIMIT, "The running host's answer") as MeshCommandAnswer; }
      catch (error) {
        if (error instanceof MeshError) throw error;
        continue;
      }
      if (answer.ok) return answer.value;
      throw new MeshError(answer.status, answer.error);
    }
    throw new MeshError(504, "The running host didn't answer in time");
  } finally {
    await unlink(asked).catch(() => {});
    await unlink(answered).catch(() => {});
  }
}

export class MeshControl {
  readonly #failures: FailureLog;
  readonly #handled = new Set<string>();
  #timer?: NodeJS.Timeout;
  #working = false;

  constructor(private readonly directory: string, private readonly logs: HostLogs, private readonly sessions: MeshSessions, log?: LogLine) {
    this.#failures = new FailureLog(log);
  }

  start(): void {
    this.#timer ??= setInterval(() => { void this.poll(); }, POLL_MS);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  async poll(): Promise<void> {
    if (this.#working) return;
    this.#working = true;
    try {
      const folder = join(this.directory, CONTROL_DIRECTORY);
      let names: string[];
      try { names = await readdir(folder); } catch { return; }
      for (const name of names) {
        const id = ASK.exec(name)?.[1];
        if (!id) {
          if (name.endsWith(".json")) await this.#sweep(join(folder, name));
          continue;
        }
        if (this.#handled.has(id)) continue;
        this.#handled.add(id);
        const age = await stat(join(folder, name)).then(found => Date.now() - found.mtimeMs, () => Infinity);
        if (age > ASK_STALE_MS) {
          await unlink(join(folder, name)).catch(() => {});
          continue;
        }
        let answer: MeshCommandAnswer;
        try { answer = { ok: true, value: await runMeshCommand(this.logs, await readControl(join(folder, name), FILE_LIMIT, "What this command sends the running host") as MeshCommand, this.sessions) ?? null }; }
        catch (error) {
          if (!(error instanceof MeshError)) this.#failures.report("A mesh command failed", error);
          answer = error instanceof MeshError ? { ok: false, status: error.status, error: error.message } : { ok: false, status: 500, error: "The host couldn't do that" };
        }
        await createFilled(join(folder, `${id}.answer.json`), JSON.stringify(answer), true).catch(() => {});
        await unlink(join(folder, name)).catch(() => {});
      }
      if (this.#handled.size > 1024) this.#handled.clear();
    } catch (error) {
      this.#failures.report("Reading the mesh's commands failed", error);
    } finally {
      this.#working = false;
    }
  }

  async #sweep(path: string): Promise<void> {
    try {
      if (Date.now() - (await stat(path)).mtimeMs > STALE_MS) await unlink(path);
    } catch { }
  }
}
