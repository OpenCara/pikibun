import "../../../tests/user-log.test.ts";
import "../../../tests/workspace-log.test.ts";
import { registered } from "./shims/node-test.js";

interface Report {
  userAgent: string;
  tests: { name: string; ms: number; error?: string }[];
  passed: number;
  failed: number;
  ms: number;
  ed25519?: { signMs: number; verifyMs: number; sha256Ms: number };
  done: boolean;
  error?: string;
}

const report: Report = { userAgent: navigator.userAgent, tests: [], passed: 0, failed: 0, ms: 0, done: false };
const shown = document.getElementById("report")!;
const state = document.getElementById("state")!;
Object.assign(globalThis, { proof: report });

async function timed(rounds: number, work: () => Promise<unknown>): Promise<number> {
  const started = performance.now();
  for (let round = 0; round < rounds; round++) await work();
  return Math.round((performance.now() - started) / rounds * 1000) / 1000;
}

async function run(): Promise<void> {
  const started = performance.now();
  for (const test of registered) {
    state.textContent = `${report.tests.length + 1} of ${registered.length}: ${test.name}`;
    await new Promise(resolve => setTimeout(resolve, 0));
    const began = performance.now();
    let error: string | undefined;
    try { await test.run(); } catch (thrown) { error = thrown instanceof Error ? thrown.message : String(thrown); }
    report.tests.push({ name: test.name, ms: Math.round(performance.now() - began), ...(error === undefined ? {} : { error }) });
    if (error === undefined) report.passed++; else report.failed++;
    shown.textContent = JSON.stringify(report, null, 2);
  }
  report.ms = Math.round(performance.now() - started);
  const message = new TextEncoder().encode("pikibun log v1\n".padEnd(600, "x"));
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as CryptoKeyPair;
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, message);
  report.ed25519 = {
    signMs: await timed(200, () => crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, message)),
    verifyMs: await timed(200, () => crypto.subtle.verify({ name: "Ed25519" }, pair.publicKey, signature, message)),
    sha256Ms: await timed(200, () => crypto.subtle.digest("SHA-256", message)),
  };
  if (report.failed) throw new Error(`${report.failed} of the logs' tests failed in this browser: ${report.tests.filter(test => test.error).map(test => `${test.name}: ${test.error}`).join("; ").slice(0, 2000)}`);
  report.done = true;
}

run().catch((error: unknown) => { report.error = error instanceof Error ? error.message : String(error); }).finally(() => {
  state.textContent = report.error ? `Failed: ${report.error}` : `Done: ${report.passed} tests in ${report.ms} ms`;
  shown.textContent = JSON.stringify(report, null, 2);
  document.title = report.error ? "failed" : "done";
});
