import { base64url, canonicalJson, fromBase64url, IDENTITY_KEY } from "./identity.js";
import { logKinds, type LogKindName } from "./mesh.js";
import { MeshError } from "./mesh-endpoint.js";
import { normalRecoveryCode, randomBytes, recoverySigner, webKeys, type MeshKeys } from "./mesh-keys.js";
import { logLimits, OPERATION_ID, verifyOperation, type LogEntry } from "./mesh-log.js";
import type { LogStore } from "./mesh-log-store.js";
import { parseKeptPreferences, type KeptPreferences } from "./mesh-preferences.js";
import { judgeUser, userLog, type UserAction, type UserLogState } from "./user-log.js";

export const BACKUP_FORMAT = "pikibun-backup";
export const BACKUP_VERSION = 1;

export const backupLimits = {
  bytes: 64 * 1024 * 1024,
  logs: 4096,
  passphrase: { shortest: 12, longest: 1024 },
  iterations: { made: 600_000, fewest: 100_000, most: 10_000_000 },
  saltBytes: { made: 16, fewest: 16, most: 64 },
  ivBytes: 12,
  keys: 64,
  holders: 256,
  unknown: { fields: 16, bytes: 1024 * 1024 },
} as const;

export interface BackupLog {
  log: string;
  kind: LogKindName;
  entries: unknown[];
}

export interface BackupKey {
  key: string;
  madeAt: string;
}

export interface PersonBackup {
  person: string;
  recoveryCode: string;
  madeAt: string;
  madeBy: string;
  logs: BackupLog[];
  preferences?: KeptPreferences;
  backupKeys?: BackupKey[];
}

export interface KeptBackup {
  workspaces: string[];
  skipped: string[];
}

interface SealedHeader {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number; salt: string };
  cipher: { name: "AES-GCM"; iv: string };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const SEALED_KEYS = ["cipher", "format", "kdf", "sealed", "version"];
const CONTENT_KEYS = ["logs", "madeAt", "madeBy", "person", "recoveryCode", "version"];
const OPTIONAL_KEYS = ["backupKeys", "preferences"];
const BACKUP_KEY = /^[A-Za-z0-9_-]{43}$/;

function owned(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.length));
  copy.set(bytes);
  return copy;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function exactly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const found = Object.keys(value).sort();
  return found.length === keys.length && found.every((key, index) => key === keys[index]);
}

function notBackup(): never {
  throw new MeshError(400, "That isn't a Pikibun backup, or it was cut short");
}

function newer(): never {
  throw new MeshError(400, "That backup was made by a newer Pikibun than this one: update it, then restore");
}

function ignorable(given: Record<string, unknown>, unknown: readonly string[]): boolean {
  if (!unknown.length) return true;
  if (unknown.length > backupLimits.unknown.fields) return false;
  try { return encoder.encode(JSON.stringify(Object.fromEntries(unknown.map(key => [key, given[key]])))).length <= backupLimits.unknown.bytes; }
  catch { return false; }
}

export function parseBackupKeys(value: unknown): BackupKey[] | undefined {
  if (!Array.isArray(value) || value.length > backupLimits.keys) return undefined;
  const seen = new Set<string>();
  const keys: BackupKey[] = [];
  for (const item of value) {
    const input = record(item);
    if (!input || !exactly(input, ["key", "madeAt"]) || typeof input.key !== "string" || !BACKUP_KEY.test(input.key) || fromBase64url(input.key).length !== 32
      || typeof input.madeAt !== "string" || !ISO_TIME.test(input.madeAt)) return undefined;
    if (seen.has(input.key)) continue;
    seen.add(input.key);
    keys.push({ key: input.key, madeAt: input.madeAt });
  }
  return keys;
}

export type KeyHolders = Record<string, string | null>;

export function parseKeyHolders(value: unknown): KeyHolders | undefined {
  const input = record(value);
  if (!input) return undefined;
  const entries = Object.entries(input);
  if (entries.length > backupLimits.holders || entries.some(([host, key]) => !IDENTITY_KEY.test(host) || (key !== null && (typeof key !== "string" || !BACKUP_KEY.test(key))))) return undefined;
  return Object.fromEntries(entries) as KeyHolders;
}

export async function backupKeyIdOf(key: BackupKey): Promise<string> {
  const label = encoder.encode("pikibun backup key v1\n");
  const bytes = fromBase64url(key.key);
  const joined = new Uint8Array(label.length + bytes.length);
  joined.set(label);
  joined.set(bytes, label.length);
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", joined)));
}

export function backupPassphrase(passphrase: string): string {
  const normal = passphrase.normalize("NFC");
  const length = [...normal].length;
  if (length < backupLimits.passphrase.shortest) throw new MeshError(400, `A backup's passphrase is at least ${backupLimits.passphrase.shortest} characters long`);
  if (length > backupLimits.passphrase.longest) throw new MeshError(400, `A backup's passphrase is at most ${backupLimits.passphrase.longest} characters long`);
  return normal;
}

export function groupedRecoveryCode(code: string): string {
  const normal = normalRecoveryCode(code);
  if (!normal) throw new MeshError(400, "That isn't a recovery code: it is 32 letters and digits, in groups of four");
  return normal.match(/.{4}/g)!.join("-");
}

async function sealingKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", owned(encoder.encode(passphrase)), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: owned(salt), iterations }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function sealBackup(backup: PersonBackup, passphrase: string, options: { iterations?: number } = {}): Promise<string> {
  const normal = backupPassphrase(passphrase);
  const iterations = options.iterations ?? backupLimits.iterations.made;
  if (!Number.isInteger(iterations) || iterations < backupLimits.iterations.fewest || iterations > backupLimits.iterations.most) throw new MeshError(400, "That is no number of rounds a backup is sealed with");
  const content = parsePersonBackup({ ...backup, version: BACKUP_VERSION });
  const salt = randomBytes(backupLimits.saltBytes.made);
  const iv = randomBytes(backupLimits.ivBytes);
  const header: SealedHeader = {
    format: BACKUP_FORMAT, version: BACKUP_VERSION,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: base64url(salt) }, cipher: { name: "AES-GCM", iv: base64url(iv) },
  };
  const plain = encoder.encode(canonicalJson({ ...content, version: BACKUP_VERSION }));
  const key = await sealingKey(normal, salt, iterations);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: owned(encoder.encode(canonicalJson(header))) }, key, owned(plain)));
  const text = `${canonicalJson({ ...header, sealed: base64url(sealed) })}\n`;
  if (text.length > backupLimits.bytes) throw new MeshError(413, `That backup would be larger than ${backupLimits.bytes / 1024 / 1024} MiB`);
  return text;
}

function parseHeader(text: string): { header: SealedHeader; salt: Uint8Array<ArrayBuffer>; iv: Uint8Array<ArrayBuffer>; sealed: Uint8Array<ArrayBuffer> } {
  if (text.length > backupLimits.bytes) throw new MeshError(413, `That file is larger than a backup can be (${backupLimits.bytes / 1024 / 1024} MiB)`);
  let value: Record<string, unknown> | undefined;
  try { value = record(JSON.parse(text)); } catch { notBackup(); }
  if (!value || value.format !== BACKUP_FORMAT) notBackup();
  if (value.version !== BACKUP_VERSION) newer();
  if (!exactly(value, SEALED_KEYS) || typeof value.sealed !== "string") notBackup();
  const kdf = record(value.kdf);
  const cipher = record(value.cipher);
  if (!kdf || !exactly(kdf, ["hash", "iterations", "name", "salt"]) || kdf.name !== "PBKDF2" || kdf.hash !== "SHA-256" || typeof kdf.salt !== "string") notBackup();
  if (!cipher || !exactly(cipher, ["iv", "name"]) || cipher.name !== "AES-GCM" || typeof cipher.iv !== "string") notBackup();
  const iterations = kdf.iterations;
  if (typeof iterations !== "number" || !Number.isInteger(iterations) || iterations < backupLimits.iterations.fewest || iterations > backupLimits.iterations.most) notBackup();
  let salt: Uint8Array<ArrayBuffer>;
  let iv: Uint8Array<ArrayBuffer>;
  let sealed: Uint8Array<ArrayBuffer>;
  try { [salt, iv, sealed] = [fromBase64url(kdf.salt), fromBase64url(cipher.iv), fromBase64url(value.sealed)]; } catch { notBackup(); }
  if (salt.length < backupLimits.saltBytes.fewest || salt.length > backupLimits.saltBytes.most || iv.length !== backupLimits.ivBytes || sealed.length <= 16) notBackup();
  return {
    header: { format: BACKUP_FORMAT, version: BACKUP_VERSION, kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: kdf.salt }, cipher: { name: "AES-GCM", iv: cipher.iv } },
    salt, iv, sealed,
  };
}

export function checkBackup(text: string): void {
  parseHeader(text);
}

export function isBackup(text: string): boolean {
  try { checkBackup(text); return true; } catch { return false; }
}

export function parsePersonBackup(value: unknown): PersonBackup {
  const input = record(value);
  const invalid = (): never => { throw new MeshError(400, "That backup's contents aren't what a backup holds"); };
  const given = input ? Object.fromEntries(Object.entries(input).filter(([, item]) => item !== undefined)) : undefined;
  if (!given) invalid();
  if (typeof given!.version === "number" && given!.version > BACKUP_VERSION) newer();
  if (!CONTENT_KEYS.every(key => key in given!) || given!.version !== BACKUP_VERSION) invalid();
  const { person, recoveryCode, madeAt, madeBy, logs } = given!;
  const preferences = given!.preferences === undefined ? undefined : parseKeptPreferences(given!.preferences);
  if (given!.preferences !== undefined && !preferences) invalid();
  const backupKeys = given!.backupKeys === undefined ? undefined : parseBackupKeys(given!.backupKeys);
  if (given!.backupKeys !== undefined && !backupKeys) invalid();
  if (typeof person !== "string" || !OPERATION_ID.test(person) || typeof recoveryCode !== "string" || !normalRecoveryCode(recoveryCode)) invalid();
  if (typeof madeAt !== "string" || !ISO_TIME.test(madeAt) || typeof madeBy !== "string" || !IDENTITY_KEY.test(madeBy)) invalid();
  if (!Array.isArray(logs) || !logs.length || logs.length > backupLimits.logs) invalid();
  const seen = new Set<string>();
  const parsed = (logs as unknown[]).map(item => {
    const log = record(item);
    if (!log || !exactly(log, ["entries", "kind", "log"]) || typeof log.log !== "string" || !OPERATION_ID.test(log.log) || seen.has(log.log)) invalid();
    if (!(logKinds as readonly unknown[]).includes(log!.kind) || !Array.isArray(log!.entries) || !log!.entries.length || log!.entries.length > logLimits.operations) invalid();
    seen.add(log!.log as string);
    return { log: log!.log as string, kind: log!.kind as LogKindName, entries: log!.entries as unknown[] };
  });
  if (!parsed.some(item => item.log === person && item.kind === "user")) invalid();
  if (!ignorable(given!, Object.keys(given!).filter(key => !CONTENT_KEYS.includes(key) && !OPTIONAL_KEYS.includes(key)))) newer();
  return {
    person: person as string, recoveryCode: groupedRecoveryCode(recoveryCode as string), madeAt: madeAt as string, madeBy: madeBy as string, logs: parsed,
    ...(preferences && Object.keys(preferences).length ? { preferences } : {}), ...(backupKeys?.length ? { backupKeys } : {}),
  };
}

export async function openBackup(text: string, passphrase: string): Promise<PersonBackup> {
  const { header, salt, iv, sealed } = parseHeader(text);
  const normal = passphrase.normalize("NFC");
  if (!normal.length || [...normal].length > backupLimits.passphrase.longest) throw new MeshError(403, "That passphrase doesn't open this backup");
  const key = await sealingKey(normal, salt, header.kdf.iterations);
  let plain: Uint8Array;
  try { plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: owned(encoder.encode(canonicalJson(header))) }, key, sealed)); }
  catch { throw new MeshError(403, "That passphrase doesn't open this backup, or the file was changed after it was made"); }
  let value: unknown;
  try { value = JSON.parse(decoder.decode(plain)); } catch { throw new MeshError(400, "That backup's contents aren't what a backup holds"); }
  return parsePersonBackup(value);
}

export async function backupOwner(backup: PersonBackup, keys: MeshKeys = webKeys): Promise<UserLogState> {
  const own = backup.logs.find(item => item.log === backup.person && item.kind === "user")!;
  const entries: LogEntry<UserAction>[] = [];
  for (const value of own.entries) {
    try { entries.push(await verifyOperation(value, userLog)); }
    catch { throw new MeshError(400, "That backup holds an operation of its person's log that isn't valid"); }
  }
  const { state } = judgeUser(backup.person, entries);
  if (!entries.some(entry => entry.id === backup.person)) throw new MeshError(400, "That backup holds its person's log without the operation that founded it");
  if (!state.recovery) throw new MeshError(400, "That backup's person has no recovery code, and a backup is restored by it");
  if ((await recoverySigner(backup.recoveryCode, keys)).device !== state.recovery) throw new MeshError(400, "The recovery code in that backup isn't its person's");
  return state;
}

export async function keepBackup(store: LogStore, backup: PersonBackup, keys: MeshKeys = webKeys): Promise<KeptBackup> {
  await backupOwner(backup, keys);
  const own = backup.logs.find(item => item.log === backup.person && item.kind === "user")!;
  await store.add(own.log, "user", own.entries);
  if (!await store.user(backup.person)) throw new MeshError(400, "That backup's log of its person couldn't be kept");
  const workspaces: string[] = [];
  const skipped: string[] = [];
  for (const kind of logKinds) {
    for (const item of backup.logs) {
      if (item.kind !== kind || item === own) continue;
      try {
        await store.add(item.log, kind, item.entries);
        if (kind === "workspace" && await store.workspace(item.log)) workspaces.push(item.log);
        else if (!await store.kind(item.log)) skipped.push(item.log);
      } catch {
        skipped.push(item.log);
      }
    }
  }
  return { workspaces, skipped };
}
