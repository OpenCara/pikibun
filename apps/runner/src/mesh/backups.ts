import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { IDENTITY_KEY } from "../../../../packages/shared/src/identity.js";
import { meshLimits } from "../../../../packages/shared/src/mesh.js";
import { backupLimits as personBackupLimits, parseBackupKeys, type BackupKey } from "../../../../packages/shared/src/mesh-backup.js";
import { writePrivate } from "../private-file.js";
import { RunnerError } from "../protocol.js";
import { StateSeal } from "./sealed.js";

const DIRECTORY = "backups";
const INDEX_FILE = "index.json";
const STORAGE_FILE = "storage.json";
const KEY_FILE = "key.json";
const OTHER_KEYS_FILE = "other-keys.json";
const SEALED_MAGIC = Buffer.from("PKBACKUP\u0001", "latin1");
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const PARCELS = "parcels";
const KEY = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const ID = /^[A-Za-z0-9_-]{22}$/;
const LOG_ID = /^[A-Za-z0-9_-]{43}$/;
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const S3_TIMEOUT = 120_000;

export const backupLimits = Object.freeze({ kept: 2000, bytes: meshLimits.sessionAnswerBytes - 64 * 1024, parcels: 16, parcelMinutes: 15, index: 4 * 1024 * 1024, keys: personBackupLimits.keys });

export type StorageSetting =
  | { kind: "filesystem"; directory: string }
  | { kind: "s3"; bucket: string; region: string; endpoint?: string; prefix?: string; accessKeyId: string; secretAccessKey: string };

export type StorageSummary = { kind: "host" } | { kind: "filesystem"; directory: string } | { kind: "s3"; bucket: string; region: string; endpoint?: string; prefix?: string };

export interface ObjectStorage {
  put(key: string, body: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  delete(key: string): Promise<void>;
}

function objectKey(key: string): string {
  if (!KEY.test(key) || key.split("/").some(part => part === "." || part === "..")) throw new Error("Invalid object key");
  return key;
}

export class FilesystemStorage implements ObjectStorage {
  readonly #root: string;

  constructor(root: string) {
    if (!isAbsolute(root)) throw new Error("A storage folder is an absolute path");
    this.#root = resolve(root);
  }

  #path(key: string): string {
    const path = resolve(this.#root, objectKey(key));
    if (!path.startsWith(this.#root + sep)) throw new Error("Invalid object key");
    return path;
  }

  async put(key: string, body: Uint8Array): Promise<void> {
    const path = this.#path(key);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writePrivate(path, body, "replace");
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    try { return await readFile(this.#path(key)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.#path(key), { force: true });
  }
}

const hex = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");
const hmac = (key: Uint8Array | string, text: string): Buffer => createHmac("sha256", key).update(text).digest();
const escaped = (text: string): string => encodeURIComponent(text).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

export class S3Storage implements ObjectStorage {
  constructor(private readonly setting: Extract<StorageSetting, { kind: "s3" }>, private readonly request: typeof fetch = fetch, private readonly now: () => number = Date.now) {}

  #address(key: string): URL {
    const named = this.setting.prefix ? `${this.setting.prefix}/${objectKey(key)}` : objectKey(key);
    const path = named.split("/").map(escaped).join("/");
    if (this.setting.endpoint) return new URL(`${this.setting.endpoint.replace(/\/+$/, "")}/${escaped(this.setting.bucket)}/${path}`);
    return new URL(`https://${this.setting.bucket}.s3.${this.setting.region}.amazonaws.com/${path}`);
  }

  async #send(method: "PUT" | "GET" | "DELETE", key: string, body?: Uint8Array): Promise<Response> {
    const url = this.#address(key);
    const stamp = new Date(this.now()).toISOString().replace(/[-:]|\.\d{3}/g, "");
    const day = stamp.slice(0, 8);
    const payload = hex(body ?? "");
    const headers: Record<string, string> = { host: url.host, "x-amz-content-sha256": payload, "x-amz-date": stamp };
    const signed = Object.keys(headers).sort();
    const canonical = [method, url.pathname, "", ...signed.map(name => `${name}:${headers[name]}`), "", signed.join(";"), payload].join("\n");
    const scope = `${day}/${this.setting.region}/s3/aws4_request`;
    const toSign = ["AWS4-HMAC-SHA256", stamp, scope, hex(canonical)].join("\n");
    const key4 = hmac(hmac(hmac(hmac(`AWS4${this.setting.secretAccessKey}`, day), this.setting.region), "s3"), "aws4_request");
    const authorization = `AWS4-HMAC-SHA256 Credential=${this.setting.accessKeyId}/${scope}, SignedHeaders=${signed.join(";")}, Signature=${hmac(key4, toSign).toString("hex")}`;
    const { host: _host, ...sent } = headers;
    return this.request(url, {
      method, headers: { ...sent, authorization, ...(body ? { "content-type": "application/octet-stream" } : {}) }, ...(body ? { body: Buffer.from(body) } : {}),
      signal: AbortSignal.timeout(S3_TIMEOUT), redirect: "error",
    });
  }

  async put(key: string, body: Uint8Array): Promise<void> {
    const response = await this.#send("PUT", key, body);
    await response.body?.cancel();
    if (!response.ok) throw new RunnerError(502, `The storage provider refused to keep the backup (HTTP ${response.status})`);
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    const response = await this.#send("GET", key);
    if (response.status === 404) { await response.body?.cancel(); return undefined; }
    if (!response.ok) { await response.body?.cancel(); throw new RunnerError(502, `The storage provider refused to give the backup (HTTP ${response.status})`); }
    const size = Number(response.headers.get("content-length") ?? "0");
    if (size > meshLimits.sessionAnswerBytes) { await response.body?.cancel(); throw new RunnerError(502, "The storage provider's copy is larger than a backup is"); }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > meshLimits.sessionAnswerBytes) throw new RunnerError(502, "The storage provider's copy is larger than a backup is");
    return bytes;
  }

  async delete(key: string): Promise<void> {
    const response = await this.#send("DELETE", key);
    await response.body?.cancel();
    if (!response.ok && response.status !== 404) throw new RunnerError(502, `The storage provider refused to delete the backup (HTTP ${response.status})`);
  }
}

const text = (value: unknown, pattern: RegExp): value is string => typeof value === "string" && pattern.test(value);

export function parseStorageSetting(value: unknown): StorageSetting | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  const keys = Object.keys(input);
  if (input.kind === "filesystem") {
    if (keys.some(key => key !== "kind" && key !== "directory") || typeof input.directory !== "string" || !isAbsolute(input.directory) || input.directory.length > 1024 || /[\x00-\x1f\x7f]/.test(input.directory)) return undefined;
    return { kind: "filesystem", directory: resolve(input.directory) };
  }
  if (input.kind !== "s3" || keys.some(key => !["kind", "bucket", "region", "endpoint", "prefix", "accessKeyId", "secretAccessKey"].includes(key))) return undefined;
  if (!text(input.bucket, /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/) || !text(input.region, /^[a-z0-9-]{1,40}$/) || !text(input.accessKeyId, /^[\x21-\x7e]{1,200}$/) || !text(input.secretAccessKey, /^[\x21-\x7e]{1,400}$/)
    || (input.prefix !== undefined && (!text(input.prefix, KEY) || input.prefix.length > 200 || input.prefix.split("/").some(part => part === "." || part === "..")))) return undefined;
  let endpoint: string | undefined;
  if (input.endpoint !== undefined) {
    if (typeof input.endpoint !== "string" || input.endpoint.length > 300) return undefined;
    try {
      const url = new URL(input.endpoint);
      if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.search || url.hash) return undefined;
      endpoint = url.href.replace(/\/+$/, "");
    } catch { return undefined; }
  }
  return { kind: "s3", bucket: input.bucket, region: input.region, ...(endpoint ? { endpoint } : {}), ...(input.prefix ? { prefix: input.prefix as string } : {}),
    accessKeyId: input.accessKeyId, secretAccessKey: input.secretAccessKey };
}

export interface KeptBackup {
  id: string;
  sessionId: string;
  workspace: string;
  owner: string;
  title: string;
  size: number;
  sha256: string;
  createdAt: string;
  from: string;
  storage: "host" | "filesystem" | "s3";
  conversationOnly?: true;
  sealed?: true;
  key?: string;
  place?: string;
}

function keptBackup(value: unknown): KeptBackup | undefined {
  const input = value as Record<string, unknown> | null;
  if (!input || typeof input !== "object" || Array.isArray(input) || !text(input.id, ID) || !text(input.sessionId, SESSION) || !text(input.workspace, LOG_ID) || !text(input.owner, LOG_ID)
    || typeof input.title !== "string" || input.title.length > 200 || !Number.isSafeInteger(input.size) || (input.size as number) < 1 || !text(input.sha256, LOG_ID)
    || typeof input.createdAt !== "string" || !Number.isFinite(Date.parse(input.createdAt)) || !text(input.from, LOG_ID)
    || (input.storage !== "host" && input.storage !== "filesystem" && input.storage !== "s3")) return undefined;
  return {
    id: input.id, sessionId: input.sessionId, workspace: input.workspace, owner: input.owner, title: input.title, size: input.size as number, sha256: input.sha256,
    createdAt: input.createdAt, from: input.from, storage: input.storage, ...(input.conversationOnly === true ? { conversationOnly: true as const } : {}),
    ...(input.sealed === true ? { sealed: true as const } : {}), ...(text(input.key, LOG_ID) ? { key: input.key } : {}), ...(text(input.place, LOG_ID) ? { place: input.place } : {}),
  };
}

export const backupDigest = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("base64url");

export const backupKeyId = (key: Uint8Array): string => createHash("sha256").update("pikibun backup key v1\n").update(key).digest("base64url");

export const backupIndexName = (keyId: string): string => `index-${keyId}.json`;

export type KeyHolders = Record<string, string | null>;

const HOLDERS_KEPT = 256;

export function parseKeyHolders(value: unknown): KeyHolders | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > HOLDERS_KEPT || entries.some(([host, key]) => !IDENTITY_KEY.test(host) || (key !== null && !text(key, LOG_ID)))) return undefined;
  return Object.fromEntries(entries) as KeyHolders;
}

function heldBy(hosts: KeyHolders, said: { from: string; device: string; hosts: KeyHolders }): KeyHolders {
  const merged: KeyHolders = { ...hosts };
  for (const [host, key] of Object.entries(said.hosts)) {
    if (host === said.device) continue;
    if (host === said.from || !(host in merged) || (merged[host] === null && key !== null)) merged[host] = key;
  }
  const kept = Object.entries(merged);
  return Object.fromEntries(kept.slice(Math.max(0, kept.length - HOLDERS_KEPT)));
}

const keyBytes = (key: BackupKey): Uint8Array => new Uint8Array(Buffer.from(key.key, "base64url"));

const unkeyed = (backups: readonly KeptBackup[]): KeptBackup[] => backups.map(({ key: _key, place: _place, ...backup }) => backup);

export const storagePlace = (setting: StorageSetting): string => backupDigest(Buffer.from(JSON.stringify(setting.kind === "filesystem" ? [setting.kind, setting.directory]
  : [setting.kind, setting.endpoint ?? "", setting.bucket, setting.region, setting.prefix ?? ""])));

const savedThere = (backups: readonly KeptBackup[], setting: StorageSetting): KeptBackup[] => {
  const place = storagePlace(setting);
  return backups.filter(item => item.storage === setting.kind && !item.key && (item.place ?? place) === place);
};

const backupAad = (id: string): Buffer => Buffer.from(`pikibun backup v1\n${id}`);

export function sealBackup(key: Uint8Array, id: string, bytes: Uint8Array): Uint8Array {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(backupAad(id));
  return new Uint8Array(Buffer.concat([SEALED_MAGIC, nonce, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]));
}

export function openBackup(key: Uint8Array, id: string, sealed: Uint8Array): Uint8Array | undefined {
  const bytes = Buffer.from(sealed);
  const head = SEALED_MAGIC.length + NONCE_BYTES;
  if (bytes.length < head + TAG_BYTES || !bytes.subarray(0, SEALED_MAGIC.length).equals(SEALED_MAGIC)) return undefined;
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(SEALED_MAGIC.length, head));
  decipher.setAAD(backupAad(id));
  decipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
  try { return new Uint8Array(Buffer.concat([decipher.update(bytes.subarray(head, bytes.length - TAG_BYTES)), decipher.final()])); }
  catch { return undefined; }
}

export class HostBackups {
  readonly #folder: string;
  readonly #seal: StateSeal;
  #turn: Promise<unknown> = Promise.resolve();
  #key?: Promise<Uint8Array>;

  constructor(directory: string, private readonly request: typeof fetch = fetch) {
    this.#folder = join(directory, DIRECTORY);
    this.#seal = StateSeal.for(dirname(directory));
  }

  async #ownKey(): Promise<BackupKey | undefined> {
    const path = join(this.#folder, KEY_FILE);
    const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
    if (text === undefined) return undefined;
    const value = JSON.parse(await this.#seal.open(KEY_FILE, text)) as { version?: unknown; key?: unknown; createdAt?: unknown } | null;
    const key = value?.version === 1 && typeof value.key === "string" ? Buffer.from(value.key, "base64url") : undefined;
    if (!key || key.length !== 32) throw new RunnerError(500, `${path} isn't this host's backup key`);
    const madeAt = typeof value!.createdAt === "string" && Number.isFinite(Date.parse(value!.createdAt)) ? new Date(value!.createdAt).toISOString() : new Date(0).toISOString();
    return { key: key.toString("base64url"), madeAt };
  }

  async #otherFile(): Promise<{ keys: BackupKey[]; hosts: KeyHolders }> {
    const text = await readFile(join(this.#folder, OTHER_KEYS_FILE), "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
    if (text === undefined) return { keys: [], hosts: {} };
    try {
      const value = JSON.parse(await this.#seal.open(OTHER_KEYS_FILE, text)) as { keys?: unknown; hosts?: unknown } | null;
      return { keys: parseBackupKeys(value?.keys) ?? [], hosts: parseKeyHolders(value?.hosts ?? {}) ?? {} };
    } catch (error) {
      if (error instanceof SyntaxError) return { keys: [], hosts: {} };
      throw error;
    }
  }

  async #otherKeys(): Promise<BackupKey[]> {
    return (await this.#otherFile()).keys;
  }

  async keys(): Promise<BackupKey[]> {
    const own = await this.#ownKey();
    const others = (await this.#otherKeys()).filter(item => item.key !== own?.key);
    return parseBackupKeys([...(own ? [own] : []), ...others.slice(Math.max(0, others.length - (backupLimits.keys - (own ? 1 : 0))))]) ?? [];
  }

  async ownKeyId(): Promise<string | null> {
    const own = await this.#ownKey();
    return own ? backupKeyId(keyBytes(own)) : null;
  }

  async held(device: string): Promise<{ keys: BackupKey[]; hosts: KeyHolders }> {
    const { hosts } = await this.#otherFile();
    return { keys: await this.keys(), hosts: { ...Object.fromEntries(Object.entries(hosts).filter(([host]) => host !== device)), [device]: await this.ownKeyId() } };
  }

  keep(value: unknown, said?: { from: string; device: string; hosts: KeyHolders }): Promise<BackupKey[]> {
    return this.#serial(async () => {
      const given = parseBackupKeys(value);
      if (!given) throw new RunnerError(400, `Backup keys are at most ${backupLimits.keys}, each 32 bytes and when it was made`);
      const own = await this.#ownKey();
      const { keys: kept, hosts } = await this.#otherFile();
      const known = new Set([...(own ? [own.key] : []), ...kept.map(item => item.key)]);
      const added = given.filter(item => !known.has(item.key));
      const merged = [...kept, ...added].slice(-backupLimits.keys);
      const holders = said ? heldBy(hosts, said) : hosts;
      if (added.length || JSON.stringify(holders) !== JSON.stringify(hosts)) {
        await this.#made();
        await this.#seal.write(join(this.#folder, OTHER_KEYS_FILE), JSON.stringify({ version: 1, keys: merged, hosts: holders }), "replace");
      }
      return merged;
    });
  }

  async #keyFor(backup: KeptBackup): Promise<Uint8Array> {
    if (!backup.key) return this.#backupKey();
    const found = (await this.#otherKeys()).find(item => backupKeyId(keyBytes(item)) === backup.key);
    if (!found) throw new RunnerError(409, "That backup was sealed with another host's backup key, which this host no longer keeps");
    return keyBytes(found);
  }

  async #readIndex(storage: ObjectStorage, key: Uint8Array): Promise<KeptBackup[] | undefined> {
    const name = backupIndexName(backupKeyId(key));
    const stored = await storage.get(name);
    if (!stored) return undefined;
    const bytes = openBackup(key, name, stored);
    if (!bytes) throw new RunnerError(502, "The list of backups saved there doesn't open with the key that sealed it: it was changed where it was saved");
    let value: unknown;
    try { value = JSON.parse(Buffer.from(bytes).toString("utf8")); }
    catch { throw new RunnerError(502, "The list of backups saved there isn't one"); }
    const items = (value as { backups?: unknown } | null)?.backups;
    return unkeyed((Array.isArray(items) ? items : []).flatMap(item => keptBackup(item) ?? []).slice(0, backupLimits.kept));
  }

  async #writeIndex(storage: ObjectStorage, key: Uint8Array, backups: readonly KeptBackup[]): Promise<void> {
    const name = backupIndexName(backupKeyId(key));
    await storage.put(name, sealBackup(key, name, Buffer.from(JSON.stringify({ version: 1, backups: unkeyed(backups) }))));
  }

  #backupKey(): Promise<Uint8Array> {
    this.#key ??= (async () => {
      const path = join(this.#folder, KEY_FILE);
      for (let attempt = 0; attempt < 3; attempt++) {
        const found = await this.#ownKey();
        if (found) return keyBytes(found);
        await this.#made();
        await this.#seal.write(path, JSON.stringify({ version: 1, key: randomBytes(32).toString("base64url"), createdAt: new Date().toISOString() }), "create");
      }
      throw new RunnerError(500, "This host's backup key couldn't be made");
    })();
    this.#key.catch(() => { this.#key = undefined; });
    return this.#key;
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(work, work);
    this.#turn = done.catch(() => {});
    return done;
  }

  async #made(): Promise<void> {
    await mkdir(this.#folder, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(this.#folder, 0o700);
  }

  async #setting(): Promise<StorageSetting | undefined> {
    const text = await readFile(join(this.#folder, STORAGE_FILE), "utf8").catch(() => undefined);
    if (text === undefined) return undefined;
    const opened = await this.#seal.open(STORAGE_FILE, text);
    try { return parseStorageSetting(JSON.parse(opened)) ?? undefined; }
    catch { return undefined; }
  }

  async storage(): Promise<StorageSummary> {
    const setting = await this.#setting();
    if (!setting) return { kind: "host" };
    if (setting.kind === "filesystem") return { ...setting };
    const { accessKeyId: _id, secretAccessKey: _secret, ...shown } = setting;
    return shown;
  }

  setStorage(value: unknown): Promise<StorageSummary> {
    return this.#serial(async () => {
      const setting = parseStorageSetting(value);
      if (setting === undefined) {
        throw new RunnerError(400, "A storage provider is a folder ({\"kind\":\"filesystem\",\"directory\":\"/absolute/path\"}), an S3 bucket ({\"kind\":\"s3\",\"bucket\",\"region\",\"accessKeyId\",\"secretAccessKey\", and \"endpoint\" and \"prefix\" where they are needed}), or null for this host's own state");
      }
      await this.#made();
      if (setting === null) await rm(join(this.#folder, STORAGE_FILE), { force: true });
      else await this.#seal.write(join(this.#folder, STORAGE_FILE), `${JSON.stringify(setting, null, 2)}\n`, "replace");
      return this.storage();
    });
  }

  #open(backup: Pick<KeptBackup, "storage" | "place">, setting: StorageSetting | undefined): ObjectStorage {
    if (backup.storage === "host") return new FilesystemStorage(join(this.#folder, "data"));
    if (!setting || setting.kind !== backup.storage) throw new RunnerError(409, "This host's storage provider isn't the one that backup was saved in");
    if (backup.place !== undefined && backup.place !== storagePlace(setting)) {
      throw new RunnerError(409, `That backup was saved in another ${setting.kind === "filesystem" ? "folder" : "S3 bucket"} than the one set on this host now: set that one again to read it`);
    }
    return setting.kind === "filesystem" ? new FilesystemStorage(setting.directory) : new S3Storage(setting, this.request);
  }

  async list(): Promise<KeptBackup[]> {
    let value: unknown;
    try {
      const read = await readFile(join(this.#folder, INDEX_FILE), "utf8");
      if (read.length > backupLimits.index) return [];
      value = JSON.parse(read);
    } catch { return []; }
    const items = (value as { backups?: unknown } | null)?.backups;
    return (Array.isArray(items) ? items : []).flatMap(item => keptBackup(item) ?? []).slice(0, backupLimits.kept);
  }

  async #save(backups: readonly KeptBackup[]): Promise<void> {
    await this.#made();
    await writePrivate(join(this.#folder, INDEX_FILE), `${JSON.stringify({ version: 1, backups })}\n`, "replace");
  }

  put(meta: Omit<KeptBackup, "id" | "storage" | "size" | "sha256">, bytes: Uint8Array): Promise<KeptBackup> {
    return this.#serial(async () => {
      if (bytes.length < 1 || bytes.length > backupLimits.bytes) throw new RunnerError(422, "That backup is too large for a host to keep");
      const setting = await this.#setting();
      const backup = keptBackup({ ...meta, id: randomBytes(16).toString("base64url"), storage: setting?.kind ?? "host", size: bytes.length, sha256: backupDigest(bytes), sealed: true,
        key: undefined, place: setting ? storagePlace(setting) : undefined });
      if (!backup) throw new RunnerError(400, "That isn't a backup's description");
      const before = await this.list();
      if (before.length >= backupLimits.kept) throw new RunnerError(409, `This host keeps ${backupLimits.kept} backups already: remove some`);
      await this.#made();
      const storage = this.#open(backup, setting);
      const key = await this.#backupKey();
      const after = [backup, ...before];
      await storage.put(`${backup.id}.json`, sealBackup(key, backup.id, bytes));
      if (setting) {
        try { await this.#writeIndex(storage, key, savedThere(after, setting)); }
        catch (error) {
          await storage.delete(`${backup.id}.json`).catch(() => {});
          throw error;
        }
      }
      await this.#save(after);
      return backup;
    });
  }

  async read(id: string): Promise<{ backup: KeptBackup; bytes: Uint8Array } | undefined> {
    const backup = (await this.list()).find(item => item.id === id);
    if (!backup) return undefined;
    const stored = await this.#open(backup, await this.#setting()).get(`${backup.id}.json`);
    if (!stored) throw new RunnerError(410, "That backup is listed, and its file is gone from where it was saved");
    const bytes = backup.sealed ? openBackup(await this.#keyFor(backup), backup.id, stored) : stored;
    if (!bytes) throw new RunnerError(502, `That backup's file doesn't open with ${backup.key ? "the backup key it was brought in with" : "this host's backup key"}: it was changed where it was saved, or another host's`);
    if (bytes.length !== backup.size || backupDigest(bytes) !== backup.sha256) throw new RunnerError(502, "That backup's file isn't the one that was saved");
    return { backup, bytes };
  }

  remove(id: string): Promise<boolean> {
    return this.#serial(async () => {
      const before = await this.list();
      const backup = before.find(item => item.id === id);
      if (!backup) return false;
      const setting = await this.#setting();
      const after = before.filter(item => item.id !== id);
      if (setting && backup.storage === setting.kind && backup.place !== undefined && backup.place !== storagePlace(setting)) {
        await this.#save(after);
        return true;
      }
      const storage = this.#open(backup, setting);
      await storage.delete(`${backup.id}.json`).catch(() => {});
      if (setting && backup.storage !== "host") {
        await (async () => {
          const key = await this.#keyFor(backup);
          const listed = backup.key ? (await this.#readIndex(storage, key))?.filter(item => item.id !== id) : savedThere(after, setting);
          if (listed) await this.#writeIndex(storage, key, listed);
        })().catch(() => {});
      }
      await this.#save(after);
      return true;
    });
  }

  bring(): Promise<{ keys: number; found: number; added: number; refused: number }> {
    return this.#serial(async () => {
      const setting = await this.#setting();
      if (!setting) throw new RunnerError(409, "This host saves backups in its own state: set the folder or the S3 bucket your other host saved them in first");
      const place = storagePlace(setting);
      const storage = this.#open({ storage: setting.kind, place }, setting);
      const own = await this.#ownKey();
      const keys = [...(own ? [{ key: own, own: true }] : []), ...(await this.#otherKeys()).map(key => ({ key, own: false }))];
      const before = await this.list();
      const known = new Set(before.map(item => item.id));
      const added: KeptBackup[] = [];
      let found = 0;
      let refused = 0;
      for (const item of keys) {
        const bytes = keyBytes(item.key);
        let listed: KeptBackup[] | undefined;
        try { listed = await this.#readIndex(storage, bytes); }
        catch (error) {
          if (!(error instanceof RunnerError) || error.status !== 502) throw error;
          refused++;
          continue;
        }
        for (const backup of listed ?? []) {
          found++;
          if (known.has(backup.id) || backup.storage !== setting.kind || before.length + added.length >= backupLimits.kept) continue;
          known.add(backup.id);
          added.push({ ...backup, place, ...(item.own ? {} : { key: backupKeyId(bytes) }) });
        }
      }
      if (added.length) await this.#save([...added, ...before].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt)));
      return { keys: keys.length, found, added: added.length, refused };
    });
  }
}

export type ParcelKind = "move" | "backup" | "restore";

export interface Parcel {
  id: string;
  to: string;
  kind: ParcelKind;
  session: string;
  workspace: string;
  owner: string;
  title: string;
  sha256: string;
  size: number;
  expires: number;
  conversationOnly: boolean;
  grants?: Record<string, string>;
}

export class HostParcels {
  readonly #folder: string;
  readonly #held = new Map<string, Parcel>();
  #cleared = false;

  constructor(directory: string, private readonly now: () => number) {
    this.#folder = join(directory, PARCELS);
  }

  async #sweep(): Promise<void> {
    if (!this.#cleared) {
      this.#cleared = true;
      await rm(this.#folder, { recursive: true, force: true });
    }
    for (const parcel of [...this.#held.values()]) if (parcel.expires <= this.now()) await this.drop(parcel.id);
  }

  async make(meta: Omit<Parcel, "id" | "sha256" | "size" | "expires">, bytes: Uint8Array): Promise<Parcel> {
    if (bytes.length < 1 || bytes.length > backupLimits.bytes) throw new RunnerError(422, "This session is too large to send to another host. Remove files you don't need, or send its conversation only");
    await this.#sweep();
    for (const other of [...this.#held.values()]) if (other.session === meta.session && other.kind === meta.kind) await this.drop(other.id);
    if (this.#held.size >= backupLimits.parcels) throw new RunnerError(429, "This host is sending as many sessions as it does at once: try again in a few minutes");
    const parcel: Parcel = { ...meta, id: randomBytes(16).toString("base64url"), sha256: backupDigest(bytes), size: bytes.length, expires: this.now() + backupLimits.parcelMinutes * 60_000 };
    await mkdir(this.#folder, { recursive: true, mode: 0o700 });
    await writePrivate(join(this.#folder, `${parcel.id}.json`), bytes, "replace");
    this.#held.set(parcel.id, parcel);
    return parcel;
  }

  get(id: string, peer: string): Parcel | undefined {
    const parcel = this.#held.get(id);
    return parcel && parcel.to === peer && parcel.expires > this.now() ? parcel : undefined;
  }

  async bytes(parcel: Parcel): Promise<Uint8Array> {
    const bytes = await readFile(join(this.#folder, `${parcel.id}.json`));
    if (bytes.length !== parcel.size || backupDigest(bytes) !== parcel.sha256) throw new RunnerError(500, "What this host set aside to send isn't what it made");
    return bytes;
  }

  async drop(id: string): Promise<void> {
    this.#held.delete(id);
    await rm(join(this.#folder, `${id}.json`), { force: true });
  }

  async close(): Promise<void> {
    this.#held.clear();
    await rm(this.#folder, { recursive: true, force: true }).catch(() => {});
  }
}
