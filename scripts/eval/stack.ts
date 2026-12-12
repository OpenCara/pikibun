import { randomBytes } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createConnector } from "../../apps/runner/src/connector.js";
import type { LocalModels } from "../../apps/runner/src/local-pi.js";
import { HostMesh } from "../../apps/runner/src/mesh/host.js";
import type { ExtensionSettings } from "../../packages/shared/src/host-extensions.js";
import { decodeMeshCode } from "../../packages/shared/src/mesh.js";
import type { ChatOptions, SessionView } from "../../packages/shared/src/types.js";

export interface EvalExtension { source: string; settings?: ExtensionSettings }

export interface StackOptions {
  directory: string;
  localModels: LocalModels;
  allowFaux?: boolean;
  model?: { provider: string; modelId: string };
  path?: readonly string[];
  log?: (line: string) => void;
}

export interface EvalSession { id: string; worktree: string }

export interface EvalStack {
  model: { provider: string; modelId: string };
  workspace(extensions: readonly EvalExtension[]): Promise<string>;
  session(workspaceId: string, title: string): Promise<EvalSession>;
  submit(sessionId: string, content: string, options?: ChatOptions): Promise<void>;
  view(sessionId: string): Promise<SessionView>;
  settle(sessionId: string, timeoutMs: number): Promise<{ view: SessionView; timedOut: boolean }>;
  stopSession(sessionId: string): Promise<void>;
  stop(): Promise<void>;
}

const active = ["queued", "admitting", "running"];
const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;

export function settled(view: SessionView): boolean {
  return !view.busy && !(view.queue ?? []).some(item => active.includes(item.status));
}

export async function startStack(options: StackOptions): Promise<EvalStack> {
  const log = options.log ?? (() => {});
  const root = await realpath(options.directory);
  const dataDir = join(root, "host");
  const deviceDir = join(root, "device");
  await mkdir(deviceDir, { recursive: true, mode: 0o700 });
  const previousPath = process.env.PATH;
  if (options.path?.length) process.env.PATH = [...options.path, previousPath ?? ""].filter(Boolean).join(delimiter);
  const host = createConnector({ dataDir, localModels: options.localModels, allowFaux: options.allowFaux === true, unsandboxed: true, mesh: { ...loopback, name: "The eval's host" } });
  let device: HostMesh | undefined;

  async function stop(): Promise<void> {
    await device?.close().catch(() => {});
    await host.stop().catch(() => {});
    if (options.path?.length) process.env.PATH = previousPath;
  }

  try {
    await host.start();
    const mesh = host.mesh!;
    const asker = device = await HostMesh.start(deviceDir, { ...loopback, name: "The eval's device" });
    const code = decodeMeshCode(await mesh.logs.enrolCode());
    if (code?.kind !== "enrol") throw new Error("The eval's host made no code for its device");
    await asker.logs.enrolWith(code);
    log(`The eval's host serves Pikibun's network (unsandboxed), as device ${mesh.device}`);
    const workspaces = new Map<string, Promise<string>>();
    let chosen: { provider: string; modelId: string } | undefined;
    const to = () => mesh.address();

    async function workspace(extensions: readonly EvalExtension[]): Promise<string> {
      const key = JSON.stringify([...extensions].sort((a, b) => a.source.localeCompare(b.source)));
      let made = workspaces.get(key);
      if (!made) {
        made = (async () => {
          const id = await mesh.logs.foundWorkspace(`Eval ${workspaces.size + 1}`);
          for (const extension of extensions) await mesh.logs.offerExtension(id, { source: extension.source, tools: "automatic", settings: extension.settings ?? {} });
          return id;
        })();
        workspaces.set(key, made);
      }
      return made;
    }

    async function session(workspaceId: string, title: string): Promise<EvalSession> {
      let models: { provider: string; modelId: string }[] = [];
      for (const deadline = Date.now() + 60_000; ;) {
        await asker.sync().catch(() => {});
        const listed = await asker.sessions.listAt(to(), workspaceId).catch(() => undefined);
        if (listed?.creates) { models = listed.models; break; }
        if (Date.now() > deadline) throw new Error("The eval's device was never let to start a session on its host");
        await delay(100);
      }
      const model = options.model ? models.find(item => item.provider === options.model!.provider && item.modelId === options.model!.modelId) : models[0];
      if (!model) throw new Error(`The eval's host offers no model${options.model ? ` ${options.model.provider}/${options.model.modelId}` : ""}: it offers ${models.map(item => `${item.provider}/${item.modelId}`).join(", ") || "none"}`);
      chosen = { provider: model.provider, modelId: model.modelId };
      const id = `s${randomBytes(16).toString("hex")}`;
      await asker.sessions.startAt(to(), { workspace: workspaceId, session: id, title, model: chosen });
      await settle(id, 120_000);
      return { id, worktree: join(dataDir, "mesh", "runner", "sessions", id, "sandbox", "worktree") };
    }

    async function act(sessionId: string, action: "view" | "submit" | "stop", body: unknown): Promise<unknown> {
      const answer = await asker.sessions.actAt(to(), sessionId, action, body);
      if (answer.status !== 200) throw new Error(`The eval's host refused to ${action} (${answer.status}): ${JSON.stringify((answer.body as { error?: unknown } | null)?.error ?? "")}`);
      return answer.body;
    }

    async function view(sessionId: string): Promise<SessionView> {
      return (await act(sessionId, "view", {}) as { view: SessionView }).view;
    }

    async function settle(sessionId: string, timeoutMs: number): Promise<{ view: SessionView; timedOut: boolean }> {
      let last: SessionView | undefined;
      for (const deadline = Date.now() + timeoutMs; ;) {
        const current = await view(sessionId).catch(() => undefined);
        if (current) last = current;
        if (current && settled(current)) return { view: current, timedOut: false };
        if (Date.now() > deadline) {
          if (!last) throw new Error("The session's view could not be read");
          return { view: last, timedOut: true };
        }
        await delay(250);
      }
    }

    return {
      workspace, session, view, settle, stop,
      get model() { return chosen ?? options.model ?? { provider: "", modelId: "" }; },
      async submit(sessionId, content, chat) {
        const before = (await view(sessionId)).entries.length;
        await act(sessionId, "submit", { content, requestId: randomBytes(8).toString("hex"), ...(chat ? { options: chat } : {}) });
        for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
          const current = await view(sessionId);
          if (!settled(current) || current.entries.length > before) return;
          await delay(50);
        }
      },
      async stopSession(sessionId) { await act(sessionId, "stop", {}).catch(() => {}); },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
