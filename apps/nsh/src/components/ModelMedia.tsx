import { cleanup, computed, effect, platform, signal, Text, View, WebView, type WebViewRef } from "nsh";
import { Button as BaseButton } from "nsh/base";
import viewerUrl from "../assets/model-viewer.js?url";
import { modelResourcePaths } from "../../../../packages/shared/src/media";
import { modelViewerLimits, modelViewerPage, viewerMessage, type HostMessage, type ModelViewerPage } from "../../../../packages/shared/src/model-viewer";
import { encodeBase64 } from "../lib/attachments";
import { withMediaLink, type MediaLink } from "../lib/media-links";
import { pageOrigin } from "../lib/page";
import { errorMessage } from "../shared";
import { Icon } from "../icons";
import { palette, radius, text } from "../theme";
import { FormSheet } from "../ui";

let inlineViewer: Promise<string> | null = null;

export function viewerScript(): Promise<ModelViewerPage["script"]> {
  if (platform.os === "web") return pageOrigin().then(base => ({ src: `${base ?? ""}/model-viewer.js` }));
  inlineViewer ??= fetch(viewerUrl).then(response => {
    if (!response.ok) throw new Error("The 3D viewer didn't come with this app.");
    return response.text();
  });
  inlineViewer.catch(() => { inlineViewer = null; });
  return inlineViewer.then(inline => ({ inline }));
}

const tooLarge = (bytes: number) => `This file is ${Math.round(bytes / 1024 / 1024)} MB: the chat shows models up to ${modelViewerLimits.maxBytes / 1024 / 1024} MB.`;

export async function download(url: string, budget: number = modelViewerLimits.maxBytes): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(response.status === 404 ? "This file's link has expired or the file is gone." : `The file couldn't be loaded (HTTP ${response.status}).`);
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > budget) throw new Error(tooLarge(declared));
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > budget) throw new Error(tooLarge(bytes.length));
  return bytes;
}

const downloading = new Map<string, Promise<Uint8Array>>();
export function modelBytes(link: MediaLink): Promise<Uint8Array> {
  const key = link.url;
  const known = downloading.get(key);
  if (known) return known;
  const value = download(link.url);
  downloading.set(key, value);
  const settled = () => { if (downloading.get(key) === value) downloading.delete(key); };
  value.then(settled, settled);
  return value;
}

async function companion(sessionId: string, modelPath: string, uri: string, budget: number, entry: string | undefined): Promise<Uint8Array> {
  let last = `${uri} isn't beside the model in the worktree.`;
  for (const path of modelResourcePaths(modelPath, uri)) {
    try {
      return await withMediaLink(sessionId, path, link => download(link.url, budget), { entry });
    } catch (reason) {
      last = errorMessage(reason);
    }
  }
  throw new Error(last);
}

function formatCount(value: number): string {
  if (value >= 1e6) return `${(value / 1e6).toFixed(value >= 1e7 ? 0 : 1)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(value >= 1e4 ? 0 : 1)}K`;
  return String(value);
}

export function modelSummary(path: string, stats: { triangles: number; points: number; animations: number } | null): string {
  const format = (path.split(".").at(-1) ?? "").toUpperCase();
  if (!stats) return format;
  const parts = [format];
  if (stats.triangles) parts.push(`${formatCount(stats.triangles)} triangles`);
  if (stats.points) parts.push(`${formatCount(stats.points)} points`);
  if (stats.animations) parts.push(stats.animations === 1 ? "1 animation" : `${stats.animations} animations`);
  return parts.join(" · ");
}

type Phase = { state: "loading" } | { state: "shown"; triangles: number; points: number; animations: number } | { state: "failed"; message: string } | { state: "lost" };

function ModelView(props: { link: MediaLink; sessionId: string; entry?: string; label: string; testID?: string; onPhase?: (phase: Phase) => void; onUnavailable: (message: string) => void }) {
  const script = signal<ModelViewerPage["script"] | null>(null);
  const phase = signal<Phase>({ state: "loading" });
  const generation = signal(0);
  effect(() => {
    let live = true;
    viewerScript().then(value => { if (live) script.set(value); }, reason => { if (live) props.onUnavailable(errorMessage(reason)); });
    return () => { live = false; };
  });
  effect(() => props.onPhase?.(phase()));
  const html = computed(() => {
    const current = script();
    if (!current) return null;
    const colors = palette();
    return modelViewerPage({
      format: props.link.path.split(".").at(-1) ?? "", name: props.link.path.split("/").at(-1) ?? props.link.path,
      colors: { background: colors.surfaceRaised, text: colors.text, muted: colors.muted, accent: colors.accent }, script: current,
    });
  });
  let view: WebViewRef | undefined;
  let epoch = 0;
  let spent = 0;
  let queue: Promise<void> = Promise.resolve();
  cleanup(() => { epoch++; });
  effect(() => { generation(); epoch++; });
  const post = (page: number, message: HostMessage) => { if (page === epoch) view?.postMessage(JSON.stringify(message)); };
  async function send(page: number, id: number, bytes: Uint8Array) {
    post(page, { t: "begin", id, size: bytes.length });
    for (let offset = 0; offset < bytes.length; offset += modelViewerLimits.chunkBytes) {
      if (page !== epoch) return;
      post(page, { t: "chunk", id, data: encodeBase64(bytes.subarray(offset, offset + modelViewerLimits.chunkBytes)) });
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    post(page, { t: "end", id });
  }
  function deliver(page: number, id: number, load: (budget: number) => Promise<Uint8Array>) {
    queue = queue.then(async () => {
      if (page !== epoch) return;
      try {
        const bytes = await load(modelViewerLimits.maxBytes - spent);
        if (page !== epoch) return;
        spent += bytes.length;
        await send(page, id, bytes);
      } catch (reason) {
        post(page, { t: "fail", id, message: errorMessage(reason).slice(0, 500) });
      }
    });
  }
  function received(data: string) {
    const message = viewerMessage(data);
    if (!message) return;
    if (message.t === "ready") {
      phase.set({ state: "loading" });
      const page = ++epoch;
      spent = 0;
      queue = Promise.resolve();
      deliver(page, 0, () => modelBytes(props.link));
    } else if (message.t === "need") {
      deliver(epoch, message.id, budget => budget > 0 ? companion(props.sessionId, props.link.path, message.uri, budget, props.entry)
        : Promise.reject(new Error(`The model's files pass the ${modelViewerLimits.maxBytes / 1024 / 1024} MB the chat shows.`)));
    } else if (message.t === "loaded") phase.set({ state: "shown", triangles: message.triangles, points: message.points, animations: message.animations });
    else if (message.t === "error") phase.set({ state: "failed", message: message.message });
    else phase.set({ state: "lost" });
  }
  return (
    <If when={html()} else={<Placeholder text="Loading the 3D viewer…" />}>
      {page => (
        <View style={{ flex: 1 }}>
          <Each of={[generation()]} key={value => String(value)}>
            {() => (
              <WebView testID={props.testID} ref={node => { view = node; }} html={page()} incognito scrollable={false} accessibilityLabel={props.label}
                onMessage={event => received(event.data)} style={{ flex: 1 }}
                onError={event => {
                  if (event.code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM" || event.code === "ERR_ACCESS_DENIED") props.onUnavailable("This app can't show 3D models here.");
                  else if (event.code === "ERR_NSH_WEBVIEW_TERMINATED") phase.set({ state: "lost" });
                }} />
            )}
          </Each>
          <If when={phase().state === "lost"}>
            <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: palette().surfaceRaised }}>
              <Text style={{ fontSize: text.small, color: palette().muted }}>The model was put away to free graphics memory.</Text>
              <BaseButton testID="media-model-again" accessibilityLabel={`Show ${props.label} again`} onPress={() => generation.update(value => value + 1)}
                style={{ paddingVertical: 6, paddingHorizontal: 12, borderRadius: radius.small, borderWidth: 1, borderColor: palette().border }}
                hoverStyle={{ backgroundColor: palette().hover }} activeStyle={{ opacity: 0.6 }}>
                <Text style={{ fontSize: text.small, color: palette().text }}>Show it again</Text>
              </BaseButton>
            </View>
          </If>
        </View>
      )}
    </If>
  );
}

function Placeholder(props: { text: string }) {
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16 }}>
      <Text style={{ fontSize: text.small, color: palette().muted, textAlign: "center" }}>{props.text}</Text>
    </View>
  );
}

export function ModelMedia(props: { link: MediaLink; sessionId: string; entry?: string; alt?: string; onError: (message: string) => void }) {
  const open = signal(false);
  const phase = signal<Phase>({ state: "loading" });
  const name = () => props.link.path.split("/").at(-1) ?? props.link.path;
  const label = () => props.alt || name();
  const summary = () => {
    const current = phase();
    return modelSummary(props.link.path, current.state === "shown" ? current : null);
  };
  return (
    <View style={{ gap: 4, width: 480, maxWidth: "100%", alignSelf: "flex-start" }}>
      <View style={{ width: "100%", aspectRatio: 4 / 3, borderRadius: radius.medium, overflow: "hidden", borderWidth: 1, borderColor: palette().border,
        backgroundColor: palette().surfaceRaised }}>
        <ModelView testID="media-model" link={props.link} sessionId={props.sessionId} entry={props.entry} label={label()} onPhase={value => phase.set(value)} onUnavailable={props.onError} />
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text style={{ flexShrink: 1, fontSize: text.caption, color: palette().muted, numberOfLines: 1 }}>{label()}</Text>
        <Text testID="media-model-summary" style={{ flex: 1, fontSize: text.caption, color: palette().faint, numberOfLines: 1 }}>
          {phase().state === "failed" ? (phase() as { message: string }).message : summary()}
        </Text>
        <BaseButton testID="media-model-expand" accessibilityLabel={`${label()}: show it larger`} onPress={() => open.set(true)} hitSlop={8}
          style={{ padding: 6, borderRadius: radius.small }} hoverStyle={{ backgroundColor: palette().hover }} activeStyle={{ opacity: 0.6 }}>
          <Icon name="maximize" size={14} color={palette().muted} />
        </BaseButton>
      </View>
      <FormSheet open={open()} wide title={label()} onClose={() => open.set(false)}>
        <If when={open()}>
          <View style={{ width: "100%", aspectRatio: 4 / 3, maxHeight: 640, borderRadius: radius.medium, overflow: "hidden", backgroundColor: palette().surfaceRaised }}>
            <ModelView testID="media-model-large" link={props.link} sessionId={props.sessionId} entry={props.entry} label={label()} onUnavailable={props.onError} />
          </View>
        </If>
      </FormSheet>
    </View>
  );
}
