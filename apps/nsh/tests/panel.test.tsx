import { openSudoPassword, sudoSealKeys, type SealedSudoPassword } from "../../../packages/shared/src/sudo-seal";
import { platform } from "nsh";
import { describe, expect, open, test } from "nsh/test";
import { homedir } from "os";
import nshProcess from "process";
import { emptyFolder } from "../src/lib/media-files";
import { host, ORIGIN, server, sessionRecord, signedIn, view, workspace } from "./fixtures";
import { sharesOf } from "./harness/share";

let copies = 0;
const held = (bytes: number[], type: string) => `data:${type};copy=${++copies};base64,${btoa(String.fromCharCode(...bytes))}`;

const writes = (written: Map<string, number[]>, files: string[] = []) => ({
  mkdir: () => undefined,
  readdir: () => files,
  unlink: () => undefined,
  writeFile: (path: string, data: string | Record<string, number>) => { written.set(path, typeof data === "string" ? [...new TextEncoder().encode(data)] : Object.values(data)); },
  stat: (path: string) => ({ size: written.get(path)?.length ?? 0 }),
});

const bodyOf = (app: { requests(): { method: string; url: string; body?: string | null }[] }, method: string, url: string) => {
  const request = app.requests().find(item => item.method === method && item.url === url);
  return request?.body ? JSON.parse(request.body) : undefined;
};

async function openPanel(routes: Parameters<typeof server>[0] = {}, more: Partial<Parameters<typeof open>[1]> = {}) {
  const app = await open("../TestApp.tsx", { network: server(routes), storage: signedIn, platform: "macos", width: 1280, height: 820, ...more });
  await app.press("id:session-row-s1");
  await app.waitFor("id:session-details");
  await app.press("id:session-details");
  await app.waitFor("id:session-panel");
  return app;
}

describe("a session's panel", () => {
  test("Details shows the host, people, backups and access", async () => {
    const app = await openPanel();
    for (const part of ["panel-details", "session-host", "panel-people", "panel-backups", "panel-access"]) await app.waitFor(`id:${part}`);
    await app.waitFor("text:Link sharing off");
    await app.waitFor("text:Runs as Ada Lovelace (you)");
  });

  test("Details exports the session as a file, which the app saves", async () => {
    const made = { format: "pikibun-mesh-session-export", version: 1, session: { id: "s1" }, entries: [], conversations: [], left: 0 };
    const downloads: { name: string; text: string; type: string }[] = [];
    const app = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/export`]: { body: { export: made, name: "pikibun-session-s1.json" } } },
      { platform: "web", host: { handlers: { "page.saveFile": (file: unknown) => { downloads.push(file as { name: string; text: string; type: string }); return true; } } } });
    await app.waitFor("id:panel-export");
    await app.press("id:session-export");
    await app.waitFor("text:Downloaded as pikibun-session-s1.json.");
    expect(downloads.map(file => [file.name, file.type, JSON.parse(file.text)])).toEqual([["pikibun-session-s1.json", "application/json", made]]);
  });

  test("Details shows how full the context window is, and where Pi compacts it", async () => {
    const app = await openPanel();
    await app.waitFor("id:panel-context");
    await app.waitFor("text:84.2K of 200K tokens");
    expect(app.shows("text:42%")).toBe(true);
    expect(app.shows("text:Pi summarizes the older messages once it passes about 151K tokens")).toBe(true);
    expect(app.shows("label:Context: 84.2K of 200K tokens, 42%")).toBe(true);
  });

  test("Details shows what the session cost, its tokens, and how well its prompt cache works", async () => {
    const app = await openPanel();
    await app.waitFor("id:panel-usage");
    await app.waitFor("text:$1.84");
    expect(app.shows("text:363K tokens in, 310K of them from the cache, 8.9K out")).toBe(true);
    expect(app.shows("text:97% of the last request's prompt · 85% of all prompts")).toBe(true);
    expect(app.shows("text:anthropic/claude-sonnet")).toBe(false);
  });

  test("Details shows each model's cost, and the tools', once the session used more than one", async () => {
    const sonnet = { model: "anthropic/claude-sonnet", input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, cost: 2.5 };
    const haiku = { model: "anthropic/claude-haiku", input: 500, output: 100, cacheRead: 1500, cacheWrite: 0, cost: 0.004 };
    const tools = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
    const usage = { total: { input: 1500, output: 300, cacheRead: 1500, cacheWrite: 0, cost: 2.504 }, models: [sonnet, haiku], tools };
    const app = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, usage }, revision: "r1" } } });
    await app.waitFor("text:anthropic/claude-haiku");
    expect(app.shows("text:$2.50")).toBe(true);
    expect(app.shows("text:<$0.01")).toBe(true);
    expect(app.shows("text:Tools")).toBe(true);
    expect(app.shows("text:$0.00")).toBe(true);
    expect(app.shows("text:50% of all prompts")).toBe(true);
  });

  test("Details shows what the session uses of its host's CPU, memory, disk and GPU, and nothing from a host that doesn't say", async () => {
    const MiB = 1024 * 1024;
    const resources = { sampledAt: new Date().toISOString(), source: "cgroup", processes: 3, cpuSeconds: 125, cpuCores: 1.5, memoryBytes: 512 * MiB,
      peakMemoryBytes: 1536 * MiB, limits: { cpuCores: 2, memoryBytes: 4096 * MiB }, diskBytes: 2560 * MiB, gpuMemoryBytes: 300 * MiB };
    const app = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/resources`]: { body: { resources } } });
    await app.waitFor("id:panel-resources");
    for (const text of ["1.5 CPUs in use of 2 CPUs it may use", "2.1 min of CPU time since the session opened on its host", "512 MB memory of 4 GB it may use",
      "At most 1.5 GB since the session opened on its host", "3 processes running", "300 MB GPU memory", "2.5 GB on disk"]) expect(app.shows(`text:${text}`)).toBe(true);
    app.dispose();
    const older = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/resources`]: { body: { resources: null } } });
    await older.waitFor("id:panel-usage");
    expect(older.shows("id:panel-resources")).toBe(false);
    older.dispose();
    const invalid = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/resources`]: { body: { resources: { ...resources, processes: -1 } } } });
    await invalid.waitFor("id:panel-usage");
    expect(invalid.shows("id:panel-resources")).toBe(false);
  });

  test("Details says when no prompt tokens are reported yet", async () => {
    const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
    const app = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, usage: { total: none, models: [{ model: "faux/faux-1", ...none }] } }, revision: "r1" } } });
    await app.waitFor("text:No prompt tokens reported yet");
  });

  test("Details says when compaction is off, and leaves the meter out without a window", async () => {
    const off = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, context: { tokens: 950, window: 8192 } }, revision: "r1" } } });
    await off.waitFor("text:950 of 8.2K tokens");
    await off.waitFor("text:Compaction is off for this model on its host: a conversation that outgrows the window fails until it is shortened");
    off.dispose();
    const unknown = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, context: { tokens: 1_250_000 } }, revision: "r1" } } });
    await unknown.waitFor("text:About 1.3M tokens");
    expect(unknown.shows("id:context-percent")).toBe(false);
    unknown.dispose();
    const due = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, context: { tokens: 1200, window: 8192, compactsAt: 0 } }, revision: "r1" } } });
    await due.waitFor("text:Past where Pi compacts it, at about 0 tokens: Pi summarizes the older messages at its next step");
    expect(due.shows("text:15%")).toBe(true);
  });

  test("Details offers the host's owner a chat on the host, in their private workspace, that installs the programs it lacks", async () => {
    const personal = { id: "w0", name: "Private", ownerId: "u1", role: "owner", personal: true };
    const unavailable = [{ source: "piki:node", tools: ["node"], reason: "programs", programs: ["pnpm", "yarn"] }, { source: "piki:browser", tools: ["browser"], reason: "missing" },
      { source: "piki:tunnel", tools: ["tunnel"], reason: "off" }];
    const app = await openPanel({
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, extensions: { running: [], missing: [], unavailable } }, revision: "r1" } },
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [personal, workspace] } },
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [{ ...host, hostSessions: true }] } },
      [`GET ${ORIGIN}/api/workspaces/w0/models`]: { body: { models: [{ id: "m0", workspaceId: "w0", name: "Claude Sonnet", connectorId: "c1", provider: "anthropic", modelId: "claude-sonnet" }] } },
    });
    await app.waitFor("text:Missing programs");
    await app.waitFor("id:install-chat-browser");
    expect(app.shows("id:install-chat-tunnel")).toBe(false);
    await app.press("id:install-chat-node");
    await app.waitUntil(() => Boolean(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s3/submit`)));
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions`)).toEqual({ workspaceId: "w0", modelId: "m0", title: "Install pnpm and yarn on ada-mac", hostEnvironment: true });
    const submitted = bodyOf(app, "POST", `${ORIGIN}/api/sessions/s3/submit`);
    expect(submitted.content).toContain("Install on this host (ada-mac) the programs Pikibun's sessions on it lack: the node tool's pnpm and yarn.");
    expect(submitted.options.model).toEqual({ provider: "anthropic", modelId: "claude-sonnet" });
    await app.waitFor("text:Add a dark mode");
  });

  test("an install chat whose opening message can't be sent still opens, with the message waiting in its chat box", async () => {
    const app = await openPanel({
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, extensions: { running: [], missing: [],
        unavailable: [{ source: "piki:node", tools: ["node"], reason: "programs", programs: ["pnpm"] }] } }, revision: "r1" } },
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ id: "w0", name: "Private", ownerId: "u1", role: "owner", personal: true }, workspace] } },
      [`GET ${ORIGIN}/api/workspaces/w0/models`]: { body: { models: [{ id: "m0", workspaceId: "w0", name: "Claude Sonnet", connectorId: "c1", provider: "anthropic", modelId: "claude-sonnet" }] } },
      [`POST ${ORIGIN}/api/sessions/s3/submit`]: { status: 503, body: { error: "The host is busy" } },
    });
    await app.waitFor("id:install-chat-node");
    await app.press("id:install-chat-node");
    await app.waitFor("text:Add a dark mode");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions`)).toEqual({ workspaceId: "w0", modelId: "m0", title: "Install pnpm on ada-mac" });
    await app.waitUntil(() => (app.value("id:composer-input") ?? "").startsWith("Install on this host (ada-mac)"));
  });

  test("Details offers no install chat on someone else's host", async () => {
    const app = await openPanel({
      [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: { ...sessionRecord, connectorOwnerId: "u2", viewable: true } } },
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, extensions: { running: [], missing: [],
        unavailable: [{ source: "piki:node", tools: ["node"], reason: "programs", programs: ["pnpm"] }] } }, revision: "r1" } },
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [{ ...host, ownerId: "u2", ownerName: "grace" }] } },
    });
    await app.waitFor("text:Missing programs");
    await app.waitFor("text:Hosted by grace");
    expect(app.shows("id:install-chat-node")).toBe(false);
  });

  test("Files lists the worktree and previews a file", async () => {
    const app = await openPanel();
    await app.press("text:Files");
    await app.waitFor("id:file-README.md");
    await app.press("id:file-README.md");
    await app.waitFor("id:file-text");
    expect(app.texts().join(" ")).toContain("The login test races the cookie.");
    expect(app.shows("label:README.md, markdown")).toBe(true);
    expect(app.shows("label:README.md")).toBe(true);
    const texts = app.texts();
    expect(texts.slice(texts.indexOf("# Pikibun") - 2, texts.indexOf("# Pikibun"))).toEqual(["1", "2"]);
    await app.press("id:file-back");
    await app.waitFor("id:file-src");
  });

  test("Files shows an image over 2 MB in parts, reads it again on Refresh, plays a video, and says why the host refused one", async () => {
    const big = 12 * 1024 * 1024;
    const listing = { type: "directory", path: ".", entries: [{ name: "photo.png", type: "file", size: big }, { name: "clip.mp4", type: "file", size: 4096 },
      { name: "data.bin", type: "file", size: big }], total: 3, truncated: false };
    const files = {
      [`GET ${ORIGIN}/api/sessions/s1/files?path=.`]: { body: { files: listing } },
      [`GET ${ORIGIN}/api/sessions/s1/files?path=photo.png`]: { body: { files: { type: "file", path: "photo.png", size: big, truncated: true, binary: true } } },
      [`GET ${ORIGIN}/api/sessions/s1/files?path=clip.mp4`]: { body: { files: { type: "file", path: "clip.mp4", size: 4096, truncated: false, binary: true } } },
      [`GET ${ORIGIN}/api/sessions/s1/files?path=data.bin`]: { body: { files: { type: "file", path: "data.bin", size: big, truncated: false, binary: true } } },
    };
    const media = (app: Awaited<ReturnType<typeof openPanel>>) => app.requests().filter(item => item.method === "POST" && item.url === `${ORIGIN}/api/sessions/s1/media`).map(item => JSON.parse(item.body ?? "{}"));
    const released = (app: Awaited<ReturnType<typeof openPanel>>) => app.requests().filter(item => item.method === "POST" && item.url === `${ORIGIN}/api/sessions/s1/media/release`).length;
    const pixel = [...atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=")].map(char => char.charCodeAt(0));

    const shown = await openPanel({ ...files,
      [`POST ${ORIGIN}/api/sessions/s1/media`]: () => ({ body: { media: { url: held(pixel, "image/png"), path: "photo.png", kind: "image", mimeType: "image/png" } } }) });
    await shown.press("text:Files");
    await shown.waitFor("id:file-photo.png");
    await shown.press("id:file-photo.png");
    await shown.waitFor("label:Show image at actual size");
    expect(shown.shows("text:Too large to preview")).toBe(false);
    await shown.press("label:Show image at actual size");
    await shown.waitFor("label:Fit image to panel");
    expect(shown.shows("label:photo.png")).toBe(true);
    await shown.press("label:Fit image to panel");
    await shown.waitFor("label:Show image at actual size");
    await shown.press("label:Refresh file");
    await shown.waitUntil(() => media(shown).length === 2 && released(shown) === 1);
    await shown.waitFor("label:Show image at actual size");
    await shown.press("id:file-back");
    await shown.waitFor("id:file-data.bin");
    await shown.press("id:file-data.bin");
    await shown.waitFor("text:No preview");
    expect(media(shown)).toEqual([{ path: "photo.png" }, { path: "photo.png" }]);
    await shown.waitUntil(() => released(shown) === 2);
    shown.dispose();

    const refused = await openPanel({ ...files,
      [`POST ${ORIGIN}/api/sessions/s1/media`]: { status: 413, body: { error: "This file is 12 MB: this host previews files up to 10 MB from a session's worktree. Its owner can raise that in the host's settings." } } });
    await refused.press("text:Files");
    await refused.waitFor("id:file-photo.png");
    await refused.press("id:file-photo.png");
    await refused.waitFor("text:Can't preview this image");
    expect(refused.texts().join(" ")).toContain("this host previews files up to 10 MB");
    refused.dispose();

    const small = await openPanel({ ...files,
      [`GET ${ORIGIN}/api/sessions/s1/files?path=photo.png`]: { body: { files: { type: "file", path: "photo.png", size: 1536 * 1024, truncated: true, binary: true } } },
      [`POST ${ORIGIN}/api/sessions/s1/media`]: { status: 413, body: { error: "This file is 1.5 MB: this host previews files up to 1 MB from a session's worktree. Its owner can raise that in the host's settings." } } });
    await small.press("text:Files");
    await small.waitFor("id:file-photo.png");
    await small.press("id:file-photo.png");
    await small.waitFor("text:Can't preview this image");
    expect(small.texts().join(" ")).toContain("this host previews files up to 1 MB");
    small.dispose();

    const clip = [0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50];
    const written = new Map<string, number[]>();
    const played = await openPanel({ ...files,
      [`POST ${ORIGIN}/api/sessions/s1/media`]: { body: { media: { url: held(clip, "video/mp4"), path: "clip.mp4", kind: "video", mimeType: "video/mp4" } } } },
      { modules: { "fs/promises": writes(written), process: { "default.dataDir": "/data/pikibun" } } });
    await played.press("text:Files");
    await played.waitFor("id:file-clip.mp4");
    await played.press("id:file-clip.mp4");
    await played.waitFor("text:This app isn't allowed to load this video.");
    expect(played.shows("text:No preview")).toBe(false);
    expect(media(played)).toEqual([{ path: "clip.mp4" }]);
    expect([...written].filter(([path]) => path.startsWith("/data/pikibun/media/")).map(([, bytes]) => bytes)).toEqual([clip]);
  });

  test("Files downloads a text file and one without a preview, and says why the host refused one", async () => {
    const listing = { type: "directory", path: ".", entries: [{ name: "notes.txt", type: "file", size: 5 }, { name: "data.bin", type: "file", size: 3 }, { name: "clip.mp4", type: "file", size: 4096 }], total: 3, truncated: false };
    const onDisk: Record<string, number[]> = { "notes.txt": [104, 101, 108, 108, 111], "data.bin": [0, 1, 2] };
    const written = new Map<string, number[]>();
    const asked: Record<string, unknown>[] = [];
    const answered: string[] = [];
    const released: string[] = [];
    const app = await openPanel({
      [`GET ${ORIGIN}/api/sessions/s1/files?path=.`]: { body: { files: listing } },
      [`GET ${ORIGIN}/api/sessions/s1/files?path=notes.txt`]: { body: { files: { type: "file", path: "notes.txt", size: 5, text: "[redacted]", truncated: false, redacted: true } } },
      [`GET ${ORIGIN}/api/sessions/s1/files?path=data.bin`]: { body: { files: { type: "file", path: "data.bin", size: 3, truncated: false, binary: true } } },
      [`GET ${ORIGIN}/api/sessions/s1/files?path=clip.mp4`]: { body: { files: { type: "file", path: "clip.mp4", size: 4096, truncated: false, binary: true } } },
      [`POST ${ORIGIN}/api/sessions/s1/media`]: (request: { body?: string | null }) => {
        const body = JSON.parse(request.body ?? "{}") as { path: string };
        asked.push(body);
        const bytes = onDisk[body.path];
        if (!bytes) return { status: 413, body: { error: "This file is too large for this host." } };
        const url = held(bytes, "application/octet-stream");
        answered.push(url);
        return { body: { media: { url, path: body.path, kind: "file", mimeType: "application/octet-stream" } } };
      },
      [`POST ${ORIGIN}/api/sessions/s1/media/release`]: (request: { body?: string | null }) => { released.push(JSON.parse(request.body ?? "{}").url); return { body: { ok: true } }; },
    }, { modules: { "fs/promises": writes(written, ["data.bin"]), os: { homedir: "/Users/ada" }, process: { "default.dataDir": "/data/pikibun" } } });
    await app.press("text:Files");
    await app.waitFor("id:file-notes.txt");
    await app.press("id:file-notes.txt");
    await app.waitFor("id:file-actions");
    expect(app.texts().join(" ")).toContain("A download holds the file as it is, the secret included.");
    await app.press("label:Download notes.txt");
    await app.waitFor("text:Saved to /Users/ada/Downloads/notes.txt");
    expect(written.get("/Users/ada/Downloads/notes.txt")).toEqual(onDisk["notes.txt"]);
    expect(app.shows("label:Show in folder")).toBe(true);
    await app.press("label:Copy the path of notes.txt");
    await app.waitFor("text:Path copied");
    expect(app.clipboard()).toBe("notes.txt");
    await app.press("id:file-back");
    await app.waitFor("id:file-data.bin");
    await app.press("id:file-data.bin");
    await app.waitFor("text:No preview");
    await app.press("label:Download data.bin");
    await app.waitFor("text:Saved to /Users/ada/Downloads/data (1).bin");
    expect(written.get("/Users/ada/Downloads/data (1).bin")).toEqual(onDisk["data.bin"]);
    expect(asked).toEqual([{ path: "notes.txt", download: true }, { path: "data.bin", download: true }]);
    await app.waitUntil(() => released.length === 2);
    expect(released).toEqual(answered);
    await app.press("id:file-back");
    await app.waitFor("id:file-clip.mp4");
    await app.press("id:file-clip.mp4");
    await app.waitFor("text:This file is too large for this host.");
    await app.press("label:Download clip.mp4");
    await app.waitUntil(() => asked.some(body => body.path === "clip.mp4" && body.download === true));
  });

  test("Browser says when the agent hasn't used it", async () => {
    const app = await openPanel();
    await app.press("text:Browser");
    await app.waitFor("text:No browser calls yet");
  });

  test("Schedules creates a scheduled prompt", async () => {
    const app = await openPanel();
    await app.press("text:Schedules");
    await app.waitFor("id:schedule-new");
    await app.press("id:schedule-new");
    await app.type("id:schedule-content", "Run the tests");
    await app.press("id:schedule-save");
    await app.waitUntil(() => Boolean(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/schedules`)));
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/schedules`)).toMatchObject({ content: "Run the tests", cron: "0 9 * * 1-5", access: "auto" });
    expect(Object.keys(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/schedules`) as object)).not.toContain("runIn");
  });

  test("Artifacts lists what the agent published and shows each version, sanitized", async () => {
    const info = { kind: "markdown", title: "Release notes", size: 40, createdAt: "2026-11-06T09:00:00.000Z" };
    const app = await openPanel({
      [`GET ${ORIGIN}/api/sessions/s1/artifacts`]: { body: { artifacts: [{ name: "notes", versions: [{ ...info, version: 1, kind: "text", title: "Draft" }, { ...info, version: 2 }] }] } },
      [`GET ${ORIGIN}/api/sessions/s1/artifacts?name=notes&version=2`]: { body: { artifact: { name: "notes", ...info, version: 2,
        content: "# Shipped\n\nThe login fix.\n\n<script>alert(1)</script>\n\n![tracker](https://tracker.example/pixel.png)" } } },
      [`GET ${ORIGIN}/api/sessions/s1/artifacts?name=notes&version=1`]: { body: { artifact: { name: "notes", ...info, version: 1, kind: "text", title: "Draft", content: "plain draft text" } } },
    });
    await app.press("text:Artifacts");
    await app.waitFor("id:artifact-notes");
    await app.press("id:artifact-notes");
    await app.waitFor("text:Version 2 of 2");
    await app.waitFor("text:The login fix.");
    expect(app.texts().join(" ")).toContain("<script>alert(1)</script>");
    await app.waitFor("text:[image: tracker]");
    await app.press("label:Earlier version");
    await app.waitFor("text:Version 1 of 2");
    await app.waitFor("text:plain draft text");
    await app.press("text:All artifacts");
    await app.waitFor("id:artifact-notes");
  });

  test("a published artifact is a card in the transcript that shows it in a sandboxed frame", async () => {
    const entries = [
      { id: "0:1", kind: "message", role: "assistant", text: 'publish_artifact({"name":"chart","kind":"svg","content":"<svg/>","title":"Sales chart"})',
        toolCalls: [{ id: "c1", name: "publish_artifact" }], conversationId: "0" },
      { id: "0:2", kind: "message", role: "toolResult", text: "Published artifact chart version 1 (svg).\nTitle: Sales chart\nPeople see it in the transcript and in the session panel's Artifacts tab.",
        toolResult: { tool: "publish_artifact", callId: "c1" }, conversationId: "0" },
    ];
    const app = await open("../TestApp.tsx", { network: server({
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, entries, approvals: [], busy: false, queue: [] }, revision: "r1" } },
      [`GET ${ORIGIN}/api/sessions/s1/artifacts?name=chart&version=1`]: { body: { artifact: { name: "chart", version: 1, kind: "svg", title: "Sales chart", size: 6,
        createdAt: "2026-11-06T09:00:00.000Z", content: "<svg/>" } } },
    }), storage: signedIn, platform: "macos", width: 1280, height: 820 });
    await app.press("id:session-row-s1");
    await app.waitFor("id:artifact-card-chart-1");
    expect(app.shows("text:Sales chart")).toBe(true);
    await app.press("text:Show");
    await app.waitFor("id:artifact-frame");
    expect(app.requests().some(item => item.url === `${ORIGIN}/api/sessions/s1/artifacts?name=chart&version=1`)).toBe(true);
  });

  test("an image the agent shows with show_image is in the chat at once, while a read's image stays folded into its tool row", async () => {
    const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const call = (tool: string, id: string) => [
      { id: `0:${id}a`, kind: "message", role: "assistant", text: `${tool}({"path":"art/lighthouse.png"})`, toolCalls: [{ id, name: tool }], conversationId: "0" },
      { id: `0:${id}b`, kind: "message", role: "toolResult", text: `${tool === "show_image" ? "Shown in the chat: art/lighthouse.png" : "Read image file"} [image/png]\n[image image/png]`,
        images: [{ mimeType: "image/png" }], toolResult: { tool, callId: id }, conversationId: "0" },
    ];
    const thumbnail = (entry: string) => ({ [`GET ${ORIGIN}/api/sessions/s1/images?entry=${encodeURIComponent(entry)}&index=0&size=thumbnail`]: { body: { image: { mimeType: "image/png", data: pixel } } } });
    const shown = await open("../TestApp.tsx", { network: server({
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, entries: call("show_image", "c1"), approvals: [], busy: false, queue: [] }, revision: "r1" } },
      ...thumbnail("0:c1b"),
    }), storage: signedIn, platform: "macos", width: 1280, height: 820 });
    await shown.press("id:session-row-s1");
    await shown.waitFor("label:Image 1 (image/png): show it whole");
    expect(shown.requests().some(item => item.url === `${ORIGIN}/api/sessions/s1/images?entry=0%3Ac1b&index=0&size=thumbnail`)).toBe(true);
    shown.dispose();
    const read = await open("../TestApp.tsx", { network: server({
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, entries: call("read", "c2"), approvals: [], busy: false, queue: [] }, revision: "r1" } },
      ...thumbnail("0:c2b"),
    }), storage: signedIn, platform: "macos", width: 1280, height: 820 });
    await read.press("id:session-row-s1");
    let row: string | undefined;
    for (let tries = 0; !row && tries < 200; tries++) {
      row = read.texts().find(item => item.startsWith("read · art/lighthouse.png"));
      if (!row) await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(row).toBeDefined();
    expect(read.shows("label:Image 1 (image/png): show it whole")).toBe(false);
    await read.press(`text:${row}`);
    await read.waitFor("label:Image 1 (image/png): show it whole");
  });

  test("a reply's 3D model of the worktree shows in a web view of its own, from the copy the app holds, and larger on a press", async () => {
    const reply = { id: "0:m3", kind: "message", role: "assistant", conversationId: "0", text: "Here is the robot:\n\n![Robot](out/robot.glb)" };
    const app = await open("../TestApp.tsx", { network: server({
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, entries: [reply], approvals: [], busy: false, queue: [] }, revision: "r1" } },
      [`POST ${ORIGIN}/api/sessions/s1/media`]: { body: { media: { url: held([103, 108, 84, 70], "model/gltf-binary"), path: "out/robot.glb", kind: "model", mimeType: "model/gltf-binary" } } },
    }), storage: signedIn, platform: "macos", width: 1280, height: 820 });
    await app.press("id:session-row-s1");
    await app.waitFor("id:media-model");
    expect(app.shows("text:Robot")).toBe(true);
    expect(app.shows("text:GLB")).toBe(true);
    const asked = app.requests().filter(item => item.method === "POST" && item.url === `${ORIGIN}/api/sessions/s1/media`).map(item => JSON.parse(item.body ?? "{}"));
    expect(asked).toEqual([{ path: "out/robot.glb", entry: "0:m3" }]);
    await app.press("label:Robot: show it larger");
    await app.waitFor("id:media-model-large");
  });

  test("a reply's video and sound the app holds in memory go to its players as files in its data folder, which a headless run has none of", async () => {
    const reply = { id: "0:m4", kind: "message", role: "assistant", conversationId: "0", text: "![Beep](out/beep.wav)\n\n![Demo run](out/demo.mp4)" };
    const held: Record<string, { url: string; kind: string; mimeType: string; bytes: number[] }> = {
      "out/beep.wav": { url: "data:audio/wav;base64,UklGRg==", kind: "audio", mimeType: "audio/wav", bytes: [82, 73, 70, 70] },
      "out/demo.mp4": { url: "data:video/mp4;base64,AAAAGGZ0eXBtcDQy", kind: "video", mimeType: "video/mp4", bytes: [0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50] },
    };
    const written = new Map<string, number[]>();
    const removed: string[] = [];
    const app = await open("../TestApp.tsx", {
      network: server({
        [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, entries: [reply], approvals: [], busy: false, queue: [] }, revision: "r1" } },
        [`POST ${ORIGIN}/api/sessions/s1/media`]: (request: { body?: string | null }) => {
          const path = JSON.parse(request.body ?? "{}").path as string;
          const file = held[path]!;
          return { body: { media: { url: file.url, path, kind: file.kind, mimeType: file.mimeType } } };
        },
      }),
      storage: signedIn, platform: "macos", width: 1280, height: 820,
      modules: {
        "fs/promises": {
          mkdir: () => undefined,
          readdir: (path: string) => (path === "/data/pikibun/media" ? ["left-from-before.mp4"] : []),
          unlink: (path: string) => { removed.push(path); },
          writeFile: (path: string, data: string | Record<string, number>) => { written.set(path, typeof data === "string" ? [...new TextEncoder().encode(data)] : Object.values(data)); },
          stat: (path: string) => ({ size: written.get(path)?.length ?? 0 }),
        },
        process: { "default.dataDir": "/data/pikibun" },
      },
    });
    const media = () => [...written.keys()].filter(path => path.startsWith("/data/pikibun/media/"));
    await app.press("id:session-row-s1");
    await app.waitUntil(() => media().length === 2);
    expect(removed.filter(path => path.startsWith("/data/pikibun/media/"))).toEqual(["/data/pikibun/media/left-from-before.mp4"]);
    const wav = media().find(path => /\/media\/[0-9a-z]+-\d+\.wav$/.test(path));
    const mp4 = media().find(path => /\/media\/[0-9a-z]+-\d+\.mp4$/.test(path));
    expect(written.get(wav!)).toEqual(held["out/beep.wav"]!.bytes);
    expect(written.get(mp4!)).toEqual(held["out/demo.mp4"]!.bytes);
    await app.waitFor("text:This app isn't allowed to load this video.");
    await app.press("id:media-audio-toggle");
    await app.waitFor("text:the source is not granted by capabilities.fs");
    expect(app.texts().some(text => text.includes("couldn't be played"))).toBe(false);
  });

  test("on an iPhone, a reply's sound plays through a video player, whose audio session the silent switch doesn't mute, and elsewhere through the audio player", async () => {
    const reply = { id: "0:m8", kind: "message", role: "assistant", conversationId: "0", text: "![Beep](out/beep.wav)" };
    const start = async (platform: "ios" | "android") => {
      const app = await open("../TestApp.tsx", {
        network: server({
          [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, entries: [reply], approvals: [], busy: false, queue: [] }, revision: "r1" } },
          [`POST ${ORIGIN}/api/sessions/s1/media`]: { body: { media: { url: `${ORIGIN}/beep.wav`, path: "out/beep.wav", kind: "audio", mimeType: "audio/wav" } } },
        }),
        storage: signedIn, platform,
      });
      await app.press("id:session-row-s1");
      await app.waitFor("label:Play Beep");
      expect(app.shows("id:media-audio-player")).toBe(false);
      await app.press("id:media-audio-toggle");
      return app;
    };
    const iphone = await start("ios");
    await iphone.waitFor("label:Pause Beep");
    expect(iphone.count("id:media-audio-player")).toBe(1);
    expect(iphone.audio()).toEqual([]);
    await iphone.press("id:media-audio-toggle");
    await iphone.waitFor("label:Play Beep");
    expect(iphone.count("id:media-audio-player")).toBe(1);

    const android = await start("android");
    await android.waitUntil(() => android.audio().length > 0);
    expect(android.count("id:media-audio-player")).toBe(0);
  });

  test("a reply's worktree media copies its path and downloads as its file, which the page saves from the link it plays", async () => {
    const reply = { id: "0:m5", kind: "message", role: "assistant", conversationId: "0", text: "![Beep](out/beep.wav)" };
    const url = "data:audio/wav;base64,UklGRg==";
    const saved: Record<string, unknown>[] = [];
    const app = await open("../TestApp.tsx", {
      network: server({
        [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, entries: [reply], approvals: [], busy: false, queue: [] }, revision: "r1" } },
        [`POST ${ORIGIN}/api/sessions/s1/media`]: { body: { media: { url, path: "out/beep.wav", kind: "audio", mimeType: "audio/wav" } } },
      }),
      storage: signedIn, platform: "web", width: 1280, height: 820,
      host: { handlers: { "page.saveFile": (file: unknown) => { saved.push(file as Record<string, unknown>); return true; } } },
    });
    await app.press("id:session-row-s1");
    await app.waitFor("id:media-actions");
    await app.press("label:Copy the path of beep.wav");
    await app.waitFor("text:Path copied");
    expect(app.clipboard()).toBe("out/beep.wav");
    await app.press("label:Download beep.wav");
    await app.waitFor("text:Downloaded beep.wav");
    expect(saved).toEqual([{ name: "beep.wav", url }]);
  });

  test("on a computer, a reply's worktree media downloads into the Downloads folder, beside a file of the same name rather than over it, and shows it in its folder", async () => {
    const reply = { id: "0:m6", kind: "message", role: "assistant", conversationId: "0", text: "![Beep](out/beep.wav)" };
    const written = new Map<string, number[]>();
    const revealed: string[] = [];
    const app = await open("../TestApp.tsx", {
      network: server({
        [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, entries: [reply], approvals: [], busy: false, queue: [] }, revision: "r1" } },
        [`POST ${ORIGIN}/api/sessions/s1/media`]: { body: { media: { url: "data:audio/wav;base64,UklGRg==", path: "out/beep.wav", kind: "audio", mimeType: "audio/wav" } } },
      }),
      storage: signedIn, platform: "macos", width: 1280, height: 820,
      modules: {
        "fs/promises": {
          mkdir: () => undefined,
          readdir: (path: string) => (path === "/Users/ada/Downloads" ? ["Beep.wav"] : []),
          unlink: () => undefined,
          writeFile: (path: string, data: string | Record<string, number>) => { written.set(path, typeof data === "string" ? [...new TextEncoder().encode(data)] : Object.values(data)); },
          stat: (path: string) => ({ size: written.get(path)?.length ?? 0 }),
        },
        os: { homedir: "/Users/ada" },
        process: { "default.dataDir": "/data/pikibun" },
        "nsh/desktop": { revealPath: (path: string) => { revealed.push(path); } },
      },
    });
    await app.press("id:session-row-s1");
    await app.waitFor("id:media-actions");
    expect(app.shows("label:Show in folder")).toBe(false);
    await app.press("label:Download beep.wav");
    await app.waitFor("text:Saved to /Users/ada/Downloads/beep (1).wav");
    expect(written.get("/Users/ada/Downloads/beep (1).wav")).toEqual([82, 73, 70, 70]);
    await app.press("label:Show in folder");
    await app.waitUntil(() => revealed.length > 0);
    expect(revealed).toEqual(["/Users/ada/Downloads/beep (1).wav"]);
  });

  test("a file the agent writes again shows as it is now in a later reply, and Copy and Download take it as it is now", async () => {
    const reply = (id: string, text: string) => ({ id, kind: "message", role: "assistant", conversationId: "0", text });
    let entries = [reply("0:p1", "![Plot](out/plot.png)")];
    let onDisk = [137, 80, 78, 71, 1];
    const answered: { body: Record<string, unknown>; url: string; bytes: number[] }[] = [];
    const released: string[] = [];
    const written = new Map<string, number[]>();
    const app = await open("../TestApp.tsx", {
      network: server({
        [`GET ${ORIGIN}/api/sessions/s1/view`]: () => ({ body: { view: { ...view, entries, approvals: [], busy: false, queue: [] }, revision: `r${entries.length}` } }),
        [`POST ${ORIGIN}/api/sessions/s1/media`]: (request: { body?: string | null }) => {
          const body = JSON.parse(request.body ?? "{}") as Record<string, unknown>;
          const url = held(onDisk, "image/png");
          answered.push({ body, url, bytes: onDisk });
          return { body: { media: { url, path: body.path, kind: "image", mimeType: "image/png" } } };
        },
        [`POST ${ORIGIN}/api/sessions/s1/media/release`]: (request: { body?: string | null }) => {
          released.push(JSON.parse(request.body ?? "{}").url);
          return { body: { ok: true } };
        },
      }),
      storage: signedIn, platform: "macos", width: 1280, height: 820,
      modules: { "fs/promises": writes(written), os: { homedir: "/Users/ada" }, process: { "default.dataDir": "/data/pikibun" } },
    });
    await app.press("id:session-row-s1");
    await app.waitFor("label:Plot: show it whole");
    onDisk = [137, 80, 78, 71, 2];
    entries = [...entries, reply("0:p2", "![Plot, redrawn](out/plot.png)")];
    await app.waitFor("label:Plot, redrawn: show it whole");
    const shownBy = (entry: string) => answered.filter(item => item.body.entry === entry);
    expect(answered.every(item => item.body.path === "out/plot.png" && item.body.fresh === undefined)).toBe(true);
    expect(shownBy("0:p1").length).toBeGreaterThan(0);
    expect(shownBy("0:p1").length + shownBy("0:p2").length).toBe(answered.length);
    expect(shownBy("0:p2").map(item => item.bytes)).toEqual([[137, 80, 78, 71, 2]]);

    const asked = answered.length;
    const unkept = () => answered.slice(asked).filter(item => item.body.entry === undefined);
    await app.press("label:Download plot.png >> nth=0");
    await app.waitFor("text:Saved to /Users/ada/Downloads/plot.png");
    expect(unkept().map(item => item.body)).toEqual([{ path: "out/plot.png" }]);
    expect(written.get("/Users/ada/Downloads/plot.png")).toEqual([137, 80, 78, 71, 2]);
    await app.waitUntil(() => released.includes(unkept()[0]!.url));

    onDisk = [137, 80, 78, 71, 3];
    await app.press("label:Copy plot.png >> nth=0");
    await app.waitFor("text:Image copied");
    await app.waitUntil(() => unkept().length === 2 && released.includes(unkept()[1]!.url));
    expect(unkept().map(item => [item.body, item.bytes])).toEqual([[{ path: "out/plot.png" }, [137, 80, 78, 71, 2]], [{ path: "out/plot.png" }, [137, 80, 78, 71, 3]]]);
    expect(released.filter(url => shownBy("0:p2")[0]!.url === url)).toEqual([]);
  });

  test("Retry reads the file again for the reply that shows it", async () => {
    const reply = { id: "0:r1", kind: "message", role: "assistant", conversationId: "0", text: "![Plot](out/plot.png)" };
    const asked: Record<string, unknown>[] = [];
    const app = await open("../TestApp.tsx", {
      network: server({
        [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, entries: [reply], approvals: [], busy: false, queue: [] }, revision: "r1" } },
        [`POST ${ORIGIN}/api/sessions/s1/media`]: (request: { body?: string | null }) => {
          asked.push(JSON.parse(request.body ?? "{}"));
          return asked.length === 1 ? { status: 409, body: { error: "The file changed while it was read: try again." } }
            : { body: { media: { url: held([137, 80, 78, 71], "image/png"), path: "out/plot.png", kind: "image", mimeType: "image/png" } } };
        },
      }),
      storage: signedIn, platform: "macos", width: 1280, height: 820,
    });
    await app.press("id:session-row-s1");
    await app.waitFor("text:The file changed while it was read: try again.");
    await app.press("label:Try showing plot.png again");
    await app.waitFor("label:Plot: show it whole");
    expect(asked).toEqual([{ path: "out/plot.png", entry: "0:r1" }, { path: "out/plot.png", entry: "0:r1", fresh: true }]);
  });

  const folders = (present: string[], done: string[]) => {
    const files = new Set(present);
    const written = new Map<string, number[]>();
    return {
      mkdir: () => undefined,
      readdir: (path: string) => [...files].filter(file => file.startsWith(`${path}/`)).map(file => file.slice(path.length + 1)),
      unlink: (path: string) => { done.push(`removed ${path}`); files.delete(path); },
      writeFile: (path: string, data: string | Record<string, number>) => {
        done.push(`wrote ${path}`);
        files.add(path);
        written.set(path, typeof data === "string" ? [...new TextEncoder().encode(data)] : Object.values(data));
      },
      stat: (path: string) => ({ size: written.get(path)?.length ?? 0 }),
    };
  };
  const beep = { id: "0:m7", kind: "message", role: "assistant", conversationId: "0", text: "![Beep](out/beep.wav)" };
  const beepRoutes = {
    [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, entries: [beep], approvals: [], busy: false, queue: [] }, revision: "r1" } },
    [`POST ${ORIGIN}/api/sessions/s1/media`]: { body: { media: { url: "data:audio/wav;base64,UklGRg==", path: "out/beep.wav", kind: "audio", mimeType: "audio/wav" } } },
  };

  test("on a phone, a reply's worktree media downloads into the app's own folder, emptied of the files shared before, and goes to the share sheet", async () => {
    const done: string[] = [];
    const app = await open("../TestApp.tsx", {
      network: server(beepRoutes), storage: signedIn, platform: "ios", host: { params: { share: "shared" } },
      modules: {
        "fs/promises": folders(["/data/pikibun/downloads/beep.wav", "/data/pikibun/downloads/demo.mp4"], done),
        os: { homedir: "/var/mobile" },
        process: { "default.dataDir": "/data/pikibun" },
      },
    });
    await app.press("id:session-row-s1");
    await app.waitFor("id:media-actions");
    await app.press("label:Download beep.wav");
    await app.waitFor("text:Shared beep.wav");
    expect(app.shows("label:Show in folder")).toBe(false);
    expect(done.filter(step => step.includes("/data/pikibun/downloads/"))).toEqual([
      "removed /data/pikibun/downloads/beep.wav", "removed /data/pikibun/downloads/demo.mp4", "wrote /data/pikibun/downloads/beep.wav",
    ]);
    expect(sharesOf(app)).toEqual([{ title: "beep.wav", files: ["/data/pikibun/downloads/beep.wav"] }]);
  });

  test("a computer's Downloads folder is never emptied, even where Native Shell says the app isn't a desktop's", async () => {
    const done: string[] = [];
    const app = await open("../TestApp.tsx", {
      network: server(beepRoutes), storage: signedIn, platform: "linux",
      modules: {
        nsh: { "platform.desktop": false },
        "fs/promises": folders(["/home/ada/Downloads/beep.wav", "/home/ada/Downloads/taxes.pdf"], done),
        os: { homedir: "/home/ada" },
        process: { "default.dataDir": "/data/pikibun" },
      },
    });
    await app.press("id:session-row-s1");
    await app.waitFor("id:media-actions");
    await app.press("label:Download beep.wav");
    await app.waitFor("text:Saved to /home/ada/Downloads/beep (1).wav");
    expect(done.filter(step => step.includes("/home/ada/"))).toEqual(["wrote /home/ada/Downloads/beep (1).wav"]);
  });

  test("the app refuses to empty a folder outside its data folder, whoever asks it to", async () => {
    const separator = platform.os === "windows" ? "\\" : "/";
    const data = (nshProcess.dataDir ?? `${homedir()}${separator}pikibun-test-data`).replace(/[\\/]+$/, "");
    const missing = "pikibun-test-missing";
    for (const folder of [
      `${homedir()}${separator}${missing}${separator}Downloads`,
      `${data}-${missing}${separator}downloads`,
      `${data}${separator}${missing}${separator}..${separator}..${separator}${missing}`,
    ]) await expect(emptyFolder(folder)).rejects.toThrow("isn't inside the app's data folder, so the app doesn't empty it.");
  });

  test("a published artifact's card copies its content and downloads it as a file of its kind", async () => {
    const entries = [
      { id: "0:1", kind: "message", role: "assistant", text: 'publish_artifact({"name":"chart","kind":"svg","content":"<svg/>","title":"Sales chart"})',
        toolCalls: [{ id: "c1", name: "publish_artifact" }], conversationId: "0" },
      { id: "0:2", kind: "message", role: "toolResult", text: "Published artifact chart version 1 (svg).\nTitle: Sales chart\nPeople see it in the transcript and in the session panel's Artifacts tab.",
        toolResult: { tool: "publish_artifact", callId: "c1" }, conversationId: "0" },
    ];
    const saved: Record<string, unknown>[] = [];
    const app = await open("../TestApp.tsx", {
      network: server({
        [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, entries, approvals: [], busy: false, queue: [] }, revision: "r1" } },
        [`GET ${ORIGIN}/api/sessions/s1/artifacts?name=chart&version=1`]: { body: { artifact: { name: "chart", version: 1, kind: "svg", title: "Sales chart", size: 6,
          createdAt: "2026-11-06T09:00:00.000Z", content: "<svg/>" } } },
      }),
      storage: signedIn, platform: "web", width: 1280, height: 820,
      host: { handlers: { "page.saveFile": (file: unknown) => { saved.push(file as Record<string, unknown>); return true; } } },
    });
    await app.press("id:session-row-s1");
    await app.waitFor("id:artifact-card-chart-1");
    await app.press("label:Copy chart");
    await app.waitFor("text:Artifact copied");
    expect(app.clipboard()).toBe("<svg/>");
    await app.press("label:Download chart.svg");
    await app.waitFor("text:Downloaded chart.svg");
    expect(saved).toEqual([{ name: "chart.svg", text: "<svg/>", type: "image/svg+xml" }]);
  });

  test("a viewer sees a reply's worktree media as its path, without asking for a link", async () => {
    const reply = { id: "0:m2", kind: "message", role: "assistant", conversationId: "0", text: "![Demo run](out/demo.mp4)" };
    const app = await open("../TestApp.tsx", { network: server({
      [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [{ ...sessionRecord, permissions: ["read"] }] } },
      [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: { ...sessionRecord, permissions: ["read"], viewable: true } } },
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, entries: [reply], approvals: [], busy: false, queue: [] }, revision: "r1" } },
    }), storage: signedIn, platform: "macos", width: 1280, height: 820 });
    await app.press("id:session-row-s1");
    await app.waitFor("text:out/demo.mp4");
    expect(app.shows("text:Video in the session's worktree")).toBe(true);
    expect(app.requests().some(item => item.url.endsWith("/media"))).toBe(false);
  });

  test("Artifacts says when there are none, and when the host is too old to show them", async () => {
    const none = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/artifacts`]: { body: { artifacts: [] } } });
    await none.press("text:Artifacts");
    await none.waitFor("text:No artifacts yet");
    none.dispose();
    const old = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/artifacts`]: { status: 409, body: { error: "This session's host can't show artifacts yet. Its owner can update the pikibun connector there.", code: "artifacts_unsupported" } } });
    await old.press("text:Artifacts");
    await old.waitFor("text:This session's host can't show artifacts yet. Its owner can update the pikibun connector there.");
  });

  test("App shows the session's app through its tunnel's link, live, opens it in the browser, and says how to get one when nothing is online", async () => {
    const link = "https://quiet-river.trycloudflare.com/?pikibun_tunnel=abcdefghijklmnopqrstuvwxyz012345";
    const tunnel = { url: link, access: "link", startedBy: "u1", startedAt: "2026-11-22T09:00:00.000Z", expiresAt: "2026-11-22T13:00:00.000Z",
      command: "python3 desktop.py", port: 6080, connected: true };
    const app = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, tunnel }, revision: "r1" } } });
    await app.press("text:App");
    await app.waitFor("id:app-frame");
    expect(app.shows("text:quiet-river.trycloudflare.com")).toBe(true);
    expect(app.shows("text:Online")).toBe(true);
    expect(app.shows("text:python3 desktop.py on port 6080, in the session's sandbox. Anyone with its link can use it too.")).toBe(true);
    await app.press("id:app-open");
    expect(app.openedUrls()).toContain(link);
    await app.press("id:app-reload");
    await app.waitFor("id:app-frame");
    await app.press("id:app-expand");
    await app.waitFor("label:Back to the side panel");
    expect(app.shows("text:python3 desktop.py on port 6080, in the session's sandbox. Anyone with its link can use it too.")).toBe(false);
    app.dispose();

    const elsewhere = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, tunnel: { ...tunnel, url: "https://evil.example/?pikibun_tunnel=x" } }, revision: "r1" } } });
    await elsewhere.press("text:App");
    await elsewhere.waitFor("id:app-unavailable");
    expect(elsewhere.shows("id:app-frame")).toBe(false);
    elsewhere.dispose();

    const none = await openPanel();
    await none.press("text:App");
    await none.waitFor("text:Nothing online");
    expect(none.shows("id:app-frame")).toBe(false);
  });

  test("App is the session's collaborators': a viewer sees that the app is online, at its bare address, and neither frames nor opens it", async () => {
    const address = "https://quiet-river.trycloudflare.com";
    const tunnel = { url: address, access: "link", startedBy: "u1", startedAt: "2026-11-22T09:00:00.000Z", expiresAt: "2026-11-22T13:00:00.000Z",
      command: "python3 desktop.py", port: 6080, connected: true };
    const reader = { [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: { ...sessionRecord, ownerId: "u2", permissions: ["read"], viewable: true } } } };
    const app = await openPanel({ ...reader, [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, tunnel }, revision: "r1" } } });
    await app.waitFor("text:quiet-river.trycloudflare.com");
    await app.waitFor("text:Opening it takes its link, which the session's collaborators get. Viewers see that it is online.");
    expect(app.shows("text:Online")).toBe(true);
    expect(app.shows("text:Public address")).toBe(false);
    expect(app.shows("label:Open")).toBe(false);
    expect(app.shows("label:Stop")).toBe(false);
    await app.press("text:App");
    await app.waitFor("text:App unavailable");
    expect(app.shows("id:app-frame")).toBe(false);
    expect(app.shows("id:app-open")).toBe(false);
    expect(app.openedUrls()).toEqual([]);
    app.dispose();

    const idle = await openPanel(reader);
    await idle.press("text:App");
    await idle.waitFor("text:App unavailable");
    expect(idle.shows("text:Nothing online")).toBe(false);
    idle.dispose();

    const link = `${address}/?pikibun_tunnel=abcdefghijklmnopqrstuvwxyz012345`;
    const writer = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, tunnel: { ...tunnel, url: link } }, revision: "r1" } } });
    await writer.waitFor("text:Public address");
    expect(writer.shows("label:Open")).toBe(true);
    expect(writer.shows("label:Stop")).toBe(true);
    writer.dispose();

    const withheld = await openPanel({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, tunnel }, revision: "r1" } } });
    await withheld.press("text:App");
    await withheld.waitFor("text:App unavailable");
    expect(withheld.shows("id:app-frame")).toBe(false);
    withheld.dispose();

    const open = await openPanel({ ...reader, [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, tunnel: { ...tunnel, access: "public" } }, revision: "r1" } } });
    await open.waitFor("text:Public address");
    expect(open.shows("label:Open")).toBe(true);
  });

  test("Schedules lists the schedules made in the session, which belong to the workspace, and opens the workspace's", async () => {
    const models = [{ id: "m2", name: "Claude Opus", provider: "anthropic", modelId: "claude-opus", thinkingLevels: ["off", "low", "high"] }];
    const schedule = { id: "sc1", workspaceId: "w1", sessionId: null, originSessionId: "s1", ownerId: "u1", name: "Review", cron: "0 9 * * 1", timeZone: "UTC",
      content: "Review the architecture", access: "auto", runIn: "child", oneShot: true, modelId: "m2", thinkingLevel: "high", enabled: true, nextRunAt: null,
      lastRunAt: "2026-11-16T09:00:00.000Z", lastSubmissionId: "sub1", lastSessionId: "s2", lastError: "model_unavailable", createdBy: "u1",
      createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z", canManage: true };
    const app = await openPanel({
      [`GET ${ORIGIN}/api/sessions/s1/schedules`]: { body: { schedules: [schedule], canManage: true, canCreate: true, models, childModels: true } },
      [`PATCH ${ORIGIN}/api/sessions/s1/schedules/sc1`]: { body: { schedule } },
    });
    await app.press("text:Schedules");
    await app.waitFor("id:schedules-made-here");
    await app.waitFor("id:schedule-sc1");
    expect(app.texts().join(" ")).toContain("on Claude Opus, High reasoning");
    expect(app.texts().join(" ")).toContain("the schedule's model is no longer available");
    expect(app.texts().join(" ")).toContain("No scheduled prompts");

    await app.press("text:Pause");
    await app.waitUntil(() => Boolean(bodyOf(app, "PATCH", `${ORIGIN}/api/sessions/s1/schedules/sc1`)));
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/sessions/s1/schedules/sc1`)).toEqual({ enabled: false });

    await app.press("text:Edit");
    await app.waitFor("id:workspace-schedules");
    expect(app.shows("id:schedule-form")).toBe(false);
  });

  test("Schedules offers no choice of where a run goes: a new session each run is the workspace's", async () => {
    const app = await openPanel();
    await app.press("text:Schedules");
    await app.waitFor("id:schedule-new");
    await app.press("id:schedule-new");
    await app.waitFor("id:schedule-content");
    expect(app.shows("id:schedule-run-in")).toBe(false);
    expect(app.shows("id:schedule-model")).toBe(false);
  });

  test("Activity shows the audit log", async () => {
    const app = await openPanel();
    await app.press("text:Activity");
    await app.waitFor("text:session.create");
  });
});

describe("sudo's password box", () => {
  const prompt = { id: "prompt1", prompt: "[sudo] password for ada:", command: "python3 -c 'sudo -A apt-get install -y make'",
    requestedAt: "2026-11-06T09:10:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z" };
  const open_ = (routes: Parameters<typeof server>[0]) => open("../TestApp.tsx", { network: server({
    [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, sudo: prompt }, revision: "r1" } },
    [`POST ${ORIGIN}/api/sessions/s1/sudo`]: { body: { answered: true } },
    ...routes,
  }), storage: signedIn, platform: "macos", width: 1280, height: 820 });

  test("in the private workspace, takes the host owner's password apart from the chat box, sends it to that sudo alone and clears it", async () => {
    const app = await open_({ [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, personal: true }] } } });
    await app.press("id:session-row-s1");
    await app.waitFor("id:sudo-prompt");
    expect(app.shows("text:sudo asks for your password on ada-mac")).toBe(true);
    expect(app.shows("text:sudo's prompt: “[sudo] password for ada:”, while this command ran:")).toBe(true);
    expect(app.shows("text:python3 -c 'sudo -A apt-get install -y make'")).toBe(true);
    await app.type("id:sudo-password", "hunter2");
    expect(app.value("id:composer-input")).toBe("");
    await app.press("id:sudo-send");
    await app.waitUntil(() => Boolean(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/sudo`)));
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/sudo`)).toEqual({ id: "prompt1", password: "hunter2" });
    expect(app.value("id:sudo-password")).toBe("");
    expect(app.requests().some(request => request.url.endsWith("/submit") && (request.body ?? "").includes("hunter2"))).toBe(false);
  });

  test("where the host gave a key, the password is sealed to it, so the server never reads it", async () => {
    const host = await sudoSealKeys();
    const app = await open("../TestApp.tsx", { network: server({
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, sudo: { ...prompt, key: host.publicKey } }, revision: "r1" } },
      [`POST ${ORIGIN}/api/sessions/s1/sudo`]: { body: { answered: true } },
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, personal: true }] } },
    }), storage: signedIn, platform: "macos", width: 1280, height: 820 });
    await app.press("id:session-row-s1");
    await app.waitFor("id:sudo-prompt");
    await app.type("id:sudo-password", "hunter2");
    await app.press("id:sudo-send");
    await app.waitUntil(() => Boolean(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/sudo`)));
    const sent = bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/sudo`) as { id: string; sealed: SealedSudoPassword; password?: string };
    expect(sent.password).toBe(undefined);
    expect(JSON.stringify(sent).includes("hunter2")).toBe(false);
    expect(await openSudoPassword(host.privateKey, "prompt1", sent.sealed)).toBe("hunter2");
  });

  test("takes the password in a workspace the host's owner is alone in, and none in one with others", async () => {
    const alone = await open_({ [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, members: 1 }] } } });
    await alone.press("id:session-row-s1");
    await alone.waitFor("id:sudo-password");
    alone.dispose();
    const shared = await open_({ [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, members: 2 }] } } });
    await shared.press("id:session-row-s1");
    await shared.waitFor("id:sudo-decline");
    expect(shared.shows("id:sudo-password")).toBe(false);
  });

  test("in a browser, which only reads personal sessions, says where to answer it and offers nothing the host would refuse", async () => {
    const app = await open_({ [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, personal: true, members: 1, role: "viewer" }] } } });
    await app.press("id:session-row-s1");
    await app.waitFor("text:A browser only reads your personal sessions. Answer it in Pikibun's app instead.");
    expect(app.shows("id:sudo-password")).toBe(false);
    expect(app.shows("id:sudo-decline")).toBe(false);
  });

  test("outside the private workspace, the host's owner can only decline, and anyone else only sees that sudo waits", async () => {
    const app = await open_({});
    await app.press("id:session-row-s1");
    await app.waitFor("id:sudo-prompt");
    expect(app.shows("id:sudo-password")).toBe(false);
    await app.press("id:sudo-decline");
    await app.waitUntil(() => Boolean(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/sudo`)));
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/sudo`)).toEqual({ id: "prompt1", decline: true });
    app.dispose();
    const viewer = await open_({ [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: { ...sessionRecord, ownerId: "u2", connectorOwnerId: "u2", viewable: true } } } });
    await viewer.press("id:session-row-s1");
    await viewer.waitFor("id:sudo-prompt");
    expect(viewer.shows("text:sudo asks for the host owner's password on ada-mac")).toBe(true);
    expect(viewer.shows("id:sudo-password")).toBe(false);
    expect(viewer.shows("id:sudo-decline")).toBe(false);
  });
});

describe("a session's header menu", () => {
  test("renames the session", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "macos", width: 1280, height: 820 });
    await app.press("id:session-row-s1");
    await app.waitFor("id:session-actions");
    await app.press("id:session-actions");
    await app.press("id:session-rename");
    await app.clear("id:rename-title");
    await app.type("id:rename-title", "Fix the login race");
    await app.press("id:rename-save");
    await app.waitUntil(() => Boolean(bodyOf(app, "PATCH", `${ORIGIN}/api/sessions/s1`)));
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/sessions/s1`)).toEqual({ title: "Fix the login race" });
  });
});
