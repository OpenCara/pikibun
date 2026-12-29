import { managesOffers, offeredBundle, offeredCredential, offeredExtension, offeredHost, offeredMcp, offeredModelKey, offeredSource } from "../../shared/src/mesh-offers";
import { offeredDatabase } from "../../shared/src/workspace-database";
import type { WorkspaceLogState, WorkspaceOffer } from "../../shared/src/workspace-log";
import { roomHome, type RoomMessage } from "../../shared/src/workspace-room";
import type { MeshClient } from "./mesh-client";

const HELD_MS = 20_000;
const REQUESTS_HELD_MS = 60_000;

export type WaitingOfferKind = "host" | "account" | "model-key" | "mcp" | "source" | "skill" | "extension" | "database" | "other";

export interface WaitingMention { workspaceId: string; messageId: string; author: string; authorName: string; text: string; at: string }
export interface WaitingRequest { workspaceId: string; person: string; name: string | null; device: string; at: string }
export interface WaitingOffer { workspaceId: string; id: string; kind: WaitingOfferKind; name: string; memberId: string; memberName: string }

export interface Waiting {
  mentions: WaitingMention[];
  requests: WaitingRequest[];
  offers: WaitingOffer[];
}

interface Held { id: string; state: WorkspaceLogState }

export interface WaitingDoorOptions {
  client: MeshClient;
  quickMs: number;
  now(): number;
  person(): Promise<string>;
  name(person: string): Promise<string>;
  messages(held: Held): Promise<readonly RoomMessage[]>;
  takesRequests(held: Held): boolean;
  arrived(): void;
}

export function mentionsWaiting(messages: readonly RoomMessage[], person: string): RoomMessage[] {
  const said = messages.findLastIndex(message => message.author === person && !message.deletedAt);
  return messages.slice(said + 1).filter(message => message.author !== person && !message.deletedAt && message.people?.includes(person));
}

function offered(offer: WorkspaceOffer, hosts: ReadonlyMap<string, string>): { kind: WaitingOfferKind; name: string } {
  const host = offeredHost(offer);
  if (host) return { kind: "host", name: hosts.get(host) ?? host.slice(0, 8) };
  const account = offeredCredential(offer);
  if (account) return { kind: "account", name: `${account.account} on ${account.host}` };
  const key = offeredModelKey(offer);
  if (key) return { kind: "model-key", name: key.name };
  const mcp = offeredMcp(offer);
  if (mcp) return { kind: "mcp", name: mcp.name };
  const source = offeredSource(offer);
  if (source) return { kind: "source", name: source.title };
  const bundle = offeredBundle(offer);
  if (bundle) return { kind: "skill", name: bundle.name };
  const extension = offeredExtension(offer);
  if (extension) return { kind: "extension", name: extension.source };
  if (offeredDatabase(offer)) return { kind: "database", name: "a host for the workspace's database" };
  return { kind: "other", name: offer.name };
}

export function createWaitingDoor(options: WaitingDoorOptions) {
  const { client } = options;
  const answers = new Map<string, { at: number; pending: boolean; late: boolean; asked: Promise<void>; value: unknown }>();

  async function quickly<T>(name: string, heldMs: number, ask: () => Promise<T[]>): Promise<T[]> {
    const known = answers.get(name);
    const entry = known && (known.pending || options.now() - known.at < heldMs) ? known : { at: options.now(), pending: true, late: false, asked: Promise.resolve(), value: known?.value ?? [] };
    if (entry !== known) {
      answers.set(name, entry);
      entry.asked = ask().then(value => { entry.value = value; }, () => undefined).then(() => {
        entry.at = options.now();
        entry.pending = false;
        if (entry.late && answers.get(name) === entry) options.arrived();
      });
    }
    if (entry.pending) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([entry.asked, new Promise<void>(done => { timer = setTimeout(done, options.quickMs); })]);
      clearTimeout(timer);
      if (entry.pending) entry.late = true;
    }
    return entry.value as T[];
  }

  async function of(held: Held, person: string): Promise<Waiting> {
    const manages = managesOffers(held.state, person);
    const pending = manages ? held.state.offers.filter(offer => !offer.answer && offer.member !== person) : [];
    const hosts = pending.some(offeredHost) ? new Map((await client.hosts(held.id)).map(host => [host.device, host.name])) : new Map<string, string>();
    const [mentions, requests, offers] = await Promise.all([
      roomHome(held.state.settings) ? quickly(`room ${held.id}`, HELD_MS, async () => Promise.all(mentionsWaiting(await options.messages(held), person).map(async (message): Promise<WaitingMention> => ({
        workspaceId: held.id, messageId: message.id, author: message.author, authorName: await options.name(message.author), text: message.text, at: message.at,
      })))) : [],
      manages && options.takesRequests(held) ? quickly(`requests ${held.id}`, REQUESTS_HELD_MS, async () => (await client.joinRequests(held.id)).requests
        .map((request): WaitingRequest => ({ workspaceId: held.id, person: request.person, name: request.name ?? null, device: request.device, at: request.at }))) : [],
      Promise.all(pending.map(async (offer): Promise<WaitingOffer> => ({ workspaceId: held.id, id: offer.id, ...offered(offer, hosts), memberId: offer.member, memberName: await options.name(offer.member) }))),
    ]);
    return { mentions, requests, offers };
  }

  return {
    forget(what: "room" | "requests", workspace?: string): void {
      for (const name of [...answers.keys()]) if (workspace ? name === `${what} ${workspace}` : name.startsWith(`${what} `)) answers.delete(name);
    },
    async waiting(workspaces: readonly Held[]): Promise<Waiting> {
      const person = await options.person();
      const all = await Promise.all(workspaces.map(held => of(held, person)));
      return { mentions: all.flatMap(item => item.mentions), requests: all.flatMap(item => item.requests), offers: all.flatMap(item => item.offers) };
    },
  };
}
