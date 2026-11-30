import nshProcess from "process";
import { expect, open, test } from "nsh/test";

interface Asked { code?: string; shared?: string; session?: string; seeds?: number; sockets?: boolean; expected?: { people?: string; workspaces?: string; edges?: string } }

const asked = JSON.parse(nshProcess.env.PIKIBUN_MESH_PROOF || "{}") as Asked;
const seeds = asked.seeds ?? 300;
const withHost = asked.code ? test : test.skip;
const withSockets = asked.sockets ? test : test.skip;
const shown = (app: { texts(): string[] }) => app.texts().flatMap(text => text.split("\n"));
const line = (texts: string[], step: string) => texts.find(text => text.startsWith(`${step}: `)) ?? "";
const steps = (texts: string[]) => texts.filter(text => /^[a-z]+: /.test(text)).join("\n");

test("the engine signs, verifies and hashes as the logs' rules need, and settles random logs as Node.js does", async () => {
  const app = await open("../App.tsx", { storage: { proof: JSON.stringify({ code: "", seeds, ...(asked.expected ? { expected: asked.expected } : {}) }) } });
  await app.waitUntil(() => shown(app).some(text => text.startsWith("proof: ")), { timeout: 240_000 });
  const texts = shown(app);
  console.log(steps(texts));
  expect(line(texts, "proof")).toBe("proof: done");
  expect(line(texts, "engine")).toContain("iroh 1.5.0");
  expect(line(texts, "crypto")).toContain("Ed25519 and SHA-256 in WebCrypto");
  expect(line(texts, "edges")).toMatch(/verify here as [01x]{12}/);
  expect(line(texts, "keys")).toContain("signs with it as that device");
  expect(line(texts, "people")).toContain(`people: ${seeds} random logs`);
  expect(line(texts, "workspaces")).toContain(`workspaces: ${seeds} random logs`);
  if (asked.expected) {
    expect(line(texts, "people")).toContain(`settled as ${asked.expected.people} `);
    expect(line(texts, "workspaces")).toContain(`settled as ${asked.expected.workspaces} `);
    expect(line(texts, "workspaces")).toContain("as in Node.js");
  }
}, 300_000);

withSockets("two endpoints in the app keep the contract the mesh's endpoint is written to", async () => {
  const app = await open("../App.tsx", { network: "live", storage: { proof: JSON.stringify({ code: "", seeds: 0, transport: true }) } });
  await app.waitUntil(() => shown(app).some(text => text.startsWith("proof: ")), { timeout: 120_000 });
  const texts = shown(app);
  console.log(steps(texts));
  expect(line(texts, "proof")).toBe("proof: done");
  expect(texts.filter(text => text.startsWith("transport: ")).length).toBe(9);
  expect(texts.some(text => text.startsWith("transport: a stop ends a read in flight at once"))).toBe(true);
}, 150_000);

withHost("the app reaches a Pikibun host, is enrolled by its code, reads its person's log and a workspace's sessions, and is asked in turn", async () => {
  const app = await open("../App.tsx", { network: "live", storage: { proof: JSON.stringify({ ...asked, seeds: 0 }) } });
  await app.waitUntil(() => shown(app).some(text => text.startsWith("proof: ")), { timeout: 240_000 });
  const texts = shown(app);
  console.log(steps(texts));
  expect(line(texts, "proof")).toBe("proof: done");
  expect(line(texts, "ping")).toContain("answered in");
  expect(line(texts, "enrol")).toContain("this device is an app of person");
  expect(line(texts, "log")).toContain("this one an app");
  expect(line(texts, "signed")).toContain("took the operation it signed");
  expect(line(texts, "workspace")).toContain("this person is its owner");
  expect(line(texts, "sessions")).toContain(" in \"");
  if (asked.session) {
    expect(line(texts, "started")).toContain(`"${asked.session}" on the host`);
    expect(line(texts, "watched")).toContain("frames of its view");
  }
  if (asked.shared) {
    expect(line(texts, "shared")).toContain("is an app of person");
    expect(line(texts, "kept")).toContain("1 workspace, \"Proof team\", as its owner");
    if (asked.session) expect(line(texts, "followed")).toContain(`"${asked.session}, by the shared client" started on the host`);
  }
}, 300_000);
