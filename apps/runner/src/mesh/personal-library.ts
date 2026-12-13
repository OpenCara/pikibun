import { setTimeout as delay } from "node:timers/promises";
import type { WorkspaceSkill, WorkspaceSkills } from "../../../../packages/shared/src/host-extensions.js";
import { askOwn } from "../../../../packages/shared/src/mesh-asks.js";
import { BUNDLE_DIGEST, BUNDLE_FORMAT, bundledSkills, bundleKinds, parseBundle, type Bundle, type BundleFile, type BundleKind } from "../../../../packages/shared/src/mesh-bundles.js";
import { MeshError, type MeshEndpoint } from "../../../../packages/shared/src/mesh-endpoint.js";
import type { MeshLogs } from "../../../../packages/shared/src/mesh-logs.js";
import type { OfferedBundle } from "../../../../packages/shared/src/mesh-offers.js";
import type { MeshOwnAction } from "../../../../packages/shared/src/mesh.js";
import type { FailureLog } from "../failure-log.js";
import { RunnerError } from "../protocol.js";
import type { HostBundles } from "./bundles.js";
import { HostLibrary, LIBRARY_ID, LibraryFull, libraryLimits, librarySummary, parseLibrary, type LibraryItem } from "./library.js";
import { parseTombstones } from "./personal-records.js";

export const OWN_LIBRARY: readonly MeshOwnAction[] = ["library", "library-add", "library-remove", "library-sync", "library-bundle"];
export const LOOSE_SOURCE = "personal:personal";
export const pluginSource = (name: string) => `library:${name}`;

const SYNC_TIMEOUT = 20_000;
const FETCH_TIMEOUT = 20_000;
const FETCH_WAIT_MS = 1_500;
const RETRY_MS = 60_000;
const SKILLS_A_SOURCE = 20;

function fields(value: unknown, known: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.keys(value).every(key => known.includes(key)) ? value as Record<string, unknown> : undefined;
}

export interface PersonalLibraryOptions {
  directory: string;
  logs: MeshLogs;
  endpoint?: MeshEndpoint;
  bundles: HostBundles;
  now: () => number;
  failures: FailureLog;
  describe(kind: BundleKind, name: string, files: readonly BundleFile[], description?: string): Promise<OfferedBundle>;
}

export class PersonalLibrary {
  readonly store: HostLibrary;
  readonly #misses = new Map<string, number>();
  readonly #fetches = new Map<string, Promise<Bundle | undefined>>();
  #sharing?: Promise<boolean>;
  #shareAgain = false;

  constructor(private readonly options: PersonalLibraryOptions) {
    this.store = new HostLibrary(options.directory);
  }

  async perform(action: MeshOwnAction, body: unknown, peer: string): Promise<unknown> {
    if (action === "library") return { items: (await this.store.list()).map(librarySummary) };
    if (action === "library-add") {
      const input = fields(body, ["kind", "name", "files", "description"]);
      if (!input || !(bundleKinds as readonly unknown[]).includes(input.kind) || typeof input.name !== "string" || !Array.isArray(input.files)
        || (input.description !== undefined && typeof input.description !== "string")) throw new RunnerError(400, "A skill or a plugin goes in your library as its kind, its name and its files");
      return { item: librarySummary(await this.add(input.kind as BundleKind, input.name, input.files as BundleFile[], input.description as string | undefined)) };
    }
    if (action === "library-remove") {
      const id = fields(body, ["id"])?.id;
      if (typeof id !== "string" || !LIBRARY_ID.test(id)) throw new RunnerError(400, "A skill or a plugin leaves your library by its ID");
      await this.remove(id);
      return { removed: true };
    }
    if (action === "library-sync") {
      const input = fields(body, ["items", "removed"]);
      const theirs = parseLibrary(input?.items);
      const removed = parseTombstones(input?.removed, LIBRARY_ID, libraryLimits.removed);
      if (!theirs || !removed) throw new RunnerError(400, "That isn't a host's library and what it removed");
      const mine = await this.store.list();
      const gone = await this.store.removed(this.options.now);
      if (await this.#merged(theirs, removed)) void this.share(peer);
      return { items: mine, removed: gone };
    }
    const digest = fields(body, ["digest"])?.digest;
    if (typeof digest !== "string" || !BUNDLE_DIGEST.test(digest)) throw new RunnerError(400, "A library's files are asked for by their digest");
    if (!await this.store.has(digest)) throw new RunnerError(404, "This host's copy of your library names no such files");
    const bundle = await this.options.bundles.get(digest);
    if (!bundle) throw new RunnerError(404, "This host doesn't keep those files");
    return { format: BUNDLE_FORMAT, files: bundle.files };
  }

  async add(kind: BundleKind, name: string, files: readonly BundleFile[], description?: string): Promise<LibraryItem> {
    let described: OfferedBundle;
    try { described = await this.options.describe(kind, name, files, description); }
    catch (error) {
      if (error instanceof MeshError) throw new RunnerError(error.status, error.message);
      throw error;
    }
    let item: LibraryItem;
    try { item = await this.store.add(described, this.options.now, this.options.logs.device); }
    catch (error) {
      if (error instanceof LibraryFull) throw new RunnerError(409, error.message);
      throw error;
    }
    void this.share();
    return item;
  }

  async remove(id: string): Promise<void> {
    if (!await this.store.remove(id, this.options.now)) throw new RunnerError(404, "Your library holds no skill or plugin with that ID on this host");
    void this.share();
  }

  async #merged(theirs: readonly LibraryItem[], removed: Record<string, string>): Promise<boolean> {
    const merged = await this.store.merge(theirs, removed, this.options.now);
    for (const item of (await this.store.list()).filter(kept => merged.added.includes(kept.id))) void this.bundle(item);
    return merged.added.length > 0 || merged.removed.length > 0;
  }

  share(except?: string): Promise<boolean> {
    if (this.#sharing) {
      this.#shareAgain = true;
      return this.#sharing;
    }
    const sharing = this.#share(except).catch(error => { this.options.failures.report("Passing a person's library of skills between their hosts failed", error); return false; })
      .finally(() => { this.#sharing = undefined; });
    this.#sharing = sharing;
    return sharing.then(changed => {
      if (!this.#shareAgain) return changed;
      this.#shareAgain = false;
      return this.share();
    });
  }

  async #share(except?: string): Promise<boolean> {
    const { endpoint, logs, now } = this.options;
    if (!endpoint) return false;
    const me = await logs.me();
    let changed = false;
    for (const device of me.state.devices) {
      if (device.kind !== "host" || device.key === logs.device || device.key === except || !device.address) continue;
      try {
        const answer = await askOwn(endpoint, me.person, device.address, "library-sync", { items: await this.store.list(), removed: await this.store.removed(now) }, { timeoutMs: SYNC_TIMEOUT });
        if (answer.status !== 200) continue;
        const said = fields(answer.body, ["items", "removed"]);
        const theirs = parseLibrary(said?.items);
        const removed = parseTombstones(said?.removed, LIBRARY_ID, libraryLimits.removed);
        if (theirs && removed && await this.#merged(theirs, removed)) changed = true;
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
      }
    }
    return changed;
  }

  bundle(item: LibraryItem, wait = true): Promise<Bundle | undefined> {
    return this.options.bundles.get(item.digest).then(kept => {
      if (kept || !this.options.endpoint) return kept;
      const missed = this.#misses.get(item.digest);
      if (missed !== undefined && this.options.now() - missed < RETRY_MS) return undefined;
      let fetching = this.#fetches.get(item.digest);
      if (!fetching) {
        fetching = this.#fetch(item).catch(error => { this.options.failures.report("Fetching a skill of your library from your other hosts failed", error); return undefined; })
          .finally(() => { this.#fetches.delete(item.digest); });
        this.#fetches.set(item.digest, fetching);
      }
      if (!wait) return fetching;
      return Promise.race([fetching, delay(FETCH_WAIT_MS, undefined, { ref: false })]);
    });
  }

  async #fetch(item: LibraryItem): Promise<Bundle | undefined> {
    const { endpoint, logs, bundles } = this.options;
    const me = await logs.me();
    const hosts = me.state.devices.filter(device => device.kind === "host" && device.key !== logs.device && device.address)
      .sort((left, right) => Number(right.key === item.origin) - Number(left.key === item.origin));
    for (const device of hosts) {
      try {
        const answer = await askOwn(endpoint!, me.person, device.address!, "library-bundle", { digest: item.digest }, { timeoutMs: FETCH_TIMEOUT });
        const bundle = answer.status === 200 ? parseBundle(answer.body) : undefined;
        const kept = bundle ? await bundles.put(bundle.files, item.digest) : undefined;
        if (kept) return kept.bundle;
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
      }
    }
    if (this.#misses.size > 2000) this.#misses.clear();
    this.#misses.set(item.digest, this.options.now());
    return undefined;
  }

  async skills(): Promise<WorkspaceSkills[]> {
    const loose: WorkspaceSkill[] = [];
    const found: WorkspaceSkills[] = [];
    const items = await this.store.list();
    const bundles = await Promise.all(items.map(item => this.bundle(item)));
    for (const [index, item] of items.entries()) {
      const bundle = bundles[index];
      if (!bundle) continue;
      const skills = bundledSkills(item.kind, bundle, item.name);
      if (item.kind === "plugin") { if (skills.length) found.push({ source: pluginSource(item.name), skills }); }
      else for (const skill of skills) if (!loose.some(other => other.name === skill.name)) loose.push(skill);
    }
    for (let at = 0; at < loose.length; at += SKILLS_A_SOURCE) {
      found.push({ source: at ? `${LOOSE_SOURCE}-${at / SKILLS_A_SOURCE + 1}` : LOOSE_SOURCE, skills: loose.slice(at, at + SKILLS_A_SOURCE) });
    }
    return found;
  }
}
