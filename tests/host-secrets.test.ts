import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diskEncryption, diskWarning } from "../apps/runner/src/disk-encryption.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import {
  isSealed, KEYCHAIN_FILE, macosKeychain, powershell, sealedFiles, sealState, sealWith, secretService, StateSeal, unsealState, useKeychains, windowsDpapi,
  type Keychain, type KeychainKind, type KeychainRecord, type Run,
} from "../apps/runner/src/mesh/sealed.js";
import { emptyDatabase } from "../packages/shared/src/workspace-database.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { recoveryFile } from "../packages/shared/src/mesh-logs.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const TOKEN = "ghp_0123456789abcdefghijklmnopqrstuvwxyzAB";
const WORKSPACE = "w".repeat(43);
const MEMORY = "the workspace memory kept sealed 0123456789";

async function everyFile(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await everyFile(path));
    else if (entry.isFile()) found.push(path);
  }
  return found;
}

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "host-secrets-")));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

function fakeKeychain(): Keychain & { kept: Map<string, Uint8Array>; refuse: boolean } {
  const kept = new Map<string, Uint8Array>();
  const chain = {
    kind: "secret-service" as KeychainKind, name: "a keychain made for this test", kept, refuse: false,
    available: () => Promise.resolve(true),
    save: (key: Uint8Array): Promise<KeychainRecord> => {
      const account = randomBytes(16).toString("base64url");
      kept.set(account, new Uint8Array(key));
      return Promise.resolve({ kind: "secret-service", account });
    },
    load: (record: KeychainRecord): Promise<Uint8Array> => {
      const key = record.kind === "secret-service" && !chain.refuse ? kept.get(record.account) : undefined;
      return key ? Promise.resolve(key) : Promise.reject(new Error("The Secret Service didn't give this host's key"));
    },
    forget: (record: KeychainRecord): Promise<void> => { if (record.kind === "secret-service") kept.delete(record.account); return Promise.resolve(); },
  };
  return chain;
}

async function run(directory: string, ...args: string[]): Promise<string> {
  let output = "";
  await meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { output += text; }, 20_000);
  return output;
}

test("a host's secrets sealed with a key its keychain keeps are read with that key alone, and opened again on request", { timeout: 120_000 }, async t => {
  const directory = await temporary(t);
  const keychain = fakeKeychain();
  const before = useKeychains(() => keychain);
  t.after(() => { useKeychains(before); StateSeal.forget(directory); });

  const first = await HostMesh.start(directory, { ...loopback, name: "Sealed" });
  const person = first.person;
  const device = first.logs.device;
  const code = await first.logs.savedRecovery(person);
  assert.ok(code, "a host that makes its person keeps the recovery code");
  const credential = await first.sessions.credentials.add({ host: "github.com", token: TOKEN });
  const storage = { kind: "s3", bucket: "team-backups", region: "us-east-1", accessKeyId: "AKIAEXAMPLE", secretAccessKey: "secret-key-value-0123456789" };
  await first.sessions.backups.setStorage(storage);
  const otherKey = Buffer.alloc(32, 7).toString("base64url");
  await first.sessions.backups.keep([{ key: otherKey, madeAt: "2026-12-01T10:00:00.000Z" }]);
  const database = { ...emptyDatabase(WORKSPACE, new Date().toISOString()), memory: { instructions: "", memory: MEMORY, revision: 1, updatedBy: null, updatedAt: null } };
  assert.equal(await first.sessions.databases.adopt(WORKSPACE, database), true);
  assert.equal(await first.sessions.databases.keepCopy(WORKSPACE, database), true);
  await first.close();

  const files = await sealedFiles(directory);
  assert.ok(files.includes(join(directory, "device.json")) && files.includes(join(directory, "mesh", "credentials", `${credential.id}.json`))
    && files.includes(join(directory, "mesh", recoveryFile(person))) && files.includes(join(directory, "mesh", "backups", "storage.json")) && files.includes(join(directory, "mesh", "backups", "other-keys.json"))
    && files.includes(join(directory, "mesh", "database", `${WORKSPACE}.json`)) && files.some(path => path.includes(`database-copies`)), files.join("\n"));
  const sealed = await sealState(directory, keychain);
  assert.deepEqual(sealed, { sealed: files.length, kept: "secret-service", resumed: false });
  assert.deepEqual(await sealState(directory, keychain), { sealed: 0, kept: "secret-service", resumed: true }, "sealing again seals nothing twice");
  const recoveryPath = join(directory, "mesh", recoveryFile(person));
  await writeFile(recoveryPath, `${code}\n`);
  assert.equal(await StateSeal.for(directory).read(recoveryPath), `${code}\n`, "a file left plain by a sealing that stopped partway is still read");
  assert.match(await run(directory, "keychain", "on"), /^Sealed 1 file that was still plain with a key the desktop's Secret Service/, "and sealing again finishes it with the key the record names");
  assert.ok(isSealed(await readFile(recoveryPath, "utf8")));
  assert.equal(keychain.kept.size, 1, "with no second key");
  for (const path of files) {
    const text = await readFile(path, "utf8");
    assert.ok(isSealed(text), path);
    for (const secret of [TOKEN, code!, "privateKey", "secret-key-value", otherKey]) assert.ok(!text.includes(secret), `${path} shows nothing of what it holds`);
    if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600, path);
  }
  assert.deepEqual(Object.keys(JSON.parse(await readFile(join(directory, KEYCHAIN_FILE), "utf8"))).sort(), ["account", "at", "kind", "version"], "the record names the key, and isn't it");
  for (const path of await everyFile(directory)) {
    const text = await readFile(path, "utf8");
    for (const secret of [TOKEN, code!, "privateKey", "secret-key-value", MEMORY, otherKey]) assert.ok(!text.includes(secret), `${path} holds a secret in plain, though the host is sealed`);
  }
  await assert.rejects(StateSeal.for(directory).write(join(directory, "mesh", "unlisted.json"), "{}", "replace"), /isn't in the list of files this host seals/,
    "a file sealed outside the list would stay sealed when the key is gone");

  const again = await HostMesh.start(directory, { ...loopback, name: "Sealed" });
  assert.deepEqual([again.person, again.logs.device], [person, device], "sealed, it is the same device of the same person");
  assert.equal((await again.sessions.credentials.list())[0]?.token, TOKEN);
  assert.equal(await again.logs.savedRecovery(person), code);
  assert.equal((await again.sessions.databases.read(WORKSPACE)).memory.memory, MEMORY);
  assert.deepEqual(await again.sessions.backups.storage(), { kind: "s3", bucket: "team-backups", region: "us-east-1" });
  const added = await again.sessions.credentials.add({ host: "gitlab.com", token: `${TOKEN}x` });
  assert.ok(isSealed(await readFile(join(directory, "mesh", "credentials", `${added.id}.json`), "utf8")), "what it keeps afterwards is sealed too");
  await assert.rejects(run(directory, "keychain", "off"), /Stop this host first/);
  assert.match(await run(directory, "keychain"), /^This host's secrets are sealed with a key the desktop's Secret Service \(GNOME Keyring or KWallet\) keeps/);
  await again.close();

  StateSeal.forget(directory);
  keychain.refuse = true;
  await assert.rejects(HostMesh.start(directory, { ...loopback, name: "Sealed" }), /didn't give this host's key/, "where the keychain doesn't give the key, the host doesn't start");
  keychain.refuse = false;
  StateSeal.forget(directory);

  const credentialPath = join(directory, "mesh", "credentials", `${credential.id}.json`);
  const sealedCredential = await readFile(credentialPath, "utf8");
  await writeFile(credentialPath, sealWith(new Uint8Array(32), `${credential.id}.json`, "{}"));
  await assert.rejects(StateSeal.for(directory).read(credentialPath), /doesn't open with the key/, "a file sealed by another key isn't taken");
  await writeFile(credentialPath, sealedCredential);
  const renamed = join(directory, "mesh", "credentials", `${added.id}.json`);
  const other = await readFile(renamed, "utf8");
  await writeFile(renamed, sealedCredential);
  await assert.rejects(StateSeal.for(directory).read(renamed), /doesn't open with the key/, "nor one moved into another's place");
  await writeFile(renamed, other);

  assert.match(await run(directory, "keychain", "off"), /^Opened \d+ files: this host's secrets are plain files/);
  assert.equal(keychain.kept.size, 0, "the key is gone from the keychain");
  await assert.rejects(stat(join(directory, KEYCHAIN_FILE)), /ENOENT/);
  assert.ok((await readFile(credentialPath, "utf8")).includes(TOKEN));
  assert.match(await run(directory, "keychain"), /^This host's secrets are plain files that only its user may read/);
  await assert.rejects(unsealState(directory), /aren't sealed/);
  const plain = await HostMesh.start(directory, { ...loopback, name: "Sealed" });
  t.after(() => plain.close());
  assert.equal(plain.logs.device, device);
  assert.equal((await plain.sessions.databases.read(WORKSPACE)).memory.memory, MEMORY, "a workspace's database is opened again with the rest");
  assert.ok((await plain.sessions.databases.latestCopy(WORKSPACE)) !== undefined, "and its copies");
  for (const path of await sealedFiles(directory)) assert.ok(!isSealed(await readFile(path, "utf8")), path);
});

test("Windows' data protection keeps a key that it alone gives back, and pikibun mesh keychain seals a host with it", { timeout: 180_000, skip: powershell() ? false : "Windows' data protection is reached from Windows or WSL" }, async t => {
  const directory = await temporary(t);
  t.after(() => StateSeal.forget(directory));
  const made = await HostMesh.start(directory, { ...loopback, name: "DPAPI" });
  const device = made.logs.device;
  await made.close();
  assert.match(await run(directory, "keychain", "on"), /^Sealed \d+ files with a key Windows' data protection \(DPAPI\) for this Windows user keeps\./);
  assert.ok(isSealed(await readFile(join(directory, "device.json"), "utf8")));
  StateSeal.forget(directory);
  const sealed = await HostMesh.start(directory, { ...loopback, name: "DPAPI" });
  assert.equal(sealed.logs.device, device, "it starts with the key Windows gives back");
  await sealed.close();
  assert.match(await run(directory, "keychain", "off"), /^Opened \d+ files/);
  assert.ok(!isSealed(await readFile(join(directory, "device.json"), "utf8")));

  const dpapi = windowsDpapi();
  assert.equal(await dpapi.available(), true);
  const key = new Uint8Array(randomBytes(32));
  const record = await dpapi.save(key);
  assert.equal(record.kind, "windows-dpapi");
  assert.ok(record.kind === "windows-dpapi" && !record.blob.includes(Buffer.from(key).toString("base64")));
  assert.deepEqual(Buffer.from(await dpapi.load(record)), Buffer.from(key));
  await assert.rejects(dpapi.load({ kind: "windows-dpapi", blob: Buffer.alloc(64, 1).toString("base64") }), /didn't give this host's key back/);
});

async function roundTrip(chain: Keychain): Promise<void> {
  assert.equal(await chain.available(), true);
  const key = new Uint8Array(randomBytes(32));
  const record = await chain.save(key);
  try {
    assert.deepEqual(Buffer.from(await chain.load(record)), Buffer.from(key));
  } finally {
    await chain.forget(record);
  }
  await assert.rejects(chain.load(record), /didn't give this host's key/, "forgotten, it is gone");
}

test("the macOS keychain keeps a key, gives it back and forgets it", { timeout: 120_000, skip: process.platform === "darwin" ? false : "the macOS keychain is on macOS" }, () => roundTrip(macosKeychain()));

const secretServiceUp = process.platform === "linux" && await secretService().available().catch(() => false);
test("the Secret Service keeps a key, gives it back and forgets it", { timeout: 120_000, skip: secretServiceUp ? false : "no Secret Service answers here" }, () => roundTrip(secretService()));

function answering(answers: Record<string, { code?: number; stdout: string }>): Run & { asked: string[] } {
  const asked: string[] = [];
  const exec = (program: string, args: readonly string[]) => {
    const line = [program, ...args].join(" ");
    asked.push(line);
    const found = Object.entries(answers).find(([start]) => line.startsWith(start))?.[1];
    return Promise.resolve(found ? { code: found.code ?? 0, stdout: found.stdout, stderr: "" } : { code: 1, stdout: "", stderr: "not found" });
  };
  return Object.assign(exec, { asked });
}

test("whether a host's disk is encrypted is read from FileVault, BitLocker, LUKS or ZFS, and said only where it isn't", async () => {
  const at = "/home/ada/.local/share/pikibun/connector";
  assert.deepEqual(await diskEncryption(at, answering({ "/usr/bin/fdesetup status": { stdout: "FileVault is On.\n" } }), "darwin", false), { state: "encrypted", by: "FileVault" });
  assert.deepEqual(await diskEncryption(at, answering({ "/usr/bin/fdesetup status": { stdout: "FileVault is Off.\n" } }), "darwin", false), { state: "unencrypted", by: "FileVault" });
  assert.deepEqual(await diskEncryption(at, answering({ findmnt: { stdout: "/dev/mapper/root ext4\n" }, lsblk: { stdout: "crypt\npart\ndisk\n" } }), "linux", false),
    { state: "encrypted", by: "LUKS (dm-crypt)", where: "/dev/mapper/root" });
  assert.deepEqual(await diskEncryption(at, answering({ findmnt: { stdout: "/dev/sda2[/@home] btrfs\n" }, lsblk: { stdout: "part\ndisk\n" } }), "linux", false),
    { state: "unencrypted", by: "LUKS (dm-crypt)", where: "/dev/sda2" });
  assert.deepEqual(await diskEncryption(at, answering({ findmnt: { stdout: "tank/home zfs\n" }, "zfs get": { stdout: "aes-256-gcm\n" } }), "linux", false),
    { state: "encrypted", by: "ZFS encryption", where: "tank/home" });
  assert.deepEqual(await diskEncryption(at, answering({ findmnt: { stdout: "tmpfs tmpfs\n" } }), "linux", false), { state: "unknown" });
  assert.deepEqual(await diskEncryption(at, answering({}), "linux", false), { state: "unknown" }, "what can't be asked is unknown");
  const bitLocker = (value: string) => answering({ "powershell.exe -NoProfile -NonInteractive -Command (New-Object": { stdout: `${value}\r\n` } });
  assert.deepEqual(await diskEncryption("C:\\Users\\ada\\pikibun", bitLocker("1"), "win32", false, "powershell.exe"), { state: "encrypted", by: "BitLocker", where: "drive C:" });
  assert.deepEqual(await diskEncryption("D:\\pikibun", bitLocker("2"), "win32", false, "powershell.exe"), { state: "unencrypted", by: "BitLocker", where: "drive D:" });
  assert.deepEqual(await diskEncryption("C:\\pikibun", bitLocker("0"), "win32", false, "powershell.exe"), { state: "unknown", by: "BitLocker", where: "drive C:" });
  const distribution = process.env.WSL_DISTRO_NAME;
  process.env.WSL_DISTRO_NAME = "Ubuntu";
  try {
    const wsl = answering({ "powershell.exe -NoProfile -NonInteractive -Command (Get-ChildItem": { stdout: "C:\\Users\\ada\\AppData\\Local\\Packages\\Ubuntu\\LocalState\r\n" },
      "powershell.exe -NoProfile -NonInteractive -Command (New-Object": { stdout: "2\r\n" } });
    assert.deepEqual(await diskEncryption(at, wsl, "linux", true, "powershell.exe"), { state: "unencrypted", by: "BitLocker", where: "Windows drive C:, which holds this WSL distribution" });
    assert.ok(wsl.asked[0]!.includes("DistributionName -eq 'Ubuntu'"));
  } finally {
    if (distribution === undefined) delete process.env.WSL_DISTRO_NAME; else process.env.WSL_DISTRO_NAME = distribution;
  }
  assert.equal(diskWarning({ state: "encrypted", by: "FileVault" }, at), undefined);
  assert.equal(diskWarning({ state: "unknown" }, at), undefined);
  assert.match(diskWarning({ state: "unencrypted", by: "FileVault" }, at)!, /^This host's disk isn't encrypted: whoever takes or images it reads its sessions and their files, and the secrets in [^]*Turn on FileVault, and "pikibun mesh keychain on" seals/);
  assert.match(diskWarning({ state: "unencrypted", by: "FileVault" }, at, true)!, /their files\. Turn on FileVault\.$/);
});
