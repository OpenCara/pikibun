import assert from "node:assert/strict";
import { secretSigner } from "../../packages/shared/src/mesh-keys.js";
import { LogStore } from "../../packages/shared/src/mesh-log-store.js";
import type { LogStorage, MeshKeep } from "../../packages/shared/src/mesh-storage.js";
import { USER_RULES } from "../../packages/shared/src/user-log.js";
import { WORKSPACE_RULES } from "../../packages/shared/src/workspace-log.js";

export async function keepRaces(keep: MeshKeep, rounds = 12): Promise<void> {
  for (let round = 0; round < rounds; round++) {
    assert.equal((await Promise.all(Array.from({ length: 8 }, (_, maker) => keep.create("person.json", String(maker))))).filter(Boolean).length, 1, `round ${round}: of several makers at once, one is told yes`);
    assert.equal((await Promise.all(Array.from({ length: 8 }, () => keep.remove("person.json")))).filter(Boolean).length, 1, `round ${round}: and of several takers, one`);
    assert.equal(await keep.read("person.json"), undefined, `round ${round}: what was taken is gone`);
  }
}

export async function keepContract(keep: MeshKeep, races = true): Promise<void> {
  assert.equal(await keep.read("person.json"), undefined);
  assert.equal(await keep.remove("person.json"), false);
  assert.equal(await keep.create("offers/one.json", "first"), true);
  assert.equal(await keep.create("offers/one.json", "second"), false, "what is there is never written over by a second maker");
  assert.equal(await keep.read("offers/one.json"), "first");
  await keep.write("offers/one.json", "third");
  assert.equal(await keep.read("offers/one.json"), "third");
  assert.deepEqual([await keep.remove("offers/one.json"), await keep.remove("offers/one.json")], [true, false], "and is taken away once");
  if (races) await keepRaces(keep);
  assert.equal(await keep.read("../outside.json"), undefined);
  await assert.rejects(keep.write("../outside.json", "x"), /Invalid name/);
}

export async function logStorageContract(storage: LogStorage, turns = 40): Promise<void> {
  await assert.rejects(storage.write("../outside", "x", "y"), /Invalid log/);
  const signer = await secretSigner(crypto.getRandomValues(new Uint8Array(32)));
  const [first, second] = [new LogStore(storage), new LogStore(storage)];
  const before = (await first.logs()).length;
  const person = await first.sign(signer, "user", {}, { type: "found", kind: "user", rules: USER_RULES, nonce: "n".repeat(24), device: { kind: "app", name: "Phone" } });
  assert.deepEqual((await second.user(person.id))?.devices.map(device => [device.key, device.kind]), [[signer.device, "app"]]);
  const ws = await second.sign(signer, "workspace", { actor: person.id }, { type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce: "n".repeat(24), name: "Team", founder: person.id });
  assert.equal((await first.workspace(ws.id))?.name, "Team");
  await second.sign(signer, "workspace", { log: ws.id, actor: person.id }, { type: "name", name: "Renamed" });
  assert.equal((await first.workspace(ws.id))?.name, "Renamed", "a store reads again what another wrote");
  for (let turn = 0; turn < turns; turn++) {
    const [writer, reader] = turn % 2 ? [first, second] : [second, first];
    await writer.sign(signer, "workspace", { log: ws.id, actor: person.id }, { type: "name", name: `Name ${turn}` });
    assert.equal((await reader.workspace(ws.id))?.name, `Name ${turn}`, "however soon after the last one it was written");
  }
  assert.equal((await first.logs()).length, before + 2);
  assert.equal((await first.summary(ws.id))?.count, turns + 2);
  assert.deepEqual(await first.summary(ws.id), await second.summary(ws.id));
  const text = (await storage.read(ws.id, ws.id))!;
  await storage.write(ws.id, ws.id, text);
  assert.deepEqual([(await storage.ids(ws.id)).length, await storage.read(ws.id, ws.id)], [turns + 2, text], "writing what is there already changes nothing");
  assert.equal(await storage.read(ws.id, person.id), undefined);
  assert.equal((await second.workspace(ws.id))?.name, `Name ${turns - 1}`);
  await first.forget(ws.id);
  assert.equal(await second.workspace(ws.id), undefined);
  assert.equal(await storage.stamp(ws.id), undefined);
  assert.deepEqual(await storage.ids(ws.id).catch(() => []), []);
  assert.ok((await second.logs()).some(log => log.id === person.id) && !(await second.logs()).some(log => log.id === ws.id));
  await storage.write(ws.id, ws.id, text);
  assert.notEqual(await storage.stamp(ws.id), undefined);
  assert.equal((await second.workspace(ws.id))?.name, "Team", "a log that was forgotten and is kept again is read again");
  await first.forget(ws.id);
  await first.forget(person.id);
}
