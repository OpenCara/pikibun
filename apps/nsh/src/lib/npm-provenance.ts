export const NPM_REGISTRY = "https://registry.npmjs.org";
export const COMMAND_PACKAGE = "pikibun";
export const RELEASE_REPOSITORY = "https://github.com/OpenCara/pikibun";
export const RELEASE_REPOSITORY_ID = "1402217991";
export const RELEASE_WORKFLOW = ".github/workflows/release.yml";
const SLSA_PROVENANCE = "https://slsa.dev/provenance/v1";
const GITHUB_WORKFLOW_BUILD = "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1";
const IN_TOTO = "application/vnd.in-toto+json";
const SHA512 = /^sha512-([A-Za-z0-9+/]{86}==)$/;

type Answer = { ok: boolean; status: number; json(): Promise<unknown> };
export type Fetcher = (url: string, init: { headers: Record<string, string> }) => Promise<Answer>;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function bytesOf(base64: string): Uint8Array | null {
  let binary: string;
  try { binary = atob(base64); } catch { return null; }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function integritySha512(integrity: unknown): string | null {
  if (typeof integrity !== "string") return null;
  for (const part of integrity.trim().split(/\s+/)) {
    const encoded = SHA512.exec(part)?.[1];
    const bytes = encoded ? bytesOf(encoded) : null;
    if (bytes && bytes.length === 64) return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
  }
  return null;
}

function statementOf(entry: Record<string, unknown>): Record<string, unknown> | undefined {
  const envelope = record(record(entry.bundle)?.dsseEnvelope);
  if (!envelope || envelope.payloadType !== IN_TOTO || typeof envelope.payload !== "string") return undefined;
  const bytes = bytesOf(envelope.payload);
  if (!bytes) return undefined;
  try { return record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))); } catch { return undefined; }
}

export function provenanceProblem(version: string, manifest: unknown, attestations: unknown): string | null {
  const meta = record(manifest);
  if (meta?.name !== COMMAND_PACKAGE || meta.version !== version) return `npm's answer isn't ${COMMAND_PACKAGE} ${version}`;
  const sha512 = integritySha512(record(meta.dist)?.integrity);
  if (!sha512) return "npm names no SHA-512 for its package";
  const list = record(attestations)?.attestations;
  const entries = Array.isArray(list) ? list.map(record).filter((entry): entry is Record<string, unknown> => entry?.predicateType === SLSA_PROVENANCE) : [];
  if (!entries.length) return "it has no provenance";
  const subject = `pkg:npm/${COMMAND_PACKAGE}@${version}`;
  let problem = "its provenance can't be read";
  for (const entry of entries) {
    const statement = statementOf(entry);
    if (!statement || statement.predicateType !== SLSA_PROVENANCE) continue;
    const subjects = Array.isArray(statement.subject) ? statement.subject.map(record) : [];
    if (!subjects.some(item => item?.name === subject && record(item.digest)?.sha512 === sha512)) {
      problem = "its provenance is for another package";
      continue;
    }
    const build = record(record(statement.predicate)?.buildDefinition);
    const workflow = record(record(build?.externalParameters)?.workflow);
    const github = record(record(build?.internalParameters)?.github);
    if (build?.buildType !== GITHUB_WORKFLOW_BUILD || workflow?.repository !== RELEASE_REPOSITORY || github?.repository_id !== RELEASE_REPOSITORY_ID) {
      problem = `it was built from ${typeof workflow?.repository === "string" ? workflow.repository : "somewhere else"}, not ${RELEASE_REPOSITORY}`;
      continue;
    }
    if (workflow.path !== RELEASE_WORKFLOW || workflow.ref !== `refs/tags/cli-v${version}`) {
      problem = `it was built by ${String(workflow.path)} on ${String(workflow.ref)}, not by ${RELEASE_WORKFLOW} on the tag cli-v${version}`;
      continue;
    }
    return null;
  }
  return problem;
}

async function answer(fetcher: Fetcher, url: string): Promise<unknown> {
  const response = await fetcher(url, { headers: { Accept: "application/json", "User-Agent": "Pikibun-App" } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`npm answered ${response.status}`);
  return response.json();
}

export async function npmProvenance(version: string, fetcher: Fetcher = (url, init) => fetch(url, init)): Promise<string | null> {
  const [manifest, attestations] = await Promise.all([
    answer(fetcher, `${NPM_REGISTRY}/${COMMAND_PACKAGE}/${encodeURIComponent(version)}`),
    answer(fetcher, `${NPM_REGISTRY}/-/npm/v1/attestations/${COMMAND_PACKAGE}@${encodeURIComponent(version)}`),
  ]);
  return provenanceProblem(version, manifest, attestations);
}
