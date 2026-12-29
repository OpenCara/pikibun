import { computed, effect, List, safeArea, signal, Text, View } from "nsh";
import type { EntryView } from "../../../../packages/shared/src/types";
import { ApiError, errorMessage, pairToolResults } from "../shared";
import { timestamp } from "../lib/format";
import { openMesh } from "../lib/mesh";
import { inBackground } from "../lib/resource";
import { TranscriptEntry } from "../components/TranscriptEntry";
import { layout, palette, text, weight } from "../theme";
import { Logo } from "../logo";
import { Badge, Banner, EmptyState, Loading } from "../ui";
import { PageHeader } from "./PageHeader";

export const sharedTiming = { busyMs: 3_000, idleMs: 15_000, firstBackoffMs: 5_000, maxBackoffMs: 60_000 } as const;

interface SharedRecord { title: string; ownerName: string; status: string; createdAt: string; excerpt?: { messages: number; createdAt: string } }
interface SharedView { busy: boolean; entries: EntryView[] }

export function SharedSession(props: { token: string }) {
  const record = signal<SharedRecord | null>(null);
  const view = signal<SharedView | null>(null);
  const error = signal("");
  const invalid = signal(false);
  const expanded = signal<ReadonlySet<string>>(new Set());
  effect(() => {
    const token = encodeURIComponent(props.token);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let loading = false;
    let failures = 0;
    let busy = false;
    function schedule() {
      clearTimeout(timer);
      if (controller.signal.aborted) return;
      const delay = failures ? Math.min(sharedTiming.maxBackoffMs, sharedTiming.firstBackoffMs * 2 ** (failures - 1)) : busy ? sharedTiming.busyMs : sharedTiming.idleMs;
      timer = setTimeout(() => void load(), delay);
    }
    async function load() {
      if (controller.signal.aborted || loading) return;
      if (inBackground()) { schedule(); return; }
      loading = true;
      clearTimeout(timer);
      try {
        const mesh = await openMesh();
        const { session } = await mesh.api<{ session: SharedRecord }>(`/api/shared?token=${token}`);
        if (controller.signal.aborted) return;
        record.set(session);
        const result = await mesh.api<{ view: SharedView }>(`/api/shared/view?token=${token}`);
        if (controller.signal.aborted) return;
        busy = result.view.busy;
        failures = 0;
        view.set(result.view);
        error.set("");
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 404) {
          record.set(null); view.set(null); error.set(""); invalid.set(true);
          return;
        }
        failures++;
        error.set(errorMessage(reason));
      } finally {
        loading = false;
      }
      schedule();
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  });
  const transcript = computed(() => pairToolResults((view()?.entries ?? []).filter(entry => entry.role !== "system" || entry.text.trim())));
  const entries = () => transcript().entries;
  const toggle = (id: string) => expanded.update(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const excerpt = () => record()?.excerpt;
  const messages = () => (excerpt()?.messages === 1 ? "1 message" : `${excerpt()?.messages ?? 0} messages`);
  const badge = () => (error() ? <Badge tone="warning" dot>Reconnecting</Badge>
    : !view() ? <Badge dot>Connecting</Badge>
    : excerpt() ? <Badge testID="shared-excerpt">{messages()}</Badge>
    : view()!.busy ? <Badge tone="running" dot>Working</Badge>
    : record()?.status === "archived" ? <Badge>Archived</Badge>
    : <Badge tone="success" dot>Live</Badge>);
  return (
    <View testID="shared-session" style={{ flex: 1, paddingTop: safeArea().top, backgroundColor: palette().background }}>
      <If when={record() && !invalid()}
        else={
          <If when={invalid() || error()} else={<Loading />}>
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 40 }}>
              <View style={{ width: "100%", maxWidth: 420, alignItems: "center", gap: 20 }}>
                <Logo size={40} />
                <Text role="header" style={{ fontSize: text.heading, fontWeight: weight.semibold, textAlign: "center", color: palette().text }}>
                  {invalid() ? "This link doesn't work" : "Can't open this session right now"}
                </Text>
                <If when={invalid()} else={<Banner tone="danger" title="Couldn't load the shared session">{`${error()} Its host may be off. This page keeps trying.`}</Banner>}>
                  <Text style={{ textAlign: "center", fontSize: text.body, color: palette().muted }}>The session's owner may have turned the link off. Ask them for a new one.</Text>
                </If>
              </View>
            </View>
          </If>
        }>
        <PageHeader leading={<Logo size={22} />} title={record()?.title ?? ""} subtitle={excerpt() ? `${messages()} shared by ${record()?.ownerName ?? ""}` : `Shared by ${record()?.ownerName ?? ""}`} testID="shared-header"
          actions={<View style={{ flexDirection: "row", gap: 4 }}>{badge()}<Badge>Read-only</Badge></View>} />
        <If when={error() && view()}>
          <View style={{ paddingTop: 12, paddingHorizontal: 16 }}>
            <Banner tone="warning" title="Can't refresh right now">{`${error()} This page keeps trying and shows the last view it received.`}</Banner>
          </View>
        </If>
        <If when={view()}
          else={<View style={{ flex: 1 }}><If when={error()} else={<Loading />}><EmptyState title="The conversation isn't available right now">The session's host may be off. This page keeps trying.</EmptyState></If></View>}>
          <List each={entries()} keyExtractor={entry => entry.id} testID="shared-transcript" style={{ flex: 1 }} accessibilityLabel="Shared session history"
            contentStyle={{ paddingHorizontal: 16, paddingVertical: 24 }} maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 80 }}
            empty={() => (excerpt()
              ? <EmptyState title="These messages are gone">The conversation no longer holds the messages this link shared: they may have been gone back from</EmptyState>
              : <EmptyState title="The conversation begins here">Messages and tool results appear here as the work goes on</EmptyState>)}>
            {entry => (
              <View style={{ width: "100%", maxWidth: layout.chat, alignSelf: "center" }}>
                <TranscriptEntry entry={entry()} userId="" shared expanded={id => expanded().has(id)} toggle={toggle} results={transcript().results.get(entry().id)} />
              </View>
            )}
          </List>
        </If>
        <View style={{ borderTopWidth: 1, borderColor: palette().border, paddingVertical: 10, paddingHorizontal: 16, paddingBottom: Math.max(10, safeArea().bottom) }}>
          <Text style={{ width: "100%", maxWidth: layout.chat, alignSelf: "center", fontSize: text.caption, color: palette().muted }}>
            {excerpt() ? `Read-only, ${messages()} of a session, shared by link, while its host is on · Shared ${timestamp(excerpt()!.createdAt)}`
              : `${view()?.busy ? "Working… · " : view() ? "Idle · " : ""}Read-only, shared by link, while its host is on · Started ${record() ? timestamp(record()!.createdAt) : ""}`}
          </Text>
        </View>
      </If>
    </View>
  );
}
