import { randomBytes } from "node:crypto";
import { chmod, mkdir, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  parseRoomMessage, roomDelete, roomEdit, roomLimits, roomPost, RoomRefusal, roomThread, shownRoomMessage, validRoomMessageId, type MeshRoomAction, type RoomMessage, type RoomPage, type RoomRights,
} from "../../../../packages/shared/src/workspace-room.js";
import { StateSeal } from "./sealed.js";

export const ROOMS_DIRECTORY = "rooms";
const LOG_ID = /^[A-Za-z0-9_-]{43}$/;
const PART = /^([A-Za-z0-9_-]{43})\.([0-9]{6})\.json$/;

interface Part {
  log: string;
  number: number;
  messages: RoomMessage[];
  bytes: number;
}

interface Room {
  logs: string;
  parts: Part[];
  places: Map<string, Part>;
  revision: number;
}

const size = (message: RoomMessage): number => Buffer.byteLength(JSON.stringify(message), "utf8") + 1;

export class HostRooms {
  readonly #folder: string;
  readonly #seal: StateSeal;
  readonly #rooms = new Map<string, Promise<Room>>();
  readonly #turns = new Map<string, Promise<unknown>>();
  readonly #started = randomBytes(6).toString("base64url");

  constructor(directory: string, private readonly now: () => number) {
    this.#folder = join(directory, ROOMS_DIRECTORY);
    this.#seal = StateSeal.for(dirname(directory));
  }

  #path(workspace: string, number: number): string {
    return join(this.#folder, `${workspace}.${String(number).padStart(6, "0")}.json`);
  }

  async #files(): Promise<{ log: string; number: number }[]> {
    const names = await readdir(this.#folder).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return [] as string[]; throw error; });
    return names.flatMap(name => { const found = PART.exec(name); return found ? [{ log: found[1]!, number: Number(found[2]) }] : []; });
  }

  async kept(): Promise<string[]> {
    return [...new Set((await this.#files()).map(file => file.log))];
  }

  async #load(workspace: string, earlier: readonly string[]): Promise<Room> {
    const room: Room = { logs: earlier.join(" "), parts: [], places: new Map(), revision: 0 };
    const own = [...earlier, workspace];
    const files = (await this.#files()).filter(file => own.includes(file.log)).sort((left, right) => left.number - right.number);
    for (const { log, number } of files) {
      const path = this.#path(log, number);
      const value = JSON.parse(await this.#seal.read(path)) as { version?: unknown; messages?: unknown } | null;
      const messages = value?.version === 1 && Array.isArray(value.messages) ? value.messages.map(parseRoomMessage) : [undefined];
      if (messages.some(message => !message)) throw new Error(`${path} isn't a part of a room this host can read`);
      const part: Part = { log, number, messages: messages as RoomMessage[], bytes: (messages as RoomMessage[]).reduce((sum, message) => sum + size(message), 0) };
      room.parts.push(part);
      for (const message of part.messages) room.places.set(message.id, part);
    }
    if (earlier.length) room.parts.sort((left, right) => (left.log === right.log ? left.number - right.number : (left.messages[0]?.at ?? "") < (right.messages[0]?.at ?? "") ? -1 : 1));
    return room;
  }

  async #room(workspace: string, earlier: readonly string[]): Promise<Room> {
    if (![workspace, ...earlier].every(log => LOG_ID.test(log))) throw new Error("A room is named by its workspace's log");
    const held = await this.#rooms.get(workspace);
    if (held && held.logs === earlier.join(" ")) return held;
    const loading = this.#load(workspace, earlier).then(room => ({ ...room, revision: (held?.revision ?? -1) + 1 }));
    this.#rooms.set(workspace, loading);
    loading.catch(() => { if (this.#rooms.get(workspace) === loading) this.#rooms.delete(workspace); });
    return loading;
  }

  #serial<T>(workspace: string, work: () => Promise<T>): Promise<T> {
    const done = (this.#turns.get(workspace) ?? Promise.resolve()).then(work, work);
    this.#turns.set(workspace, done.catch(() => {}));
    return done;
  }

  async #save(workspace: string, number: number, messages: readonly RoomMessage[]): Promise<void> {
    await mkdir(this.#folder, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(this.#folder, 0o700);
    await this.#seal.write(this.#path(workspace, number), `${JSON.stringify({ version: 1, messages })}\n`, "replace");
  }

  #find(room: Room, id: unknown): RoomMessage | undefined {
    return validRoomMessageId(id) ? room.places.get(id)?.messages.find(message => message.id === id) : undefined;
  }

  #revision(room: Room): string {
    return `${this.#started}.${room.revision}`;
  }

  #page(room: Room, before?: string): RoomPage {
    const messages: RoomMessage[] = [];
    let from = room.parts.length - 1;
    let end: number | undefined;
    if (before !== undefined) {
      const part = room.places.get(before);
      if (!part) throw new RoomRefusal(404, "This room has no such message to read before.");
      from = room.parts.indexOf(part);
      end = part.messages.findIndex(message => message.id === before);
    }
    let more = false;
    for (let index = from; index >= 0 && !more; index--) {
      const list = room.parts[index]!.messages;
      const upTo = index === from && end !== undefined ? end : list.length;
      const wanted = roomLimits.page - messages.length;
      messages.unshift(...list.slice(Math.max(0, upTo - wanted), upTo));
      more = messages.length === roomLimits.page && (upTo > wanted || index > 0);
      if (messages.length === roomLimits.page) break;
    }
    return this.#shown(room, messages, more);
  }

  #quoted(room: Room, messages: readonly RoomMessage[]): RoomMessage[] {
    const here = new Set(messages.map(message => message.id));
    const wanted = new Set(messages.flatMap(message => (message.replyTo && !here.has(message.replyTo) ? [message.replyTo] : [])));
    return [...wanted].flatMap(id => { const found = this.#find(room, id); return found ? [shownRoomMessage(found)] : []; });
  }

  #around(room: Room, id: unknown): RoomPage {
    if (!this.#find(room, id)) throw new RoomRefusal(404, "This room has no such message.");
    const all = room.parts.flatMap(part => part.messages);
    const at = all.findIndex(message => message.id === id);
    const from = Math.max(0, at - roomLimits.around);
    return this.#shown(room, all.slice(from, at + roomLimits.around + 1), from > 0);
  }

  #search(room: Room, text: unknown): RoomPage {
    const words = typeof text === "string" && text.length <= roomLimits.query ? text.toLowerCase().split(/\s+/).filter(Boolean) : [];
    if (!words.length) throw new RoomRefusal(400, `A room is searched for one to ${roomLimits.query} characters.`);
    const holds = (message: RoomMessage) => { const lower = message.text.toLowerCase(); return words.every(word => lower.includes(word)); };
    const found: RoomMessage[] = [];
    for (let index = room.parts.length - 1; index >= 0 && found.length <= roomLimits.found; index--) {
      const list = room.parts[index]!.messages;
      for (let at = list.length - 1; at >= 0 && found.length <= roomLimits.found; at--) if (holds(list[at]!) && holds(shownRoomMessage(list[at]!))) found.push(list[at]!);
    }
    return this.#shown(room, found.slice(0, roomLimits.found).reverse(), found.length > roomLimits.found);
  }

  #shown(room: Room, messages: readonly RoomMessage[], more: boolean): RoomPage {
    return { messages: messages.map(shownRoomMessage), quoted: this.#quoted(room, messages), more, revision: this.#revision(room) };
  }

  async #append(workspace: string, room: Room, message: RoomMessage): Promise<void> {
    if (room.places.size >= roomLimits.messages) throw new RoomRefusal(409, `This room holds ${roomLimits.messages} messages, which is all a room keeps.`);
    const last = room.parts.at(-1);
    const bytes = size(message);
    const fits = last && last.messages.length < roomLimits.partMessages && last.bytes + bytes <= roomLimits.partBytes;
    const part: Part = fits ? last : { log: workspace, number: Math.max(0, ...room.parts.filter(item => item.log === workspace).map(item => item.number)) + 1, messages: [], bytes: 0 };
    await this.#save(part.log, part.number, [...part.messages, message]);
    if (!fits) room.parts.push(part);
    part.messages.push(message);
    part.bytes += bytes;
    room.places.set(message.id, part);
    room.revision++;
  }

  async #replace(room: Room, before: RoomMessage, after: RoomMessage): Promise<void> {
    if (after === before) return;
    const part = room.places.get(before.id)!;
    const messages = part.messages.map(message => (message.id === before.id ? after : message));
    await this.#save(part.log, part.number, messages);
    part.messages = messages;
    part.bytes += size(after) - size(before);
    room.revision++;
  }

  async act(workspace: string, action: MeshRoomAction, body: unknown, rights: RoomRights, earlier: readonly string[] = []): Promise<{ answer: unknown; changed: boolean }> {
    return this.#serial(workspace, async () => {
      const room = await this.#room(workspace, earlier);
      const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
      const before = room.revision;
      if (action === "view") {
        const revision = this.#revision(room);
        return { answer: input.since === revision ? { revision, unchanged: true } : this.#page(room), changed: false };
      }
      if (action === "entries") {
        if (!validRoomMessageId(input.before)) throw new RoomRefusal(400, "Name the message to read before.");
        return { answer: this.#page(room, input.before), changed: false };
      }
      if (action === "around") return { answer: this.#around(room, input.id), changed: false };
      if (action === "search") return { answer: this.#search(room, input.text), changed: false };
      const found = this.#find(room, input.id);
      if (action === "message") {
        if (!found) throw new RoomRefusal(404, "This room has no such message.");
        return { answer: { message: shownRoomMessage(found), quoted: this.#quoted(room, [found]) }, changed: false };
      }
      const at = new Date(this.now()).toISOString();
      let message: RoomMessage;
      if (action === "post") {
        const posted = roomPost(body, rights, at, id => this.#find(room, id));
        message = posted.message;
        if (!posted.known) await this.#append(workspace, room, message);
      } else {
        message = action === "edit" ? roomEdit(found, body, rights, at) : action === "delete" ? roomDelete(found, rights, at) : roomThread(found, body, rights);
        await this.#replace(room, found!, message);
      }
      return { answer: { message: shownRoomMessage(message), quoted: this.#quoted(room, [message]) }, changed: room.revision !== before };
    });
  }
}
