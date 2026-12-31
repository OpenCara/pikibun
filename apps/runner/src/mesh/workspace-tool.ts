import { extensionPackageKey, isPikiExtensionSource, normalizeExtensionSource, personalInstructionsLimit, type ExtensionSettings } from "../../../../packages/shared/src/host-extensions.js";
import { canonicalJson } from "../../../../packages/shared/src/identity.js";
import type { Json } from "../../../../packages/shared/src/log-rules.js";
import { MeshError } from "../../../../packages/shared/src/mesh-endpoint.js";
import type { MeshLogs } from "../../../../packages/shared/src/mesh-logs.js";
import { extensionOfferName, hostShared, offeredExtension, workspaceExtensions, workspaceSources } from "../../../../packages/shared/src/mesh-offers.js";
import { isPersonal } from "../../../../packages/shared/src/mesh-personal.js";
import { environment, preferenceValues } from "../../../../packages/shared/src/mesh-preferences.js";
import { GIT_EMAIL_SETTING, GIT_NAME_SETTING, gitIdentity, memberTools, parseToolGroupSetting, toolMemberKey } from "../../../../packages/shared/src/mesh-sessions.js";
import { repositoryFromAddress, sessionSettingNames, workspaceNetwork, workspaceRepositories, workspaceSessionSetting, type SessionSettingName } from "../../../../packages/shared/src/mesh-workspace.js";
import type { invitedRoles, MeshModel } from "../../../../packages/shared/src/mesh.js";
import { validNetworkDomain, type NetworkPolicy } from "../../../../packages/shared/src/network.js";
import { extensionSwitchOn, pikiExtension } from "../../../../packages/shared/src/piki-extensions.js";
import { validateUserEnv } from "../../../../packages/shared/src/policy.js";
import { gitProviderHosts, type GitProvider } from "../../../../packages/shared/src/repositories.js";
import type { AssignableWorkspaceRole } from "../../../../packages/shared/src/types.js";
import {
  agentSettingKey, handOnRefusal, handsOn, namedWorkspaceAgent, validAgentName, workspaceAgentChange, workspaceAgentLimits, workspaceAgentNameRule, workspaceAgents,
} from "../../../../packages/shared/src/workspace-agents.js";
import type { WorkspaceLogState } from "../../../../packages/shared/src/workspace-log.js";
import {
  contextFileUrls, isWorkspaceWrite, profileFields, workspaceGuardExtensions, workspaceToolFields, workspaceToolLimits, type WorkspaceReadAction, type WorkspaceToolAction, type WorkspaceWriteAction,
} from "../../../../packages/shared/src/workspace-management.js";
import { RunnerError } from "../protocol.js";
import type { HostedSession } from "./runtime.js";

interface Followed { id: string; state: WorkspaceLogState }

export interface MessageSource { admissionId?: unknown; unattended?: unknown }

export interface WorkspaceToolHost {
  logs: MeshLogs;
  now(): number;
  models(): Promise<MeshModel[]>;
  followed(): Promise<Followed | undefined>;
  workspaces(): Promise<Followed[]>;
  ownWords(message: MessageSource): Promise<boolean>;
  sharePreferences(): void;
  noted(action: WorkspaceWriteAction, named: Record<string, unknown>): Promise<void>;
}

type Given = Record<string, unknown>;

const EXTENSIONS_PAGE = "A person decides this under Workspaces → the workspace → Tools → Extensions, in the app: tell them so, and don't try another way. Nothing changed.";
const PASSES_TOOLS_ON: readonly WorkspaceToolAction[] = ["add_agent", "update_agent", "remove_agent", "set_role", "accept_join_request", "set_tool_group", "set_extension", "remove_extension", "set_profile"];
const NOTED = ["name", "user", "role", "repository", "extension", "enabled", "group", "domain", "mode", "workspace"];

const said = (error: unknown, otherwise: string): string => (error instanceof Error && error.message ? error.message : otherwise);

function parsed<T>(work: () => T, otherwise: string): T {
  try { return work(); } catch (error) { throw new RunnerError(400, `${said(error, otherwise)} Nothing changed.`); }
}

function fieldsOf(value: unknown, known?: readonly string[]): Given {
  let input: unknown;
  try { input = JSON.parse(String(value)); } catch { }
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new RunnerError(400, "settings is a JSON object as text. Nothing changed.");
  const extra = known && Object.keys(input).filter(key => !known.includes(key));
  if (extra?.length) throw new RunnerError(400, `settings takes ${known!.join(", ")}, not ${extra.join(", ").slice(0, 200)}. Nothing changed.`);
  if (known && !Object.keys(input).length) throw new RunnerError(400, `settings names at least one of ${known.join(", ")}. Nothing changed.`);
  return input as Given;
}

async function profile(host: WorkspaceToolHost): Promise<Given> {
  const { person, state } = await host.logs.me();
  const git = gitIdentity(state.settings);
  const kept = preferenceValues(await host.logs.preferences.kept(person));
  return { person, display_name: state.settings.name ?? null, git_name: git.name ?? null, git_email: git.email ?? null, environment: kept.environment ?? {}, instructions: kept.instructions ?? null };
}

async function setProfile(host: WorkspaceToolHost, given: Given): Promise<Given> {
  const change = fieldsOf(given.settings, profileFields);
  const { person } = await host.logs.me();
  const text = (name: string): string | null | undefined => {
    const value = change[name];
    if (value === undefined || value === null) return value;
    if (typeof value !== "string" || value.includes("\0")) throw new RunnerError(400, `${name} is text. Nothing changed.`);
    return value.replace(/\r\n/g, "\n").trim() || null;
  };
  const display = text("display_name");
  if (display === null || (display && (display.length > 100 || /[\x00-\x1f\x7f]/.test(display)))) throw new RunnerError(400, "display_name is one line of 1 to 100 characters. Nothing changed.");
  const name = text("git_name");
  if (name && !gitIdentity({ [GIT_NAME_SETTING]: name }).name) throw new RunnerError(400, "git_name is one line of at most 100 characters, without < or >. Nothing changed.");
  const email = text("git_email");
  if (email && !gitIdentity({ [GIT_EMAIL_SETTING]: email }).email) throw new RunnerError(400, "git_email is an email address. Nothing changed.");
  const instructions = text("instructions");
  if (instructions && instructions.length > personalInstructionsLimit) throw new RunnerError(400, `instructions are at most ${personalInstructionsLimit} characters. Nothing changed.`);
  const preferences: Given = instructions === undefined ? {} : { instructions };
  if (change.environment !== undefined) {
    if (!change.environment || typeof change.environment !== "object" || Array.isArray(change.environment)) throw new RunnerError(400, "environment is an object of names and values. Nothing changed.");
    const before = environment((await host.logs.preferences.kept(person)).environment?.value) ?? {};
    const next = Object.fromEntries(Object.entries({ ...before, ...change.environment as Given }).filter(([, value]) => value !== null));
    const values = parsed(() => validateUserEnv(next), "That isn't an environment.");
    preferences.environment = Object.keys(values).length ? { ...values } : null;
  }
  if (display) await host.logs.set("name", display);
  if (name !== undefined) await host.logs.set(GIT_NAME_SETTING, name);
  if (email !== undefined) await host.logs.set(GIT_EMAIL_SETTING, email);
  if (Object.keys(preferences).length && (await host.logs.preferences.change(person, preferences, host.logs.device, host.now())).changed) host.sharePreferences();
  return { profile: await profile(host) };
}

async function agents(host: WorkspaceToolHost, state: WorkspaceLogState): Promise<Given> {
  const listed = await host.models();
  return {
    agents: workspaceAgents(state.settings), host: host.logs.device,
    models: listed.map(model => ({ provider: model.provider, modelId: model.modelId, ...(model.thinkingLevels ? { thinkingLevels: model.thinkingLevels } : {}) })),
  };
}

function toolGroups(state: WorkspaceLogState): Given {
  return {
    groups: Object.entries(state.settings).flatMap(([id, value]) => {
      const group = /^(?:reserved\.)?tools\.group\./.test(id) ? parseToolGroupSetting(value) : undefined;
      return group ? [{ id, ...group }] : [];
    }),
    members: Object.keys(state.roles).slice(0, workspaceToolLimits.listed).map(user => ({ user, group: memberTools(state, user)!.name })),
  };
}

async function read(host: WorkspaceToolHost, { id, state }: Followed, action: Exclude<WorkspaceReadAction, "profile" | "workspaces">, actor: string): Promise<Given> {
  switch (action) {
    case "get": return { workspace: { id, name: state.name, role: state.roles[actor], members: Object.keys(state.roles).length } };
    case "members": {
      const members = await host.logs.members(id);
      return { members: members.slice(0, workspaceToolLimits.listed).map(member => ({ user: member.person, name: member.name ?? null, role: member.role })), total: members.length };
    }
    case "hosts": {
      const hosts = await host.logs.describedHosts(state);
      return {
        hosts: hosts.slice(0, workspaceToolLimits.listed).map(item => ({
          id: item.device, name: item.name, owner: item.person, ownerName: item.owner ?? null, description: item.description.text ?? null, shared: hostShared(state, item.person, item.device),
          ...(item.device === host.logs.device ? { current: true } : {}),
        })),
        total: hosts.length,
      };
    }
    case "agents": return agents(host, state);
    case "settings": return { settings: Object.fromEntries(sessionSettingNames.map(name => [name, workspaceSessionSetting(state.settings, name)])) };
    case "repositories": return { repositories: workspaceRepositories(state.settings) };
    case "sources": return { sources: workspaceSources(state).map(({ source, offer }) => ({ id: source.id, provider: source.provider, title: source.title, url: source.url, lentBy: offer.member })) };
    case "extensions": return { extensions: workspaceExtensions(state) };
    case "tool_groups": return toolGroups(state);
    case "network": return { network: workspaceNetwork(state.settings) };
    case "join_requests": {
      const { requests, asked, answered } = await host.logs.joinRequests(id);
      return { requests: requests.slice(0, workspaceToolLimits.listed).map(request => ({ user: request.person, name: request.name ?? null, at: request.at })), hosts: { asked, answered } };
    }
  }
}

function repositoryNamed(given: Given): NonNullable<ReturnType<typeof repositoryFromAddress>> {
  const provider = given.provider as GitProvider | undefined;
  const address = String(given.repository).trim();
  const fallback = (given.host as string | undefined) ?? (provider ? gitProviderHosts[provider].default : "github.com");
  const found = repositoryFromAddress(address, provider) ?? (fallback && !address.includes("://") ? repositoryFromAddress(`https://${fallback}/${address}`, provider) : undefined);
  if (!found || (given.host !== undefined && found.host !== String(given.host).toLowerCase())) {
    throw new RunnerError(400, "A repository is its HTTPS address, such as https://github.com/owner/name, or owner/name with the host it is on where that isn't github.com. Nothing changed.");
  }
  return found;
}

async function setAgent(host: WorkspaceToolHost, { id, state }: Followed, action: "add_agent" | "update_agent" | "remove_agent", given: Given): Promise<Given> {
  const name = given.name;
  if (!validAgentName(name)) throw new RunnerError(400, `An agent's name is ${workspaceAgentNameRule}. Nothing changed.`);
  const key = agentSettingKey(name);
  const known = state.settings[key] !== undefined;
  if (action === "add_agent" ? known : !known) throw new RunnerError(action === "add_agent" ? 409 : 404, action === "add_agent" ? `This workspace has an agent @${name} already: update_agent changes it.` : `This workspace has no agent @${name}.`);
  if (action === "remove_agent") {
    await host.logs.setWorkspace(id, key, null);
    return { removed: name };
  }
  if (!known && workspaceAgents(state.settings).length >= workspaceAgentLimits.agents) throw new RunnerError(409, `A workspace has at most ${workspaceAgentLimits.agents} agents.`);
  const { name: next = name, ...change } = fieldsOf(given.settings, [...(known ? ["name"] : []), "description", "instructions", "tools", "starts", "runs"]);
  if (!validAgentName(next)) throw new RunnerError(400, `An agent's name is ${workspaceAgentNameRule}. Nothing changed.`);
  const nextKey = agentSettingKey(next);
  if (next !== name && state.settings[nextKey] !== undefined) throw new RunnerError(409, `This workspace has an agent @${next} already. Nothing changed.`);
  const value = parsed(() => workspaceAgentChange(next, { ...(known ? state.settings[key] as Given : {}), ...change }), "That isn't an agent.");
  await host.logs.setWorkspace(id, nextKey, value);
  if (next !== name) await host.logs.setWorkspace(id, key, null);
  return { agent: await namedWorkspaceAgent({ [nextKey]: value }, next), ...(next !== name ? { renamed: name } : {}) };
}

async function setToolGroup(host: WorkspaceToolHost, { id, state }: Followed, given: Given): Promise<Given> {
  const user = String(given.user);
  const role = state.roles[user];
  if (!role) throw new RunnerError(404, "That person isn't a member of this workspace.");
  const senior = role === "owner" || role === "admin";
  const group = String(given.group);
  if (group !== "role") {
    const [, reserved, slug] = /^(reserved\.)?tools\.group\.(.+)$/.exec(group) ?? [];
    if (!slug || !parseToolGroupSetting(state.settings[group])) throw new RunnerError(404, "This workspace has no such tool group: tool_groups lists them.");
    if (Boolean(reserved) !== senior) throw new RunnerError(400, senior ? "An owner or an admin is put only in a group an owner made for owners and admins." : "A group for owners and admins holds no other member.");
    await host.logs.setWorkspace(id, toolMemberKey(user, senior), slug);
  } else await host.logs.setWorkspace(id, toolMemberKey(user, senior), null);
  return { user, group };
}

async function setExtension(host: WorkspaceToolHost, { id, state }: Followed, given: Given): Promise<Given> {
  const source = parsed(() => normalizeExtensionSource(String(given.extension)), "That isn't an extension's source.");
  const existing = workspaceExtensions(state).find(item => item.source === source);
  const own = isPikiExtensionSource(source);
  if (own && !pikiExtension(source)) throw new RunnerError(404, `Pikibun has no extension ${source}. Nothing changed.`);
  if (!own && !existing) throw new RunnerError(403, `This workspace doesn't list ${source}, which is third-party code for every session. ${EXTENSIONS_PAGE}`);
  const before: ExtensionSettings = existing?.settings ?? {};
  const settings = given.settings === undefined ? before : fieldsOf(given.settings) as ExtensionSettings;
  const enabled = (given.enabled as boolean | undefined) ?? existing?.enabled ?? true;
  if (workspaceGuardExtensions.includes(extensionPackageKey(source)) && ((existing?.enabled && !enabled) || canonicalJson(settings as Json) !== canonicalJson(before as Json))) {
    throw new RunnerError(403, `${source} guards this workspace's sessions. ${EXTENSIONS_PAGE}`);
  }
  if (source === "piki:context-files") {
    const listed = contextFileUrls(before["context-files"]);
    const added = contextFileUrls(settings["context-files"]).find(url => !listed.includes(url));
    if (added) throw new RunnerError(403, `${added.slice(0, 200)} would be read into every session's instructions. ${EXTENSIONS_PAGE}`);
  }
  const { person } = await host.logs.me();
  const name = extensionOfferName(source);
  const others = state.offers.filter(offer => offer.name === name && offer.member !== person && offer.answer !== "disallowed" && offeredExtension(offer));
  await host.logs.offerExtension(id, { source, tools: existing?.tools ?? "automatic", settings, ...(existing?.integrity ? { integrity: existing.integrity } : {}) });
  const mine = (await host.logs.store.workspace(id))?.offers.find(offer => offer.name === name && offer.member === person);
  if (mine && !enabled) await host.logs.answerOffer(id, mine.id, "disabled");
  if (mine) for (const offer of others) await host.logs.answerOffer(id, offer.id, "disallowed");
  const after = await host.logs.store.workspace(id);
  return { extension: after && workspaceExtensions(after).find(item => item.source === source) };
}

async function removeExtension(host: WorkspaceToolHost, { id, state }: Followed, given: Given): Promise<Given> {
  const source = parsed(() => normalizeExtensionSource(String(given.extension)), "That isn't an extension's source.");
  if (workspaceGuardExtensions.includes(extensionPackageKey(source))) throw new RunnerError(403, `${source} guards this workspace's sessions. ${EXTENSIONS_PAGE}`);
  if (!workspaceExtensions(state).some(item => item.source === source)) throw new RunnerError(404, "This workspace has no such extension: extensions lists them.");
  const { person } = await host.logs.me();
  for (const offer of state.offers) {
    const extension = offer.name === extensionOfferName(source) ? offeredExtension(offer) : undefined;
    if (!extension || offer.answer === "disallowed") continue;
    if (offer.member === person) await host.logs.offerExtension(id, extension, false);
    else await host.logs.answerOffer(id, offer.id, "disallowed");
  }
  return { removed: source };
}

async function setNetwork(host: WorkspaceToolHost, { id, state }: Followed, action: "set_network_mode" | "allow_domain" | "disallow_domain", given: Given): Promise<Given> {
  const policy = workspaceNetwork(state.settings);
  const domain = String(given.domain).toLowerCase();
  let next: NetworkPolicy;
  if (action === "set_network_mode") next = { ...policy, mode: given.mode as NetworkPolicy["mode"] };
  else {
    if (!validNetworkDomain(domain)) throw new RunnerError(400, "domain is a host name, or *.example.com. Nothing changed.");
    if (action === "disallow_domain" && !policy.domains.includes(domain)) throw new RunnerError(404, "This workspace's list has no such domain: network shows it.");
    next = { ...policy, domains: action === "allow_domain" ? [...new Set([...policy.domains, domain])] : policy.domains.filter(item => item !== domain) };
  }
  return { network: (await host.logs.setNetwork(id, next)).policy };
}

async function change(host: WorkspaceToolHost, followed: Followed, action: Exclude<WorkspaceWriteAction, "set_profile">, given: Given): Promise<Given> {
  const { id, state } = followed;
  const user = String(given.user);
  switch (action) {
    case "rename": await host.logs.rename(id, String(given.name).trim()); return { name: String(given.name).trim() };
    case "set_role":
    case "remove_member":
      if (!state.roles[user]) throw new RunnerError(404, "That person isn't a member of this workspace: members lists them, and someone new joins with an invitation, which a person makes on its People page.");
      if (user === (await host.logs.me()).person) throw new RunnerError(403, "Nobody's own role is changed from a session: they do that on the workspace's page. Nothing changed.");
      await host.logs.setRole(id, user, action === "set_role" ? given.role as AssignableWorkspaceRole : "none");
      return action === "set_role" ? { user, role: given.role } : { removed: user };
    case "accept_join_request": {
      const role = (given.role ?? "member") as (typeof invitedRoles)[number];
      await host.logs.admitRequest(id, user, role);
      return { user, role };
    }
    case "decline_join_request": await host.logs.refuseRequest(id, user); return { declined: user };
    case "set_tool_group": return setToolGroup(host, followed, given);
    case "add_agent":
    case "update_agent":
    case "remove_agent": return setAgent(host, followed, action, given);
    case "set_setting": {
      const name = given.name as SessionSettingName;
      if (!sessionSettingNames.includes(name)) throw new RunnerError(400, `A setting is one of ${sessionSettingNames.join(", ")}. Nothing changed.`);
      return { name, settings: (await host.logs.setSessionSetting(id, name, fieldsOf(given.settings))).settings };
    }
    case "add_repository": {
      const { repository } = await host.logs.addRepository(id, { ...repositoryNamed(given), ...(given.ref !== undefined ? { ref: String(given.ref) } : {}) });
      return { repository };
    }
    case "remove_repository": {
      const named = String(given.repository).trim();
      const address = repositoryFromAddress(named);
      const found = workspaceRepositories(state.settings).filter(item => item.id === named || item.fullName.toLowerCase() === named.toLowerCase()
        || (address?.host === item.host && address.fullName.toLowerCase() === item.fullName.toLowerCase()));
      if (found.length !== 1) throw new RunnerError(found.length ? 409 : 404, found.length ? "More than one repository of this workspace has that name: give its id, as repositories lists it." : "This workspace has no such repository: repositories lists them.");
      await host.logs.removeRepository(id, found[0]!.id);
      return { removed: found[0] };
    }
    case "set_extension": return setExtension(host, followed, given);
    case "remove_extension": return removeExtension(host, followed, given);
    case "set_network_mode":
    case "allow_domain":
    case "disallow_domain": return setNetwork(host, followed, action, given);
  }
}

async function requireChange(host: WorkspaceToolHost, session: HostedSession, followed: Followed, action: WorkspaceWriteAction, request: Given, mine: boolean): Promise<void> {
  if (!mine) {
    throw new RunnerError(403, "A host signs Pikibun's settings as its own person alone, so an agent changes them only for a message that person sent in a session of their own on that host. "
      + "Tell the person to change it in the app, or to ask in a session of theirs on their own host. Nothing changed.");
  }
  if (!await host.ownWords(request)) {
    throw new RunnerError(403, "Pikibun's settings change only for a message the person sent themselves, not one from another session or a schedule an agent wrote. Tell them what you would change, so they ask for it in a message of their own. Nothing changed.");
  }
  const agent = PASSES_TOOLS_ON.includes(action) ? handsOn(session.agent) : undefined;
  if (agent) throw new RunnerError(403, handOnRefusal(agent, `it doesn't ${action.replaceAll("_", " ")}, which may give other sessions more`));
  const role = followed.state.roles[session.owner];
  if (action !== "set_profile" && role !== "owner" && role !== "admin") throw new RunnerError(403, "Only the workspace's owners and admins change it. Nothing changed.");
}

function requireSwitchedOn(state: WorkspaceLogState): void {
  if (extensionSwitchOn("piki:workspace", workspaceExtensions(state))) return;
  throw new RunnerError(403, "Workspace management is turned off in this workspace (piki:workspace). Its owners and admins turn it on under Workspaces → the workspace → Tools → Extensions.");
}

async function fromPersonal(host: WorkspaceToolHost, named: unknown, request: Given, mine: boolean): Promise<Followed> {
  if (named === undefined) {
    throw new RunnerError(409, "This is a personal session, which is in no workspace: name the one you mean in workspace, by its id. workspaces lists the person's. Nothing changed.");
  }
  await requireOwnReach(host, request, mine);
  const found = (await host.workspaces()).find(item => item.id === named);
  if (!found) throw new RunnerError(404, "This host follows no workspace of yours with that id: workspaces lists the ones it does. Nothing changed.");
  requireSwitchedOn(found.state);
  if (!memberTools(found.state, (await host.logs.me()).person)?.tools.includes("workspace")) {
    throw new RunnerError(403, "The person's tool group in that workspace doesn't have the workspace tool. Nothing changed.");
  }
  return found;
}

async function requireOwnReach(host: WorkspaceToolHost, request: Given, mine: boolean): Promise<void> {
  if (mine && await host.ownWords(request)) return;
  throw new RunnerError(403, "A personal session reaches its person's workspaces only for a message they sent themselves, not one from another session or a schedule an agent wrote. "
    + "Tell them what you would do there, so they ask for it in a message of their own. Nothing changed.");
}

export async function runWorkspaceTool(host: WorkspaceToolHost, session: HostedSession, request: Given): Promise<Given> {
  const { action, given } = parsed(() => workspaceToolFields(request), "That isn't something the workspace tool does.");
  const home = await host.followed();
  const actor = typeof request.actorId === "string" ? request.actorId : "";
  if (!home?.state.roles[actor]) throw new RunnerError(403, "Only a member's message reads or changes a workspace's settings.");
  const { person } = await host.logs.me();
  const personal = isPersonal(home.id, person);
  if (!personal) requireSwitchedOn(home.state);
  const mine = actor === person && session.owner === person;
  if (!personal && (action === "workspaces" || (given.workspace !== undefined && given.workspace !== home.id))) {
    throw new RunnerError(403, "A session in a workspace manages that workspace alone, since its members read what the session does. The person manages their others from a personal session, or from a session in each. Nothing changed.");
  }
  try {
    if (action === "workspaces") {
      await requireOwnReach(host, request, mine);
      return { action, workspaces: (await host.workspaces()).map(({ id, state }) => ({ id, name: state.name, role: state.roles[person] })) };
    }
    const followed = personal && action !== "profile" && action !== "set_profile" ? await fromPersonal(host, given.workspace, request, mine) : home;
    if (!isWorkspaceWrite(action)) {
      if ((action === "profile" || action === "join_requests") && !mine) throw new RunnerError(403, `${action} is read only for the host's own person, in a session of their own.`);
      return { action, ...(action === "profile" ? { profile: await profile(host) } : await read(host, followed, action, actor)) };
    }
    await requireChange(host, session, followed, action, request, mine);
    const done = action === "set_profile" ? await setProfile(host, given) : await change(host, followed, action, given);
    await host.noted(action, Object.fromEntries(NOTED.filter(name => given[name] !== undefined).map(name => [name, given[name]])));
    return { action, ...done };
  } catch (error) {
    if (error instanceof MeshError) throw new RunnerError(error.status, error.message);
    throw error;
  }
}
