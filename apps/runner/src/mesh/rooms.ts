import { randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setImmediate as breathe } from "node:timers/promises";
import {
  roomDelete, roomEdit, roomLimits, roomPost, RoomRefusal, roomThread, shownRoomMessage, validRoomMessageId, type MeshRoomAction, type RoomMessage, type RoomPage, type RoomRights, type RoomStorage,
} from "../../../../packages/shared/src/workspace-room.js";
import { ROOM_KEY_BYTES, RoomStore, type Placed } from "./room-store.js";
import { StateSeal } from "./sealed.js";

export const ROOMS_DIRECTORY = "rooms";
const LOG_ID = /^[A-Za-z0-9_-]{43}$/;
const FILE = /^([A-Za-z0-9_-]{43})\.sqlite$/;
const SEARCHED = 500;

const missing = (error: NodeJS.ErrnoException): undefined => { if (error.code === "ENOENT") return undefined; throw error; };

export class HostRooms {
  readonly #folder: string;
  readonly #seal: () => StateSeal;
  readonly #rooms = new Map<string, RoomStore>();
  readonly #turns = new Map<string, Promise<unknown>>();
  #closed = false;

  constructor(directory: string, private readonly now: () => number) {
    this.#folder = join(directory, ROOMS_DIRECTORY);
    this.#seal = () => StateSeal.for(dirname(directory));
  }

  async kept(): Promise<string[]> {
    const names = await readdir(this.#folder).catch(missing) ?? [];
    return names.flatMap(name => FILE.exec(name)?.[1] ?? []);
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all(this.#turns.values());
    for (const store of this.#rooms.values()) store.close();
    this.#rooms.clear();
  }

  #path(workspace: string): string {
    return join(this.#folder, `${workspace}.sqlite`);
  }

  #keyPath(workspace: string): string {
    return join(this.#folder, `${workspace}.key.json`);
  }

  async #key(workspace: string): Promise<Uint8Array | undefined> {
    const text = await this.#seal().read(this.#keyPath(workspace)).catch(missing);
    if (text === undefined) return undefined;
    const value = JSON.parse(text) as { version?: unknown; key?: unknown } | null;
    const key = value?.version === 1 && typeof value.key === "string" ? Buffer.from(value.key, "base64url") : undefined;
    if (key?.length !== ROOM_KEY_BYTES) throw new Error(`${this.#keyPath(workspace)} isn't a room's key`);
    return new Uint8Array(key);
  }

  async #keepKey(workspace: string, key: Uint8Array): Promise<void> {
    await this.#seal().write(this.#keyPath(workspace), `${JSON.stringify({ version: 1, key: Buffer.from(key).toString("base64url") })}\n`, "replace");
  }

  async #open(workspace: string): Promise<RoomStore> {
    const held = this.#rooms.get(workspace);
    if (held) return held;
    await mkdir(this.#folder, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(this.#folder, 0o700);
    const store = new RoomStore(this.#path(workspace), await this.#key(workspace));
    this.#rooms.set(workspace, store);
    return store;
  }

  async #room(workspace: string, earlier: readonly string[]): Promise<RoomStore> {
    if (this.#closed) throw new Error("This host is stopping");
    if (![workspace, ...earlier].every(log => LOG_ID.test(log))) throw new Error("A room is named by its workspace's log");
    for (const log of earlier) await this.#adopt(workspace, log);
    return this.#open(workspace);
  }

  async #adopt(workspace: string, log: string): Promise<void> {
    this.#rooms.get(log)?.close();
    this.#rooms.delete(log);
    const key = await this.#key(log);
    if (!this.#rooms.has(workspace) && !await stat(this.#path(workspace)).catch(missing)) {
      new RoomStore(this.#path(log), key ?? await this.#key(workspace)).close();
      if (key) {
        await this.#keepKey(workspace, key);
        await rm(this.#keyPath(log), { force: true });
      }
      await rename(this.#path(log), this.#path(workspace));
      return;
    }
    const store = await this.#open(workspace);
    const former = new RoomStore(this.#path(log), key);
    try {
      if (former.encrypted && !store.encrypted) await this.#encrypt(workspace, store, true);
      store.precede(former);
    } finally { former.close(); }
    await rm(this.#path(log), { force: true });
    await rm(this.#keyPath(log), { force: true });
  }

  async #encrypt(workspace: string, store: RoomStore, on: boolean): Promise<void> {
    if (store.encrypted === on) return;
    if (on) {
      const key = await this.#key(workspace) ?? new Uint8Array(randomBytes(ROOM_KEY_BYTES));
      await this.#keepKey(workspace, key);
      store.encrypt(key);
    } else {
      store.encrypt(undefined);
      await rm(this.#keyPath(workspace), { force: true });
    }
  }

  #serial<T>(workspace: string, work: () => Promise<T>): Promise<T> {
    const done = (this.#turns.get(workspace) ?? Promise.resolve()).then(work, work);
    this.#turns.set(workspace, done.catch(() => {}));
    return done;
  }

  #shown(store: RoomStore, placed: readonly Placed[], more: boolean): RoomPage {
    const messages = placed.map(item => item.message);
    return { messages: messages.map(shownRoomMessage), quoted: this.#quoted(store, messages), more, revision: store.revision };
  }

  #quoted(store: RoomStore, messages: readonly RoomMessage[]): RoomMessage[] {
    const here = new Set(messages.map(message => message.id));
    const wanted = new Set(messages.flatMap(message => (message.replyTo && !here.has(message.replyTo) ? [message.replyTo] : [])));
    return [...wanted].flatMap(id => { const found = store.find(id); return found ? [shownRoomMessage(found.message)] : []; });
  }

  #page(store: RoomStore, before?: string): RoomPage {
    const from = before === undefined ? undefined : store.find(before);
    if (before !== undefined && !from) throw new RoomRefusal(404, "This room has no such message to read before.");
    const found = store.before(from?.seq, roomLimits.page + 1);
    return this.#shown(store, found.slice(-roomLimits.page), found.length > roomLimits.page);
  }

  #around(store: RoomStore, id: unknown): RoomPage {
    const found = validRoomMessageId(id) ? store.find(id) : undefined;
    if (!found) throw new RoomRefusal(404, "This room has no such message.");
    const earlier = store.before(found.seq, roomLimits.around + 1);
    return this.#shown(store, [...earlier.slice(-roomLimits.around), found, ...store.after(found.seq, roomLimits.around)], earlier.length > roomLimits.around);
  }

  async #search(store: RoomStore, text: unknown): Promise<RoomPage> {
    const words = typeof text === "string" && text.length <= roomLimits.query ? text.toLowerCase().split(/\s+/).filter(Boolean) : [];
    if (!words.length) throw new RoomRefusal(400, `A room is searched for one to ${roomLimits.query} characters.`);
    const holds = (message: RoomMessage) => { const lower = message.text.toLowerCase(); return words.every(word => lower.includes(word)); };
    const found: Placed[] = [];
    let seq: number | undefined;
    for (let list = store.before(undefined, SEARCHED); list.length && found.length <= roomLimits.found; list = store.before(seq, SEARCHED)) {
      for (const item of list.toReversed()) if (found.length <= roomLimits.found && holds(item.message) && holds(shownRoomMessage(item.message))) found.push(item);
      seq = list[0]!.seq;
      await breathe();
    }
    return this.#shown(store, found.slice(0, roomLimits.found).reverse(), found.length > roomLimits.found);
  }

  async #storage(workspace: string, store: RoomStore): Promise<RoomStorage> {
    return { encrypted: store.encrypted, keychain: await this.#seal().record() !== undefined, messages: store.count, bytes: (await stat(this.#path(workspace))).size };
  }

  async act(workspace: string, action: MeshRoomAction, body: unknown, rights: RoomRights, earlier: readonly string[] = []): Promise<{ answer: unknown; changed: boolean }> {
    return this.#serial(workspace, async () => {
      const store = await this.#room(workspace, earlier);
      const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
      const read = (answer: unknown) => ({ answer, changed: false });
      if (action === "view") return read(input.since === store.revision ? { revision: store.revision, unchanged: true } : this.#page(store));
      if (action === "entries") {
        if (!validRoomMessageId(input.before)) throw new RoomRefusal(400, "Name the message to read before.");
        return read(this.#page(store, input.before));
      }
      if (action === "around") return read(this.#around(store, input.id));
      if (action === "search") return read(await this.#search(store, input.text));
      if (action === "storage") return read(await this.#storage(workspace, store));
      if (action === "encrypt") {
        if (!rights.manages) throw new RoomRefusal(403, "Only the workspace's owners and admins choose whether its room is encrypted on the host.");
        if (typeof input.on !== "boolean") throw new RoomRefusal(400, "Say whether the room is encrypted on the host.");
        if (input.on && !store.encrypted && !await this.#seal().record()) {
          throw new RoomRefusal(409, "This host's keychain protection is off, so the key would lie beside the messages it encrypts. The host's owner turns it on with \"pikibun mesh keychain on\", while the host is stopped.");
        }
        await this.#encrypt(workspace, store, input.on);
        return read(await this.#storage(workspace, store));
      }
      const found = validRoomMessageId(input.id) ? store.find(input.id)?.message : undefined;
      if (action === "message") {
        if (!found) throw new RoomRefusal(404, "This room has no such message.");
        return read({ message: shownRoomMessage(found), quoted: this.#quoted(store, [found]) });
      }
      const before = store.revision;
      const at = new Date(this.now()).toISOString();
      let message: RoomMessage;
      if (action === "post") {
        const posted = roomPost(body, rights, at, id => store.find(id)?.message);
        message = posted.message;
        if (!posted.known) store.add(message);
      } else {
        message = action === "edit" ? roomEdit(found, body, rights, at) : action === "delete" ? roomDelete(found, rights, at) : roomThread(found, body, rights);
        if (message !== found) store.replace(message);
      }
      return { answer: { message: shownRoomMessage(message), quoted: this.#quoted(store, [message]) }, changed: store.revision !== before };
    });
  }
}
