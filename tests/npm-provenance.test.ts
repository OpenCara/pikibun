import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { integritySha512, npmProvenance, provenanceProblem, type Fetcher } from "../apps/nsh/src/lib/npm-provenance.js";

const VERSION = "0.58.0";
const tarball = createHash("sha512").update("the pikibun package").digest();
const integrity = `sha512-${tarball.toString("base64")}`;
const sha512 = tarball.toString("hex");

function statement(changes: { name?: string; sha512?: string; repository?: string; repositoryId?: string; path?: string; ref?: string } = {}) {
  return {
    _type: "https://in-toto.io/Statement/v1",
    subject: [{ name: changes.name ?? `pkg:npm/pikibun@${VERSION}`, digest: { sha512: changes.sha512 ?? sha512 } }],
    predicateType: "https://slsa.dev/provenance/v1",
    predicate: {
      buildDefinition: {
        buildType: "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1",
        externalParameters: { workflow: { ref: changes.ref ?? `refs/tags/cli-v${VERSION}`, repository: changes.repository ?? "https://github.com/OpenCara/pikibun", path: changes.path ?? ".github/workflows/release.yml" } },
        internalParameters: { github: { event_name: "push", repository_id: changes.repositoryId ?? "1402217991", repository_owner_id: "268840859" } },
      },
      runDetails: { builder: { id: "https://github.com/actions/runner/github-hosted" } },
    },
  };
}

function attestations(...statements: unknown[]) {
  return {
    attestations: statements.map(item => ({
      predicateType: "https://slsa.dev/provenance/v1",
      bundle: { mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json", dsseEnvelope: { payloadType: "application/vnd.in-toto+json", payload: Buffer.from(JSON.stringify(item)).toString("base64"), signatures: [] } },
    })),
  };
}

const manifest = { name: "pikibun", version: VERSION, dist: { integrity } };

test("a package built by the release workflow on its own tag, with the digest npm serves, passes", () => {
  assert.equal(integritySha512(integrity), sha512);
  assert.equal(provenanceProblem(VERSION, manifest, attestations(statement())), null);
  assert.equal(provenanceProblem(VERSION, manifest, attestations(statement({ repository: "https://github.com/someone/pikibun" }), statement())), null);
});

test("a package without provenance, or with provenance from anywhere else, is refused", () => {
  assert.equal(provenanceProblem(VERSION, manifest, null), "it has no provenance");
  assert.equal(provenanceProblem(VERSION, manifest, { attestations: [] }), "it has no provenance");
  assert.equal(provenanceProblem(VERSION, manifest, attestations(statement({ repository: "https://github.com/someone/pikibun" }))),
    "it was built from https://github.com/someone/pikibun, not https://github.com/OpenCara/pikibun");
  assert.match(provenanceProblem(VERSION, manifest, attestations(statement({ repositoryId: "1" })))!, /^it was built from/);
  assert.equal(provenanceProblem(VERSION, manifest, attestations(statement({ path: ".github/workflows/ci.yml" }))),
    `it was built by .github/workflows/ci.yml on refs/tags/cli-v${VERSION}, not by .github/workflows/release.yml on the tag cli-v${VERSION}`);
  assert.match(provenanceProblem(VERSION, manifest, attestations(statement({ ref: "refs/heads/main" })))!, /built by \.github\/workflows\/release\.yml on refs\/heads\/main/);
  assert.match(provenanceProblem(VERSION, manifest, attestations(statement({ ref: "refs/tags/cli-v0.57.0" })))!, /on refs\/tags\/cli-v0\.57\.0/);
});

test("provenance for other bytes or another version doesn't vouch for this one", () => {
  const other = createHash("sha512").update("another package").digest("hex");
  assert.equal(provenanceProblem(VERSION, manifest, attestations(statement({ sha512: other }))), "its provenance is for another package");
  assert.equal(provenanceProblem(VERSION, manifest, attestations(statement({ name: "pkg:npm/pikibun@0.57.0" }))), "its provenance is for another package");
  assert.equal(provenanceProblem(VERSION, { ...manifest, version: "0.57.0" }, attestations(statement())), `npm's answer isn't pikibun ${VERSION}`);
  assert.equal(provenanceProblem(VERSION, { ...manifest, dist: { integrity: "sha1-abc" } }, attestations(statement())), "npm names no SHA-512 for its package");
  const unreadable = { attestations: [{ predicateType: "https://slsa.dev/provenance/v1", bundle: { dsseEnvelope: { payloadType: "text/plain", payload: "e30=" } } }] };
  assert.equal(provenanceProblem(VERSION, manifest, unreadable), "its provenance can't be read");
});

test("the check asks npm for the version's manifest and attestations, and a failed answer is an error, not a pass", async () => {
  const asked: string[] = [];
  const answers = (attested: unknown, status = 200): Fetcher => async url => {
    asked.push(url);
    if (status !== 200) return { ok: false, status, json: async () => ({}) };
    if (url.includes("/-/npm/v1/attestations/")) return attested === undefined ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, status: 200, json: async () => attested };
    return { ok: true, status: 200, json: async () => manifest };
  };
  assert.equal(await npmProvenance(VERSION, answers(attestations(statement()))), null);
  assert.deepEqual(asked.sort(), [`https://registry.npmjs.org/-/npm/v1/attestations/pikibun@${VERSION}`, `https://registry.npmjs.org/pikibun/${VERSION}`]);
  assert.equal(await npmProvenance(VERSION, answers(undefined)), "it has no provenance");
  await assert.rejects(npmProvenance(VERSION, answers(attestations(statement()), 503)), /npm answered 503/);
});
