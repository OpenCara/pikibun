import nshProcess from "process";
import { expect, open, test } from "nsh/test";

interface Asked { code?: string; session?: string; seeds?: number; expected?: { people?: string; workspaces?: string } }

const asked = JSON.parse(nshProcess.env.PIKIBUN_MESH_PROOF || "{}") as Asked;
const seeds = asked.seeds ?? 300;
const withHost = asked.code ? test : test.skip;
const line = (texts: string[], step: string) => texts.find(text => text.startsWith(`${step}: `)) ?? "";
const steps = (texts: string[]) => texts.filter(text => /^[a-z]+: /.test(text)).join("\n");

test("the engine signs, verifies and hashes as the logs' rules need, and settles random logs as Node.js does", async () => {
  const app = await open("../App.tsx", { storage: { proof: JSON.stringify({ code: "", seeds, ...(asked.expected ? { expected: asked.expected } : {}) }) } });
  await app.waitUntil(() => app.texts().some(text => text.startsWith("proof: ")), { timeout: 240_000 });
  const texts = app.texts();
  console.log(steps(texts));
  expect(line(texts, "proof")).toBe("proof: done");
  expect(line(texts, "engine")).toContain("iroh 1.5.0");
  expect(line(texts, "crypto")).toContain("Ed25519 and SHA-256 in WebCrypto");
  expect(line(texts, "people")).toContain(`people: ${seeds} random logs`);
  expect(line(texts, "workspaces")).toContain(`workspaces: ${seeds} random logs`);
  if (asked.expected) {
    expect(line(texts, "people")).toContain(`settled as ${asked.expected.people} `);
    expect(line(texts, "workspaces")).toContain(`settled as ${asked.expected.workspaces} `);
    expect(line(texts, "workspaces")).toContain("as in Node.js");
  }
}, 300_000);

withHost("the app reaches a Pikibun host, is enrolled by its code, reads its person's log and a workspace's sessions, and is asked in turn", async () => {
  const app = await open("../App.tsx", { network: "live", storage: { proof: JSON.stringify({ seeds: 0 }) } });
  await app.waitUntil(() => app.texts().some(text => text.startsWith("proof: ")), { timeout: 150_000 });
  const texts = app.texts();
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
}, 180_000);
