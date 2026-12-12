import { base64url, canonicalJson, fromBase64url, IDENTITY_KEY } from "./identity.js";

const encoder = new TextEncoder();
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const OPERATION_KEYS = ["log", "actor", "device", "seen", "at", "action"];

export const OPERATION_ID = /^[A-Za-z0-9_-]{43}$/;
export const DEVICE_KEY = IDENTITY_KEY;

export const logLimits = {
  seen: 64,
  operationBytes: 512 * 1024,
  operations: 8192,
} as const;

export interface LogOperation<A> {
  log?: string;
  actor?: string;
  device: string;
  seen: string[];
  at: string;
  action: A;
}

export interface SignedOperation<A> {
  operation: LogOperation<A>;
  signature: string;
}

export interface LogEntry<A> extends SignedOperation<A> {
  id: string;
}

export interface LogKind<A> {
  actor: boolean;
  action(value: unknown, founding: boolean): A;
}

export class LogTooLarge extends Error {
  constructor(readonly operations: number) { super(`A log holds at most ${logLimits.operations} operations before it is handed to a successor`); }
}

function invalid(): never { throw new Error("Invalid operation"); }

export function parseOperation<A>(value: unknown, kind: LogKind<A>): LogOperation<A> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => !OPERATION_KEYS.includes(key)) || OPERATION_KEYS.some(key => key !== "log" && key !== "actor" && !(key in input))) invalid();
  const { log, actor, device, seen, at } = input;
  if (kind.actor ? typeof actor !== "string" || !OPERATION_ID.test(actor) : actor !== undefined) invalid();
  if (typeof device !== "string" || !DEVICE_KEY.test(device) || typeof at !== "string" || !TIMESTAMP.test(at)) invalid();
  if (!Array.isArray(seen) || seen.length > logLimits.seen) invalid();
  const named = seen as unknown[];
  if (named.some((id, index) => typeof id !== "string" || !OPERATION_ID.test(id) || (index > 0 && !((named[index - 1] as string) < id)))) invalid();
  const founding = log === undefined;
  if (founding !== (named.length === 0) || (!founding && (typeof log !== "string" || !OPERATION_ID.test(log)))) invalid();
  const operation: LogOperation<A> = {
    ...(founding ? {} : { log: log as string }), ...(kind.actor ? { actor: actor as string } : {}),
    device, seen: named as string[], at, action: kind.action(input.action, founding),
  };
  if (encoder.encode(canonicalJson(operation)).length > logLimits.operationBytes) invalid();
  return JSON.parse(canonicalJson(operation)) as LogOperation<A>;
}

function message(operation: LogOperation<unknown>): Uint8Array<ArrayBuffer> {
  const encoded = encoder.encode(`pikibun log v1\n${canonicalJson(operation)}`);
  const bytes = new Uint8Array(new ArrayBuffer(encoded.length));
  bytes.set(encoded);
  return bytes;
}

export async function operationId(operation: LogOperation<unknown>): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", message(operation))));
}

async function signedByDevice(signed: SignedOperation<unknown>): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", fromBase64url(signed.operation.device), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, fromBase64url(signed.signature), message(signed.operation));
  } catch {
    return false;
  }
}

export type OperationSigner = CryptoKey | ((message: Uint8Array) => Promise<Uint8Array>);

export async function signOperation<A>(deviceKey: OperationSigner, operation: LogOperation<A>, kind: LogKind<A>): Promise<LogEntry<A>> {
  const checked = parseOperation(operation, kind);
  const signed = typeof deviceKey === "function" ? await deviceKey(message(checked)) : new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, deviceKey, message(checked)));
  const signature = base64url(signed);
  const entry = { id: await operationId(checked), operation: checked, signature };
  if (!await signedByDevice(entry)) throw new Error("The operation names another device than the key that signs it");
  return entry;
}

export async function verifyOperation<A>(value: unknown, kind: LogKind<A>): Promise<LogEntry<A>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => key !== "operation" && key !== "signature" && key !== "id") || typeof input.signature !== "string" || !SIGNATURE.test(input.signature)) invalid();
  const operation = parseOperation(input.operation, kind);
  const signed = { operation, signature: input.signature };
  if (!await signedByDevice(signed)) throw new Error("Invalid signature");
  const id = await operationId(operation);
  if (input.id !== undefined && input.id !== id) invalid();
  return { id, ...signed };
}

export interface LogGraph<A> {
  entries: LogEntry<A>[];
  heights: number[];
  waiting: string[];
  heads: string[];
  index(id: string): number | undefined;
  ancestor(earlier: number, later: number): boolean;
  concurrent(left: number, right: number): boolean;
}

export function buildLogGraph<A>(log: string, given: Iterable<LogEntry<A>>): LogGraph<A> {
  const known = new Map<string, LogEntry<A>>();
  for (const entry of given) if (!known.has(entry.id)) known.set(entry.id, entry);
  const root = known.get(log);
  if (!root || root.operation.log !== undefined) throw new Error("The log's founding operation is missing");
  const children = new Map<string, string[]>();
  const missing = new Map<string, number>();
  for (const entry of known.values()) {
    if (entry.operation.log !== log) continue;
    missing.set(entry.id, entry.operation.seen.length);
    for (const parent of entry.operation.seen) {
      const named = children.get(parent);
      if (named) named.push(entry.id); else children.set(parent, [entry.id]);
    }
  }
  const height = new Map<string, number>([[log, 0]]);
  const queue = [log];
  for (let next = 0; next < queue.length; next++) {
    const id = queue[next]!;
    for (const child of children.get(id) ?? []) {
      height.set(child, Math.max(height.get(child) ?? 0, height.get(id)! + 1));
      const left = missing.get(child)! - 1;
      missing.set(child, left);
      if (left === 0) queue.push(child);
    }
  }
  if (queue.length > logLimits.operations) throw new LogTooLarge(queue.length);
  const accepted = new Set(queue);
  const entries = queue.map(id => known.get(id)!).sort((left, right) => height.get(left.id)! - height.get(right.id)! || (left.id < right.id ? -1 : 1));
  const position = new Map(entries.map((entry, index) => [entry.id, index]));
  const words = Math.ceil(entries.length / 32);
  const ancestors = entries.map(() => new Uint32Array(words));
  const parents = new Set<number>();
  entries.forEach((entry, index) => {
    const mine = ancestors[index]!;
    for (const id of entry.operation.seen) {
      const parent = position.get(id)!;
      parents.add(parent);
      const theirs = ancestors[parent]!;
      for (let word = 0; word < words; word++) mine[word]! |= theirs[word]!;
      mine[parent >>> 5]! |= 1 << (parent & 31);
    }
  });
  const ancestor = (earlier: number, later: number) => (ancestors[later]![earlier >>> 5]! & (1 << (earlier & 31))) !== 0;
  return {
    entries,
    heights: entries.map(entry => height.get(entry.id)!),
    waiting: [...known.keys()].filter(id => !accepted.has(id)).sort(),
    heads: entries.filter((_, index) => !parents.has(index)).map(entry => entry.id).sort(),
    index: id => position.get(id),
    ancestor,
    concurrent: (left, right) => left !== right && !ancestor(left, right) && !ancestor(right, left),
  };
}
