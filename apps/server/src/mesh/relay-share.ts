import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConsoleRelay, ConsoleRelayRefusal, ConsoleRelayStatus } from '../../../../packages/shared/src/mesh-console.js';
import { writePrivate } from '../../../runner/src/private-file.js';

const FILE = 'relay.json';
const REFUSALS_KEPT = 50;
const PING_TIMEOUT_MS = 5_000;
const MAX_OPEN_MINUTES = 60;

export interface RelaySharing {
  workspaces: string[];
  openUntil?: number;
}

interface Health {
  status: ConsoleRelayStatus;
  checkedAt?: number;
  milliseconds?: number;
  error?: string;
}

const iso = (time: number | undefined): string | undefined => time === undefined ? undefined : new Date(time).toISOString();

function parsed(text: string): RelaySharing {
  const value = JSON.parse(text) as { version?: unknown; workspaces?: unknown; openUntil?: unknown };
  if (value?.version !== 1 || !Array.isArray(value.workspaces)) throw new Error('relay.json is not a relay share this server wrote');
  const workspaces = value.workspaces.filter((item): item is string => typeof item === 'string');
  const until = typeof value.openUntil === 'string' ? Date.parse(value.openUntil) : NaN;
  return { workspaces: [...new Set(workspaces)].sort(), ...(Number.isFinite(until) ? { openUntil: until } : {}) };
}

export class RelayShares {
  readonly #refused = new Map<string, { at: number; times: number }>();
  #sharing: RelaySharing = { workspaces: [] };
  #health: Health;
  #askedAt?: number;
  #writing: Promise<unknown> = Promise.resolve();

  private constructor(private readonly directory: string, readonly url: string | undefined, readonly answering: boolean, private readonly now: () => number,
    private readonly fetcher: typeof fetch) {
    this.#health = { status: url ? 'unchecked' : 'unaddressed' };
  }

  static async open(options: { directory: string; url?: string; answering: boolean; now?: () => number; fetch?: typeof fetch }): Promise<RelayShares> {
    const shares = new RelayShares(options.directory, options.url, options.answering, options.now ?? Date.now, options.fetch ?? fetch);
    let text: string | undefined;
    try { text = await readFile(join(options.directory, FILE), 'utf8'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (text !== undefined) shares.#sharing = parsed(text);
    return shares;
  }

  get sharing(): RelaySharing { return { ...this.#sharing, workspaces: [...this.#sharing.workspaces] }; }

  isOpen(): boolean { return this.#sharing.openUntil !== undefined && this.#sharing.openUntil > this.now(); }

  share(workspace: string, shared: boolean): Promise<void> {
    return this.#update(current => {
      const workspaces = new Set(current.workspaces);
      if (shared) workspaces.add(workspace);
      else workspaces.delete(workspace);
      return { ...current, workspaces: [...workspaces].sort() };
    });
  }

  open(minutes: number): Promise<void> {
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_OPEN_MINUTES) {
      return Promise.reject(new RangeError(`The relay opens to new devices for 0 to ${MAX_OPEN_MINUTES} minutes`));
    }
    return this.#update(current => {
      const workspaces = [...current.workspaces];
      return minutes ? { workspaces, openUntil: this.now() + minutes * 60_000 } : { workspaces };
    });
  }

  asked(device: string, admitted: boolean): void {
    const now = this.now();
    this.#askedAt = now;
    if (admitted) {
      this.#refused.delete(device);
      return;
    }
    const before = this.#refused.get(device);
    this.#refused.delete(device);
    this.#refused.set(device, { at: now, times: (before?.times ?? 0) + 1 });
    while (this.#refused.size > REFUSALS_KEPT) this.#refused.delete(this.#refused.keys().next().value!);
  }

  async ping(timeoutMs = PING_TIMEOUT_MS): Promise<void> {
    if (!this.url) return;
    const started = this.now();
    try {
      const response = await this.fetcher(new URL('ping', this.url), { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
      await response.body?.cancel();
      if (!response.ok) throw new Error(`It answered HTTP ${response.status}`);
      this.#health = { status: 'up', checkedAt: this.now(), milliseconds: Math.max(0, this.now() - started) };
    } catch (error) {
      const reason = error instanceof Error ? (error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message) : String(error);
      this.#health = { status: 'down', checkedAt: this.now(), error: reason };
    }
  }

  overview(admitted: number): ConsoleRelay {
    const refused: ConsoleRelayRefusal[] = [...this.#refused].reverse().map(([device, seen]) => ({ device, at: iso(seen.at)!, times: seen.times }));
    const health = this.#health;
    return {
      ...(this.url ? { url: this.url } : {}), answering: this.answering, status: health.status,
      ...(health.checkedAt !== undefined ? { checkedAt: iso(health.checkedAt)! } : {}), ...(health.milliseconds !== undefined ? { milliseconds: health.milliseconds } : {}),
      ...(health.error ? { error: health.error } : {}),
      shared: [...this.#sharing.workspaces], ...(this.isOpen() ? { openUntil: iso(this.#sharing.openUntil)! } : {}),
      admitted, ...(this.#askedAt !== undefined ? { askedAt: iso(this.#askedAt)! } : {}), refused,
    };
  }

  #update(change: (current: RelaySharing) => RelaySharing): Promise<void> {
    const update = this.#writing.then(async () => {
      const next = change(this.sharing);
      await writePrivate(join(this.directory, FILE), `${JSON.stringify({
        version: 1, workspaces: next.workspaces, ...(next.openUntil !== undefined ? { openUntil: iso(next.openUntil) } : {}),
      }, null, 2)}\n`, 'replace');
      this.#sharing = next;
    });
    this.#writing = update.catch(() => {});
    return update;
  }
}
