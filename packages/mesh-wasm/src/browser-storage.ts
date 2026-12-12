import { base64url } from "../../shared/src/identity.js";
import { keptName, storedLogName, type LogStorage, type MeshKeep, type MeshStorage } from "../../shared/src/mesh-storage.js";
import { DATABASE, finished, KEPT, LOGS, openDatabase, OPERATIONS, settled } from "./browser-database.js";

const LAST = "\uffff";

interface Held {
  generation: string;
  count: number;
}

class Opened {
  #database?: Promise<IDBDatabase>;
  #closed = false;

  constructor(private readonly name: string) {}

  async #open(): Promise<IDBDatabase> {
    if (this.#closed) throw new Error("The browser's storage was closed");
    this.#database ??= openDatabase(this.name).then(database => {
      database.onclose = () => { this.#database = undefined; };
      database.onversionchange = () => {
        database.close();
        this.#database = undefined;
      };
      return database;
    });
    try { return await this.#database; }
    catch (error) {
      this.#database = undefined;
      throw error;
    }
  }

  async within<T>(stores: readonly string[], mode: IDBTransactionMode, work: (transaction: IDBTransaction) => Promise<T>): Promise<T> {
    let transaction: IDBTransaction;
    try { transaction = (await this.#open()).transaction([...stores], mode); }
    catch (error) {
      if (!(error instanceof DOMException) || error.name !== "InvalidStateError") throw error;
      this.#database = undefined;
      transaction = (await this.#open()).transaction([...stores], mode);
    }
    const done = finished(transaction);
    done.catch(() => {});
    let value: T;
    try { value = await work(transaction); }
    catch (error) {
      try { transaction.abort(); } catch { }
      throw error;
    }
    await done;
    return value;
  }

  close(): void {
    this.#closed = true;
    void this.#database?.then(database => database.close(), () => {});
    this.#database = undefined;
  }
}

function named(log: string, id?: string): void {
  if (!storedLogName(log) || (id !== undefined && !storedLogName(id))) throw new Error("Invalid log");
}

class IndexedLogStorage implements LogStorage {
  constructor(private readonly opened: Opened) {}

  logs(): Promise<string[]> {
    return this.opened.within([LOGS], "readonly", async transaction => (await settled(transaction.objectStore(LOGS).getAllKeys())).filter((key): key is string => typeof key === "string").sort());
  }

  async stamp(log: string): Promise<string | undefined> {
    named(log);
    return this.opened.within([LOGS], "readonly", async transaction => {
      const held = await settled(transaction.objectStore(LOGS).get(log)) as Held | undefined;
      return held ? `${held.generation}:${held.count}` : undefined;
    });
  }

  async ids(log: string): Promise<string[]> {
    named(log);
    return this.opened.within([OPERATIONS], "readonly", async transaction => {
      const keys = await settled(transaction.objectStore(OPERATIONS).getAllKeys(IDBKeyRange.bound([log, ""], [log, LAST])));
      return keys.flatMap(key => Array.isArray(key) && typeof key[1] === "string" ? [key[1]] : []);
    });
  }

  async read(log: string, id: string): Promise<string | undefined> {
    if (!storedLogName(log) || !storedLogName(id)) return undefined;
    return this.opened.within([OPERATIONS], "readonly", async transaction => {
      const text = await settled(transaction.objectStore(OPERATIONS).get([log, id])) as unknown;
      return typeof text === "string" ? text : undefined;
    });
  }

  async write(log: string, id: string, text: string): Promise<void> {
    named(log, id);
    return this.opened.within([OPERATIONS, LOGS], "readwrite", async transaction => {
      const operations = transaction.objectStore(OPERATIONS);
      if (await settled(operations.getKey([log, id])) !== undefined) return;
      const logs = transaction.objectStore(LOGS);
      const held = await settled(logs.get(log)) as Held | undefined;
      operations.put(text, [log, id]);
      logs.put({ generation: held?.generation ?? base64url(crypto.getRandomValues(new Uint8Array(9))), count: (held?.count ?? 0) + 1 } satisfies Held, log);
    });
  }

  async forget(log: string): Promise<void> {
    named(log);
    return this.opened.within([OPERATIONS, LOGS], "readwrite", async transaction => {
      transaction.objectStore(OPERATIONS).delete(IDBKeyRange.bound([log, ""], [log, LAST]));
      transaction.objectStore(LOGS).delete(log);
    });
  }
}

function kept(name: string): void {
  if (!keptName(name)) throw new Error("Invalid name for something a browser keeps");
}

class IndexedKeep implements MeshKeep {
  constructor(private readonly opened: Opened) {}

  async read(name: string): Promise<string | undefined> {
    if (!keptName(name)) return undefined;
    return this.opened.within([KEPT], "readonly", async transaction => {
      const text = await settled(transaction.objectStore(KEPT).get(name)) as unknown;
      return typeof text === "string" ? text : undefined;
    });
  }

  async write(name: string, text: string): Promise<void> {
    kept(name);
    return this.opened.within([KEPT], "readwrite", async transaction => { transaction.objectStore(KEPT).put(text, name); });
  }

  async create(name: string, text: string): Promise<boolean> {
    kept(name);
    return this.opened.within([KEPT], "readwrite", async transaction => {
      const store = transaction.objectStore(KEPT);
      if (await settled(store.getKey(name)) !== undefined) return false;
      store.put(text, name);
      return true;
    });
  }

  async remove(name: string): Promise<boolean> {
    if (!keptName(name)) return false;
    return this.opened.within([KEPT], "readwrite", async transaction => {
      const store = transaction.objectStore(KEPT);
      if (await settled(store.getKey(name)) === undefined) return false;
      store.delete(name);
      return true;
    });
  }
}

export interface BrowserStorage extends MeshStorage {
  clear(): Promise<void>;
  close(): void;
}

export function browserStorage(options: { database?: string } = {}): BrowserStorage {
  const opened = new Opened(options.database ?? DATABASE);
  return {
    logs: new IndexedLogStorage(opened),
    keep: new IndexedKeep(opened),
    clear: () => opened.within([OPERATIONS, LOGS, KEPT], "readwrite", async transaction => {
      for (const store of [OPERATIONS, LOGS, KEPT]) transaction.objectStore(store).clear();
    }),
    close: () => opened.close(),
  };
}
