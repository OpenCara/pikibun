type Expected = RegExp | ((error: unknown) => boolean) | (new (...args: never[]) => unknown);

export class AssertionError extends Error {}

function shown(value: unknown): string {
  try { return JSON.stringify(value, (_key, item: unknown) => item === undefined ? "<undefined>" : item instanceof Set ? [...item] : item instanceof Map ? [...item] : item)?.slice(0, 600) ?? String(value); }
  catch { return String(value); }
}

function fail(message: string | undefined, fallback: string): never {
  throw new AssertionError(message ? `${message} (${fallback})` : fallback);
}

function same(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  if (Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) return false;
  if (Array.isArray(left)) {
    const other = right as unknown[];
    return left.length === other.length && left.every((item, index) => same(item, other[index]));
  }
  if (left instanceof Set) {
    const other = right as Set<unknown>;
    return left.size === other.size && [...left].every(item => other.has(item));
  }
  if (left instanceof Map) {
    const other = right as Map<unknown, unknown>;
    return left.size === other.size && [...left].every(([key, item]) => other.has(key) && same(item, other.get(key)));
  }
  if (ArrayBuffer.isView(left)) {
    const [mine, theirs] = [left as Uint8Array, right as Uint8Array];
    return mine.length === theirs.length && mine.every((item, index) => item === theirs[index]);
  }
  const [mine, theirs] = [left as Record<string, unknown>, right as Record<string, unknown>];
  const keys = Object.keys(mine);
  return keys.length === Object.keys(theirs).length && keys.every(key => Object.hasOwn(theirs, key) && same(mine[key], theirs[key]));
}

function matches(error: unknown, expected: Expected | undefined): boolean {
  if (!expected) return true;
  if (expected instanceof RegExp) return expected.test(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  if (expected.prototype !== undefined && error instanceof expected) return true;
  if (Object.prototype.isPrototypeOf.call(Error, expected)) return false;
  return (expected as (error: unknown) => boolean)(error) === true;
}

function ok(value: unknown, message?: string): asserts value {
  if (!value) fail(message, `${shown(value)} isn't truthy`);
}

function equal(actual: unknown, expected: unknown, message?: string): void {
  if (!Object.is(actual, expected)) fail(message, `${shown(actual)} isn't ${shown(expected)}`);
}

function notEqual(actual: unknown, expected: unknown, message?: string): void {
  if (Object.is(actual, expected)) fail(message, `${shown(actual)} is ${shown(expected)}`);
}

function deepEqual(actual: unknown, expected: unknown, message?: string): void {
  if (!same(actual, expected)) fail(message, `${shown(actual)} doesn't equal ${shown(expected)}`);
}

function match(actual: string, expected: RegExp, message?: string): void {
  if (!expected.test(actual)) fail(message, `${shown(actual)} doesn't match ${expected}`);
}

function throws(work: () => unknown, expected?: Expected | string, message?: string): void {
  const [wanted, said] = typeof expected === "string" ? [undefined, expected] : [expected, message];
  let thrown: unknown;
  try { work(); } catch (error) { thrown = error ?? new Error("Threw nothing"); }
  if (thrown === undefined) fail(said, "Nothing was thrown");
  if (!matches(thrown, wanted)) fail(said, `What was thrown doesn't fit: ${thrown instanceof Error ? thrown.message : shown(thrown)}`);
}

async function rejects(work: Promise<unknown> | (() => Promise<unknown>), expected?: Expected | string, message?: string): Promise<void> {
  const [wanted, said] = typeof expected === "string" ? [undefined, expected] : [expected, message];
  let thrown: unknown;
  try { await (typeof work === "function" ? work() : work); } catch (error) { thrown = error ?? new Error("Rejected with nothing"); }
  if (thrown === undefined) fail(said, "Nothing was rejected");
  if (!matches(thrown, wanted)) fail(said, `The rejection doesn't fit: ${thrown instanceof Error ? thrown.message : shown(thrown)}`);
}

interface Assert {
  (value: unknown, message?: string): asserts value;
  ok(value: unknown, message?: string): asserts value;
  equal(actual: unknown, expected: unknown, message?: string): void;
  notEqual(actual: unknown, expected: unknown, message?: string): void;
  deepEqual(actual: unknown, expected: unknown, message?: string): void;
  match(actual: string, expected: RegExp, message?: string): void;
  throws(work: () => unknown, expected?: Expected | string, message?: string): void;
  rejects(work: Promise<unknown> | (() => Promise<unknown>), expected?: Expected | string, message?: string): Promise<void>;
}

const assert: Assert = Object.assign(ok, { ok, equal, notEqual, deepEqual, match, throws, rejects });

export default assert;
