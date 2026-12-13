import { randomBytes } from "node:crypto";
import { askOwn } from "../../../../packages/shared/src/mesh-asks.js";
import { MeshError, type MeshEndpoint } from "../../../../packages/shared/src/mesh-endpoint.js";
import type { MeshLogs } from "../../../../packages/shared/src/mesh-logs.js";
import {
  parseTemplate, parseTemplateMarks, TEMPLATE_ID, templateBytes, templateLimits, templateName, templateParts, templateSummary, type TemplateMark, type TemplateParts,
  type WorkspaceTemplate,
} from "../../../../packages/shared/src/mesh-templates.js";
import type { MeshOwnAction } from "../../../../packages/shared/src/mesh.js";
import type { FailureLog } from "../failure-log.js";
import { RunnerError } from "../protocol.js";
import { parseTombstones, SealedRecords, validOrigin, type RemovedRecords } from "./personal-records.js";

export const OWN_TEMPLATES: readonly MeshOwnAction[] = ["templates", "template-save", "template-get", "template-remove", "templates-sync"];
export const TEMPLATES_DIRECTORY = "templates";

const SYNC_TIMEOUT = 20_000;
const FETCH_TIMEOUT = 20_000;

export type KeptTemplate = WorkspaceTemplate & { origin?: string };

export class TemplatesFull extends Error {}

function fields(value: unknown, known: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.keys(value).every(key => known.includes(key)) ? value as Record<string, unknown> : undefined;
}

function parsed(id: string, value: unknown): KeptTemplate | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { version, origin, ...rest } = value as Record<string, unknown>;
  if ((version !== undefined && version !== 1) || (origin !== undefined && !validOrigin(origin))) return undefined;
  const template = parseTemplate(rest);
  return template && template.id === id ? { ...template, ...(origin !== undefined ? { origin: origin as string } : {}) } : undefined;
}

const same = (left: { name: string }, right: { name: string }) => left.name.toLowerCase() === right.name.toLowerCase();
const newer = (left: TemplateMark, right: TemplateMark) => left.addedAt > right.addedAt || (left.addedAt === right.addedAt && left.id > right.id);
const mark = (template: TemplateMark): TemplateMark => ({ id: template.id, name: template.name, addedAt: template.addedAt });
const bare = ({ origin: _origin, ...template }: KeptTemplate): WorkspaceTemplate => template;

export class HostTemplates {
  readonly #records: SealedRecords<KeptTemplate>;

  constructor(mesh: string) {
    this.#records = new SealedRecords(mesh, TEMPLATES_DIRECTORY, {
      id: TEMPLATE_ID, limits: { records: templateLimits.templates, fileBytes: templateLimits.bytes * 2, removed: templateLimits.removed, removedDays: templateLimits.removedDays },
      parse: parsed, order: (left, right) => (left.name.toLowerCase() < right.name.toLowerCase() ? -1 : left.name.toLowerCase() > right.name.toLowerCase() ? 1 : 0),
    });
  }

  list(): Promise<KeptTemplate[]> {
    return this.#records.list();
  }

  get(id: string): Promise<KeptTemplate | undefined> {
    return this.#records.get(id);
  }

  removed(now: () => number = Date.now): Promise<RemovedRecords> {
    return this.#records.removed(now);
  }

  async merge(theirs: readonly KeptTemplate[], removed: RemovedRecords, now: () => number = Date.now): Promise<{ added: string[]; removed: string[] }> {
    const superseded = await this.#records.serial(async () => {
      const gone = { ...await this.#records.tombstones.read(now), ...removed };
      const coming = theirs.filter(item => gone[item.id] === undefined);
      const dropped: string[] = [];
      for (const item of await this.list()) {
        if (coming.some(other => other.id !== item.id && same(other, item) && newer(other, item)) && await this.#records.drop(item.id, now)) dropped.push(item.id);
      }
      return dropped;
    });
    const merged = await this.#records.merge(theirs, removed, now);
    const replaced = await this.#records.serial(async () => {
      const kept = await this.list();
      const dropped: string[] = [];
      for (const item of kept) {
        if (kept.some(other => other.id !== item.id && same(other, item) && newer(other, item)) && await this.#records.drop(item.id, now)) dropped.push(item.id);
      }
      return dropped;
    });
    return { added: merged.added.filter(id => !replaced.includes(id)), removed: [...superseded, ...merged.removed, ...replaced] };
  }

  add(name: string, from: WorkspaceTemplate["from"], parts: TemplateParts, now: () => number = Date.now, origin?: string): Promise<KeptTemplate> {
    return this.#records.serial(async () => {
      const kept = await this.list();
      const replaced = kept.filter(item => same(item, { name }));
      if (!replaced.length && kept.length >= templateLimits.templates) throw new TemplatesFull(`You keep at most ${templateLimits.templates} workspace templates`);
      const latest = replaced.reduce((at, item) => (item.addedAt > at ? item.addedAt : at), "");
      const stamp = new Date(now()).toISOString();
      const addedAt = latest && stamp <= latest ? new Date(Date.parse(latest) + 1).toISOString() : stamp;
      for (const item of replaced) await this.#records.drop(item.id, now);
      return this.#records.write({ id: randomBytes(8).toString("hex"), name, addedAt, from, ...parts, ...(origin !== undefined ? { origin } : {}) }, "create");
    });
  }

  remove(id: string, now: () => number = Date.now): Promise<boolean> {
    return this.#records.remove(id, now);
  }

  async marks(): Promise<TemplateMark[]> {
    return (await this.list()).map(mark);
  }
}

export interface PersonalTemplatesOptions {
  directory: string;
  logs: MeshLogs;
  endpoint?: MeshEndpoint;
  now: () => number;
  failures: FailureLog;
}

export class PersonalTemplates {
  readonly store: HostTemplates;
  #sharing?: Promise<boolean>;
  #shareAgain = false;

  constructor(private readonly options: PersonalTemplatesOptions) {
    this.store = new HostTemplates(options.directory);
  }

  async perform(action: MeshOwnAction | "template-use", body: unknown, peer: string): Promise<unknown> {
    if (action === "templates") return { templates: (await this.store.list()).map(templateSummary) };
    if (action === "template-save") {
      const input = fields(body, ["workspace", "name"]);
      const name = templateName(input?.name);
      if (!input || typeof input.workspace !== "string" || !input.workspace || !name) throw new RunnerError(400, `A template is saved from a workspace, under a name of 1 to ${templateLimits.name} characters`);
      return { template: templateSummary(await this.save(input.workspace, name)) };
    }
    if (action === "template-get") {
      const id = fields(body, ["id"])?.id;
      if (typeof id !== "string" || !TEMPLATE_ID.test(id)) throw new RunnerError(400, "A template is asked for by its ID");
      const found = await this.store.get(id);
      if (!found) throw new RunnerError(404, "This host keeps no template of yours with that ID");
      return { template: bare(found) };
    }
    if (action === "template-remove") {
      const id = fields(body, ["id"])?.id;
      if (typeof id !== "string" || !TEMPLATE_ID.test(id)) throw new RunnerError(400, "A template is removed by its ID");
      if (!await this.store.remove(id, this.options.now)) throw new RunnerError(404, "This host keeps no template of yours with that ID");
      void this.share();
      return { removed: true };
    }
    if (action === "template-use") {
      const input = fields(body, ["id", "name"]);
      if (!input || typeof input.id !== "string" || !TEMPLATE_ID.test(input.id) || typeof input.name !== "string") throw new RunnerError(400, "A workspace is founded from a template by the template's ID, with a name");
      const found = await this.store.get(input.id);
      if (!found) throw new RunnerError(404, "This host keeps no template of yours with that ID");
      try { return { ...await this.options.logs.foundCopy(input.name, found.settings, found.extensions, true), template: found.name }; }
      catch (error) {
        if (error instanceof MeshError) throw new RunnerError(error.status, error.message);
        throw error;
      }
    }
    const input = fields(body, ["templates", "removed"]);
    const theirs = parseTemplateMarks(input?.templates);
    const removed = parseTombstones(input?.removed, TEMPLATE_ID, templateLimits.removed);
    if (!theirs || !removed) throw new RunnerError(400, "That isn't a host's templates and what it removed");
    const mine = await this.store.marks();
    const gone = await this.store.removed(this.options.now);
    void this.#merged(theirs, removed, peer).then(changed => { if (changed) void this.share(peer); })
      .catch(error => this.options.failures.report("Taking a person's workspace templates from another of their hosts failed", error));
    return { templates: mine, removed: gone };
  }

  async save(workspace: string, name: string): Promise<KeptTemplate> {
    const { logs, now } = this.options;
    const { person } = await logs.me();
    const known = (await logs.workspaces()).find(item => item.id === workspace) ?? (await logs.workspaces()).find(item => item.name === workspace);
    const state = known ? await logs.store.workspace(await logs.current(known.id)) : undefined;
    if (!known || !state) throw new RunnerError(404, "This host keeps no such workspace of yours: a template is saved from a workspace's log");
    if (!state.roles[person]) throw new RunnerError(403, "A template is saved from a workspace you are a member of");
    const parts = templateParts(state);
    const from = { workspace: known.id, name: state.name };
    if (templateBytes({ id: "0".repeat(16), name, addedAt: new Date(0).toISOString(), from, ...parts }) > templateLimits.bytes) {
      throw new RunnerError(413, `A template holds at most ${templateLimits.bytes / 1024} KiB of settings and extensions, and this workspace's are more`);
    }
    let made: KeptTemplate;
    try { made = await this.store.add(name, from, parts, now, logs.device); }
    catch (error) {
      if (error instanceof TemplatesFull) throw new RunnerError(409, error.message);
      throw error;
    }
    void this.share();
    return made;
  }

  async #merged(theirs: readonly TemplateMark[], removed: RemovedRecords, device: string): Promise<boolean> {
    const { endpoint, logs, now } = this.options;
    let changed = (await this.store.merge([], removed, now)).removed.length > 0;
    const mine = await this.store.list();
    const gone = await this.store.removed(now);
    const wanted = theirs.filter(item => gone[item.id] === undefined && !mine.some(kept => kept.id === item.id || (same(kept, item) && !newer(item, kept))));
    if (!wanted.length || !endpoint) return changed;
    const me = await logs.me();
    const address = me.state.devices.find(item => item.key === device && item.kind === "host")?.address;
    if (!address) return changed;
    const fetched: KeptTemplate[] = [];
    for (const item of wanted) {
      try {
        const answer = await askOwn(endpoint, me.person, address, "template-get", { id: item.id }, { timeoutMs: FETCH_TIMEOUT });
        const template = answer.status === 200 ? parseTemplate(fields(answer.body, ["template"])?.template) : undefined;
        if (template && template.id === item.id) fetched.push({ ...template, origin: device });
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
      }
    }
    const merged = await this.store.merge(fetched, {}, now);
    if (merged.added.length || merged.removed.length) changed = true;
    return changed;
  }

  share(except?: string): Promise<boolean> {
    if (this.#sharing) {
      this.#shareAgain = true;
      return this.#sharing;
    }
    const sharing = this.#share(except).catch(error => { this.options.failures.report("Passing a person's workspace templates between their hosts failed", error); return false; })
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
        const answer = await askOwn(endpoint, me.person, device.address, "templates-sync", { templates: await this.store.marks(), removed: await this.store.removed(now) }, { timeoutMs: SYNC_TIMEOUT });
        if (answer.status !== 200) continue;
        const said = fields(answer.body, ["templates", "removed"]);
        const theirs = parseTemplateMarks(said?.templates);
        const removed = parseTombstones(said?.removed, TEMPLATE_ID, templateLimits.removed);
        if (theirs && removed && await this.#merged(theirs, removed, device.key)) changed = true;
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
      }
    }
    return changed;
  }
}
