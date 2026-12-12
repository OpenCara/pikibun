import nshProcess from "process";
import { homedir } from "os";
import { describe, expect, open, test } from "nsh/test";
import { engineStorage, meshFolder, PRIVATE_FOLDER } from "../src/lib/mesh-engine";

const log = "L".repeat(43);
const other = "M".repeat(43);
const id = (letter: string) => letter.repeat(43);

async function kept(storage: Awaited<ReturnType<typeof engineStorage>>) {
  const { logs, keep } = storage;
  for (const name of await logs.logs()) await logs.forget(name);
  expect(await logs.logs()).toEqual([]);
  expect(await logs.stamp(log)).toBe(undefined);
  expect(await logs.ids(log)).toEqual([]);
  await logs.write(log, id("a"), "first");
  const stamped = await logs.stamp(log);
  expect(typeof stamped).toBe("string");
  await logs.write(log, id("a"), "a second writing of one operation changes nothing");
  expect(await logs.read(log, id("a"))).toBe("first");
  expect(await logs.stamp(log)).toBe(stamped);
  await logs.write(log, id("b"), "second");
  await logs.write(other, id("c"), "elsewhere");
  expect(await logs.stamp(log)).not.toBe(stamped);
  expect((await logs.ids(log)).sort()).toEqual([id("a"), id("b")]);
  expect((await logs.logs()).sort()).toEqual([log, other]);
  expect(await logs.read(log, id("z"))).toBe(undefined);
  await expect(logs.write("not a log", id("a"), "x")).rejects.toThrow("Invalid log");
  const before = await logs.stamp(log);
  await logs.forget(log);
  expect(await logs.ids(log)).toEqual([]);
  expect(await logs.read(log, id("a"))).toBe(undefined);
  expect(await logs.stamp(log)).not.toBe(before);
  expect(await logs.logs()).toEqual([other]);
  await logs.forget(other);

  await keep.remove("person.json");
  await keep.remove("offers/one.json");
  expect(await keep.read("person.json")).toBe(undefined);
  for (let round = 0; round < 6; round++) {
    const made = await Promise.all(Array.from({ length: 8 }, (_, maker) => keep.create("person.json", String(maker))));
    expect(made.filter(Boolean).length).toBe(1);
    const taken = await Promise.all(Array.from({ length: 8 }, () => keep.remove("person.json")));
    expect(taken.filter(Boolean).length).toBe(1);
  }
  await keep.write("offers/one.json", "kept");
  await keep.write("offers/one.json", "kept again");
  expect(await keep.read("offers/one.json")).toBe("kept again");
  expect(await keep.create("offers/one.json", "no")).toBe(false);
  expect(await keep.remove("offers/one.json")).toBe(true);
  expect(await keep.remove("offers/one.json")).toBe(false);
  await expect(keep.write("../outside", "x")).rejects.toThrow("Invalid name");
}

describe("what the app keeps of the mesh", () => {
  test("in the app's own storage, where it has no folder of its own: operations once, a stamp that moves with them, and a name taken once", async () => {
    const storage = await engineStorage(null);
    expect(storage.files).toBe(false);
    await kept(storage);
  });

  test("in files under the app's data folder, where it has one", async () => {
    const storage = await engineStorage();
    if (!storage.files) {
      console.log(`this run's app has no folder to keep files in (${nshProcess.dataDir ?? "no data folder"}): the files weren't tried`);
      return;
    }
    console.log(`files under ${meshFolder(nshProcess.dataDir)}`);
    await kept(storage);
    const again = await engineStorage();
    await again.logs.write(log, id("d"), "kept across openings");
    expect(await (await engineStorage()).logs.read(log, id("d"))).toBe("kept across openings");
    await again.logs.forget(log);
  });

  test("in folders only the device's own user may open (since Native Shell 0.9's mkdir takes a mode), where the system has permission bits", async () => {
    expect(PRIVATE_FOLDER).toEqual({ recursive: true, mode: 0o700 });
    const folder = `${homedir()}/.cache/pikibun-nsh-test-mesh-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const app = await open("./harness/home/mesh-folders.tsx", { platform: "macos", width: 600, height: 400, host: { params: { folder } } });
    const said = () => app.texts().find(line => /^(files|no files|failed)\b/.test(line)) ?? "";
    await app.waitUntil(() => said() !== "");
    if (nshProcess.platform === "windows") expect(said()).toMatch(/^files on windows: /);
    else expect(said()).toBe(`files on ${nshProcess.platform}: 700 700 700`);
  });
});
