import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  crossSessionHeader, crossSessionLimits, cut, matchesTerms, messageOutcome, searchSnippet, searchTerms, sessionsToolActions, sessionsWriteActions,
  type CrossSessionMessage, type CrossSessionSummary, type SessionConnections, type SessionSearchResult, type SessionSearchSkipped, type SessionsToolRequest, type SessionsToolResult,
} from "../../../../packages/shared/src/cross-session.js";
import type { MeshModel } from "../../../../packages/shared/src/mesh.js";
import { hasPermission } from "../../../../packages/shared/src/policy.js";
import { accessModes, thinkingLevels, type AccessMode, type Permission, type SessionActivity, type SessionView, type SubmitResult, type ThinkingLevel } from "../../../../packages/shared/src/types.js";
import { writePrivate } from "../private-file.js";
import { RunnerError } from "../protocol.js";
import type { HostedSession } from "./runtime.js";

const FILE = "messages.json";
const BYTES = 8 * 1024 * 1024;
const KEPT = 2000;
const LISTED = 200;
const SWEEP_MS = 3000;
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const MESSAGE = /^[A-Za-z0-9_-]{1,120}$/;

interface Kept extends CrossSessionMessage {
  workspace: string;
  chain: string[];
  call?: string;
  readOnly?: true;
}

export interface BetweenSession {
  title: string;
  archived: boolean;
  parent?: string;
  activity?: SessionActivity;
}

export interface BetweenHost {
  readonly device: string;
  now(): number;
  listed(workspace: string): Promise<HostedSession[]>;
  session(id: string): Promise<HostedSession | undefined>;
  workspace(session: HostedSession): Promise<string | undefined>;
  permissions(person: string, session: HostedSession): Promise<Permission[]>;
  kept(session: HostedSession): Promise<BetweenSession>;
  view(session: HostedSession, writes: boolean): Promise<SessionView>;
  submit(session: HostedSession, person: string, mode: "ask" | "submit", input: { content: string; requestId: string; options?: { access?: AccessMode; thinkingLevel?: ThinkingLevel } }): Promise<SubmitResult>;
  stop(session: HostedSession, person: string): Promise<number>;
  archive(session: HostedSession, person: string): Promise<void>;
  start(origin: HostedSession, person: string, input: { title: string; model: { provider: string; modelId: string } }): Promise<HostedSession>;
  models(): Promise<MeshModel[]>;
  childModels(session: HostedSession): Promise<boolean>;
  name(person: string): Promise<string | undefined>;
  admission(session: string, person: string, requestId: string): string;
  host(): Promise<{ name: string; owner: string; sandboxed: boolean }>;
  report(context: string, error: unknown): void;
}

function kept(value: unknown): Kept | undefined {
  const input = value as Record<string, unknown> | null;
  const text = (item: unknown, pattern: RegExp) => typeof item === "string" && pattern.test(item);
  if (!input || typeof input !== "object" || Array.isArray(input) || !text(input.id, MESSAGE) || !["ask", "send", "create", "notify"].includes(input.kind as string)
    || !text(input.originSessionId, SESSION) || !text(input.targetSessionId, SESSION) || typeof input.actorId !== "string" || !input.actorId || input.actorId.length > 200
    || typeof input.submissionId !== "string" || input.submissionId.length > 200 || typeof input.conversationId !== "string" || input.conversationId.length > 200
    || !Number.isSafeInteger(input.hops) || (input.hops as number) < 1 || (input.hops as number) > 16 || typeof input.workspace !== "string" || input.workspace.length > 64
    || !Array.isArray(input.chain) || input.chain.length > 16 || input.chain.some(item => !text(item, SESSION))
    || typeof input.createdAt !== "string" || input.createdAt.length > 40 || !Number.isFinite(Date.parse(input.createdAt))) return undefined;
  return {
    id: input.id as string, kind: input.kind as Kept["kind"], originSessionId: input.originSessionId as string, targetSessionId: input.targetSessionId as string, actorId: input.actorId,
    submissionId: input.submissionId, conversationId: input.conversationId, hops: input.hops as number, workspace: input.workspace, chain: input.chain as string[], createdAt: input.createdAt,
    ...(input.access === "read" || input.access === "auto" ? { access: input.access } : {}),
    ...(["pending", "delivered", "failed", "expired"].includes(input.notify as string) ? { notify: input.notify as NonNullable<Kept["notify"]> } : {}),
    ...(typeof input.notifyError === "string" ? { notifyError: input.notifyError.slice(0, 300) } : {}), ...(text(input.replyTo, MESSAGE) ? { replyTo: input.replyTo as string } : {}),
    ...(typeof input.call === "string" && input.call.length <= 200 ? { call: input.call } : {}), ...(input.readOnly === true ? { readOnly: true as const } : {}),
  };
}

function shown(message: Kept): CrossSessionMessage {
  const { workspace: _workspace, chain: _chain, call: _call, readOnly: _readOnly, ...rest } = message;
  return rest;
}

export class SessionsBetween {
  readonly #path: string;
  #messages?: Kept[];
  #turn: Promise<unknown> = Promise.resolve();
  #sweep?: NodeJS.Timeout;
  #sweeping = false;
  #closed = false;

  constructor(directory: string, private readonly host: BetweenHost) {
    this.#path = join(directory, FILE);
  }

  async #read(): Promise<Kept[]> {
    if (this.#messages) return this.#messages;
    let text = "";
    try { text = await readFile(this.#path, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    let listed: unknown[] = [];
    if (text && text.length <= BYTES) {
      try {
        const value = JSON.parse(text) as { version?: unknown; messages?: unknown };
        if (value?.version === 1 && Array.isArray(value.messages)) listed = value.messages;
      } catch { listed = []; }
    }
    this.#messages = listed.flatMap(item => kept(item) ?? []).slice(-KEPT);
    return this.#messages;
  }

  #serial<T>(work: (messages: Kept[]) => Promise<T>): Promise<T> {
    const done = this.#turn.then(async () => work(await this.#read()), async () => work(await this.#read()));
    this.#turn = done.catch(() => {});
    return done;
  }

  async #write(messages: Kept[]): Promise<void> {
    const pending = messages.filter(item => item.notify === "pending");
    const rest = messages.filter(item => item.notify !== "pending").slice(-Math.max(0, KEPT - pending.length));
    const kept = [...rest, ...pending].sort((left, right) => (left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0));
    await writePrivate(this.#path, JSON.stringify({ version: 1, messages: kept }), "replace");
    this.#messages = kept;
  }

  async start(): Promise<void> {
    if ((await this.#read()).some(item => item.notify === "pending")) this.#watch();
  }

  #watch(): void {
    if (this.#sweep || this.#closed) return;
    this.#sweep = setInterval(() => { void this.notifications().catch(error => this.host.report("Messages between sessions: telling a session of an answer failed", error)); }, SWEEP_MS);
    this.#sweep.unref();
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#sweep) clearInterval(this.#sweep);
    this.#sweep = undefined;
    await this.#turn;
  }

  async #summary(session: HostedSession, permissions: Permission[], self?: string): Promise<CrossSessionSummary> {
    const record = await this.host.kept(session);
    return {
      id: session.id, title: record.title, ownerId: session.owner, status: record.archived ? "archived" : "ready", permissions,
      ...(record.activity && !record.archived ? { activity: record.activity } : {}),
      ...(record.parent ? { parentSessionId: record.parent } : {}), ...(session.id === self ? { self: true as const } : {}), createdAt: session.createdAt,
    };
  }

  async #readable(workspace: string, person: string): Promise<{ session: HostedSession; permissions: Permission[] }[]> {
    const found: { session: HostedSession; permissions: Permission[] }[] = [];
    for (const session of (await this.host.listed(workspace)).sort((left, right) => (left.createdAt < right.createdAt ? 1 : -1))) {
      const permissions = await this.host.permissions(person, session);
      if (hasPermission(permissions, "read")) found.push({ session, permissions });
    }
    return found;
  }

  async #other(origin: HostedSession, workspace: string, person: string, id: string, permission: Permission): Promise<{ session: HostedSession; permissions: Permission[] }> {
    if (id === origin.id) throw new RunnerError(409, "That is this session itself.");
    const session = SESSION.test(id) ? await this.host.session(id) : undefined;
    if (!session || await this.host.workspace(session) !== workspace) {
      throw new RunnerError(404, "This session's host has no such session of this workspace. list shows the ones it has: a session on another host isn't reached from here.");
    }
    const permissions = await this.host.permissions(person, session);
    if (!hasPermission(permissions, "read")) throw new RunnerError(404, "This session's host has no such session of this workspace.");
    if (!hasPermission(permissions, permission)) throw new RunnerError(403, `Session ${permission} permission is required there.`);
    return { session, permissions };
  }

  async #chain(origin: HostedSession, request: SessionsToolRequest): Promise<{ hops: number; sessions: string[]; person: boolean; readOnly: boolean }> {
    for (const message of await this.#read()) {
      if (message.targetSessionId !== origin.id || message.actorId !== request.actorId) continue;
      if (this.host.admission(origin.id, request.actorId, `xs:${message.id}`) === request.admissionId) return { hops: message.hops, sessions: message.chain, person: false, readOnly: message.readOnly === true };
    }
    return { hops: 0, sessions: [], person: true, readOnly: false };
  }

  async ask(origin: HostedSession, request: SessionsToolRequest): Promise<SessionsToolResult> {
    if (request.sessionId !== origin.id || !(sessionsToolActions as readonly string[]).includes(request.action) || (request.action as string) === "wait") throw new RunnerError(400, "Invalid sessions request");
    const workspace = await this.host.workspace(origin);
    const held = await this.host.permissions(request.actorId, origin);
    if (!workspace || (await this.host.kept(origin)).archived || !hasPermission(held, "write")) throw new RunnerError(403, "The requester can no longer write to this session.");
    const { action } = request;
    const target = request.targetSessionId;
    if (["read", "ask", "send", "stop", "archive"].includes(action) && target === undefined) throw new RunnerError(400, `A ${action} names the other session.`);
    const message = request.message;
    if ((action === "ask" || action === "send") && message === undefined) throw new RunnerError(400, `A ${action} carries a message.`);
    if (message !== undefined && (typeof message !== "string" || !message.trim() || message.length > 50_000)) throw new RunnerError(400, "The message is empty, or longer than 50,000 characters.");
    if (request.access !== undefined && !accessModes.includes(request.access)) throw new RunnerError(400, "Access is read or auto.");
    if (request.notify === true && message === undefined) throw new RunnerError(400, "Only a message is notified about.");
    if (request.thinkingLevel !== undefined && (!thinkingLevels.includes(request.thinkingLevel) || message === undefined)) throw new RunnerError(400, "A reasoning level goes with the opening message: send one, or leave thinking out.");
    const chain = await this.#chain(origin, request);
    if (sessionsWriteActions.includes(action) && chain.readOnly) throw new RunnerError(403, "A Read-only message changes no other session: ask in a message that may act.");
    if (action === "list") return this.#list(origin, workspace, request.actorId);
    if (action === "read") return this.#readOther(origin, workspace, request.actorId, target!, request.messageId, request.limit ?? crossSessionLimits.defaultEntries);
    if (action === "search") {
      if (typeof request.query !== "string" || !searchTerms(request.query).length || request.query.length > crossSessionLimits.queryChars) throw new RunnerError(400, "A search takes a query: the words to look for.");
      return this.#search(origin, workspace, request.actorId, request.query, request.limit ?? crossSessionLimits.defaultMatches);
    }
    if (action === "ask" || action === "send") {
      const other = await this.#other(origin, workspace, request.actorId, target!, action === "ask" ? "ask" : "write");
      return { message: await this.#deliver(origin, workspace, request, chain, other.session, action, message!, request.access, request.notify === true) };
    }
    if (action === "create") return this.#create(origin, workspace, request, chain);
    const other = await this.#other(origin, workspace, request.actorId, target!, action === "stop" ? "write" : "manage");
    if (action === "stop") return { stopped: await this.host.stop(other.session, request.actorId) };
    await this.host.archive(other.session, request.actorId);
    return { archived: other.session.id };
  }

  async #list(origin: HostedSession, workspace: string, person: string): Promise<SessionsToolResult> {
    const readable = (await this.#readable(workspace, person)).slice(0, LISTED);
    const sessions = await Promise.all(readable.map(item => this.#summary(item.session, item.permissions, origin.id)));
    const host = await this.host.host();
    const models = (await this.host.models()).map(model => ({ id: `${model.provider}/${model.modelId}`, name: model.name, provider: model.provider, modelId: model.modelId,
      ...(model.thinkingLevels ? { thinkingLevels: [...model.thinkingLevels] } : {}), host: this.host.device }));
    return {
      sessions, models, childModels: await this.host.childModels(origin),
      hosts: [{ id: this.host.device, name: host.name, owner: host.owner, ...(host.owner === person ? { yours: true as const } : {}), online: true, agentMayStart: true,
        sandbox: host.sandboxed ? "sandbox" : "unsandboxed", gpu: false, activeSessions: sessions.filter(item => item.status !== "archived").length, load: 0 }],
    };
  }

  #shared(view: SessionView): SessionView["entries"] {
    const shared = new Set(view.conversations.filter(conversation => conversation.mode === "write").map(conversation => conversation.id));
    return view.entries.filter(entry => entry.conversationId === undefined || shared.has(entry.conversationId));
  }

  async #readOther(origin: HostedSession, workspace: string, person: string, target: string, messageId: string | undefined, limit: number): Promise<SessionsToolResult> {
    const other = await this.#other(origin, workspace, person, target, "read");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > crossSessionLimits.readEntries) throw new RunnerError(400, `The limit is 1 to ${crossSessionLimits.readEntries}.`);
    const message = messageId === undefined ? undefined : (await this.#read()).find(item => item.id === messageId && item.originSessionId === origin.id && item.targetSessionId === other.session.id && item.submissionId);
    if (messageId !== undefined && !message) throw new RunnerError(404, "This session sent that session no such message.");
    const view = await this.host.view(other.session, hasPermission(other.permissions, "write"));
    const entries = this.#shared(view).slice(-limit).map(entry => ({
      id: entry.id, role: entry.role, kind: entry.kind, ...(entry.actorId ? { actorId: entry.actorId } : {}), text: cut(entry.text, crossSessionLimits.entryChars), ...(entry.error ? { error: entry.error } : {}),
    }));
    return { session: await this.#summary(other.session, other.permissions), busy: view.busy, entries, ...(message ? { message: shown(message), outcome: messageOutcome(view, message) } : {}) };
  }

  async #search(origin: HostedSession, workspace: string, person: string, query: string, limit: number): Promise<SessionsToolResult> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > crossSessionLimits.readEntries) throw new RunnerError(400, `The limit is 1 to ${crossSessionLimits.readEntries}.`);
    const terms = searchTerms(query);
    const readable = (await this.#readable(workspace, person)).filter(item => item.session.id !== origin.id);
    const candidates = readable.slice(0, crossSessionLimits.searchedSessions);
    const results: SessionSearchResult[] = [];
    const skipped: SessionSearchSkipped[] = [];
    for (const item of candidates) {
      const summary = await this.#summary(item.session, item.permissions);
      const titleMatch = matchesTerms(summary.title, terms);
      try {
        const view = await this.host.view(item.session, hasPermission(item.permissions, "write"));
        const matches = this.#shared(view).filter(entry => (entry.role === "user" || entry.role === "assistant") && matchesTerms(entry.text, terms))
          .slice(-crossSessionLimits.matchesPerSession).map(entry => ({ entryId: entry.id, role: entry.role, text: searchSnippet(entry.text, terms) }));
        if (matches.length || titleMatch) results.push({ session: summary, ...(titleMatch ? { titleMatch: true as const } : {}), matches });
      } catch {
        if (titleMatch) results.push({ session: summary, titleMatch: true, matches: [] });
        else skipped.push({ id: summary.id, title: summary.title, reason: "unavailable" });
      }
    }
    for (const item of readable.slice(crossSessionLimits.searchedSessions)) {
      const summary = await this.#summary(item.session, item.permissions);
      if (matchesTerms(summary.title, terms)) results.push({ session: summary, titleMatch: true, matches: [] });
    }
    let left = limit;
    const listed: SessionSearchResult[] = [];
    for (const result of results) {
      if (left <= 0) break;
      const matches = result.matches.slice(-left);
      left -= Math.max(1, matches.length);
      listed.push({ ...result, matches });
    }
    const more = results.length - listed.length;
    return { query, searched: candidates.length, results: listed, ...(skipped.length ? { skipped } : {}), ...(more > 0 ? { more } : {}) };
  }

  #sendable(origin: HostedSession, chain: { hops: number; sessions: string[] }, target: string | null): void {
    if (chain.hops >= crossSessionLimits.maxHops) {
      throw new RunnerError(403, `This message came through ${chain.hops} sessions already, so it sends nothing further. Reply in this session, or ask a person to continue.`);
    }
    if (target !== null && (target === origin.id || chain.sessions.includes(target))) {
      throw new RunnerError(409, "This message came from that session, directly or through others: answer it with a notification or a read instead.");
    }
  }

  async #deliver(origin: HostedSession, workspace: string, request: SessionsToolRequest, chain: { hops: number; sessions: string[] }, target: HostedSession, kind: "ask" | "send" | "create",
    message: string, chosen: AccessMode | undefined, notify: boolean, thinkingLevel?: ThinkingLevel): Promise<CrossSessionMessage> {
    this.#sendable(origin, chain, target.id);
    if ((await this.host.kept(target)).archived) throw new RunnerError(409, "That session is archived: its owner or an admin unarchives it first.");
    const access = chosen === "read" ? "read" as const : undefined;
    const id = randomBytes(12).toString("base64url");
    const hops = chain.hops + 1;
    const content = `${crossSessionHeader({ id, kind, hops }, { id: origin.id, title: (await this.host.kept(origin)).title }, { id: request.actorId, login: await this.host.name(request.actorId) })}\n\n${message}`;
    if (kind !== "ask" && (await this.host.view(target, false)).busy) throw new RunnerError(409, "That session is working or waiting on an approval. Read it, or try again once it is done.");
    const options = { ...(access ? { access } : {}), ...(thinkingLevel ? { thinkingLevel } : {}) };
    const result = await this.host.submit(target, request.actorId, kind === "ask" ? "ask" : "submit", { content, requestId: `xs:${id}`, ...(Object.keys(options).length ? { options } : {}) });
    const made: Kept = {
      id, kind, originSessionId: origin.id, targetSessionId: target.id, actorId: request.actorId, submissionId: result.submissionId, conversationId: result.conversationId, hops,
      workspace, chain: [...chain.sessions, origin.id], ...(kind === "ask" ? {} : { access: access ?? "auto" as const }), ...(notify ? { notify: "pending" as const } : {}),
      call: request.callId, ...(access === "read" || kind === "ask" ? { readOnly: true as const } : {}), createdAt: new Date(this.host.now()).toISOString(),
    };
    await this.#serial(async messages => this.#write([...messages, made]));
    if (notify) this.#watch();
    return shown(made);
  }

  async #create(origin: HostedSession, workspace: string, request: SessionsToolRequest, chain: { hops: number; sessions: string[]; person: boolean }): Promise<SessionsToolResult> {
    if (request.hostEnvironment) throw new RunnerError(403, "A session an agent starts runs in its host's sandbox. A person starts one that runs directly on a host themselves.");
    const placement = request.placement;
    if (placement?.hosts?.length && !placement.hosts.includes(this.host.device)) {
      throw new RunnerError(403, "An agent starts a session on its own session's host only: a host of the mesh starts none on another. Leave placement hosts out, or name this host as list returns it.");
    }
    if (placement?.models?.length && request.modelId !== undefined) throw new RunnerError(400, "Name a model, or models in placement, not both.");
    const children = (await Promise.all((await this.host.listed(workspace)).map(async session => (await this.host.kept(session)).parent === origin.id))).filter(Boolean).length;
    if (children >= crossSessionLimits.children) throw new RunnerError(429, `A session starts at most ${crossSessionLimits.children} sessions.`);
    if (request.message !== undefined) this.#sendable(origin, chain, null);
    const offered = await this.host.models();
    const named = request.modelId ?? placement?.models?.find(pattern => offered.some(model => `${model.provider}/${model.modelId}` === pattern || model.modelId === pattern));
    if ((request.modelId !== undefined || request.thinkingLevel !== undefined || placement?.models?.length) && !await this.host.childModels(origin)) {
      throw new RunnerError(403, "This workspace runs the sessions agents start on their parent's model and reasoning level. Leave out model, thinking and placement models.");
    }
    const current = (await this.host.view(origin, true).catch(() => undefined))?.agent;
    const inherited = current && offered.find(model => model.provider === current.provider && model.modelId === current.modelId) ? { provider: current.provider, modelId: current.modelId } : origin.model;
    const model = named === undefined ? inherited : offered.find(item => `${item.provider}/${item.modelId}` === named || item.modelId === named);
    if (!model || !offered.some(item => item.provider === model.provider && item.modelId === model.modelId)) throw new RunnerError(404, "This host offers no such model. list shows the ones create can use.");
    const title = (request.title ?? cut(`${(await this.host.kept(origin)).title} · sub-task`, 190).split("\n")[0]!).trim();
    if (!title || title.length > 200 || /[\x00-\x1f\x7f]/.test(title)) throw new RunnerError(400, "The title is one non-empty line.");
    const thinkingLevel = request.thinkingLevel ?? (request.message !== undefined && named === undefined ? current?.thinkingLevel : undefined);
    const started = await this.host.start(origin, request.actorId, { title, model: { provider: model.provider, modelId: model.modelId } });
    const permissions = await this.host.permissions(request.actorId, started);
    const sent = request.message === undefined ? undefined
      : await this.#deliver(origin, workspace, request, chain, started, "create", request.message, request.access, request.notify === true, thinkingLevel);
    return {
      session: await this.#summary(started, permissions), model: { id: `${model.provider}/${model.modelId}`, provider: model.provider, modelId: model.modelId, ...(thinkingLevel ? { thinkingLevel } : {}) },
      ...(sent ? { message: sent } : {}),
    };
  }

  async notifications(): Promise<number> {
    if (this.#sweeping || this.#closed) return 0;
    this.#sweeping = true;
    let delivered = 0;
    try {
      const pending = (await this.#read()).filter(item => item.notify === "pending").slice(0, 20);
      for (const message of pending) {
        if (this.#closed) break;
        const settle = (notify: NonNullable<Kept["notify"]>, more: Partial<Kept> = {}, extra: Kept[] = []) => this.#serial(async messages =>
          this.#write([...messages.map(item => (item.id === message.id && item.notify === "pending" ? { ...item, notify, ...more } : item)), ...extra]));
        if (this.host.now() - Date.parse(message.createdAt) > crossSessionLimits.notifyHours * 3600_000) { await settle("expired"); continue; }
        try {
          const told = await this.#notify(message);
          if (!told) continue;
          await settle("delivered", {}, [told]);
          delivered++;
        } catch (error) {
          if (error instanceof RunnerError && (error.status === 409 || error.status >= 500)) continue;
          await settle("failed", { notifyError: (error instanceof Error ? error.message : String(error)).slice(0, 300) });
        }
      }
      if (!(await this.#read()).some(item => item.notify === "pending") && this.#sweep) { clearInterval(this.#sweep); this.#sweep = undefined; }
    } finally { this.#sweeping = false; }
    return delivered;
  }

  async #notify(message: Kept): Promise<Kept | undefined> {
    const [target, origin] = await Promise.all([this.host.session(message.targetSessionId), this.host.session(message.originSessionId)]);
    if (!target || !origin) throw new RunnerError(404, "One of the two sessions is no longer on this host");
    if (!hasPermission(await this.host.permissions(message.actorId, target), "read")) throw new RunnerError(403, "The sender can no longer read that session");
    const outcome = messageOutcome(await this.host.view(target, false), message);
    if (!outcome.done) return undefined;
    if (!hasPermission(await this.host.permissions(message.actorId, origin), "write") || (await this.host.kept(origin)).archived) throw new RunnerError(403, "The sender can no longer write to the session that asked");
    if ((await this.host.view(origin, false)).busy) return undefined;
    const id = `${message.id}-n`;
    const header = crossSessionHeader({ id, kind: "notify", hops: message.hops + 1 }, { id: target.id, title: (await this.host.kept(target)).title },
      { id: message.actorId, login: await this.host.name(message.actorId) }, { id: message.id });
    const body = `Its ${message.kind === "ask" ? "side ask" : "message"} ended: ${outcome.status}${outcome.failed ? " (its model request failed)" : ""}.`
      + (outcome.reply ? `\n\nIts reply:\n\n${outcome.reply}` : "\n\nIt left no reply.");
    const submitted = await this.host.submit(origin, message.actorId, "submit", { content: `${header}\n\n${body}`, requestId: `xs:${id}` });
    return {
      id, kind: "notify", originSessionId: target.id, targetSessionId: origin.id, actorId: message.actorId, submissionId: submitted.submissionId, conversationId: submitted.conversationId,
      hops: message.hops + 1, workspace: message.workspace, chain: message.chain, replyTo: message.id, createdAt: new Date(this.host.now()).toISOString(),
    };
  }

  async connections(session: HostedSession, person: string): Promise<SessionConnections> {
    const workspace = await this.host.workspace(session);
    const record = await this.host.kept(session);
    const summaries = new Map<string, CrossSessionSummary | null>();
    const open = async (id: string): Promise<CrossSessionSummary | null> => {
      if (!summaries.has(id)) {
        const other = await this.host.session(id);
        const permissions = other && await this.host.workspace(other) === workspace ? await this.host.permissions(person, other) : [];
        summaries.set(id, other && hasPermission(permissions, "read") ? await this.#summary(other, permissions) : null);
      }
      return summaries.get(id) ?? null;
    };
    const parent = record.parent ? await open(record.parent) : null;
    const children: CrossSessionSummary[] = [];
    if (workspace) {
      for (const other of (await this.host.listed(workspace)).sort((left, right) => (left.createdAt < right.createdAt ? 1 : -1))) {
        if (children.length >= 100) break;
        if ((await this.host.kept(other)).parent !== session.id) continue;
        const summary = await open(other.id);
        if (summary) children.push(summary);
      }
    }
    const messages: SessionConnections["messages"] = [];
    for (const message of [...await this.#read()].reverse()) {
      if (messages.length >= 50) break;
      if (message.originSessionId !== session.id && message.targetSessionId !== session.id) continue;
      const other = await open(message.originSessionId === session.id ? message.targetSessionId : message.originSessionId);
      if (other) messages.push({ ...shown(message), otherTitle: other.title });
    }
    return { ...(parent ? { parent } : {}), children, messages };
  }
}
