import { askOwn } from "../../../../packages/shared/src/mesh-asks.js";
import { ACCOUNT_FILE, AccountBackups, parseAccountSession } from "../../../../packages/shared/src/mesh-account.js";
import { MeshError, type MeshAsked, type MeshEndpoint } from "../../../../packages/shared/src/mesh-endpoint.js";
import type { MeshLogs } from "../../../../packages/shared/src/mesh-logs.js";
import { credentialOfferName, modelKeyOfferName } from "../../../../packages/shared/src/mesh-offers.js";
import { parseKeptPreferences, preferencesSetBy } from "../../../../packages/shared/src/mesh-preferences.js";
import { deviceStanding } from "../../../../packages/shared/src/mesh-sessions.js";
import { trustedHosts, untrustsHost } from "../../../../packages/shared/src/mesh-trust.js";
import { browserMayAsk, type MeshAddress, type MeshOwnRequest, type MeshResponse } from "../../../../packages/shared/src/mesh.js";
import type { FailureLog } from "../failure-log.js";
import { RunnerError } from "../protocol.js";
import { CredentialRefused, credentialSummary, forgeAuthorization, parseCredentials, parseRemoved, replacedBySignIn, type HostCredential, type HostCredentials, type NewCredential, type RemovedCredentials } from "./credentials.js";
import { forgeApi } from "./forges.js";
import { GitHubApi } from "./github.js";
import { gitProviders, validRepositoryName } from "../../../../packages/shared/src/repositories.js";
import { GitHubDeviceSignIns } from "./github-device.js";
import type { HostFacet } from "./host-settings.js";
import { bundledSkills, bundleKinds, BundleRefused, type BundleFile, type BundleKind } from "../../../../packages/shared/src/mesh-bundles.js";
import type { HostBundles } from "./bundles.js";
import type { HostClaims } from "./claims.js";
import { ModelKeyRefused, modelKeySummary, parseModelKeys, type HostModelKey, type HostModelKeys, type NewModelKey } from "./model-keys.js";
import { parseBackupKeys, parseKeyHolders, type BackupKey, type KeyHolders } from "../../../../packages/shared/src/mesh-backup.js";

export interface HeldBackupKeys {
  held(device: string, make?: boolean): Promise<{ keys: BackupKey[]; hosts: KeyHolders }>;
  keep(value: unknown, said: { from: string; device: string; hosts: KeyHolders }): Promise<unknown>;
}

const SYNC_TIMEOUT = 20_000;
const PREFERENCES_EVERY_MS = 5 * 60_000;
const NOT_YOURS = "This host is another person's: a host answers that for its own person's devices only";

function fields(value: unknown, known: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.keys(value).every(key => known.includes(key)) ? value as Record<string, unknown> : undefined;
}

export class OwnRequests {
  #syncing?: Promise<void>;
  #again?: Promise<void>;
  #sharing?: Promise<void>;
  #shareAgain?: Promise<void>;
  #sharedAt = -Infinity;
  #unconfirmed = false;

  constructor(private readonly logs: MeshLogs, private readonly endpoint: MeshEndpoint | undefined, private readonly credentials: HostCredentials,
    private readonly now: () => number, private readonly failures: FailureLog, private readonly host?: HostFacet, private readonly bundles?: HostBundles,
    private readonly more?: { handles(action: MeshOwnRequest["action"]): boolean; perform(action: MeshOwnRequest["action"], body: unknown, peer: string): Promise<unknown>; share?(): Promise<void> },
    private readonly claims?: HostClaims, private readonly devices: GitHubDeviceSignIns = new GitHubDeviceSignIns(now), private readonly modelKeys?: HostModelKeys,
    private readonly backupKeys?: HeldBackupKeys) {}

  async answer(request: MeshOwnRequest, peer: string, asked: MeshAsked): Promise<MeshResponse> {
    const me = await this.logs.me();
    if (request.person !== me.person) throw new MeshError(404, NOT_YOURS);
    const standing = deviceStanding(me.state, peer, this.now(), asked.proven());
    if (standing === "unknown") throw new MeshError(403, "This host's copy of its person's log doesn't list this device. If it was enrolled a moment ago, try again shortly");
    if (standing === "expired") throw new MeshError(403, "This browser's key has expired: enrol it again from one of your devices");
    if (standing === "unproven") throw new MeshError(401, "A browser's key is answered only on a connection that proved it");
    if (me.state.devices.find(device => device.key === peer)?.kind === "browser" && !browserMayAsk(request.action)) {
      throw new MeshError(403, `A browser's key doesn't ask its person's hosts for "${request.action}": use the app or one of your hosts`);
    }
    const body = request.body ? await asked.body() : {};
    try {
      return { type: "session", status: 200, body: await this.#perform(request.action, peer, body) };
    } catch (error) {
      if (error instanceof CredentialRefused || error instanceof BundleRefused || error instanceof ModelKeyRefused) return { type: "session", status: 400, body: { error: `${error.message}.` } };
      if (!(error instanceof RunnerError)) throw error;
      return { type: "session", status: error.status, body: { error: error.message } };
    }
  }

  async #account(action: "account" | "account-backup", body: unknown): Promise<unknown> {
    const session = parseAccountSession(await this.logs.keep.read(ACCOUNT_FILE));
    const current = session && Date.parse(session.expiresAt) > this.now() ? session : undefined;
    if (!current) {
      if (action === "account") return { signedIn: false, ...(session ? { origin: session.origin, ended: true } : {}) };
      throw new RunnerError(409, session ? `This host's sign-in to ${session.origin} has ended: sign it in again with "pikibun mesh account sign-in" on it`
        : "This host isn't signed in to an account: \"pikibun mesh account sign-in URL\" on it signs it in");
    }
    const backups = new AccountBackups(current);
    try {
      if (action === "account") {
        const signed = { signedIn: true, origin: current.origin, user: current.user, expiresAt: current.expiresAt };
        try { return { ...signed, backup: await backups.summary() ?? null }; }
        catch (error) { return { ...signed, backup: null, backupError: error instanceof Error ? error.message : String(error) }; }
      }
      const input = fields(body, ["sealed", "replace"]);
      if (!input || typeof input.sealed !== "string" || (input.replace !== undefined && typeof input.replace !== "boolean")) throw new RunnerError(400, "A backup is kept as its sealed file, and whether it replaces the one kept");
      if (input.replace !== true) {
        const kept = await backups.summary();
        if (kept) throw new RunnerError(409, `${current.origin} already keeps a backup, saved on ${kept.savedAt}: replace it to put this one in its place`);
      }
      return { origin: current.origin, ...await backups.save(input.sealed) };
    } catch (error) {
      if (error instanceof MeshError) throw new RunnerError(error.status, error.message);
      throw error;
    }
  }

  async trusted(): Promise<boolean> {
    return trustedHosts((await this.logs.me()).state).includes(this.logs.device);
  }

  async #perform(action: MeshOwnRequest["action"], peer: string, body: unknown): Promise<unknown> {
    if (action === "credentials") {
      return { credentials: (await this.credentials.list()).map(credentialSummary), trusted: await this.trusted() };
    }
    if (action === "credential-add") {
      const input = fields(body, ["host", "token", "provider", "account", "username", "repositories"]);
      if (!input || typeof input.host !== "string" || typeof input.token !== "string" || [input.provider, input.account, input.username].some(item => item !== undefined && typeof item !== "string")
        || (input.repositories !== undefined && (!Array.isArray(input.repositories) || input.repositories.some(item => typeof item !== "string")))) {
        throw new RunnerError(400, "A credential is a host and a token, with a provider, an account's name, a user name and repositories where they are needed");
      }
      const kept = await this.credentials.add(input as unknown as NewCredential, this.now, this.logs.device);
      void this.sync();
      return { credential: credentialSummary(kept) };
    }
    if (action === "model-keys" || action === "model-key-add" || action === "model-key-remove" || action === "model-keys-sync") return this.#modelKeys(action, peer, body);
    if (action === "github-device") {
      if (fields(body, []) === undefined) throw new RunnerError(400, "A GitHub sign-in starts with nothing to say");
      return { signIn: await this.devices.start() };
    }
    if (action === "github-device-check") {
      const id = fields(body, ["id"])?.id;
      if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) throw new RunnerError(400, "A GitHub sign-in is checked by its ID");
      return this.devices.finish(id, async answer => {
        for (const old of replacedBySignIn(await this.credentials.list(), answer.login)) if (!await this.#lent(old.id)) await this.credentials.remove(old.id, this.now);
        const kept = await this.credentials.add({ host: "github.com", provider: "github", token: answer.token, account: answer.login }, this.now, this.logs.device);
        void this.sync();
        return { status: "connected", credential: credentialSummary(kept) };
      });
    }
    if (action === "credential-remove") {
      const id = fields(body, ["id"])?.id;
      if (typeof id !== "string" || !/^[0-9a-f]{16}$/.test(id)) throw new RunnerError(400, "A credential is forgotten by its ID");
      return this.forget(id);
    }
    if (action === "credential-repositories") {
      const input = fields(body, ["id", "fullName"]);
      const fullName = input?.fullName;
      if (fullName !== undefined && (typeof fullName !== "string" || !gitProviders.some(provider => validRepositoryName(provider, fullName)))) {
        throw new RunnerError(400, "A repository is looked up by its name, such as owner/name");
      }
      const credential = (await this.credentials.list()).find(item => item.id === input?.id);
      if (!credential) throw new RunnerError(404, "This host keeps no credential with that ID");
      if (fullName !== undefined && !validRepositoryName(credential.provider, fullName)) {
        throw new RunnerError(400, `That isn't the name of a repository on ${credential.host}`);
      }
      if (credential.provider === "github") {
        const api = new GitHubApi(credential.token);
        return fullName ? api.repository(fullName) : api.repositories();
      }
      const forge = fullName ? forgeApi({ provider: credential.provider, host: credential.host, fullName }, forgeAuthorization(credential, credential)) : undefined;
      if (!forge) throw new RunnerError(501, `An account's repositories are listed for github.com alone, and ${credential.host} has no API to look one up: add a repository by its address`);
      return { repositories: [await forge.repository()], truncated: false };
    }
    if (action === "preferences") {
      const theirs = parseKeptPreferences(fields(body, ["preferences"])?.preferences);
      if (!theirs) throw new RunnerError(400, "That isn't a person's private preferences");
      const { person, state } = await this.logs.me();
      const browser = state.devices.find(device => device.key === peer)?.kind === "browser";
      const merged = await this.logs.preferences.merge(person, browser ? preferencesSetBy(theirs, peer) : theirs);
      if (merged.changed) void this.sharePreferences(peer);
      return { preferences: merged.kept };
    }
    if (action === "account" || action === "account-backup") return this.#account(action, body);
    if (action === "backup-keys-sync") return this.#backupKeysSync(peer, body);
    if (this.more?.handles(action)) return this.more.perform(action, body, peer);
    if (action === "claim-github" || action === "claims-check") {
      if (!this.claims) throw new RunnerError(501, "This host checks no claims");
      if (action === "claim-github") {
        const input = fields(body, ["gist", "credential", "remove"]);
        if (!input) throw new RunnerError(400, "A claim is made with the token this host keeps, or with a gist's ID");
        return this.claims.claim(input);
      }
      const people = fields(body, ["people"])?.people;
      if (!Array.isArray(people)) throw new RunnerError(400, "Name the people whose claims to check");
      return { claims: await this.claims.check(people) };
    }
    if (action === "bundle-put") {
      const input = fields(body, ["kind", "name", "files", "description"]);
      if (!this.bundles || !input || !(bundleKinds as readonly unknown[]).includes(input.kind) || typeof input.name !== "string" || !Array.isArray(input.files)
        || (input.description !== undefined && typeof input.description !== "string")) throw new RunnerError(400, "A skill or a plugin is kept as its kind, its name and its files");
      const kind = input.kind as BundleKind;
      const kept = await this.bundles.put(input.files as BundleFile[]);
      const skills = bundledSkills(kind, kept!.bundle, input.name);
      if (!skills.length) throw new RunnerError(400, kind === "skill" ? "A skill has a SKILL.md, which starts with its name and its description" : "A plugin has skills/<name>/SKILL.md files, each starting with its name and its description");
      const description = typeof input.description === "string" && input.description.trim() ? input.description.trim()
        : kind === "skill" ? skills[0]!.description : `${skills.length} skill${skills.length === 1 ? "" : "s"}: ${skills.map(skill => skill.name).join(", ")}`;
      return { bundle: { kind, name: kind === "skill" ? skills[0]!.name : input.name, description, digest: kept!.digest, bytes: kept!.bytes, skills: skills.map(skill => ({ name: skill.name, description: skill.description })) } };
    }
    if (action === "host" || action === "host-config" || action === "host-model" || action === "host-directories" || action === "host-grant" || action === "host-grant-remove" || action === "host-extension") {
      const host = this.host;
      if (!host) throw new RunnerError(501, "This host runs no sessions, so it has no settings of its own");
      if (action === "host") return host.describe();
      if (action === "host-extension") {
        const input = fields(body, ["action", "source"]);
        if (!input || (input.action !== "install" && input.action !== "remove") || typeof input.source !== "string" || !input.source || input.source.length > 1000) {
          throw new RunnerError(400, "An extension is installed or removed by its source");
        }
        if (!host.extension) throw new RunnerError(501, "This host installs no extensions");
        return { extensions: await host.extension(input.action, input.source) };
      }
      if (action === "host-grant") return { grants: await host.grant(body) };
      if (action === "host-grant-remove") return { grants: await host.revoke(body) };
      if (action === "host-config") return { config: await host.configure(body) };
      if (action === "host-model") {
        const input = fields(body, ["provider", "modelId", "enabled"]);
        if (!input || typeof input.provider !== "string" || !input.provider || input.provider.length > 80 || typeof input.modelId !== "string" || !input.modelId || input.modelId.length > 200
          || typeof input.enabled !== "boolean") throw new RunnerError(400, "Name the model by provider and modelId, and set enabled to true or false");
        await host.model(input.provider, input.modelId, input.enabled);
        const described = await host.describe();
        return { models: described.models, disabledModels: described.disabledModels };
      }
      const path = fields(body, ["path"])?.path;
      if (path !== undefined && (typeof path !== "string" || path.length > 4096)) throw new RunnerError(400, "A directory is named by its path");
      return { listing: await host.directories(typeof path === "string" ? path : "") };
    }
    const me = await this.logs.me();
    const hosts = trustedHosts(me.state);
    if (!hosts.includes(this.logs.device) || !hosts.includes(peer)) throw new RunnerError(403, "Credentials go between the hosts their person trusts with them, and this isn't between two of those");
    const input = fields(body, ["credentials", "removed"]);
    const theirs = parseCredentials(input?.credentials);
    const removed = parseRemoved(input?.removed);
    if (!theirs || !removed) throw new RunnerError(400, "That isn't a host's credentials and the ones it forgot");
    const mine = await this.credentials.list();
    const gone = await this.credentials.removed(this.now);
    await this.#merged(theirs, removed);
    return { credentials: mine, removed: gone };
  }

  async #merged(theirs: readonly HostCredential[], removed: RemovedCredentials): Promise<void> {
    const merged = await this.credentials.merge(theirs, removed, this.now, () => this.trusted());
    for (const id of merged.removed) await this.#withdraw(id);
  }

  #keys(): HostModelKeys {
    if (!this.modelKeys) throw new RunnerError(501, "This host keeps no model keys");
    return this.modelKeys;
  }

  async #modelKeys(action: "model-keys" | "model-key-add" | "model-key-remove" | "model-keys-sync", peer: string, body: unknown): Promise<unknown> {
    const keys = this.#keys();
    if (action === "model-keys") return { keys: (await keys.list()).map(modelKeySummary), trusted: await this.trusted() };
    if (action === "model-key-add") {
      const input = fields(body, ["provider", "key", "name", "models"]);
      if (!input || typeof input.provider !== "string" || typeof input.key !== "string" || (input.name !== undefined && typeof input.name !== "string")
        || (input.models !== undefined && (!Array.isArray(input.models) || input.models.some(item => typeof item !== "string")))) {
        throw new RunnerError(400, "A model key is a provider and a key, with a name and the models it is limited to where they are wanted");
      }
      const kept = await keys.add(input as unknown as NewModelKey, this.now, this.logs.device);
      void this.sync();
      return { key: modelKeySummary(kept) };
    }
    if (action === "model-key-remove") {
      const id = fields(body, ["id"])?.id;
      if (typeof id !== "string" || !/^[0-9a-f]{16}$/.test(id)) throw new RunnerError(400, "A model key is forgotten by its ID");
      return this.forgetModelKey(id);
    }
    const hosts = trustedHosts((await this.logs.me()).state);
    if (!hosts.includes(this.logs.device) || !hosts.includes(peer)) throw new RunnerError(403, "Model keys go between the hosts their person trusts with them, and this isn't between two of those");
    const input = fields(body, ["keys", "removed"]);
    const theirs = parseModelKeys(input?.keys);
    const removed = parseRemoved(input?.removed);
    if (!theirs || !removed) throw new RunnerError(400, "That isn't a host's model keys and the ones it forgot");
    const mine = await keys.list();
    const gone = await keys.removed(this.now);
    await this.#mergedKeys(theirs, removed);
    return { keys: mine, removed: gone };
  }

  async #backupKeysSync(peer: string, body: unknown): Promise<unknown> {
    if (!this.backupKeys) throw new RunnerError(501, "This host keeps no backup keys");
    const hosts = trustedHosts((await this.logs.me()).state);
    if (!hosts.includes(this.logs.device) || !hosts.includes(peer)) throw new RunnerError(403, "Backup keys go between the hosts their person trusts with their tokens, and this isn't between two of those");
    const input = fields(body, ["keys", "hosts"]);
    const theirs = parseBackupKeys(input?.keys);
    const holders = parseKeyHolders(input?.hosts);
    if (!theirs || !holders) throw new RunnerError(400, "That isn't a host's backup keys and whose they are");
    const mine = await this.backupKeys.held(this.logs.device, true);
    await this.backupKeys.keep(theirs, { from: peer, device: this.logs.device, hosts: holders });
    return mine;
  }

  async #syncBackupKeys(person: string, device: string, address: MeshAddress): Promise<void> {
    const keys = this.backupKeys!;
    try {
      const answer = await askOwn(this.endpoint!, person, address, "backup-keys-sync", await keys.held(this.logs.device, true), { timeoutMs: SYNC_TIMEOUT });
      if (answer.status !== 200) return;
      const said = fields(answer.body, ["keys", "hosts"]);
      const theirs = parseBackupKeys(said?.keys);
      const holders = parseKeyHolders(said?.hosts);
      if (theirs && holders) await keys.keep(theirs, { from: device, device: this.logs.device, hosts: holders });
    } catch (error) {
      if (!(error instanceof MeshError)) throw error;
    }
  }

  async #mergedKeys(theirs: readonly HostModelKey[], removed: RemovedCredentials): Promise<void> {
    const merged = await this.#keys().merge(theirs, removed, this.now, () => this.trusted());
    for (const id of merged.removed) await this.#withdrawKey(id);
  }

  async #withdrawKey(id: string): Promise<number> {
    const { person } = await this.logs.me();
    let withdrawn = 0;
    for (const workspace of await this.logs.workspaces()) {
      const state = workspace.continued ? undefined : await this.logs.store.workspace(workspace.id).catch(() => undefined);
      if (!state?.offers.some(offer => offer.member === person && offer.name === modelKeyOfferName(id))) continue;
      await this.logs.lendModelKey(workspace.id, { id }, false).then(() => { withdrawn++; }, error => this.failures.report(`Withdrawing a forgotten model key from workspace ${workspace.id} failed`, error));
    }
    return withdrawn;
  }

  async forgetModelKey(id: string): Promise<{ removed: boolean; withdrawn: number }> {
    if (!await this.#keys().remove(id, this.now)) throw new RunnerError(404, "This host keeps no model key with that ID");
    const withdrawn = await this.#withdrawKey(id);
    void this.sync();
    return { removed: true, withdrawn };
  }

  async #lent(id: string): Promise<boolean> {
    const { person } = await this.logs.me();
    for (const workspace of await this.logs.workspaces()) {
      const state = workspace.continued ? undefined : await this.logs.store.workspace(workspace.id).catch(() => undefined);
      if (state?.offers.some(offer => offer.member === person && offer.name === credentialOfferName(id))) return true;
    }
    return false;
  }

  async #withdraw(id: string): Promise<number> {
    const { person } = await this.logs.me();
    let withdrawn = 0;
    for (const workspace of await this.logs.workspaces()) {
      const state = workspace.continued ? undefined : await this.logs.store.workspace(workspace.id).catch(() => undefined);
      if (!state?.offers.some(offer => offer.member === person && offer.name === credentialOfferName(id))) continue;
      await this.logs.lendCredential(workspace.id, { id }, false).then(() => { withdrawn++; }, error => this.failures.report(`Withdrawing a forgotten credential from workspace ${workspace.id} failed`, error));
    }
    return withdrawn;
  }

  async forget(id: string): Promise<{ removed: boolean; withdrawn: number }> {
    if (!await this.credentials.remove(id, this.now)) throw new RunnerError(404, "This host keeps no credential with that ID");
    const withdrawn = await this.#withdraw(id);
    void this.sync();
    return { removed: true, withdrawn };
  }

  sharePreferences(except?: string): Promise<void> {
    if (this.#sharing) {
      this.#shareAgain ??= this.#sharing.then(() => {
        this.#shareAgain = undefined;
        return this.sharePreferences();
      });
      return this.#shareAgain;
    }
    const sharing = this.#share(except).catch(error => { this.failures.report("Passing private preferences between this person's hosts failed", error); return false; })
      .finally(() => { this.#sharing = undefined; });
    this.#sharing = sharing.then(() => undefined);
    return sharing.then(again => (again ? this.sharePreferences() : undefined));
  }

  async #share(except?: string): Promise<boolean> {
    if (!this.endpoint) return false;
    const me = await this.logs.me();
    let again = false;
    for (const device of me.state.devices) {
      if (device.kind !== "host" || device.key === this.logs.device || device.key === except || !device.address) continue;
      try {
        const answer = await askOwn(this.endpoint, me.person, device.address, "preferences", { preferences: await this.logs.preferences.kept(me.person) }, { timeoutMs: SYNC_TIMEOUT });
        if (answer.status !== 200) continue;
        const theirs = parseKeptPreferences(fields(answer.body, ["preferences"])?.preferences);
        if (theirs && (await this.logs.preferences.merge(me.person, theirs)).changed) again = true;
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
      }
    }
    return again;
  }

  sync(): Promise<void> {
    if (this.now() - this.#sharedAt >= PREFERENCES_EVERY_MS) {
      this.#sharedAt = this.now();
      void this.sharePreferences();
      void this.more?.share?.();
    }
    if (this.#syncing) {
      this.#again ??= this.#syncing.then(() => {
        this.#again = undefined;
        return this.sync();
      });
      return this.#again;
    }
    this.#syncing = this.#sync().catch(error => this.failures.report("Passing credentials between this person's trusted hosts failed", error)).finally(() => { this.#syncing = undefined; });
    return this.#syncing;
  }

  async #sync(): Promise<void> {
    const me = await this.logs.me();
    const hosts = trustedHosts(me.state);
    if (!hosts.includes(this.logs.device)) {
      if (!untrustsHost(me.state, this.logs.device)) return this.#trustUnknown();
      this.#unconfirmed = false;
      await this.credentials.keepOnly(this.logs.device);
      await this.modelKeys?.keepOnly(this.logs.device);
      return;
    }
    this.#unconfirmed = false;
    if (!this.endpoint) return;
    for (const device of me.state.devices) {
      if (device.key === this.logs.device || !hosts.includes(device.key) || !device.address) continue;
      try {
        const answer = await askOwn(this.endpoint, me.person, device.address, "credentials-sync", { credentials: await this.credentials.list(), removed: await this.credentials.removed(this.now) }, { timeoutMs: SYNC_TIMEOUT });
        if (answer.status !== 200) continue;
        const said = fields(answer.body, ["credentials", "removed"]);
        const theirs = parseCredentials(said?.credentials);
        const removed = parseRemoved(said?.removed);
        if (theirs && removed) await this.#merged(theirs, removed);
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
      }
      if (this.modelKeys) await this.#syncKeys(me.person, device.address);
      if (this.backupKeys) await this.#syncBackupKeys(me.person, device.key, device.address);
    }
  }

  async #trustUnknown(): Promise<void> {
    if (this.#unconfirmed) return;
    const given = (records: readonly { origin?: string }[]) => records.filter(item => item.origin !== undefined && item.origin !== this.logs.device).length;
    const [tokens, keys] = [given(await this.credentials.list()), given(await this.modelKeys?.list() ?? [])];
    if (!tokens && !keys) return;
    this.#unconfirmed = true;
    const counted = [tokens ? `${tokens} token${tokens === 1 ? "" : "s"}` : "", keys ? `${keys} model key${keys === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
    this.failures.report("Mesh credentials", `this host keeps ${counted} another of your hosts gave it, and passes nothing between your hosts: it is trusted only from a browser, `
      + "or its copy of your log doesn't say whether you trust it. Confirm it from the app or one of your hosts (\"pikibun mesh trust\" on this host), or stop trusting it there to make it forget them");
  }

  async #syncKeys(person: string, address: MeshAddress): Promise<void> {
    const keys = this.#keys();
    try {
      const answer = await askOwn(this.endpoint!, person, address, "model-keys-sync", { keys: await keys.list(), removed: await keys.removed(this.now) }, { timeoutMs: SYNC_TIMEOUT });
      if (answer.status !== 200) return;
      const said = fields(answer.body, ["keys", "removed"]);
      const theirs = parseModelKeys(said?.keys);
      const removed = parseRemoved(said?.removed);
      if (theirs && removed) await this.#mergedKeys(theirs, removed);
    } catch (error) {
      if (!(error instanceof MeshError)) throw error;
    }
  }
}
