import { mkdir, readFile, open, link, unlink, chmod, realpath, lstat, readdir, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import type { RunnerAction, RunnerBinding, RunnerTicket, SubmitInput } from "../../../packages/shared/src/types.js";
import type { RestoreDescriptor, RestoreInput } from "../../../packages/shared/src/connector.js";
import { assertId, controlPlane, permissionFor, RunnerError, stableJson, validateBinding } from "./protocol.js";
import { mediaRangeRequest } from "../../../packages/shared/src/media.js";
import { RunnerSession, WORK_MARKER, type RunnerConfig } from "./session.js";
import { restoreSession } from "./restore.js";
import { PACK_FILE, readPack, settlePack, unpackSandbox, writePack, type PackSummary } from "./pack.js";
import { FailureLog, type LogLine } from "./failure-log.js";
import { assertSandboxKept, lastRan, recordRan, runsSandboxed } from "./sandbox-record.js";

const GIVEN_NOTICE = "The session was given to its workspace in Pikibun's network; a new operation needs asking again.";
const OWNER_CONFIG = "owner.gitconfig";

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(() => true, () => false);
}

async function replaceFile(path: string, content: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try { await handle.writeFile(content); await handle.sync(); }
  finally { await handle.close(); }
  try { await rename(temporary, path); }
  catch (error) { await unlink(temporary).catch(() => {}); throw error; }
}

function immutable<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) immutable(child);
  }
  return value;
}

export class RunnerService {
  private readonly sessions = new Map<string, Promise<RunnerSession>>();
  private readonly packing = new Map<string, Promise<unknown>>();
  private closed = false;
  private readonly reported = new WeakSet<object>();
  readonly failures: FailureLog;
  readonly dataDir: string;
  constructor(readonly config: RunnerConfig, log?: LogLine) {
    this.failures = new FailureLog(log);
    if ((config.controlPlaneUrl === undefined) !== (config.sharedSecret === undefined)) throw new Error("A runner has a control plane and its shared secret, or neither");
    if (config.controlPlaneUrl === undefined && !config.authorize) throw new Error("A runner without a control plane decides who may do what itself");
    if (config.sharedSecret !== undefined && config.sharedSecret.length < 32) throw new Error("RUNNER_SHARED_SECRET must have at least 32 characters");
    const control = config.controlPlaneUrl === undefined ? undefined : new URL(config.controlPlaneUrl);
    if (control && control.protocol !== "https:" && !(control.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(control.hostname))) throw new Error("Control plane must use HTTPS except loopback development");
    this.dataDir = resolve(config.dataDir);
  }

  assertConnector(ticket: RunnerTicket): void {
    if (ticket.connectorId !== this.config.connectorId) throw new RunnerError(403, "Ticket connector mismatch");
  }

  private binding(input: unknown, id: string): RunnerBinding {
    const binding = validateBinding(input, id, !!this.config.connectorId && !!this.config.resolveModels);
    if (binding.session.connectorId !== this.config.connectorId) throw new RunnerError(403, "Binding connector mismatch");
    if (binding.model.provider === "faux" && !this.config.allowFaux) throw new RunnerError(403, "Deterministic faux test provider disabled");
    return binding;
  }

  async initialize(): Promise<void> {
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    if ((await lstat(this.dataDir)).isSymbolicLink() || await realpath(this.dataDir) !== this.dataDir) throw new Error("DATA_DIR must be canonical and not symlinked");
    await chmod(this.dataDir, 0o700);
    await mkdir(join(this.dataDir, "sessions"), { recursive: true, mode: 0o700 });
  }

  async get(id: string): Promise<RunnerSession> {
    assertId(id);
    if (this.closed) throw new RunnerError(503, "Runner service is closed");
    const existing = this.sessions.get(id);
    if (existing) {
      const session = await existing;
      if (session.failed) await session.recover();
      return session;
    }
    const opening = this.openSession(id);
    this.sessions.set(id, opening);
    try { return await opening; } catch (error) {
      if (this.sessions.get(id) === opening) this.sessions.delete(id);
      this.reportOpenFailure(id, error, "couldn't open");
      throw error;
    }
  }

  private reportOpenFailure(id: string, error: unknown, what: string): void {
    if (error instanceof RunnerError && error.status < 500) return;
    this.failures.report(`Session ${id} ${what}`, error);
    if (error && typeof error === "object") this.reported.add(error);
  }

  reportFailure(context: string, error: unknown): void {
    if (error && typeof error === "object" && this.reported.has(error)) return;
    this.failures.report(context, error);
  }

  private async openSession(id: string): Promise<RunnerSession> {
    const directory = join(this.dataDir, "sessions", id);
    let raw: unknown;
    try { raw = JSON.parse(await readFile(join(directory, "binding.json"), "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new RunnerError(404, "Session not found"); throw error; }
    const binding = this.binding(raw, id);
    if (await realpath(directory) !== directory) throw new RunnerError(403, "Invalid session storage");
    const sandboxed = runsSandboxed(binding, this.config);
    const ran = await lastRan(directory);
    try { assertSandboxKept(ran, sandboxed, this.config.sessionsLeaveSandbox === true); }
    catch (error) {
      this.failures.report(`Session ${id} wasn't opened`, error instanceof Error ? error.message : error);
      throw error;
    }
    await settlePack(directory);
    const session = new RunnerSession(immutable(binding), directory, this.config);
    try {
      await session.open();
      const { leftSandbox } = await recordRan(directory, sandboxed, ran);
      if (leftSandbox) this.failures.report(`Session ${id}`, "it last ran in the sandbox and now runs directly on this computer, as this host was started to allow");
    } catch (error) {
      await session.close().catch(() => {});
      await session.sandbox.close().catch(() => {});
      throw error;
    }
    return session;
  }

  private async transition<T>(session: RunnerSession, work: () => Promise<T>): Promise<T> {
    const id = session.binding.session.id;
    const done = (async (): Promise<{ value: T } | { error: unknown }> => {
      try { return { value: await work() }; }
      catch (error) { return { error }; }
      finally {
        await session.close().catch(() => {});
        await session.sandbox.close().catch(() => {});
      }
    })();
    const reopened = done.then(() => this.openSession(id));
    this.sessions.set(id, reopened);
    reopened.catch(error => {
      if (this.sessions.get(id) === reopened) this.sessions.delete(id);
      this.reportOpenFailure(id, error, "couldn't reopen");
    });
    const outcome = await done;
    if ("error" in outcome) throw outcome.error;
    return outcome.value;
  }

  async pack(id: string, ticket: RunnerTicket): Promise<{ packed: true } & Partial<PackSummary>> {
    return this.serialized(id, () => this.packNow(id, ticket));
  }

  private serialized<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.packing.get(id) ?? Promise.resolve();
    const next = previous.then(work, work);
    const settled = next.then(() => undefined, () => undefined);
    this.packing.set(id, settled);
    void settled.then(() => { if (this.packing.get(id) === settled) this.packing.delete(id); });
    return next;
  }

  private async packNow(id: string, ticket: RunnerTicket): Promise<{ packed: true } & Partial<PackSummary>> {
    const session = await this.get(id);
    if (ticket.actorId !== session.binding.owner.id) throw new RunnerError(403, "Only the session's owner can pack its files");
    if (session.packed) {
      await session.authorize(ticket.actorId, "manage", ticket.policyVersion, false, false, true);
      return { packed: true };
    }
    await session.requirePackable(ticket.actorId, ticket.policyVersion);
    await session.consumeTicket(ticket);
    return this.transition(session, async () => {
      const { bytes, files, clones } = await session.packContent(ticket);
      await session.sandbox.close();
      await writePack(session.directory, bytes);
      return { packed: true as const, files, clones, bytes: bytes.byteLength };
    });
  }

  async unpack(id: string, ticket: RunnerTicket): Promise<{ unpacked: boolean }> {
    return this.serialized(id, () => this.unpackNow(id, ticket));
  }

  private async unpackNow(id: string, ticket: RunnerTicket): Promise<{ unpacked: boolean }> {
    const session = await this.get(id);
    if (ticket.actorId !== session.binding.owner.id) throw new RunnerError(403, "Only the session's owner can unpack its files");
    await session.authorize(ticket.actorId, "manage", ticket.policyVersion, false, false, true);
    if (!session.packed) return { unpacked: false };
    await session.consumeTicket(ticket);
    return this.transition(session, async () => {
      const files = await readPack(session.directory, session.binding);
      await session.sandbox.close();
      await unpackSandbox(session.directory, session.binding, files);
      return { unpacked: true };
    });
  }

  async resume(): Promise<void> {
    let names: string[];
    try { names = await readdir(join(this.dataDir, "sessions")); }
    catch { return; }
    for (const name of names.sort()) {
      if (this.closed) return;
      try { assertId(name); } catch { continue; }
      const marked = await lstat(join(this.dataDir, "sessions", name, WORK_MARKER)).then(stat => stat.isFile(), () => false);
      const packed = await lstat(join(this.dataDir, "sessions", name, PACK_FILE)).then(stat => stat.isFile(), () => false);
      if (marked && !packed) await this.get(name).catch(() => {});
    }
  }

  private async rebind(binding: RunnerBinding, directory: string, sources: readonly string[], given: { packed: boolean }): Promise<void> {
    const ownerConfig = join(directory, "sandbox", OWNER_CONFIG);
    const pinned = given.packed ? undefined : await readFile(ownerConfig, "utf8").catch(() => undefined);
    const path = join(directory, "binding.json");
    const restoreOwnerConfig = async () => {
      if (given.packed) return;
      await rm(ownerConfig, { force: true });
      if (pinned !== undefined) await writeFile(ownerConfig, pinned, { mode: 0o400, flag: "wx" });
    };
    if (!given.packed) await rm(ownerConfig, { force: true });
    const staged = new RunnerSession(binding, directory, this.config);
    try { await staged.rebind(sources, { files: !given.packed, interrupted: GIVEN_NOTICE }); }
    catch (error) { await restoreOwnerConfig().catch(() => {}); throw error; }
    finally { await staged.sandbox.close().catch(() => {}); }
    try { await replaceFile(path, JSON.stringify(binding)); }
    catch { throw new RunnerError(503, "The session's new record couldn't be saved on this host. Give it again to finish"); }
  }

  async adopt(source: string, home: string, input: unknown): Promise<void> {
    if (this.closed) throw new RunnerError(503, "Runner service is closed");
    const id = assertId((input as RunnerBinding | null)?.session?.id ?? "");
    const binding = immutable(this.binding(input, id));
    const directory = join(this.dataDir, "sessions", id);
    const moved = source === directory;
    if (this.sessions.has(id)) throw new RunnerError(409, "This host has a session with that ID open already");
    let current: RunnerBinding;
    try { current = JSON.parse(await readFile(join(source, "binding.json"), "utf8")) as RunnerBinding; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new RunnerError(404, "Session not found"); throw error; }
    if (current?.session?.id !== id || await realpath(source) !== source) throw new RunnerError(403, "Invalid session storage");
    if (await exists(join(source, WORK_MARKER))) throw new RunnerError(409, "This session is working. Stop it, or wait for it to finish");
    assertSandboxKept(await lastRan(source), runsSandboxed(binding, this.config), this.config.sessionsLeaveSandbox === true);
    const packed = await settlePack(source);
    if (!moved) {
      if (await exists(directory)) throw new RunnerError(409, "This host has a session with that ID already");
      try { await rename(source, directory); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EXDEV") throw new RunnerError(409, "This session's folder is on another file system than this host's sessions, and isn't copied across");
        throw error;
      }
    }
    try { await this.rebind(binding, directory, [id], { packed }); }
    catch (error) {
      if (!(error instanceof RunnerError && error.status === 503) && home !== directory && !await exists(home)) await rename(directory, home).catch(() => {});
      throw error;
    }
  }

  async provision(input: unknown, ticket: RunnerTicket): Promise<RunnerSession> {
    const id = assertId(ticket.sessionId);
    if (this.closed) throw new RunnerError(503, "Runner service is closed");
    this.assertConnector(ticket);
    const binding = this.binding(input, id);
    if (binding.owner.id !== ticket.ownerId || binding.owner.id !== ticket.actorId || binding.session.policyVersion !== ticket.policyVersion) throw new RunnerError(403, "Provisioning owner mismatch");
    if (binding.model.provider === "faux" && !this.config.allowFaux) throw new RunnerError(403, "Deterministic faux test provider disabled");
    const directory = join(this.dataDir, "sessions", id);
    const session = new RunnerSession(immutable(binding), directory, this.config);
    await session.authorize(ticket.actorId, "write", ticket.policyVersion);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (await realpath(directory) !== directory) throw new RunnerError(403, "Invalid session storage");
    if (!await exists(join(directory, "binding.json"))) await this.config.resolveModels?.(binding.model, { binding, use: "open" });
    const temporary = join(directory, `binding-${randomUUID()}.tmp`);
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(binding));
      await handle.sync();
      try { await link(temporary, join(directory, "binding.json")); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    } finally { await handle.close(); await unlink(temporary); }
    const persisted = this.binding(JSON.parse(await readFile(join(directory, "binding.json"), "utf8")), id);
    if (stableJson(persisted) !== stableJson(binding)) throw new RunnerError(409, "Session already exists with a different immutable owner, agent, model, or binding");
    return this.get(id);
  }

  private async pullBackup(restore: RestoreDescriptor, targetSessionId: string): Promise<Uint8Array> {
    if (this.config.readBackup) return this.config.readBackup(restore, targetSessionId);
    if (this.config.connectorId) throw new RunnerError(503, "Connected restore requires its scoped download callback");
    const control = controlPlane(this.config);
    const response = await (this.config.fetch ?? fetch)(`${control.url}/api/internal/restores/${assertId(restore.id)}/download`, {
      method: "POST", headers: { authorization: `Bearer ${control.secret}`, "content-type": "application/json" },
      body: JSON.stringify({ targetSessionId, sourceSessionId: restore.sourceSessionId, backupId: restore.backupId, downloadToken: restore.downloadToken }),
      signal: AbortSignal.timeout(30_000), redirect: "error",
    });
    if (!response.ok || response.headers.get("x-backup-sha256") !== restore.sha256
      || response.headers.get("content-length") !== String(restore.size) || !response.body) {
      await response.body?.cancel();
      throw new RunnerError(403, "Backup download denied or metadata mismatch");
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > restore.size || size > 24 * 1024 * 1024) throw new RunnerError(413, "Backup download exceeds its bound");
        chunks.push(chunk.value);
      }
    } finally { await reader.cancel(); reader.releaseLock(); }
    if (size !== restore.size) throw new RunnerError(400, "Truncated backup");
    return Buffer.concat(chunks, size);
  }

  async restore(input: RestoreInput, ticket: RunnerTicket): Promise<RunnerBinding> {
    if (this.closed) throw new RunnerError(503, "Runner service is closed");
    this.assertConnector(ticket);
    const id = assertId(ticket.sessionId);
    const binding = immutable(this.binding(input?.binding, id));
    if (ticket.actorId !== binding.owner.id || ticket.ownerId !== binding.owner.id)
      throw new RunnerError(403, "Only the immutable owner can restore a session");
    const authority = new RunnerSession(binding, join(this.dataDir, "sessions", id), this.config);
    await authority.authorize(ticket.actorId, "manage", ticket.policyVersion);
    await restoreSession({ dataDir: this.dataDir, readBackup: (descriptor, target) => this.pullBackup(descriptor, target),
      ...(this.config.toolDefinitions ? { toolDefinitions: this.config.toolDefinitions } : {}) },
      binding, input.restore, async (stage, manifest, options) => {
        if (this.closed) throw new RunnerError(503, "Runner service is closed");
        await authority.authorize(ticket.actorId, "manage", ticket.policyVersion);
        const staged = new RunnerSession(binding, stage, this.config);
        try { await staged.prepareRestore(manifest, options); }
        finally { await staged.sandbox.close(); }
      });
    return binding;
  }

  async fork(target: RunnerSession, ticket: RunnerTicket, input: unknown): Promise<{ conversationId: string; entries: number }> {
    const value = input as { sourceSessionId?: unknown; entryId?: unknown } | null;
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => key !== "sourceSessionId" && key !== "entryId")
      || typeof value.sourceSessionId !== "string" || typeof value.entryId !== "string" || value.entryId.length > 64) throw new RunnerError(400, "Invalid fork request");
    const sourceId = assertId(value.sourceSessionId);
    if (sourceId === target.binding.session.id) throw new RunnerError(400, "A session can't be forked into itself");
    if (ticket.actorId !== target.binding.owner.id) throw new RunnerError(403, "Only the session's owner can fork into it");
    const source = await this.get(sourceId);
    if (source.binding.session.workspaceId !== target.binding.session.workspaceId) throw new RunnerError(403, "A session forks only into the same workspace");
    const entries = await source.forkEntries(ticket.actorId, value.entryId);
    return target.seed(ticket, { sessionId: sourceId, entryId: value.entryId }, entries);
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.closeSessions();
    this.sessions.clear();
  }

  private async closeSessions(): Promise<void> {
    for (const pending of this.sessions.values()) {
      const session = await pending.catch(() => undefined);
      if (!session) continue;
      await session.close();
      await session.sandbox.close();
    }
  }
}

export type SessionAction = Exclude<RunnerAction, "create" | "view" | "restore" | "pack" | "unpack">;

export async function actOnSession(service: RunnerService, session: RunnerSession, action: SessionAction, ticket: RunnerTicket, body: () => unknown): Promise<unknown> {
  if (ticket.ownerId !== session.binding.owner.id) throw new RunnerError(403, "Ticket owner mismatch");
  if (session.packed && action !== "artifacts" && action !== "resources") throw new RunnerError(409, "This session's files are packed. Unarchive it to use them");
  await session.authorize(ticket.actorId, permissionFor(action), ticket.policyVersion);
  if (action === "restart" || action === "backup" || action === "upload") await session.consumeTicket(ticket);
  const input = body() as Record<string, unknown> | null;
  if (action === "submit" || action === "ask") return session.submit(ticket, input as unknown as SubmitInput, action === "ask" ? "ask" : "write");
  if (action === "stop") return session.stop(ticket);
  if (action === "withdraw") return session.withdraw(ticket, input);
  if (action === "tunnel") return session.tunnelAction(ticket, input);
  if (action === "sudo") return session.sudoAction(ticket, input);
  if (action === "title") return session.title(ticket, input);
  if (action === "translate") return session.translate(ticket, input);
  if (action === "revert") return session.revert(ticket, input);
  if (action === "fork") return service.fork(session, ticket, input);
  if (action === "files" && input && typeof input === "object" && !Array.isArray(input) && "offset" in input) {
    const request = mediaRangeRequest(input);
    if (!request) throw new RunnerError(400, "Invalid file range request");
    return { range: await session.readRange(ticket, request) };
  }
  if (action === "files") {
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => key !== "path")
      || typeof input.path !== "string" || !input.path || input.path.length > 1024) throw new RunnerError(400, "Invalid file browser request");
    return { files: await session.browse(ticket, input.path) };
  }
  if (action === "changes") return { changes: await session.changes(ticket, input) };
  if (action === "upload") return session.upload(ticket, input);
  if (action === "image") return session.entryImage(ticket, input);
  if (action === "artifacts") return session.artifacts(ticket, input);
  if (action === "resources") return { resources: await session.resources() };
  if (action === "restart") {
    if (ticket.actorId !== session.binding.owner.id) throw new RunnerError(403, "Only the owner can restart a session");
    await session.restart();
    return { ok: true, sessionId: session.binding.session.id };
  }
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => key !== "conversationOnly")
    || (input.conversationOnly !== undefined && typeof input.conversationOnly !== "boolean")) throw new RunnerError(400, "Invalid backup request");
  return session.backup(ticket, { conversationOnly: input.conversationOnly === true });
}
