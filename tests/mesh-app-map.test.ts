import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findMeshRow, meshMap, meshMapCounts, meshRefusal, meshSteps, type MeshFate, type MeshMapRow } from "../packages/client/src/mesh-map.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const NOTE = "docs/design/mesh-app-screens.md";
const START = "<!-- the map: written by tests/mesh-app-map.test.ts -->";
const END = "<!-- the map ends -->";

const titles: Record<MeshFate, string> = {
  logs: "Asked of the logs this device keeps",
  host: "Asked of a host",
  device: "Kept on this device",
  gone: "Gone with the Pikibun server",
  waits: "Waiting",
};

function written(): string {
  const counts = meshMapCounts();
  const total = meshMap.length;
  const before = meshMap.filter(row => !row.added);
  const of = (fate: MeshFate) => before.filter(row => row.fate === fate).length;
  const waiting = (step: string) => meshMap.filter(row => row.fate === "waits" && row.step === step).length;
  const added = (fate: MeshFate) => meshMap.filter(row => row.added && row.fate === fate).length;
  const lines = [
    `The table has ${total} names. ${before.length} are ones the app asked a Pikibun server: ${of("logs")} are now read from or signed into the logs, ${of("host")} are asked of a host, `
      + `${of("device")} are kept on the device, ${of("gone")} are gone, and ${of("waits")} wait `
      + `(${waiting("7")} for step 7, ${waiting("open")} for an open question, and ${waiting("later")} for nothing that is planned: they went with the Pikibun server). `
      + `${total - before.length} are new: ${added("logs")} the logs', ${added("host")} asked of a host, and ${added("device")} the device's.`,
    "",
  ];
  for (const fate of Object.keys(titles) as MeshFate[]) {
    const rows = meshMap.filter(row => row.fate === fate);
    lines.push(`### ${titles[fate]} (${counts[fate]})`, "");
    const extra = fate === "gone" ? "In its place" : fate === "waits" ? "For" : undefined;
    lines.push(`| The app asks | What it is |${extra ? ` ${extra} |` : ""}`, `|---|---|${extra ? "---|" : ""}`);
    const groups = new Map<string, MeshMapRow[]>();
    for (const row of rows) {
      const key = `${row.what}\0${row.step ?? ""}\0${row.instead ?? ""}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const group of groups.values()) {
      const paths = new Map<string, string[]>();
      for (const row of group) paths.set(row.path, [...(paths.get(row.path) ?? []), row.method]);
      const names = [...paths].map(([path, methods]) => `\`${methods.join(", ")} ${path}\``).join("<br>");
      const first = group[0]!;
      const last = fate === "gone" ? ` ${first.instead ?? ""} |` : fate === "waits" ? ` ${first.step === "open" ? "An open question" : first.step === "later" ? "Nothing planned" : `Step ${first.step}`} |` : "";
      lines.push(`| ${names} | ${first.what}${first.added ? " (new)" : ""} |${last}`);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

async function sources(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) found.push(...await sources(path));
    else if (/\.(ts|tsx|js)$/.test(entry.name) && !/model-viewer\.js$/.test(entry.name)) found.push(path);
  }
  return found;
}

function asked(text: string): string[] {
  const names: string[] = [];
  for (let at = text.indexOf("/api/"); at >= 0; at = text.indexOf("/api/", at + 1)) {
    if (!"\"'`}".includes(text[at - 1] ?? "")) continue;
    let name = "";
    for (let index = at; index < text.length; index++) {
      const char = text[index]!;
      if (char === "$" && text[index + 1] === "{") {
        let depth = 0;
        for (index++; index < text.length; index++) {
          if (text[index] === "{") depth++;
          if (text[index] === "}" && --depth === 0) break;
        }
        if (name.endsWith("/")) name += ":x";
        else break;
        continue;
      }
      if (!/[A-Za-z0-9_\-/.:]/.test(char)) break;
      name += char;
    }
    names.push(name.replace(/\/$/, ""));
  }
  return names;
}

function named(name: string): boolean {
  const given = name.split("/");
  return meshMap.some(row => {
    const wanted = row.path.split("/");
    for (let index = 0; index < given.length; index++) {
      if (wanted[index] === "*") return true;
      if (wanted[index] === undefined) return false;
      if (given[index] !== ":x" && !wanted[index]!.startsWith(":") && given[index] !== wanted[index]) return false;
    }
    return wanted.length === given.length || wanted[given.length] === "*";
  });
}

test("every name the app asks by is in the map, once, with what became of it", async () => {
  const seen = new Set<string>();
  for (const row of meshMap) {
    const key = `${row.method} ${row.path}`;
    assert.ok(!seen.has(key), `${key} is in the map twice`);
    seen.add(key);
    assert.match(row.method, /^(GET|POST|PUT|PATCH|DELETE)$/);
    assert.match(row.path, /^\/api\/[a-z0-9:*/-]+$/);
    assert.ok(row.what.length > 5 && !/\.$/.test(row.what), key);
    assert.equal(row.fate === "waits", row.step !== undefined, `${key}: what waits says for which step, and nothing else does`);
    assert.equal(row.fate === "gone", row.instead !== undefined, `${key}: what is gone says what is in its place, and nothing else does`);
    if (row.added) assert.ok(row.fate === "logs" || row.fate === "device" || row.fate === "host", `${key}: what the mesh added is the logs', a host's or the device's`);
    assert.doesNotMatch(`${row.what} ${row.instead ?? ""}`, /\b(the|a|its) server\b/i, `${key}: say "Pikibun server" or "host"`);
  }
  const unnamed: string[] = [];
  for (const file of [...await sources("apps/nsh/src"), ...await sources("apps/nsh/web"), ...await sources("packages/client/src")]) {
    if (file.endsWith("/mesh-map.ts")) continue;
    for (const name of asked(await readFile(join(root, file), "utf8"))) if (!named(name)) unnamed.push(`${file}: ${name}`);
  }
  assert.deepEqual(unnamed, [], "a name the app's sources ask by that the map doesn't have");
});

test("a name is found by its method and path, the plainest row first", () => {
  assert.equal(findMeshRow("GET", "/api/sessions/s1/files?path=notes.txt")?.fate, "host");
  assert.equal(findMeshRow("POST", "/api/sessions/s1/submit")?.what, "A message to a session");
  assert.equal(findMeshRow("DELETE", "/api/git/accounts/github")?.path, "/api/git/accounts/github");
  assert.equal(findMeshRow("DELETE", "/api/git/accounts/a1")?.path, "/api/git/accounts/:account");
  assert.equal(findMeshRow("PUT", "/api/workspaces/order")?.fate, "device");
  assert.equal(findMeshRow("POST", "/api/workspaces/join")?.fate, "logs");
  assert.equal(findMeshRow("PATCH", "/api/workspaces/w1/mcp-servers/m1")?.step, "later");
  assert.equal(findMeshRow("POST", "/api/mcp-connections/c1/oauth/device/d1")?.fate, "waits");
  assert.equal(findMeshRow("GET", "/api/sessions/s1/nothing"), undefined);
  assert.equal(findMeshRow("GET", "/api/sessions"), meshMap.find(row => row.method === "GET" && row.path === "/api/sessions"));
  assert.equal(findMeshRow("DELETE", "/api/sessions"), undefined, "a name is a method too");
  assert.equal(meshRefusal(findMeshRow("GET", "/api/workspaces/w1/database")!), `A workspace's database: not on the mesh yet (${meshSteps.later}).`);
  assert.equal(findMeshRow("GET", "/api/workspaces/w1/memory")?.fate, "host");
  assert.match(meshRefusal(findMeshRow("POST", "/api/auth/password/login")!), /^Signing in with a password went with the Pikibun server: a device is enrolled by a code/);
});

test("the design note's table is the map", async () => {
  const path = join(root, NOTE);
  const note = await readFile(path, "utf8");
  const from = note.indexOf(START);
  const to = note.indexOf(END);
  assert.ok(from >= 0 && to > from, `${NOTE} has the map between its two markers`);
  const expected = `${note.slice(0, from)}${START}\n${written()}\n${note.slice(to)}`;
  if (process.env.MESH_APP_MAP_WRITE === "1") await writeFile(path, expected);
  else assert.equal(note, expected, `${NOTE} is out of date: run this test with MESH_APP_MAP_WRITE=1`);
});
