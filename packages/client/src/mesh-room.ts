import { newSessionId } from "../../shared/src/mesh-asks";
import { MeshError } from "../../shared/src/mesh-endpoint";
import { startsSessions } from "../../shared/src/mesh-sessions";
import { fallbackTitle } from "../../shared/src/session-titles";
import { splitToolCalls } from "../../shared/src/transcript";
import { thinkingLevels, type EntryView, type SessionRecord, type SessionView, type ThinkingLevel } from "../../shared/src/types";
import { agentSessionRefusal, namedWorkspaceAgent, type NamedAgent } from "../../shared/src/workspace-agents";
import type { WorkspaceLogState } from "../../shared/src/workspace-log";
import {
  parseRoomMessage, parseRoomPage, parseRoomStorage, roomHome, roomLimits, roomTask, shownRoomText, validRoomMessageId, type MeshRoomAction, type RoomMessage, type RoomPage, type RoomStorage, type RoomThread,
} from "../../shared/src/workspace-room";
import { ApiError } from "./api";
import type { MeshClient, WorkspaceHost } from "./mesh-client";
import { meshSessionName } from "./mesh-names";

const MODEL_NAME = /^([A-Za-z0-9_-]{43})\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})\/(.+)$/;
const HEARD_MS = 500;
const HEARD_TRIES = 12;
const AGAIN_MS = 1_000;
const REPLY_CHARACTERS = 600;
const ENCRYPT_MS = 60_000;
const SENT_KEPT = 50;

export interface RoomHostRow { device: string; name: string; owner: string; yours: boolean }

export interface RoomInfo {
  home: RoomHostRow | null;
  posts: boolean;
  manages: boolean;
  choices: RoomHostRow[];
}

export interface RoomThreadView extends RoomThread {
  sessionId: string;
  hostName: string;
  state: "starting" | "started" | "not-started" | "unknown";
  error?: string;
  record?: SessionRecord;
}

export type RoomMessageView = Omit<RoomMessage, "threads"> & { threads?: RoomThreadView[] };

export interface RoomView {
  messages: RoomMessageView[];
  quoted: RoomMessage[];
  more: boolean;
  revision: string;
}

interface Held { id: string; state: WorkspaceLogState }

interface Task { id: string; text: string; replied?: { author: string; text: string } }

interface Chosen {
  agent: NamedAgent;
  host: WorkspaceHost;
  model: { provider: string; modelId: string };
  thinkingLevel?: ThinkingLevel;
}

export interface RoomDoorOptions {
  client: MeshClient;
  askMs: number;
  person(): Promise<string>;
  sessions(workspace: string): Promise<{ sessions: SessionRecord[]; listed: ReadonlySet<string> }>;
  takesAgents(held: Held, host: WorkspaceHost, agent: string): Promise<void>;
  name(person: string): Promise<string>;
  forget(workspace: string): void;
  changed(): void;
}

const invalid = (message: string): ApiError => new ApiError(400, "invalid_input", message);
const hostRow = (host: WorkspaceHost): RoomHostRow => ({ device: host.device, name: host.name, owner: host.owner ?? "A member", yours: host.yours });
const answeredOther = (): ApiError => new ApiError(502, "invalid_answer", "The room's host answered with another message than the one sent, so no agent was given it. Read the room before you send it again.");

function replied(message: RoomMessage, quoted: readonly RoomMessage[]): Pick<Task, "replied"> {
  const answers = message.replyTo ? quoted.find(item => item.id === message.replyTo) : undefined;
  return answers && !answers.deletedAt && answers.text.trim() ? { replied: { author: answers.author, text: answers.text } } : {};
}

const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

export const tasked = (thread: Pick<RoomThread, "given">, record: Pick<SessionRecord, "status" | "activity">): boolean =>
  thread.given === true || record.status === "archived" || (record.activity !== undefined && record.activity !== "idle");

export function lastReply(view: Pick<SessionView, "entries" | "conversations">, full = false): string | null {
  const shared = new Set(view.conversations.filter(item => item.mode === "write").map(item => item.id));
  const text = view.entries.filter((entry: EntryView) => entry.role === "assistant" && (entry.conversationId === undefined || shared.has(entry.conversationId)))
    .map(entry => splitToolCalls(entry.text).prose.trim()).filter(Boolean).at(-1);
  return text ? !full && text.length > REPLY_CHARACTERS ? `${text.slice(0, REPLY_CHARACTERS).trimEnd()}…` : text : null;
}

export function createRoomDoor(options: RoomDoorOptions) {
  const { client } = options;
  const pages = new Map<string, RoomPage>();
  const homes = new Map<string, string>();
  const starting = new Map<string, { error?: string }>();
  const sent = new Map<string, RoomThread[]>();
  const key = (message: string, agent: string) => `${message} ${agent}`;

  const eligible = (held: Held, host: WorkspaceHost) => host.offer === "accepted" || held.state.roles[host.person] === "owner" || held.state.roles[host.person] === "admin";

  async function ask(held: Held, action: MeshRoomAction, body: unknown): Promise<Record<string, unknown>> {
    const answer = await client.askRoom(held.id, action, body, { timeoutMs: action === "encrypt" ? ENCRYPT_MS : options.askMs });
    const said = answer.body && typeof answer.body === "object" && !Array.isArray(answer.body) ? answer.body as Record<string, unknown> : {};
    if (answer.status >= 400) throw new ApiError(answer.status, "refused", typeof said.error === "string" ? said.error : "The host that keeps the room refused that.");
    return said;
  }

  function one(said: Record<string, unknown>): { message: RoomMessage; quoted: RoomMessage[] } {
    const message = parseRoomMessage(said.message);
    if (!message) throw new ApiError(502, "invalid_answer", "The room's host answered with something that isn't a message.");
    return { message, quoted: (Array.isArray(said.quoted) ? said.quoted : []).flatMap(item => parseRoomMessage(item) ?? []) };
  }

  async function shown(held: Held, page: RoomPage): Promise<RoomView> {
    const threaded = page.messages.some(message => message.threads?.length);
    const { sessions, listed } = threaded ? await options.sessions(held.id) : { sessions: [] as SessionRecord[], listed: new Set<string>() };
    const known = new Map(sessions.map(session => [session.id, session]));
    const names = threaded ? new Map((await client.hosts(held.id)).map(host => [host.device, host.name])) : new Map<string, string>();
    const thread = (message: RoomMessage, item: RoomThread): RoomThreadView => {
      const sessionId = meshSessionName(item.session, item.host);
      const session = known.get(sessionId);
      const now = starting.get(key(message.id, item.agent));
      return { ...item, sessionId, hostName: names.get(item.host) ?? "A host no longer here", state: session && tasked(item, session) ? "started" : item.given ? "unknown" : now && !now.error ? "starting" : now?.error || (session ? session.activity === "idle" : listed.has(item.host)) ? "not-started" : "unknown",
        ...(now?.error ? { error: now.error } : {}), ...(session ? { record: session } : {}) };
    };
    return { ...page, messages: page.messages.map(({ threads, ...message }) => ({ ...message, ...(threads ? { threads: threads.map(item => thread({ ...message, threads }, item)) } : {}) })) };
  }

  async function choice(held: Held, value: unknown): Promise<Chosen> {
    const input = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
    const agent = typeof input.agent === "string" ? await namedWorkspaceAgent(held.state.settings, input.agent) : undefined;
    if (!agent) throw new ApiError(404, "not_found", "This workspace has no such agent.");
    const model = typeof input.modelId === "string" ? MODEL_NAME.exec(input.modelId) : null;
    if (!model) throw invalid("A model is named by its host, its provider and its ID.");
    if (input.thinkingLevel !== undefined && !(thinkingLevels as readonly unknown[]).includes(input.thinkingLevel)) throw invalid("That isn't a reasoning level.");
    const host = (await client.hosts(held.id)).find(item => item.device === model[1]);
    if (!host?.address) throw new ApiError(502, "host_unreachable", "That host hasn't said where it is reached.");
    await options.takesAgents(held, host, agent.name);
    return { agent: { name: agent.name, digest: agent.digest }, host, model: { provider: model[2]!, modelId: model[3]! }, ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel as ThinkingLevel } : {}) };
  }

  async function begin(held: Held, task: Task, thread: RoomThread, chosen: Chosen): Promise<void> {
    const at = key(task.id, thread.agent);
    starting.set(at, {});
    options.changed();
    try {
      const address = chosen.host.address!;
      const title = fallbackTitle(task.text.replace(/^\s*@[a-z][a-z0-9-]*[\s,:]*/, "")) || `@${thread.agent}`;
      const start = () => client.start(address, { workspace: held.id, session: thread.session, title, model: chosen.model, name: true, agent: chosen.agent });
      const made = await start().catch(async (error: unknown) => {
        if (!(error instanceof MeshError) || error.status !== 409 || [true, false].some(version => error.message === agentSessionRefusal(thread.agent, version))) throw error;
        await client.logs.announce([held.id]);
        await pause(AGAIN_MS);
        return start();
      });
      if (made.agent !== thread.agent) throw new ApiError(409, "refused", `The session's host answered with a session that isn't @${thread.agent}'s, so it wasn't given the task.`);
      const content = roomTask(task, await options.name(await options.person()), task.replied ? { author: await options.name(task.replied.author), text: task.replied.text } : undefined);
      const sent = await client.act(address, thread.session, "submit", { content, requestId: `room-${task.id}`, options: { model: chosen.model, ...(chosen.thinkingLevel ? { thinkingLevel: chosen.thinkingLevel } : {}) } });
      const said = (sent.body as { error?: unknown } | null)?.error;
      if (sent.status >= 400 && !(sent.status === 409 && typeof said === "string" && said.startsWith("requestId reused"))) throw new ApiError(sent.status, "refused", typeof said === "string" ? said : "The session's host refused the task.");
      await ask(held, "thread", { id: task.id, thread: { agent: thread.agent, host: thread.host, session: thread.session, given: true } }).catch(() => undefined);
      starting.delete(at);
    } catch (error) {
      starting.set(at, { error: error instanceof Error ? error.message : "The session couldn't be started." });
      throw error;
    } finally {
      options.forget(held.id);
      options.changed();
    }
  }

  return {
    async info(held: Held): Promise<RoomInfo> {
      const person = await options.person();
      const role = held.state.roles[person];
      const personal = held.id === person;
      const manages = !personal && (role === "owner" || role === "admin");
      const home = roomHome(held.state.settings);
      const hosts = home || manages ? await client.hosts(held.id) : [];
      const keeper = home && hosts.find(host => host.device === home.host);
      return {
        home: home ? keeper ? hostRow(keeper) : { device: home.host, name: "A host no longer here", owner: "A former member", yours: false } : null,
        posts: startsSessions(held.state, person), manages, choices: manages ? hosts.filter(host => eligible(held, host)).map(hostRow) : [],
      };
    },

    async choose(held: Held, device: string | null): Promise<void> {
      const home = roomHome(held.state.settings);
      const role = held.state.roles[await options.person()];
      if (role !== "owner" && role !== "admin") throw new ApiError(403, "refused", "Only the workspace's owners and admins start its room, or close it.");
      if (device === null) {
        if (home) await client.setRoomHome(held.id, null);
        pages.delete(held.id);
        return;
      }
      if (home?.host === device) return;
      if (home) throw new ApiError(409, "refused", "A room can't move to another host yet. Close it first: its messages stay on the host that kept them, and a room on another host starts empty.");
      const host = (await client.hosts(held.id)).find(item => item.device === device);
      if (!host || !eligible(held, host)) throw new ApiError(404, "not_found", "A room is kept by a host shared with the workspace, or by one of an owner's or admin's.");
      try { await client.askRoom(held.id, "view", {}, { host, timeoutMs: options.askMs }); }
      catch (error) {
        if (error instanceof MeshError && error.status === 400) throw new ApiError(409, "connector_update_required", `${host.name}'s connector is older than rooms. Update it (npx pikibun@latest connect), or choose another host.`);
        throw error;
      }
      await client.setRoomHome(held.id, device);
      for (let attempt = 0; attempt < HEARD_TRIES; attempt++) {
        const answer = await client.askRoom(held.id, "view", {}, { timeoutMs: options.askMs }).catch(() => undefined);
        if (answer?.status === 200) break;
        await pause(HEARD_MS);
      }
    },

    async storage(held: Held, on?: unknown): Promise<RoomStorage> {
      const storage = parseRoomStorage(await ask(held, on === undefined ? "storage" : "encrypt", on === undefined ? {} : { on }));
      if (!storage) throw new ApiError(502, "invalid_answer", "The room's host answered with something that isn't how it keeps the room.");
      return storage;
    },

    keptBy(host: string, workspace: string): boolean {
      return homes.get(workspace) === host;
    },

    async messages(held: Held, before: string | null): Promise<RoomView> {
      const home = roomHome(held.state.settings)?.host;
      if (home !== homes.get(held.id)) pages.delete(held.id);
      if (home) homes.set(held.id, home); else homes.delete(held.id);
      if (before !== null) {
        const page = parseRoomPage(await ask(held, "entries", { before }));
        if (!page) throw new ApiError(502, "invalid_answer", "The room's host answered with something that isn't a page of messages.");
        return shown(held, page);
      }
      const kept = pages.get(held.id);
      const said = await ask(held, "view", kept ? { since: kept.revision } : {});
      if (kept && said.unchanged === true && said.revision === kept.revision) return shown(held, kept);
      const page = parseRoomPage(said);
      if (!page) throw new ApiError(502, "invalid_answer", "The room's host answered with something that isn't a page of messages.");
      pages.set(held.id, page);
      return shown(held, page);
    },

    async post(held: Held, body: Record<string, unknown>): Promise<{ message: RoomMessage }> {
      const agents = body.agents === undefined ? [] : body.agents;
      if (!Array.isArray(agents) || agents.length > roomLimits.threads) throw invalid(`A message mentions at most ${roomLimits.threads} agents.`);
      if (!validRoomMessageId(body.id) || typeof body.text !== "string" || (body.replyTo !== undefined && !validRoomMessageId(body.replyTo))) throw invalid("That isn't a message for a room.");
      const chosen = await Promise.all(agents.map(item => choice(held, item))).catch((error: unknown) => {
        throw new ApiError(error instanceof ApiError || error instanceof MeshError ? error.status : 502, "not_sent", error instanceof Error ? error.message : "The message's agents couldn't be given it.");
      });
      const at = `${held.id} ${body.id}`;
      const earlier = sent.get(at) ?? [];
      const threads = chosen.map(item => earlier.find(found => found.agent === item.agent.name && found.host === item.host.device) ?? { agent: item.agent.name, host: item.host.device, session: newSessionId() });
      sent.delete(at);
      sent.set(at, threads);
      if (sent.size > SENT_KEPT) sent.delete(sent.keys().next().value!);
      const person = await options.person();
      const { message, quoted } = one(await ask(held, "post", { id: body.id, text: body.text, ...(body.replyTo === undefined ? {} : { replyTo: body.replyTo }), ...(Array.isArray(body.people) && body.people.length ? { people: body.people } : {}),
        ...(threads.length ? { threads } : {}) }));
      options.changed();
      if (message.id !== body.id || message.author !== person) throw answeredOther();
      if (message.deletedAt) return { message };
      const text = shownRoomText(body.text);
      const named = message.threads ?? [];
      if (message.text !== text || message.replyTo !== body.replyTo || named.length !== threads.length
        || !threads.every(thread => named.some(item => item.agent === thread.agent && item.host === thread.host && item.session === thread.session))) throw answeredOther();
      const task: Task = { id: message.id, text, ...replied(message, quoted) };
      for (const thread of threads) {
        if (named.find(item => item.agent === thread.agent)!.given) continue;
        void begin(held, task, thread, chosen.find(item => item.agent.name === thread.agent)!).catch(() => undefined);
      }
      return { message };
    },

    async edit(held: Held, id: string, text: unknown): Promise<{ message: RoomMessage }> {
      const { message } = one(await ask(held, "edit", { id, text }));
      options.changed();
      return { message };
    },

    async remove(held: Held, id: string): Promise<{ message: RoomMessage }> {
      const { message } = one(await ask(held, "delete", { id }));
      options.changed();
      return { message };
    },

    async start(held: Held, id: string, agent: string, body: Record<string, unknown>): Promise<{ sessionId: string }> {
      if (starting.has(key(id, agent)) && !starting.get(key(id, agent))!.error) throw new ApiError(409, "refused", `@${agent} is being started already.`);
      const shown = typeof body.text === "string" ? body.text : undefined;
      if (shown === undefined || typeof body.host !== "string" || typeof body.session !== "string" || (body.answers !== undefined && typeof body.answers !== "string")) {
        throw invalid("Start gives the task as its card showed it: the message's text, what it answers, and its thread's host and session.");
      }
      const chosen = await choice(held, { ...body, agent });
      const found = one(await ask(held, "message", { id }));
      if (found.message.author !== await options.person()) throw new ApiError(403, "refused", "Only the author of a message starts the threads of the agents it mentions.");
      let thread = found.message.threads?.find(item => item.agent === agent);
      if (!thread || found.message.deletedAt) throw new ApiError(404, "not_found", "This message mentions no such agent.");
      if (thread.given) throw new ApiError(409, "refused", `@${agent} was given this task already: its thread is on the host that took it.`);
      const task: Task = { id, text: shown, ...replied(found.message, found.quoted) };
      if (thread.host !== body.host || thread.session !== body.session || found.message.text !== shown || (task.replied?.text ?? "") !== (body.answers ?? "")) {
        throw new ApiError(409, "refused", "The room's host now says something else of this message than its card showed: read the room again before you start it.");
      }
      if (thread.host !== chosen.host.device) {
        thread = { agent, host: chosen.host.device, session: newSessionId() };
        await ask(held, "thread", { id, thread });
      }
      try { await begin(held, task, thread, chosen); }
      catch (error) {
        if (!(error instanceof MeshError) || error.message !== agentSessionRefusal(agent, true)) throw error;
        thread = { agent, host: chosen.host.device, session: newSessionId() };
        await ask(held, "thread", { id, thread });
        await begin(held, task, thread, chosen);
      }
      return { sessionId: meshSessionName(thread.session, thread.host) };
    },
  };
}
