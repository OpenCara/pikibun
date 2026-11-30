export const DATABASE = "pikibun-mesh";
export const KEYS = "keys";
export const OPERATIONS = "operations";
export const LOGS = "logs";
export const KEPT = "kept";

const VERSION = 2;
const BLOCKED_WAIT_MS = 5_000;
const STORES = [KEYS, OPERATIONS, LOGS, KEPT] as const;

export function settled<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("The browser's storage failed"));
  });
}

export function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error("The browser's storage failed"));
  });
}

export function openDatabase(name: string = DATABASE, blockedWaitMs: number = BLOCKED_WAIT_MS): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open(name, VERSION);
    let waiting: ReturnType<typeof setTimeout> | undefined;
    let givenUp = false;
    opening.onupgradeneeded = () => {
      for (const store of STORES) if (!opening.result.objectStoreNames.contains(store)) opening.result.createObjectStore(store);
    };
    opening.onsuccess = () => {
      clearTimeout(waiting);
      const database = opening.result;
      if (givenUp) {
        database.close();
        return;
      }
      database.onversionchange = () => database.close();
      resolve(database);
    };
    opening.onerror = () => {
      clearTimeout(waiting);
      reject(opening.error ?? new Error("The browser's storage couldn't be opened"));
    };
    opening.onblocked = () => {
      waiting ??= setTimeout(() => {
        givenUp = true;
        reject(new Error("The browser's storage is held by another page of this site: close it, or load it again"));
      }, blockedWaitMs);
    };
  });
}
