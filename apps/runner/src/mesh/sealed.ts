import { execFile } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { writePrivate } from "../private-file.js";
import { hostProgram, programOnPath, windowsPowerShell } from "../program-path.js";

export const KEYCHAIN_FILE = "keychain.json";
const ENVELOPE = "pikibun-sealed-v1";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const COMMAND_MS = 30_000;
const SERVICE = "pikibun-host";
const ACCOUNT = /^[A-Za-z0-9_-]{22}$/;
const BLOB = /^[A-Za-z0-9+/=]{16,8192}$/;
const POWERSHELL_WSL = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
const SECURITY = "/usr/bin/security";

export const SEALED_FILES: readonly { folder: readonly string[]; name: RegExp }[] = Object.freeze([
  { folder: [], name: /^device\.json$/ },
  { folder: ["mesh"], name: /^(host-token\.json|account\.json|notifications\.json|recovery-[A-Za-z0-9_-]+\.txt)$/ },
  { folder: ["mesh", "backups"], name: /^(storage|key|other-keys)\.json$/ },
  { folder: ["mesh", "credentials"], name: /^[0-9a-f]{16}\.json$/ },
  { folder: ["mesh", "mcp"], name: /^[A-Za-z0-9_-]+\.json$/ },
  { folder: ["mesh", "sources"], name: /^[A-Za-z0-9_-]+\.json$/ },
  { folder: ["mesh", "database"], name: /^[A-Za-z0-9_-]{43}\.json$/ },
  { folder: ["mesh", "database-copies"], name: /^[A-Za-z0-9_-]{43}\.[0-9]{1,20}\.json$/ },
  { folder: ["mesh", "rooms"], name: /^[A-Za-z0-9_-]{43}\.[0-9]{6}\.json$/ },
]);

export function sealedPath(directory: string, path: string): boolean {
  const inside = relative(directory, path);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) return false;
  const parts = inside.split(sep);
  const name = parts.pop()!;
  return SEALED_FILES.some(entry => entry.folder.length === parts.length && entry.folder.every((part, index) => part === parts[index]) && entry.name.test(name));
}

export type KeychainKind = "macos-keychain" | "windows-dpapi" | "secret-service";

export type KeychainRecord =
  | { kind: "macos-keychain"; account: string }
  | { kind: "windows-dpapi"; blob: string }
  | { kind: "secret-service"; account: string };

export interface Keychain {
  kind: KeychainKind;
  name: string;
  available(): Promise<boolean>;
  save(key: Uint8Array): Promise<KeychainRecord>;
  load(record: KeychainRecord): Promise<Uint8Array>;
  forget(record: KeychainRecord): Promise<void>;
}

export const keychainNames: Record<KeychainKind, string> = {
  "macos-keychain": "the macOS keychain",
  "windows-dpapi": "Windows' data protection (DPAPI) for this Windows user",
  "secret-service": "the desktop's Secret Service (GNOME Keyring or KWallet)",
};

export type Run = (program: string, args: readonly string[], input?: string) => Promise<{ code: number; stdout: string; stderr: string }>;

export const run: Run = (program, args, input) => new Promise(resolve => {
  const child = execFile(hostProgram(program), [...args], { timeout: COMMAND_MS, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
    const code = error ? (typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? (error as unknown as { code: number }).code : -1) : 0;
    resolve({ code, stdout: String(stdout), stderr: String(stderr) });
  });
  child.stdin?.on("error", () => {});
  if (input === undefined) child.stdin?.end();
  else child.stdin?.end(input);
});

const decoded = (text: string): Uint8Array | undefined => {
  const trimmed = text.trim();
  if (!/^[A-Za-z0-9+/=]{40,48}$/.test(trimmed)) return undefined;
  const bytes = Buffer.from(trimmed, "base64");
  return bytes.length === KEY_BYTES ? new Uint8Array(bytes) : undefined;
};

const account = (): string => randomBytes(16).toString("base64url");

export function macosKeychain(exec: Run = run): Keychain {
  return {
    kind: "macos-keychain", name: keychainNames["macos-keychain"],
    async available() { return process.platform === "darwin" && (await exec(SECURITY, ["list-keychains"])).code === 0; },
    async save(key) {
      const record = { kind: "macos-keychain" as const, account: account() };
      const done = await exec(SECURITY, ["-i"], `add-generic-password -U -a ${record.account} -s ${SERVICE} -l ${SERVICE}-state-key -w ${Buffer.from(key).toString("base64")}\n`);
      if (done.code !== 0) throw new Error(`The macOS keychain refused to keep the key: ${done.stderr.trim().slice(0, 200)}`);
      return record;
    },
    async load(record) {
      if (record.kind !== "macos-keychain") throw new Error("That key isn't in the macOS keychain");
      const found = await exec(SECURITY, ["find-generic-password", "-a", record.account, "-s", SERVICE, "-w"]);
      const key = found.code === 0 ? decoded(found.stdout) : undefined;
      if (!key) throw new Error(`The macOS keychain didn't give this host's key: unlock the login keychain, or allow Pikibun to read it (${found.stderr.trim().slice(0, 200) || "no answer"})`);
      return key;
    },
    async forget(record) {
      if (record.kind === "macos-keychain") await exec(SECURITY, ["delete-generic-password", "-a", record.account, "-s", SERVICE]);
    },
  };
}

const DPAPI = "Add-Type -AssemblyName System.Security; $in = [Convert]::FromBase64String([Console]::In.ReadLine()); "
  + "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::%s($in, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser))";

export function inWsl(): boolean {
  if (process.platform !== "linux") return false;
  try { return /microsoft/i.test(readFileSync("/proc/version", "utf8")); } catch { return false; }
}

export function powershell(): string | undefined {
  if (process.platform === "win32") return windowsPowerShell();
  if (!inWsl()) return undefined;
  return programOnPath("powershell.exe") ?? (existsSync(POWERSHELL_WSL) ? POWERSHELL_WSL : undefined);
}

export function windowsDpapi(exec: Run = run, program: string | undefined = powershell()): Keychain {
  const call = async (method: "Protect" | "Unprotect", input: string): Promise<string | undefined> => {
    if (!program) return undefined;
    const done = await exec(program, ["-NoProfile", "-NonInteractive", "-Command", DPAPI.replace("%s", method)], `${input}\n`);
    const out = done.stdout.trim();
    return done.code === 0 && BLOB.test(out) ? out : undefined;
  };
  return {
    kind: "windows-dpapi", name: keychainNames["windows-dpapi"],
    async available() { return Boolean(program) && (await call("Protect", Buffer.alloc(KEY_BYTES).toString("base64"))) !== undefined; },
    async save(key) {
      const blob = await call("Protect", Buffer.from(key).toString("base64"));
      if (!blob) throw new Error("Windows' data protection refused to protect the key");
      return { kind: "windows-dpapi", blob };
    },
    async load(record) {
      if (record.kind !== "windows-dpapi") throw new Error("That key isn't protected by Windows' data protection");
      const key = decoded(await call("Unprotect", record.blob) ?? "");
      if (!key) throw new Error("Windows' data protection didn't give this host's key back: it opens only for the Windows user that protected it");
      return key;
    },
    async forget() {},
  };
}

export function secretService(exec: Run = run): Keychain {
  return {
    kind: "secret-service", name: keychainNames["secret-service"],
    async available() {
      if (process.platform !== "linux") return false;
      const probe = await exec("secret-tool", ["lookup", "service", SERVICE, "account", "probe"]);
      return (probe.code === 0 || probe.code === 1) && !probe.stderr.trim();
    },
    async save(key) {
      const record = { kind: "secret-service" as const, account: account() };
      const done = await exec("secret-tool", ["store", "--label=Pikibun host state key", "service", SERVICE, "account", record.account], Buffer.from(key).toString("base64"));
      if (done.code !== 0) throw new Error(`The Secret Service refused to keep the key: ${done.stderr.trim().slice(0, 200)}`);
      return record;
    },
    async load(record) {
      if (record.kind !== "secret-service") throw new Error("That key isn't in the Secret Service");
      const found = await exec("secret-tool", ["lookup", "service", SERVICE, "account", record.account]);
      const key = found.code === 0 ? decoded(found.stdout) : undefined;
      if (!key) throw new Error(`The Secret Service didn't give this host's key: unlock the keyring of the user this host runs as (${found.stderr.trim().slice(0, 200) || "no answer"})`);
      return key;
    },
    async forget(record) {
      if (record.kind === "secret-service") await exec("secret-tool", ["clear", "service", SERVICE, "account", record.account]);
    },
  };
}

export async function systemKeychain(exec: Run = run): Promise<Keychain | undefined> {
  const candidates = process.platform === "darwin" ? [macosKeychain(exec)] : process.platform === "win32" ? [windowsDpapi(exec)]
    : process.platform === "linux" ? [windowsDpapi(exec), secretService(exec)] : [];
  for (const candidate of candidates) if (await candidate.available().catch(() => false)) return candidate;
  return undefined;
}

export function keychainFor(kind: KeychainKind, exec: Run = run): Keychain {
  return kind === "macos-keychain" ? macosKeychain(exec) : kind === "windows-dpapi" ? windowsDpapi(exec) : secretService(exec);
}

let keychains: (kind: KeychainKind) => Keychain = kind => keychainFor(kind);

export function keychainOf(kind: KeychainKind): Keychain {
  return keychains(kind);
}

export function useKeychains(factory: (kind: KeychainKind) => Keychain): (kind: KeychainKind) => Keychain {
  const before = keychains;
  keychains = factory;
  return before;
}

function parseRecord(value: unknown): KeychainRecord | undefined {
  const input = value as Record<string, unknown> | null;
  if (!input || typeof input !== "object" || input.version !== 1) return undefined;
  if ((input.kind === "macos-keychain" || input.kind === "secret-service") && typeof input.account === "string" && ACCOUNT.test(input.account)) return { kind: input.kind, account: input.account };
  if (input.kind === "windows-dpapi" && typeof input.blob === "string" && BLOB.test(input.blob)) return { kind: "windows-dpapi", blob: input.blob };
  return undefined;
}

interface Envelope { sealed: typeof ENVELOPE; nonce: string; data: string }

const envelopeOf = (text: string): Envelope | undefined => {
  if (!text.startsWith(`{"sealed":"${ENVELOPE}"`)) return undefined;
  try {
    const value = JSON.parse(text) as Partial<Envelope>;
    return value.sealed === ENVELOPE && typeof value.nonce === "string" && typeof value.data === "string" ? value as Envelope : undefined;
  } catch { return undefined; }
};

export const isSealed = (text: string): boolean => envelopeOf(text) !== undefined;

export class StateSeal {
  static readonly #seals = new Map<string, StateSeal>();
  readonly #directory: string;
  #key?: { record: string; key: Promise<Uint8Array> };

  private constructor(directory: string, private readonly keychain: (kind: KeychainKind) => Keychain) {
    this.#directory = directory;
  }

  static for(directory: string, keychain?: (kind: KeychainKind) => Keychain): StateSeal {
    if (keychain) return new StateSeal(directory, keychain);
    const known = StateSeal.#seals.get(directory);
    if (known) return known;
    const made = new StateSeal(directory, kind => keychains(kind));
    StateSeal.#seals.set(directory, made);
    return made;
  }

  static forget(directory: string): void {
    StateSeal.#seals.delete(directory);
  }

  get directory(): string { return this.#directory; }

  async record(): Promise<KeychainRecord | undefined> {
    let text: string;
    try { text = await readFile(join(this.#directory, KEYCHAIN_FILE), "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    const record = parseRecord(JSON.parse(text));
    if (!record) throw new Error(`${join(this.#directory, KEYCHAIN_FILE)} isn't a record of where this host's key is kept`);
    return record;
  }

  async #keyOf(record: KeychainRecord): Promise<Uint8Array> {
    const named = JSON.stringify(record);
    if (this.#key?.record !== named) {
      const key = this.keychain(record.kind).load(record);
      this.#key = { record: named, key };
      key.catch(() => { if (this.#key?.key === key) this.#key = undefined; });
    }
    return this.#key.key;
  }

  async seal(path: string, text: string): Promise<string> {
    const record = await this.record();
    if (!record) return text;
    if (!sealedPath(this.#directory, path)) throw new Error(`${path} isn't in the list of files this host seals (SEALED_FILES), so "keychain off" wouldn't open it again`);
    return sealWith(await this.#keyOf(record), basename(path), text);
  }

  async open(name: string, text: string): Promise<string> {
    const envelope = envelopeOf(text);
    if (!envelope) return text;
    const record = await this.record();
    if (!record) throw new Error(`This host's ${name} is sealed, and ${KEYCHAIN_FILE}, which says where its key is kept, is gone`);
    return openWith(await this.#keyOf(record), name, envelope);
  }

  async read(path: string): Promise<string> {
    return this.open(basename(path), await readFile(path, "utf8"));
  }

  async write(path: string, text: string, mode: "create" | "replace"): Promise<boolean> {
    return writePrivate(path, await this.seal(path, text), mode, true);
  }
}

const aad = (name: string): Buffer => Buffer.from(`${ENVELOPE}\n${name}`);

export function sealWith(key: Uint8Array, name: string, text: string): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad(name));
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return JSON.stringify({ sealed: ENVELOPE, nonce: nonce.toString("base64url"), data: data.toString("base64url") });
}

function openWith(key: Uint8Array, name: string, envelope: Envelope): string {
  const nonce = Buffer.from(envelope.nonce, "base64url");
  const data = Buffer.from(envelope.data, "base64url");
  if (nonce.length !== NONCE_BYTES || data.length < TAG_BYTES) throw new Error(`This host's sealed ${name} is damaged`);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(aad(name));
  decipher.setAuthTag(data.subarray(data.length - TAG_BYTES));
  try { return Buffer.concat([decipher.update(data.subarray(0, data.length - TAG_BYTES)), decipher.final()]).toString("utf8"); }
  catch { throw new Error(`This host's sealed ${name} doesn't open with the key ${KEYCHAIN_FILE} names: it was changed, or sealed by another key`); }
}

async function listed(folder: string, pattern: RegExp): Promise<string[]> {
  try { return (await readdir(folder)).filter(name => pattern.test(name)).map(name => join(folder, name)); }
  catch { return []; }
}

export async function sealedFiles(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of SEALED_FILES) found.push(...await listed(join(directory, ...entry.folder), entry.name));
  const kept: string[] = [];
  for (const path of found) if (await lstat(path).then(stat => stat.isFile(), () => false)) kept.push(path);
  return kept;
}

export async function sealState(directory: string, keychain: Keychain): Promise<{ sealed: number; kept: KeychainKind; resumed: boolean }> {
  const known = await StateSeal.for(directory, () => keychain).record();
  let key: Uint8Array;
  let kind: KeychainKind;
  if (known) {
    kind = known.kind;
    key = await (known.kind === keychain.kind ? keychain : keychains(known.kind)).load(known);
  } else {
    key = new Uint8Array(randomBytes(KEY_BYTES));
    const record = await keychain.save(key);
    const back = await keychain.load(record).catch(() => undefined);
    if (!back || Buffer.compare(Buffer.from(back), Buffer.from(key)) !== 0) {
      await keychain.forget(record).catch(() => {});
      throw new Error(`${keychain.name} didn't give back the key it was given, so nothing was sealed`);
    }
    await writePrivate(join(directory, KEYCHAIN_FILE), `${JSON.stringify({ version: 1, ...record, at: new Date().toISOString() }, null, 2)}\n`, "replace");
    kind = record.kind;
  }
  let sealed = 0;
  for (const path of await sealedFiles(directory)) {
    const text = await readFile(path, "utf8");
    if (isSealed(text)) continue;
    await writePrivate(path, sealWith(key, basename(path), text), "replace", true);
    sealed++;
  }
  StateSeal.forget(directory);
  return { sealed, kept: kind, resumed: known !== undefined };
}

export async function unsealState(directory: string, keychain: (kind: KeychainKind) => Keychain = kind => keychains(kind)): Promise<{ opened: number }> {
  const seal = StateSeal.for(directory, keychain);
  const record = await seal.record();
  if (!record) throw new Error("This host's secrets aren't sealed");
  const files = await sealedFiles(directory);
  const plain = new Map<string, string>();
  for (const path of files) plain.set(path, await seal.read(path));
  for (const [path, text] of plain) await writePrivate(path, text, "replace", true);
  await rm(join(directory, KEYCHAIN_FILE), { force: true });
  await keychain(record.kind).forget(record).catch(() => {});
  StateSeal.forget(directory);
  return { opened: plain.size };
}
