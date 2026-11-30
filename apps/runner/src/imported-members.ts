import { readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { base64url } from "../../../packages/shared/src/identity.js";
import {
  decodeMeshCode, IMPORT_SOURCE_SETTING, importedMember, importedMemberKey, importedMembers, invitedRoles, parseImportedMember, parseImportSource,
  type ImportSource, type MeshRequest, type MeshResponse,
} from "../../../packages/shared/src/mesh.js";
import { MeshError } from "../../../packages/shared/src/mesh-endpoint.js";
import { sha256 } from "../../../packages/shared/src/mesh-keys.js";
import type { Announced, MeshLogs } from "../../../packages/shared/src/mesh-logs.js";
import type { WorkspaceRole } from "../../../packages/shared/src/types.js";
import { parseWorkspaceExport, type WorkspaceExport } from "../../../packages/shared/src/workspace-export.js";
import type { WorkspaceLogState } from "../../../packages/shared/src/workspace-log.js";
import type { HostLogs } from "./mesh/logs.js";

const IMPORTS = "imports";
const INVITED = "invited";
const INVITED_MS = 16 * 60_000;
const RECORDED_MS = 2_000;
const PREDECESSORS = 64;

export const NOT_IMPORTED = "That workspace wasn't imported from a Pikibun server";
export const ONLY_AN_OWNER = "Only an owner of the workspace says who a member of the Pikibun server became";

export interface FormerMember {
  id: string;
  name?: string;
  login?: string;
  role?: WorkspaceRole;
  person?: string;
  personName?: string;
  personRole?: WorkspaceRole;
}

export interface FormerMembers {
  workspace: string;
  name: string;
  source: ImportSource;
  listed: boolean;
  members: FormerMember[];
}

interface Invited { workspace: string; member: string; expiresAt: string }

async function invitedName(secret: string): Promise<string> {
  return `${INVITED}/${base64url(await sha256(secret))}.json`;
}

function parseInvited(text: string | undefined): Invited | undefined {
  try {
    const value = JSON.parse(text ?? "null") as { version?: unknown; workspace?: unknown; member?: unknown; expiresAt?: unknown } | null;
    return value?.version === 1 && typeof value.workspace === "string" && typeof value.member === "string" && typeof value.expiresAt === "string"
      ? { workspace: value.workspace, member: value.member, expiresAt: value.expiresAt } : undefined;
  } catch {
    return undefined;
  }
}

async function memberKey(member: string): Promise<string> {
  try { return await importedMemberKey(member); }
  catch { throw new MeshError(400, "A member of a Pikibun server is named by their ID there, of at most 128 characters"); }
}

async function continued(logs: MeshLogs, workspace: string): Promise<string[]> {
  const kept = new Map((await logs.workspaces()).map(item => [item.id, item]));
  const chain = [workspace];
  for (let at = kept.get(workspace)?.continues; at !== undefined && !chain.includes(at) && chain.length < PREDECESSORS; at = kept.get(at)?.continues) chain.push(at);
  return chain;
}

export async function importOrigin(logs: MeshLogs, workspace: string): Promise<{ source: ImportSource; importer: string } | undefined> {
  const first = (await continued(logs, workspace)).at(-1)!;
  const founding = (await logs.store.entries(first, [first]))[0]?.operation.action as { type?: unknown; founder?: unknown; settings?: Record<string, unknown> } | undefined;
  const source = founding?.type === "found" ? parseImportSource(founding.settings?.[IMPORT_SOURCE_SETTING]) : undefined;
  return source && typeof founding?.founder === "string" ? { source, importer: founding.founder } : undefined;
}

export async function importedFrom(logs: MeshLogs, workspace: string): Promise<{ state: WorkspaceLogState; source: ImportSource }> {
  const state = await logs.store.workspace(workspace).catch(() => undefined);
  if (!state) throw new MeshError(404, "This host doesn't keep that workspace");
  const origin = await importOrigin(logs, workspace);
  if (!origin) throw new MeshError(409, NOT_IMPORTED);
  return { state, source: origin.source };
}

export async function importFile(logs: MeshLogs, workspace: string, source: ImportSource): Promise<WorkspaceExport | undefined> {
  for (const log of await continued(logs, workspace)) {
    const text = await logs.keep.read(`${IMPORTS}/${log}.json`);
    if (text === undefined) continue;
    try {
      const file = parseWorkspaceExport(JSON.parse(text));
      return file.server === source.server && file.workspace.id === source.workspace ? file : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export class ImportedMembers {
  constructor(private readonly logs: HostLogs, private readonly report: (context: string, error: unknown) => void = () => {}) {}

  async #owner(workspace: string): Promise<{ state: WorkspaceLogState; source: ImportSource; file: WorkspaceExport | undefined }> {
    const { state, source } = await importedFrom(this.logs, workspace);
    if (state.roles[(await this.logs.me()).person] !== "owner") throw new MeshError(403, ONLY_AN_OWNER);
    return { state, source, file: await importFile(this.logs, workspace, source) };
  }

  async list(workspace: string): Promise<FormerMembers> {
    const { state, source } = await importedFrom(this.logs, workspace);
    const file = await importFile(this.logs, workspace, source);
    const became = new Map((await importedMembers(state.settings)).map(item => [item.member, item.person]));
    const members: FormerMember[] = [];
    const who = async (person: string | undefined): Promise<Partial<FormerMember>> => {
      if (person === undefined) return {};
      const name = (await this.logs.store.user(person))?.settings.name;
      return { person, ...(typeof name === "string" ? { personName: name } : {}), ...(state.roles[person] ? { personRole: state.roles[person] } : {}) };
    };
    for (const member of file?.members ?? []) {
      members.push({ id: member.id, name: member.name, ...(member.login === undefined ? {} : { login: member.login }), role: member.role, ...await who(became.get(member.id)) });
      became.delete(member.id);
    }
    for (const [member, person] of became) members.push({ id: member, ...await who(person) });
    return { workspace, name: state.name, source, listed: file !== undefined, members };
  }

  async set(workspace: string, member: string, person: string | null): Promise<Announced> {
    const { state, file } = await this.#owner(workspace);
    const key = await memberKey(member);
    if (file && !file.members.some(item => item.id === member) && person !== null) throw new MeshError(404, "The file that workspace was imported from lists no member with that ID");
    if (person !== null && !state.roles[person]) throw new MeshError(404, "That person has no role in the workspace");
    return this.logs.setWorkspace(workspace, key, person === null ? null : { member, person });
  }

  async invite(workspace: string, role: string | undefined, member: string): Promise<{ code: string; role: string }> {
    const { state, file } = await this.#owner(workspace);
    const key = await memberKey(member);
    const listed = file?.members.find(item => item.id === member);
    if (file && !listed) throw new MeshError(404, "The file that workspace was imported from lists no member with that ID");
    const became = await importedMember(state.settings, member);
    if (became) throw new MeshError(409, `That member of the Pikibun server is recorded as who ${became} was. "pikibun mesh imported" takes that away where it is wrong`);
    const chosen = role ?? (listed ? (listed.role === "owner" ? "admin" : listed.role) : undefined);
    if (chosen === undefined) throw new MeshError(400, "This host doesn't keep the file that workspace was imported from, so say which role to invite them with (--role)");
    if (!(invitedRoles as readonly string[]).includes(chosen)) throw new MeshError(400, `A role to invite to is one of ${invitedRoles.join(", ")}`);
    const code = await this.logs.inviteCode(workspace, chosen as (typeof invitedRoles)[number]);
    await this.#sweep();
    await this.logs.keep.create(await invitedName(decodeMeshCode(code)!.secret), JSON.stringify({ version: 1, workspace, member, key, expiresAt: new Date(Date.now() + INVITED_MS).toISOString() }));
    return { code, role: chosen };
  }

  async joining(request: Extract<MeshRequest, { type: "join" }>, admit: () => Promise<MeshResponse>): Promise<MeshResponse> {
    const name = await invitedName(request.secret);
    const invited = parseInvited(await this.logs.keep.read(name).catch(() => undefined));
    const response = await admit();
    if (!invited || response.type !== "joined" || response.workspace !== invited.workspace || !await this.logs.keep.remove(name)) return response;
    try {
      const key = await importedMemberKey(invited.member);
      const recording = this.logs.setWorkspace(invited.workspace, key, { member: invited.member, person: request.person })
        .catch(error => this.report("Recording who a member of the Pikibun server became failed", error));
      await Promise.race([recording, this.#recorded(invited.workspace, key, request.person)]);
    } catch (error) {
      this.report("Recording who a member of the Pikibun server became failed", error);
    }
    return response;
  }

  async #recorded(workspace: string, key: string, person: string): Promise<void> {
    const deadline = Date.now() + RECORDED_MS;
    while (Date.now() < deadline) {
      if (parseImportedMember((await this.logs.store.workspace(workspace).catch(() => undefined))?.settings[key])?.person === person) return;
      await delay(25);
    }
  }

  async #sweep(): Promise<void> {
    const folder = join(this.logs.directory, INVITED);
    let names: string[];
    try { names = await readdir(folder); } catch { return; }
    for (const name of names.slice(0, 1024)) {
      const path = join(folder, name);
      const invited = parseInvited(await readFile(path, "utf8").catch(() => undefined));
      if (!invited || !(Date.parse(invited.expiresAt) > Date.now())) await unlink(path).catch(() => {});
    }
  }
}
