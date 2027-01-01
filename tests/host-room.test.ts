import assert from "node:assert/strict";
import test from "node:test";
import type { DescribedHardware } from "../packages/shared/src/hardware.js";
import { chooseHost, hostRoom, roomEnough, sameComputer, type RoomHost } from "../packages/shared/src/host-room.js";

const host = (id: string, activeSessions: number, hardware?: Partial<DescribedHardware>, owner = "ana"): RoomHost => ({ id, name: id, owner, activeSessions,
  ...(hardware ? { hardware: { platform: "linux", arch: "x64", cpus: 8, memoryGb: 32, freeMemoryGb: 16, load1: 0, gpus: [], ...hardware } } : {}) });
const chosen = (hosts: RoomHost[], self: string) => chooseHost(hosts, self)!.host.id;

test("a host's room is what is free of its CPUs and memory for each session at work, the new one counted, by whichever runs out first", () => {
  assert.deepEqual(hostRoom(host("a", 0, {})), { sessions: 1, cpus: 8, memoryGb: 16, room: 4, short: false });
  assert.deepEqual(hostRoom(host("a", 3, { load1: 4 })), { sessions: 4, cpus: 1, memoryGb: 4, room: 0.5, short: false });
  assert.equal(hostRoom(host("a", 0, { freeMemoryGb: 2 })).room, 0.5, "many idle CPUs are no use without memory");
  assert.equal(hostRoom(host("a", 0, { load1: 41 })).room, 0, "a load past the CPUs leaves none");
  const { load1: _load, ...silent } = host("a", 0, {}).hardware!;
  assert.equal(hostRoom({ ...host("a", 0), hardware: silent }).cpus, 4, "a host that reports no load is taken as half busy");
  assert.deepEqual(hostRoom(host("a", 1)), { sessions: 2, cpus: 2, memoryGb: 4, room: 1, short: false, unreported: true }, "and one that reports nothing as a small one");
  assert.equal(hostRoom(host("a", 0, { freeMemoryGb: 0.9 })).short, true);
  assert.equal(hostRoom(host("a", 0, { freeDiskGb: 4 })).short, true);
});

test("work stays on the asking host while it has room, and leaves it only for clearly more", () => {
  const big = host("big", 0, { cpus: 64, freeMemoryGb: 200 });
  assert.equal(chosen([host("self", 1, {}), big], "self"), "self", "four CPUs and 8 GB each are enough");
  assert.equal(roomEnough(host("self", 1, {})), true);
  assert.equal(chosen([host("self", 2, {}), big], "self"), "big");
  assert.equal(chosen([host("self", 3, {}), host("other", 2, {})], "self"), "self", "a third more room isn't worth cloning again");
  assert.equal(chosen([host("self", 0, { freeMemoryGb: 0.5 }), host("other", 7, {})], "self"), "other", "a host short of memory keeps nothing");
  assert.equal(chosen([host("self", 0, { freeMemoryGb: 0.5 }), host("other", 0, { freeDiskGb: 1 })], "self"), "self", "where every host is short, it stays");
  assert.equal(chosen([host("b", 1, {}), host("a", 1, {})], "self"), "a", "a tie goes by name where the asking host can't take it");
  assert.equal(chooseHost([], "self"), undefined);
  assert.match(chooseHost([host("self", 2, {}), big], "self")!.reason, /^it has more room than this session's host: 64 free CPUs and 200 GB of memory for each session at work, against 2\.7 and 5\.3 GB there$/);
  assert.match(chooseHost([host("self", 0, {}), big], "self")!.reason, /^this session's host has room for it/);
});

test("a host that reports no hardware is chosen only where none that does has room", () => {
  const silent = host("silent", 0);
  assert.equal(chosen([host("self", 9, {}), silent], "self"), "self", "however busy this one is: what the other has is a guess");
  assert.equal(chosen([silent, host("other", 9, {})], "self"), "other");
  const last = chooseHost([host("self", 0, { freeMemoryGb: 0.5 }), host("other", 0, { freeDiskGb: 1 }), silent], "self")!;
  assert.equal(last.host.id, "silent", "a host known to be out of memory or disk comes after it");
  assert.match(last.reason, /too little free memory or disk.*it doesn't report its hardware$/);
  assert.match(chooseHost([silent], "self")!.reason, /^no host that qualifies and reports its hardware has room, and it doesn't report its hardware$/);
  assert.deepEqual(chooseHost([host("self", 3), silent], "self"), { host: silent, reason: "neither it nor this session's host reports its hardware, and it has fewer sessions at work" }, "nothing is said of memory nobody measured");
});

test("Windows and WSL on one computer share its room", () => {
  const cpu = { cpuModel: "i5-12400", cpus: 12, freeMemoryGb: 40 };
  const [wsl, win] = [host("wsl", 2, { ...cpu, wsl: true, load1: 1 }), host("win", 1, { ...cpu, platform: "win32", load1: 3 })];
  assert.equal(sameComputer(wsl, win), true);
  assert.deepEqual([hostRoom(wsl, [wsl, win]).sessions, hostRoom(wsl, [wsl, win]).cpus, hostRoom(win, [wsl, win]).cpus], [4, 2, 2], "its sessions and its load are added up");
  for (const other of [{ ...win, owner: "bo" }, host("win", 1, { ...cpu, platform: "win32", cpuModel: "i7" }), host("linux", 1, cpu), wsl]) assert.equal(sameComputer(wsl, other), false);
  assert.equal(chosen([wsl, win, host("other", 0, {})], "wsl"), "other", "so an idle half of a busy computer isn't taken for an idle one");
});

test("five hosts as their owner's were: ten sub-agents started from one spread by what each has", () => {
  const hosts = [host("vm", 1, { cpus: 8, load1: 0.25, freeMemoryGb: 7.8 }), host("mac", 0, { platform: "darwin", cpus: 14, load1: 1.9, freeMemoryGb: 20 }),
    host("wsl", 0, { wsl: true, cpuModel: "i5", cpus: 12, load1: 0.02, freeMemoryGb: 27.8 }), host("win", 0, { platform: "win32", cpuModel: "i5", cpus: 12, load1: 0.5, freeMemoryGb: 42 }),
    host("vps", 0, { cpus: 4, load1: 0.33, freeMemoryGb: 3.9 })];
  const count: Record<string, number> = {};
  for (let index = 0; index < 10; index++) {
    const id = chosen(hosts, "vm");
    count[id] = (count[id] ?? 0) + 1;
    hosts.find(item => item.id === id)!.activeSessions++;
  }
  assert.equal(Object.values(count).reduce((sum, item) => sum + item, 0), 10);
  assert.ok(count.mac! >= 3 && (count.wsl ?? 0) + (count.win ?? 0) >= 3, JSON.stringify(count));
  assert.ok((count.vps ?? 0) <= 1 && (count.vm ?? 0) <= 2, JSON.stringify(count));
});
