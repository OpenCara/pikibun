import { buildLogGraph, operationId, type LogEntry, type LogOperation } from "../../packages/shared/src/mesh-log.js";

export const padded = (name: string) => name.padEnd(43, "_");
export const unsigned = "A".repeat(86);

export function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  return items.map(item => ({ item, key: random() })).sort((left, right) => left.key - right.key).map(entry => entry.item);
}

export class UnsignedLog<A> {
  readonly entries: LogEntry<A>[] = [];
  log = "";
  #clock = 0;

  async add(signer: { actor?: string; device: string }, action: A, seen: string[]): Promise<string> {
    const at = new Date(Date.UTC(2026, 10, 30) + this.#clock++).toISOString();
    const operation: LogOperation<A> = { ...(this.log ? { log: this.log } : {}), ...(signer.actor ? { actor: signer.actor } : {}), device: signer.device, seen: [...seen].sort(), at, action };
    const id = await operationId(operation);
    this.entries.push({ id, operation, signature: unsigned });
    if (!this.log) this.log = id;
    return id;
  }

  heads(): string[] { return buildLogGraph(this.log, this.entries).heads; }

  ids(): string[] { return this.entries.map(entry => entry.id); }
}
