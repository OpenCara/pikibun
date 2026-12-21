import { mediaLimits } from "../../shared/src/media";

export interface ObjectUrls {
  create(blob: Blob): string;
  revoke(url: string): void;
}

export interface MediaStore {
  take(key: string | undefined, fresh: boolean, read: () => Promise<Blob>): Promise<string>;
  release(url: string): void;
  kept(): { urls: number; bytes: number };
}

interface Snapshot {
  bytes: number;
  holds: number;
  key?: string;
}

interface Reading {
  url: Promise<string>;
}

const pageUrls: ObjectUrls = { create: blob => URL.createObjectURL(blob), revoke: url => URL.revokeObjectURL(url) };

export function mediaStore(options: { keptBytes?: number; urls?: ObjectUrls } = {}): MediaStore {
  const limit = options.keptBytes ?? mediaLimits.keptBytes;
  const urls = options.urls ?? pageUrls;
  const snapshots = new Map<string, Snapshot>();
  const keyed = new Map<string, string>();
  const pending = new Map<string, Reading>();
  let bytes = 0;

  function drop(url: string, snapshot: Snapshot): void {
    snapshots.delete(url);
    bytes -= snapshot.bytes;
    if (snapshot.key !== undefined && keyed.get(snapshot.key) === url) keyed.delete(snapshot.key);
    urls.revoke(url);
  }

  function trim(): void {
    for (const [url, snapshot] of snapshots) {
      if (bytes <= limit) break;
      if (!snapshot.holds) drop(url, snapshot);
    }
  }

  function unkey(key: string): void {
    const url = keyed.get(key);
    if (url === undefined) return;
    keyed.delete(key);
    const snapshot = snapshots.get(url);
    if (!snapshot) return;
    delete snapshot.key;
    if (!snapshot.holds) drop(url, snapshot);
  }

  function hold(url: string): boolean {
    const snapshot = snapshots.get(url);
    if (!snapshot) return false;
    snapshot.holds++;
    snapshots.delete(url);
    snapshots.set(url, snapshot);
    return true;
  }

  async function load(key: string | undefined, read: () => Promise<Blob>, reading: Reading): Promise<string> {
    let blob: Blob;
    try {
      blob = await read();
    } catch (error) {
      if (key !== undefined && pending.get(key) === reading) pending.delete(key);
      throw error;
    }
    const url = urls.create(blob);
    const current = key !== undefined && pending.get(key) === reading;
    if (current) {
      pending.delete(key);
      unkey(key);
      keyed.set(key, url);
    }
    snapshots.set(url, { bytes: blob.size, holds: 1, ...(current ? { key } : {}) });
    bytes += blob.size;
    trim();
    return url;
  }

  async function take(key: string | undefined, fresh: boolean, read: () => Promise<Blob>): Promise<string> {
    if (key !== undefined && !fresh) {
      const known = keyed.get(key);
      if (known !== undefined && hold(known)) return known;
      const under = pending.get(key);
      if (under) {
        const url = await under.url;
        return hold(url) ? url : take(key, false, read);
      }
    }
    const reading = {} as Reading;
    if (key !== undefined) pending.set(key, reading);
    reading.url = load(key, read, reading);
    return reading.url;
  }

  return {
    take,
    release(url) {
      const snapshot = snapshots.get(url);
      if (!snapshot?.holds) return;
      snapshot.holds--;
      if (snapshot.holds) return;
      if (snapshot.key === undefined) drop(url, snapshot);
      else trim();
    },
    kept: () => ({ urls: snapshots.size, bytes }),
  };
}
