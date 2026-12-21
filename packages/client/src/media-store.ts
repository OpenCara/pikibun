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

const pageUrls: ObjectUrls = { create: blob => URL.createObjectURL(blob), revoke: url => URL.revokeObjectURL(url) };

export function mediaStore(options: { keptBytes?: number; urls?: ObjectUrls } = {}): MediaStore {
  const limit = options.keptBytes ?? mediaLimits.keptBytes;
  const urls = options.urls ?? pageUrls;
  const snapshots = new Map<string, Snapshot>();
  const keyed = new Map<string, string>();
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

  return {
    async take(key, fresh, read) {
      const known = key === undefined || fresh ? undefined : keyed.get(key);
      const snapshot = known === undefined ? undefined : snapshots.get(known);
      if (known !== undefined && snapshot) {
        snapshot.holds++;
        snapshots.delete(known);
        snapshots.set(known, snapshot);
        return known;
      }
      const blob = await read();
      const url = urls.create(blob);
      if (key !== undefined) {
        unkey(key);
        keyed.set(key, url);
      }
      snapshots.set(url, { bytes: blob.size, holds: 1, ...(key !== undefined ? { key } : {}) });
      bytes += blob.size;
      trim();
      return url;
    },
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
