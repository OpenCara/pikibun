import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { decodeMeshAddress, decodeMeshCode, invitedRoles } from "../../../../packages/shared/src/mesh.js";
import type { MemberRole } from "../../../../packages/shared/src/workspace-log.js";
import { FailureLog, type LogLine } from "../failure-log.js";
import { createFilled } from "../identity.js";
import { MeshError } from "./endpoint.js";
import { recoverySigner, type MeshLogs } from "./logs.js";

const CONTROL_DIRECTORY = "control";
const POLL_MS = 400;
const STALE_MS = 10 * 60_000;
const ASK_STALE_MS = 2 * 60_000;
const FILE_LIMIT = 64 * 1024;
const ASK = /^([A-Za-z0-9_-]{22})\.ask\.json$/;

export type MeshCommand =
  | { type: "enrol-code" }
  | { type: "join"; code: string }
  | { type: "recover"; code: string; person: string; from: string }
  | { type: "remove-device"; device: string; recovery?: string }
  | { type: "name"; name: string }
  | { type: "create"; name: string }
  | { type: "invite"; workspace: string; role: string }
  | { type: "role"; workspace: string; member: string; role: string }
  | { type: "rename"; workspace: string; name: string }
  | { type: "hand-over"; workspace: string; member: string; former: string }
  | { type: "follow"; workspace: string; successor: string }
  | { type: "import"; name: string; source: { server: string; workspace: string; exportedAt: string } }
  | { type: "sync" };

export type MeshCommandAnswer = { ok: true; value: unknown } | { ok: false; status: number; error: string };

const ROLES: readonly string[] = ["owner", "admin", "collaborator", "member", "viewer", "none"];

export async function runMeshCommand(logs: MeshLogs, command: MeshCommand): Promise<unknown> {
  if (command.type === "enrol-code") return { code: await logs.enrolCode() };
  if (command.type === "join") {
    const code = decodeMeshCode(command.code);
    if (!code) throw new MeshError(400, "That isn't a code from \"pikibun mesh enrol\" or \"pikibun mesh invite\"");
    return code.kind === "enrol" ? { person: await logs.enrolWith(code) } : logs.join(code);
  }
  if (command.type === "recover") {
    const from = decodeMeshAddress(command.from);
    if (!from) throw new MeshError(400, "That isn't a mesh address");
    return { person: await logs.recover(command.code, command.person, from) };
  }
  if (command.type === "remove-device") return logs.removeDevice(command.device, command.recovery === undefined ? undefined : await recoverySigner(command.recovery));
  if (command.type === "name") return logs.set("name", command.name);
  if (command.type === "create") return { workspace: await logs.foundWorkspace(command.name) };
  if (command.type === "invite") {
    if (!(invitedRoles as readonly string[]).includes(command.role)) throw new MeshError(400, `A role to invite to is one of ${invitedRoles.join(", ")}`);
    return { code: await logs.inviteCode(command.workspace, command.role as (typeof invitedRoles)[number]) };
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
  if (command.type === "import") return { workspace: await logs.importWorkspace(command.name, command.source) };
  return logs.sync();
}

async function controlDirectory(directory: string): Promise<string> {
  const path = join(directory, CONTROL_DIRECTORY);
  await mkdir(path, { recursive: true, mode: 0o700 });
  const found = await lstat(path);
  if (!found.isDirectory() || found.isSymbolicLink()) throw new Error(`${path} must be a directory`);
  if (process.platform !== "win32") await chmod(path, 0o700);
  return path;
}

async function readSmall(path: string): Promise<unknown> {
  const found = await lstat(path);
  if (!found.isFile() || found.size > FILE_LIMIT) throw new Error("Not a control file");
  return JSON.parse(await readFile(path, "utf8"));
}

export async function askHost(directory: string, command: MeshCommand, timeoutMs = 90_000): Promise<unknown> {
  const folder = await controlDirectory(directory);
  const id = randomBytes(16).toString("base64url");
  const asked = join(folder, `${id}.ask.json`);
  const answered = join(folder, `${id}.answer.json`);
  await createFilled(asked, JSON.stringify(command));
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      await delay(POLL_MS / 2);
      let answer: MeshCommandAnswer;
      try { answer = await readSmall(answered) as MeshCommandAnswer; } catch { continue; }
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

  constructor(private readonly directory: string, private readonly logs: MeshLogs, log?: LogLine) {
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
        try { answer = { ok: true, value: await runMeshCommand(this.logs, await readSmall(join(folder, name)) as MeshCommand) ?? null }; }
        catch (error) {
          if (!(error instanceof MeshError)) this.#failures.report("A mesh command failed", error);
          answer = error instanceof MeshError ? { ok: false, status: error.status, error: error.message } : { ok: false, status: 500, error: "The host couldn't do that" };
        }
        await createFilled(join(folder, `${id}.answer.json`), JSON.stringify(answer)).catch(() => {});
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
