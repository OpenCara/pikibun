import { redactEntry, redactSecrets } from "../../../../packages/shared/src/redaction.js";
import { briefEntry, entriesBefore, latestEntries } from "../../../../packages/shared/src/transcript-display.js";
import { tunnelAddress, withoutTunnelSecrets } from "../../../../packages/shared/src/tunnel.js";
import type { EntryView, SessionView, SudoPromptView } from "../../../../packages/shared/src/types.js";
import { ViewRevisions, type SessionViewPatch } from "../../../../packages/shared/src/view-patch.js";

const KEPT_REVISIONS = 8;
const IDLE_FEED_MS = 10 * 60_000;

export interface Shown {
  brief: boolean;
  writes: boolean;
  sudo?: boolean;
}

function shownPrompt(prompt: SudoPromptView): SudoPromptView {
  return prompt.command === undefined ? prompt : { ...prompt, command: redactSecrets(prompt.command, { command: true }) };
}

export type ShapedView = { view: SessionView; revision: string } | { patch: SessionViewPatch };

export class MeshViews {
  readonly #feeds = new Map<string, { used: number; revisions: ViewRevisions }>();
  readonly #redacted = new WeakMap<object, EntryView>();
  readonly #briefed = new WeakMap<object, EntryView>();
  readonly #linkless = new WeakMap<object, EntryView>();

  view(session: string, raw: SessionView, since: string | undefined, shown: Shown, now = Date.now()): ShapedView {
    const key = `${session}\0${shown.brief ? 1 : 0}${shown.writes ? 1 : 0}${shown.sudo ? 1 : 0}`;
    let feed = this.#feeds.get(key);
    if (!feed) this.#feeds.set(key, feed = { used: now, revisions: new ViewRevisions(KEPT_REVISIONS) });
    feed.used = now;
    for (const [other, held] of this.#feeds) if (now - held.used > IDLE_FEED_MS) this.#feeds.delete(other);
    const current = feed.revisions.record(latestEntries(this.#shape(raw, shown)));
    const patch = since === undefined ? null : feed.revisions.since(since, current);
    return patch ? { patch } : { view: current.view, revision: current.revision };
  }

  whole(raw: SessionView, shown: Shown): SessionView {
    return this.#shape(raw, shown);
  }

  entries(raw: SessionView, page: { conversation: string; before: string; limit: number }, shown: Shown): { entries: EntryView[]; older: number } | null {
    return entriesBefore(this.#shape(raw, shown), page.conversation, page.before, page.limit);
  }

  #shape(raw: SessionView, shown: Shown): SessionView {
    const { olderApprovals: _older, approvals: _approvals, sudo, entries, ...others } = raw;
    const rest = shown.sudo && sudo ? { ...others, sudo: shownPrompt(sudo) } : others;
    let listed = entries.map(entry => this.#cached(this.#redacted, entry, redactEntry));
    if (shown.brief) listed = listed.map(entry => this.#cached(this.#briefed, entry, briefEntry));
    if (shown.writes) return { ...rest, entries: listed, approvals: [] };
    const fields = withoutTunnelSecrets(rest);
    const tunnel = raw.tunnel && typeof raw.tunnel === "object" ? { ...fields.tunnel!, url: tunnelAddress(raw.tunnel.url) } : undefined;
    return { ...fields, ...(tunnel ? { tunnel } : {}), entries: listed.map(entry => this.#cached(this.#linkless, entry, withoutTunnelSecrets)), approvals: [] };
  }

  #cached(cache: WeakMap<object, EntryView>, entry: EntryView, shape: (entry: EntryView) => EntryView): EntryView {
    if (!entry || typeof entry !== "object") return shape(entry);
    let shaped = cache.get(entry);
    if (!shaped) cache.set(entry, shaped = shape(entry));
    return shaped;
  }
}
