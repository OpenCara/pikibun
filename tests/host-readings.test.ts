import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { freemem, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CpuLoad, HardwareProbe, parseVmStat } from "../apps/runner/src/hardware.js";

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               26214.
Pages active:                            720000.
Pages inactive:                          700000.
Pages speculative:                        20000.
Pages throttled:                              0.
Pages wired down:                        210000.
Pages purgeable:                          10000.
"Translation faults":                 901234567.
Pages copy-on-write:                   41234567.
File-backed pages:                       600000.
Anonymous pages:                         840000.
Pages stored in compressor:              900000.
Pages occupied by compressor:            300000.
`;

test("a Mac's free memory counts what macOS gives back when asked: its file cache and what apps marked purgeable", async t => {
  assert.equal(parseVmStat(VM_STAT), (26214 + 600000 + 10000) * 16384);
  for (const output of ["", "not vm_stat", VM_STAT.replace("File-backed pages", "Something else"), VM_STAT.replace("16384", "many")]) assert.equal(parseVmStat(output), undefined);
  const directory = await mkdtemp(join(await realpath(tmpdir()), "host-readings-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const free = async (run: (file: string) => Promise<string>) => (await new HardwareProbe(directory, { platform: "darwin", run }).report()).freeMemoryBytes;
  const small = VM_STAT.replace(/\d+\.$/gm, "1.");
  assert.equal(await free(async file => { if (file !== "vm_stat") throw new Error("none"); return small; }), 3 * 16384);
  assert.ok(await free(async () => { throw new Error("none"); }) > 3 * 16384, "without it, the system's own figure");
});

test("a load is worked out from the processors' times where the system has none: how many were busy, over one, five and fifteen minutes", async () => {
  let now = 0;
  let busy = 0;
  let total = 0;
  const pass = (ms: number, cpus: number) => { now += ms; busy += ms * cpus; total += ms * 8; };
  let working = 2;
  const waits: number[] = [];
  const load = new CpuLoad(() => ({ cpus: 8, busy, total }), () => now, async ms => { waits.push(ms); pass(ms, working); });
  assert.deepEqual(await load.load(), [2, 2, 2], "just started, it looks for half a second");
  assert.deepEqual(waits, [500]);
  const minutes = (count: number, cpus: number) => { working = cpus; for (let index = 0; index < count * 6; index++) { pass(10_000, cpus); load.sample(); } };
  minutes(20, 0);
  minutes(5, 8);
  minutes(1, 4);
  const [one, five, fifteen] = await load.load();
  assert.equal(one, 4);
  assert.equal(five, 7.2);
  assert.equal(fifteen, 2.93);
  assert.deepEqual(waits, [500]);
  assert.deepEqual(await new CpuLoad(() => ({ cpus: 8, busy: 5, total: 9 }), () => now, async () => {}).load(), [0, 0, 0], "times that stand still are no load");
});

test("this computer says how much memory is free and how busy it is", async t => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), "host-readings-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { platform, load, cpus, memoryBytes, freeMemoryBytes } = await new HardwareProbe(directory).report();
  assert.equal(load?.length, 3);
  assert.ok(load!.every(value => value >= 0));
  assert.ok(freeMemoryBytes > 0 && freeMemoryBytes <= memoryBytes);
  if (platform === "win32") assert.ok(load![0] > 0 && load![0] <= cpus * 2, `busy processors: ${load}`);
  if (platform === "darwin") assert.ok(parseVmStat(execFileSync("vm_stat", { encoding: "utf8" })) !== undefined, "this Mac's own vm_stat is read");
  t.diagnostic(`${platform}: load ${load}, ${Math.round(freeMemoryBytes / 2 ** 20)} MiB of ${Math.round(memoryBytes / 2 ** 20)} free, ${Math.round(freemem() / 2 ** 20)} by os.freemem`);
});
