import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostBackups } from "../apps/runner/src/mesh/backups.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { decodeMeshCode, type MeshCode } from "../packages/shared/src/mesh.js";
import { base64url, canonicalJson } from "../packages/shared/src/identity.js";
import { backupLimits, isBackup, openBackup, parsePersonBackup, sealBackup, type PersonBackup } from "../packages/shared/src/mesh-backup.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { newRecoveryCode } from "../packages/shared/src/mesh-keys.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const bounded = { timeout: 120_000 };
const PASSPHRASE = "correct horse battery staple";
const FEWEST = backupLimits.iterations.fewest;

setTimeout(() => { process.stderr.write("tests/mesh-backup.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-backup.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function made(): Promise<{ directory: string; remove: () => Promise<void> }> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-backup-")));
  await chmod(directory, 0o700);
  return { directory, remove: () => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) };
}

async function temporary(t: TestContext): Promise<string> {
  const { directory, remove } = await made();
  t.after(remove);
  return directory;
}

async function host(t: TestContext, name: string, background = true): Promise<HostMesh & { directory: string }> {
  const { directory, remove } = await made();
  const mesh = await HostMesh.start(directory, { ...loopback, syncMs: 3_600_000, name, background }).catch(async (error: unknown) => {
    await remove();
    throw error;
  });
  let closing: Promise<void> | undefined;
  const close = mesh.close.bind(mesh);
  mesh.close = () => {
    closing ??= close();
    return closing;
  };
  t.after(async () => {
    await mesh.close();
    await remove();
  });
  return Object.assign(mesh, { directory });
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  for (let attempt = 0; attempt < 300; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const refused = (status: number, text?: RegExp) => (error: unknown) => error instanceof MeshError && error.status === status && (!text || text.test(error.message));

const invitation = (code: string) => decodeMeshCode(code) as Extract<MeshCode, { kind: "join" }>;

function fabricated(): PersonBackup {
  const person = "P".repeat(43);
  return { person, recoveryCode: newRecoveryCode(), madeAt: "2026-12-03T00:00:00.000Z", madeBy: "D".repeat(43), logs: [{ log: person, kind: "user", entries: [{ any: "thing" }] }] };
}

async function sealedAs(contents: Record<string, unknown>): Promise<string> {
  const encoder = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const header = { format: "pikibun-backup", version: 1, kdf: { name: "PBKDF2", hash: "SHA-256", iterations: FEWEST, salt: base64url(salt) }, cipher: { name: "AES-GCM", iv: base64url(iv) } };
  const material = await crypto.subtle.importKey("raw", encoder.encode(PASSPHRASE), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: FEWEST }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(canonicalJson(header)) }, key, encoder.encode(JSON.stringify(contents)));
  return `${canonicalJson({ ...header, sealed: base64url(new Uint8Array(sealed)) })}\n`;
}

test("a backup is sealed with a passphrase: nothing of it shows, and any change to it or a wrong passphrase opens nothing", bounded, async () => {
  const made = fabricated();
  const sealed = await sealBackup(made, PASSPHRASE, { iterations: FEWEST });
  assert.ok(isBackup(sealed));
  assert.ok(!sealed.includes(made.person) && !sealed.includes(made.recoveryCode) && !sealed.includes(made.madeBy), "the file says nothing of whose it is");
  const outer = JSON.parse(sealed) as Record<string, unknown>;
  assert.deepEqual(Object.keys(outer).sort(), ["cipher", "format", "kdf", "sealed", "version"]);
  assert.deepEqual([outer.format, outer.version, (outer.kdf as { iterations: number }).iterations], ["pikibun-backup", 1, FEWEST]);
  assert.deepEqual(await openBackup(sealed, PASSPHRASE), made);
  assert.deepEqual(await openBackup(sealed, PASSPHRASE.normalize("NFD")), made, "the passphrase is compared as Unicode text, not as the bytes typed");
  assert.notEqual(await sealBackup(made, PASSPHRASE, { iterations: FEWEST }), sealed, "each seal has a salt and a nonce of its own");

  await assert.rejects(openBackup(sealed, "not the passphrase at all"), refused(403, /doesn't open/));
  await assert.rejects(openBackup(sealed, ""), refused(403));
  const changed = (change: (value: Record<string, Record<string, unknown>>) => void) => {
    const value = JSON.parse(sealed) as Record<string, Record<string, unknown>>;
    change(value);
    return JSON.stringify(value);
  };
  await assert.rejects(openBackup(changed(value => { value.kdf!.iterations = FEWEST + 1; }), PASSPHRASE), refused(403), "the header is sealed with the contents");
  const flipped = (outer.sealed as string).startsWith("A") ? `B${(outer.sealed as string).slice(1)}` : `A${(outer.sealed as string).slice(1)}`;
  await assert.rejects(openBackup(changed(value => { (value as Record<string, unknown>).sealed = flipped; }), PASSPHRASE), refused(403));
  await assert.rejects(openBackup(changed(value => { value.kdf!.iterations = 1000; }), PASSPHRASE), refused(400, /isn't a Pikibun backup/), "too few rounds is no backup");
  await assert.rejects(openBackup(changed(value => { value.kdf!.iterations = 1e9; }), PASSPHRASE), refused(400), "and too many is no backup either: opening one would never end");
  await assert.rejects(openBackup(changed(value => { value.cipher!.iv = "AAAA"; }), PASSPHRASE), refused(400));
  await assert.rejects(openBackup(changed(value => { (value as Record<string, unknown>).more = 1; }), PASSPHRASE), refused(400));
  await assert.rejects(openBackup(JSON.stringify({ format: "pikibun-backup", version: 2 }), PASSPHRASE), refused(400, /newer Pikibun/));
  await assert.rejects(openBackup("nonsense", PASSPHRASE), refused(400, /isn't a Pikibun backup/));
  await assert.rejects(openBackup(sealed.slice(0, sealed.length / 2), PASSPHRASE), refused(400));
  assert.ok(!isBackup("{}") && !isBackup(sealed.slice(0, 100)));

  await assert.rejects(sealBackup(made, "too short"), refused(400, /at least 12 characters/));
  await assert.rejects(sealBackup(made, PASSPHRASE, { iterations: 10 }), refused(400));
  await assert.rejects(sealBackup({ ...made, recoveryCode: "nope" }, PASSPHRASE, { iterations: FEWEST }), refused(400));
  await assert.rejects(sealBackup({ ...made, logs: [] }, PASSPHRASE, { iterations: FEWEST }), refused(400));
  await assert.rejects(sealBackup({ ...made, logs: [{ log: "W".repeat(43), kind: "workspace", entries: [{}] }] }, PASSPHRASE, { iterations: FEWEST }), refused(400), "a backup holds its person's log");
  const newer = /^That backup was made by a newer Pikibun than this one: update it, then restore$/;
  assert.deepEqual(await openBackup(await sealedAs({ ...made, version: 1, addedLater: { any: ["thing"] }, andThis: true }), PASSPHRASE), made, "fields a newer Pikibun added are ignored (#775)");
  const later = (count: number, size: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`later${index}`, "x".repeat(size)]));
  assert.deepEqual(parsePersonBackup({ ...made, version: 1, ...later(backupLimits.unknown.fields, 1000) }), made, "up to 16 of them");
  assert.deepEqual(parsePersonBackup({ ...made, version: 1, ...later(2, backupLimits.unknown.bytes / 2 - 64) }), made, "of up to 1 MiB together");
  assert.throws(() => parsePersonBackup({ ...made, version: 1, ...later(backupLimits.unknown.fields + 1, 1) }), refused(400, newer), "more of them says to update");
  assert.throws(() => parsePersonBackup({ ...made, version: 1, ...later(2, backupLimits.unknown.bytes / 2) }), refused(400, newer), "and so do larger ones");
  await assert.rejects(openBackup(await sealedAs({ ...made, version: 2 }), PASSPHRASE), refused(400, newer), "a newer version inside the seal says to update");
  await assert.rejects(openBackup(await sealedAs({ version: 2, whatever: "it holds" }), PASSPHRASE), refused(400, newer), "whatever else it holds");
  for (const key of ["person", "recoveryCode", "madeAt", "madeBy", "logs", "version"]) {
    const without: Record<string, unknown> = { ...made, version: 1, addedLater: true };
    delete without[key];
    assert.throws(() => parsePersonBackup(without), refused(400, /aren't what a backup holds/), `the required fields are still required: ${key}`);
  }
  for (const wrong of [{ person: 42 }, { madeAt: "yesterday" }, { logs: [] }, { version: 0 }, { version: "2" }, { backupKeys: "keys" }, { preferences: "dark" }]) {
    assert.throws(() => parsePersonBackup({ ...made, version: 1, addedLater: true, ...wrong }), refused(400, /aren't what a backup holds/), `and checked as strictly: ${JSON.stringify(wrong)}`);
    assert.throws(() => parsePersonBackup({ ...made, version: 1, ...later(backupLimits.unknown.fields + 1, 1), ...wrong }), refused(400, /aren't what a backup holds/), `a broken one isn't newer for its added fields: ${JSON.stringify(wrong)}`);
  }
  assert.throws(() => parsePersonBackup({ ...made, version: 1, logs: [{ ...made.logs[0], addedLater: true }] }), refused(400, /aren't what a backup holds/), "only fields at the top of the contents are ignored");
  const backupKeys = [{ key: Buffer.alloc(32, 1).toString("base64url"), madeAt: "2026-12-01T10:00:00.000Z" }, { key: Buffer.alloc(32, 2).toString("base64url"), madeAt: "2026-12-02T10:00:00.000Z" }];
  const withKeys = await sealBackup({ ...made, backupKeys }, PASSPHRASE, { iterations: FEWEST });
  assert.ok(!withKeys.includes(backupKeys[0]!.key), "the backup keys of a person's hosts are sealed with the rest");
  assert.deepEqual((await openBackup(withKeys, PASSPHRASE)).backupKeys, backupKeys);
  assert.deepEqual(parsePersonBackup({ ...made, version: 1, backupKeys: [...backupKeys, backupKeys[0]] }).backupKeys, backupKeys, "each key once");
  assert.equal(parsePersonBackup({ ...made, version: 1, backupKeys: [] }).backupKeys, undefined);
  for (const invalid of [[{ key: "short", madeAt: backupKeys[0]!.madeAt }], [{ ...backupKeys[0], more: 1 }], [{ key: backupKeys[0]!.key, madeAt: "yesterday" }], "keys",
    Array.from({ length: backupLimits.keys + 1 }, (_, index) => ({ key: Buffer.alloc(32, index).toString("base64url"), madeAt: backupKeys[0]!.madeAt }))]) {
    assert.throws(() => parsePersonBackup({ ...made, version: 1, backupKeys: invalid }), refused(400), JSON.stringify(invalid).slice(0, 80));
  }
  assert.equal(parsePersonBackup({ ...made, version: 1, recoveryCode: made.recoveryCode.toLowerCase().replaceAll("-", " ") }).recoveryCode, made.recoveryCode);
});

test("a backup restores its person on a new host with no other device of theirs running, with their workspaces, and tells the members' hosts", bounded, async t => {
  const laptop = await host(t, "Laptop", false);
  await laptop.logs.set("name", "Fay");
  const ws = await laptop.logs.foundWorkspace("Team");
  const cy = await host(t, "Cy's box", false);
  await cy.logs.join(invitation(await laptop.logs.inviteCode(ws, "member")));
  await until(() => laptop.logs.members(ws), found => found.length === 2, "Cy joining");
  const solo = await host(t, "Stranger", false);
  await solo.logs.foundWorkspace("Not Fay's");

  const code = await laptop.logs.savedRecovery();
  assert.ok(code);
  await assert.rejects(laptop.logs.backup(newRecoveryCode()), refused(403, /isn't your recovery code/));
  const made = await laptop.logs.backup();
  assert.equal(made.person, laptop.person);
  assert.equal(made.recoveryCode, code);
  assert.equal(made.madeBy, laptop.device);
  assert.deepEqual(made.logs.map(item => [item.log, item.kind]), [[laptop.person, "user"], [cy.person, "user"], [ws, "workspace"]], "its person's log first, then their workspaces' members', then the workspaces");
  assert.deepEqual(made.logs[2]!.entries.length, (await laptop.logs.store.ids(ws)).length);
  assert.equal(await laptop.logs.forgetRecovery(), true);
  await assert.rejects(laptop.logs.backup(), refused(409, /keeps no copy of your recovery code/));
  assert.equal((await laptop.logs.backup(code.toLowerCase())).recoveryCode, code, "a recovery code typed in another case is the same code");
  const sealed = await sealBackup(made, PASSPHRASE, { iterations: FEWEST });
  await laptop.close();

  const spare = await host(t, "Spare", false);
  const before = spare.person;
  await assert.rejects(spare.logs.restore({ ...made, recoveryCode: newRecoveryCode() }), refused(400, /isn't its person's/));
  assert.equal(await spare.logs.store.kind(laptop.person), undefined, "a backup whose code isn't its person's leaves nothing behind");
  const restored = await spare.logs.restore(await openBackup(sealed, PASSPHRASE));
  assert.deepEqual([restored.person, restored.workspaces, restored.skipped], [laptop.person, [ws], []]);
  assert.deepEqual([restored.told.peers, restored.told.reached], [2, 1], "it told the hosts it knows of: the laptop, which is off, and Cy's");
  assert.notEqual(before, laptop.person);
  assert.deepEqual([await spare.logs.store.kind(before), await spare.logs.savedRecovery(before)], [undefined, undefined], "the identity the new host made for itself, which nothing else had, is dropped with its code");
  const { state } = await spare.logs.me();
  assert.deepEqual(state.devices.map(device => [device.name, device.kind]), [["Laptop", "host"], ["Spare", "host"]]);
  assert.deepEqual((await spare.logs.workspaces()).map(item => [item.id, item.name, item.role, item.members]), [[ws, "Team", "owner", 2]]);
  assert.equal(await spare.logs.savedRecovery(), undefined, "the recovery code in a backup isn't saved where it is restored");
  await until(() => cy.logs.store.user(laptop.person), found => found?.devices.length === 2, "Cy's host hearing of the device the backup enrolled");

  await spare.logs.rename(ws, "Team, restored");
  await until(() => cy.logs.workspaces(), found => found[0]?.name === "Team, restored", "what the restored device signs counting on Cy's host");
  const again = await spare.logs.restore(await openBackup(sealed, PASSPHRASE));
  assert.deepEqual([again.person, again.workspaces], [laptop.person, [ws]], "restoring onto a device the backup's person already has changes nothing");
  assert.equal((await spare.logs.me()).state.devices.length, 2);

  const soloBefore = solo.person;
  assert.equal((await solo.logs.restore(await openBackup(sealed, PASSPHRASE))).person, laptop.person);
  assert.equal(await solo.logs.store.kind(soloBefore), "user", "an identity that founded a workspace is kept");
  assert.ok(await solo.logs.savedRecovery(soloBefore));
});

test("the command line writes a backup and restores it, onto a host that isn't running and onto one that is", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const ws = await laptop.logs.foundWorkspace("Team");
  const files = await temporary(t);
  const file = join(files, "fay.pikibun-backup");
  let given = `${PASSPHRASE}\n`;
  const run = async (directory: string, ...args: string[]) => {
    let output = "";
    await meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { output += text; }, 20_000, () => Promise.resolve(given));
    return output;
  };

  const wrote = await run(laptop.directory, "backup", file);
  assert.match(wrote, new RegExp(`^Wrote a backup of person ${laptop.person} to ${file.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}, sealed with your passphrase\\.\\n`));
  assert.match(wrote, /the logs of 1 workspace and of 0 other members of them/);
  assert.match(wrote, /still keeps your recovery code/);
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  const code = await laptop.logs.savedRecovery();
  assert.ok(code && !(await readFile(file, "utf8")).includes(code));
  await run(laptop.directory, "recovery", "--forget");
  await assert.rejects(run(laptop.directory, "backup", file), /keeps no copy of your recovery code: give it/);
  const warned: string[] = [];
  const stderr = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array) => { warned.push(String(chunk)); return true; }) as typeof process.stderr.write;
  try { assert.doesNotMatch(await run(laptop.directory, "backup", file, "--recovery-code", code), /still keeps/); }
  finally { process.stderr.write = stderr; }
  assert.match(warned.join(""), /a recovery code given on the command line shows in the list of processes and in your shell's history: next time give --recovery-code - to be asked for it, or --recovery-code-file FILE/,
    "a code given as an argument still works, with a warning (finding 117 of #654)");
  const codeFile = join(files, "recovery.txt");
  await writeFile(codeFile, `${code}\n`, { mode: 0o600 });
  assert.match(await run(laptop.directory, "backup", file, "--recovery-code-file", codeFile), /^Wrote a backup/, "the code is read from a file");
  assert.deepEqual(await openBackup(await readFile(file, "utf8"), PASSPHRASE).then(opened => [opened.person, opened.recoveryCode]), [laptop.person, code]);
  const sealedWith = join(files, "sealed-with.txt");
  await writeFile(sealedWith, `${PASSPHRASE}\n`, { mode: 0o600 });
  given = `${code}\n`;
  assert.match(await run(laptop.directory, "backup", file, "--recovery-code", "-", "--passphrase-file", sealedWith), /^Wrote a backup/, "or from standard input, with - for the code");
  await assert.rejects(run(laptop.directory, "backup", file, "--recovery-code", "-"), /Standard input gives the passphrase here: give the recovery code with --recovery-code-file FILE/);
  await assert.rejects(run(laptop.directory, "backup", file, "--recovery-code", code, "--recovery-code-file", codeFile), /not both/);
  await writeFile(codeFile, "\n");
  await assert.rejects(run(laptop.directory, "backup", file, "--recovery-code-file", codeFile), /That recovery code is empty/);
  await assert.rejects(run(laptop.directory, "backup", file, "--recovery-code-file", join(files, "absent")), /isn't a file that holds a recovery code/);
  given = "short\n";
  await assert.rejects(run(laptop.directory, "backup", file, "--recovery-code", code), /at least 12 characters/);
  given = `${PASSPHRASE}\n`;
  await laptop.close();

  const fresh = await temporary(t);
  given = "another passphrase entirely\n";
  await assert.rejects(run(fresh, "restore", file), /doesn't open this backup/);
  given = `${PASSPHRASE}\n`;
  await assert.rejects(run(fresh, "restore", join(files, "absent")), /can't be read/);
  await writeFile(join(files, "other.json"), "{\"format\":\"something else\"}");
  await assert.rejects(run(fresh, "restore", join(files, "other.json")), /isn't a Pikibun backup/);
  await writeFile(join(files, "newer.json"), JSON.stringify({ format: "pikibun-backup", version: 2 }));
  await assert.rejects(run(fresh, "restore", join(files, "newer.json")), /newer Pikibun than this one: update it, then restore/);
  await writeFile(join(files, "newer-inside.json"), await sealedAs({ version: 2 }));
  await assert.rejects(run(fresh, "restore", join(files, "newer-inside.json")), /newer Pikibun than this one: update it, then restore/, "a newer version inside the seal says to update too");
  const added = join(files, "added-later.json");
  await writeFile(added, await sealedAs({ ...await openBackup(await readFile(file, "utf8"), PASSPHRASE), version: 1, addedLater: { any: "thing" } }));
  const restored = await run(fresh, "restore", added);
  assert.deepEqual((await readdir(join(fresh, "mesh"))).filter(name => name.startsWith("recovery-")), [], "the identity the host made as it started is dropped");
  assert.match(restored, new RegExp(`^This host is now a device of person ${laptop.person}, from the backup .* made on \\d{4}-`));
  assert.match(restored, /It keeps 1 workspace you have a role in from it/);
  assert.match(await run(fresh, "devices"), /1\. Laptop \(host\)\n[^]*2\. .* \(host\), this host\n/);
  assert.match(await run(fresh, "workspaces"), new RegExp(`Team: you are an owner, 1 member\\n {2}${ws}`));

  const running = await host(t, "Running");
  const passphraseFile = join(files, "passphrase.txt");
  await writeFile(passphraseFile, `${PASSPHRASE}\r\n`);
  given = "the input isn't read when a file is named";
  assert.match(await run(running.directory, "restore", file, "--passphrase-file", passphraseFile), new RegExp(`^This host is now a device of person ${laptop.person}`));
  assert.equal(running.logs.device, (await running.logs.me()).state.devices.at(-1)!.key, "the running host made itself the device");
  assert.equal((await running.logs.me()).person, laptop.person);
  assert.deepEqual((await running.logs.workspaces()).map(item => item.id), [ws]);
});

test("a person's backup holds their host's backup key, and a host restored from it brings in the session backups that host saved in a folder", bounded, async t => {
  const [first, fresh, files] = await Promise.all([temporary(t), temporary(t), temporary(t)]);
  const folder = join(files, "shared");
  const file = join(files, "ana.pikibun-backup");
  const run = async (directory: string, ...args: string[]) => {
    let output = "";
    await meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { output += text; }, 20_000, () => Promise.resolve(`${PASSPHRASE}\n`));
    return output;
  };
  await run(first, "create", "Team");
  assert.doesNotMatch(await run(first, "backup", file), /backup key/, "a host that sealed no session backup has no key to give");
  await run(first, "storage", "folder", folder);
  const kept = await new HostBackups(join(first, "mesh")).put({ sessionId: "s1", workspace: "W".repeat(43), owner: "P".repeat(43), title: "Fix the parser", createdAt: "2026-12-01T10:00:00.000Z",
    from: "D".repeat(43) }, Buffer.from("the session"));
  assert.match(await run(first, "backup", file), /It holds the backup key this host keeps, which opens? the session backups sealed with them/);
  const opened = await openBackup(await readFile(file, "utf8"), PASSPHRASE);
  assert.deepEqual(opened.backupKeys, await new HostBackups(join(first, "mesh")).keys());
  const codeFile = join(files, "recovery.txt");
  await writeFile(codeFile, `${opened.recoveryCode}\n`, { mode: 0o600 });

  assert.match(await run(fresh, "restore", file), /It holds 1 backup key of your hosts, which this host keeps now: set the folder or the S3 bucket/);
  await assert.rejects(run(fresh, "backups", "bring"), /own state/);
  await run(fresh, "storage", "folder", folder);
  assert.match(await run(fresh, "backups", "bring"), /with 1 backup key: 1 backup listed there, 1 of them new to this host\.\n"pikibun mesh backups" lists them/);
  assert.match(await run(fresh, "backups"), /^Fix the parser\n/);
  assert.equal(Buffer.from((await new HostBackups(join(fresh, "mesh")).read(kept.id))!.bytes).toString(), "the session");
  assert.match(await run(fresh, "backup", join(files, "again.pikibun-backup"), "--recovery-code-file", codeFile), /It holds the backup key this host keeps/, "and a backup made on the restored host carries it on");
});

test("an app makes a backup with the recovery code it keeps, and another app restores it", bounded, async t => {
  const open = async (name: string) => {
    const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name, ...loopback, background: false });
    t.after(() => client.close());
    return client;
  };
  const tablet = await open("Tablet");
  const made = await tablet.found();
  const ws = await tablet.foundWorkspace("Team");
  const sealed = await tablet.backup(PASSPHRASE);
  assert.ok(isBackup(sealed));
  await assert.rejects(tablet.backup("short"), refused(400));
  const spare = await open("Spare");
  await assert.rejects(spare.restore(sealed, "a wrong passphrase"), refused(403));
  const restored = await spare.restore(sealed, PASSPHRASE);
  assert.deepEqual([restored.person, restored.workspaces], [made.person, [ws]]);
  assert.deepEqual((await spare.identity())?.devices.map(device => [device.name, device.kind, device.you]), [["Tablet", "app", false], ["Spare", "app", true]]);
  assert.deepEqual((await spare.workspaces()).map(item => [item.id, item.role]), [[ws, "owner"]]);
});
