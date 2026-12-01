import { CLAIM_FILE, claimProof, claimText, GIST_ID, githubClaim, githubClaimValue, GITHUB_CLAIM_SETTING, GITHUB_LOGIN, type GithubClaim } from "../../../../packages/shared/src/mesh-claims.js";
import type { MeshLogs } from "../../../../packages/shared/src/mesh-logs.js";
import { RunnerError } from "../protocol.js";
import type { HostCredentials } from "./credentials.js";

const API = "https://api.github.com";
const TIMEOUT_MS = 20_000;
const GIST_BYTES = 256 * 1024;
const CHECKED_MS = 60 * 60_000;
const FAILED_MS = 5 * 60_000;
const PEOPLE = 200;
const PERSON = /^[A-Za-z0-9_-]{43}$/;

export interface CheckedClaim { login: string; id: number; verified: boolean; checkedAt: string; reason?: string }

function headers(token: string | undefined): Record<string, string> {
  return { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "OpenCara-Agent-Workspace", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

async function json(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (text.length > GIST_BYTES) throw new RunnerError(502, "GitHub's answer was too large to read");
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { throw new RunnerError(502, "GitHub's answer wasn't understood"); }
}

async function asked(request: typeof fetch, path: string, token: string | undefined, body?: unknown): Promise<Response> {
  try {
    return await request(`${API}${path}`, {
      method: body === undefined ? "GET" : "POST", redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { ...headers(token), ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch { throw new RunnerError(502, "GitHub could not be reached. Try again later"); }
}

function owner(gist: Record<string, unknown>): { login: string; id: number } | undefined {
  const found = gist.owner as { login?: unknown; id?: unknown } | null;
  return found && typeof found.login === "string" && GITHUB_LOGIN.test(found.login) && Number.isSafeInteger(found.id) ? { login: found.login, id: found.id as number } : undefined;
}

function proves(gist: Record<string, unknown>, person: string): boolean {
  const files = gist.files && typeof gist.files === "object" ? Object.values(gist.files as Record<string, unknown>) : [];
  return gist.public === true && files.some(file => {
    const content = (file as { content?: unknown; truncated?: unknown } | null)?.content;
    return typeof content === "string" && (file as { truncated?: unknown }).truncated !== true && content.split(/\r?\n/).some(line => line.trim() === claimProof(person));
  });
}

export async function gistProves(claim: GithubClaim, person: string, token?: string, request: typeof fetch = fetch): Promise<{ verified: boolean; reason?: string }> {
  const response = await asked(request, `/gists/${claim.gist}`, token);
  if (response.status === 404) { await response.body?.cancel(); return { verified: false, reason: "GitHub has no such gist" }; }
  if (response.status !== 200) { await response.body?.cancel(); throw new RunnerError(response.status === 403 || response.status === 429 ? 429 : 502, "GitHub didn't say whether that gist is theirs. Try again later"); }
  const gist = await json(response);
  const whose = owner(gist);
  if (!whose || whose.id !== claim.id || whose.login.toLowerCase() !== claim.login.toLowerCase()) return { verified: false, reason: "The gist is another account's" };
  return proves(gist, person) ? { verified: true } : { verified: false, reason: "The gist is not public, or doesn't name this identity" };
}

export class HostClaims {
  readonly #checked = new Map<string, { at: number; key: string; found: CheckedClaim }>();

  constructor(private readonly logs: MeshLogs, private readonly credentials: HostCredentials, private readonly now: () => number, private readonly request: typeof fetch = fetch) {}

  async #token(): Promise<string | undefined> {
    return (await this.credentials.list()).find(item => item.provider === "github" && !item.repositories)?.token ?? (await this.credentials.list()).find(item => item.provider === "github")?.token;
  }

  async claim(input: { gist?: unknown; credential?: unknown; remove?: unknown }): Promise<{ claim: GithubClaim | null; proof: string }> {
    const { person } = await this.logs.me();
    if (input.remove === true) {
      await this.logs.set(GITHUB_CLAIM_SETTING, null);
      this.#checked.delete(person);
      return { claim: null, proof: claimProof(person) };
    }
    const kept = (await this.credentials.list()).filter(item => item.provider === "github");
    const credential = typeof input.credential === "string" ? kept.find(item => item.id === input.credential) : kept.find(item => !item.repositories) ?? kept[0];
    let claim: GithubClaim;
    if (input.gist !== undefined) {
      if (typeof input.gist !== "string" || !GIST_ID.test(input.gist)) throw new RunnerError(400, "A gist is named by its ID: the letters and digits at the end of its address");
      const response = await asked(this.request, `/gists/${input.gist}`, credential?.token);
      if (response.status !== 200) { await response.body?.cancel(); throw new RunnerError(response.status === 404 ? 404 : 502, response.status === 404 ? "GitHub has no such gist" : "GitHub didn't give that gist. Try again later"); }
      const gist = await json(response);
      const whose = owner(gist);
      if (!whose) throw new RunnerError(422, "That gist has no owner: a gist made without signing in proves nothing");
      if (!proves(gist, person)) throw new RunnerError(422, `That gist isn't public, or has no line that says exactly: ${claimProof(person)}`);
      claim = { ...whose, gist: input.gist };
    } else {
      if (!credential) throw new RunnerError(409, `This host keeps no token for github.com to publish the proof with. Keep one (pikibun mesh credential github.com), or make a public gist with the line "${claimProof(person)}" and name it with --gist`);
      const user = await asked(this.request, "/user", credential.token);
      if (user.status !== 200) { await user.body?.cancel(); throw new RunnerError(409, "GitHub no longer accepts the credential this host keeps for it"); }
      const whose = owner({ owner: await json(user) });
      if (!whose) throw new RunnerError(502, "GitHub's answer wasn't understood");
      const made = await asked(this.request, "/gists", credential.token, { description: "Pikibun identity", public: true, files: { [CLAIM_FILE]: { content: claimText(person) } } });
      if (made.status !== 201) {
        await made.body?.cancel();
        throw new RunnerError(403, `The token this host keeps for github.com can't make a gist. Make a public gist yourself with the line "${claimProof(person)}", and name it with --gist`);
      }
      const gist = (await json(made)).id;
      if (typeof gist !== "string" || !GIST_ID.test(gist)) throw new RunnerError(502, "GitHub's answer wasn't understood");
      claim = { ...whose, gist };
    }
    await this.logs.set(GITHUB_CLAIM_SETTING, githubClaimValue(claim));
    this.#checked.delete(person);
    return { claim, proof: claimProof(person) };
  }

  async check(people: readonly unknown[]): Promise<Record<string, CheckedClaim | null>> {
    const found: Record<string, CheckedClaim | null> = {};
    const token = await this.#token();
    for (const person of people.slice(0, PEOPLE)) {
      if (typeof person !== "string" || !PERSON.test(person)) continue;
      const claim = githubClaim((await this.logs.store.user(person).catch(() => undefined))?.settings);
      if (!claim) { found[person] = null; continue; }
      const key = `${claim.login}\0${claim.id}\0${claim.gist}`;
      const known = this.#checked.get(person);
      if (known && known.key === key && this.now() - known.at < (known.found.verified ? CHECKED_MS : FAILED_MS)) { found[person] = known.found; continue; }
      let checked: CheckedClaim;
      try { checked = { login: claim.login, id: claim.id, ...await gistProves(claim, person, token, this.request), checkedAt: new Date(this.now()).toISOString() }; }
      catch (error) {
        if (!(error instanceof RunnerError)) throw error;
        found[person] = known?.key === key ? known.found : { login: claim.login, id: claim.id, verified: false, checkedAt: new Date(this.now()).toISOString(), reason: error.message };
        continue;
      }
      if (this.#checked.size > 2000) this.#checked.clear();
      this.#checked.set(person, { at: this.now(), key, found: checked });
      found[person] = checked;
    }
    return found;
  }
}
