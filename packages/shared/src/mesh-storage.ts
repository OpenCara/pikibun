export interface LogStorage {
  logs(): Promise<string[]>;
  stamp(log: string): Promise<string | undefined>;
  ids(log: string): Promise<string[]>;
  read(log: string, id: string): Promise<string | undefined>;
  write(log: string, id: string, text: string): Promise<void>;
  forget(log: string): Promise<void>;
}

export interface MeshKeep {
  read(name: string): Promise<string | undefined>;
  write(name: string, text: string): Promise<void>;
  create(name: string, text: string): Promise<boolean>;
  remove(name: string): Promise<boolean>;
}

export interface MeshStorage {
  logs: LogStorage;
  keep: MeshKeep;
}

export class MemoryLogStorage implements LogStorage {
  readonly #logs = new Map<string, { stamp: number; operations: Map<string, string> }>();
  #writes = 0;

  logs(): Promise<string[]> { return Promise.resolve([...this.#logs.keys()].sort()); }

  stamp(log: string): Promise<string | undefined> {
    const held = this.#logs.get(log);
    return Promise.resolve(held ? String(held.stamp) : undefined);
  }

  ids(log: string): Promise<string[]> { return Promise.resolve([...this.#logs.get(log)?.operations.keys() ?? []]); }

  read(log: string, id: string): Promise<string | undefined> { return Promise.resolve(this.#logs.get(log)?.operations.get(id)); }

  write(log: string, id: string, text: string): Promise<void> {
    const held = this.#logs.get(log) ?? { stamp: 0, operations: new Map<string, string>() };
    if (!held.operations.has(id)) {
      held.operations.set(id, text);
      held.stamp = ++this.#writes;
    }
    this.#logs.set(log, held);
    return Promise.resolve();
  }

  forget(log: string): Promise<void> {
    this.#logs.delete(log);
    return Promise.resolve();
  }
}

export class MemoryKeep implements MeshKeep {
  readonly #kept = new Map<string, string>();

  read(name: string): Promise<string | undefined> { return Promise.resolve(this.#kept.get(name)); }

  write(name: string, text: string): Promise<void> {
    this.#kept.set(name, text);
    return Promise.resolve();
  }

  create(name: string, text: string): Promise<boolean> {
    if (this.#kept.has(name)) return Promise.resolve(false);
    this.#kept.set(name, text);
    return Promise.resolve(true);
  }

  remove(name: string): Promise<boolean> { return Promise.resolve(this.#kept.delete(name)); }
}

export function memoryStorage(): MeshStorage {
  return { logs: new MemoryLogStorage(), keep: new MemoryKeep() };
}
