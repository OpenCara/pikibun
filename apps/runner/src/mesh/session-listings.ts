import { MeshError, type MeshEndpoint } from "../../../../packages/shared/src/mesh-endpoint.js";

const TOLD_AFTER_MS = 150;
const TELL_TIMEOUT = 5_000;
const LISTED_WORKSPACES = 64;
const LISTENING_MOST = 256;

export class SessionListings {
  readonly #listening = new Map<string, { device: string; workspaces: Set<string> }>();
  readonly #due = new Set<string>();
  #timer?: ReturnType<typeof setTimeout>;
  #closed = false;

  constructor(private readonly endpoint: Pick<MeshEndpoint, "connected" | "ask"> | undefined, private readonly report: (context: string, error: unknown) => void,
    private readonly type: "sessions-changed" | "room-changed" = "sessions-changed") {}

  listed(connection: string, device: string, workspace: string): void {
    if (!this.endpoint || this.#closed) return;
    let listening = this.#listening.get(connection);
    if (listening?.device !== device) {
      if (!listening && this.#listening.size >= LISTENING_MOST) this.#prune();
      if (!listening && this.#listening.size >= LISTENING_MOST) return;
      listening = { device, workspaces: new Set() };
      this.#listening.set(connection, listening);
    }
    if (listening.workspaces.size < LISTED_WORKSPACES) listening.workspaces.add(workspace);
  }

  changed(workspace: string): void {
    if (!this.endpoint || this.#closed || !this.#listening.size) return;
    this.#due.add(workspace);
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      const due = [...this.#due];
      this.#due.clear();
      void this.#tell(due).catch(error => this.report(this.type === "room-changed" ? "Telling the devices that read a room that it changed failed" : "Telling the devices that list sessions that they changed failed", error));
    }, TOLD_AFTER_MS);
    (this.#timer as { unref?: () => void }).unref?.();
  }

  close(): void {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#due.clear();
    this.#listening.clear();
  }

  #prune(): void {
    const open = new Map(this.endpoint!.connected().map(item => [item.connection, item.device]));
    for (const [connection, listening] of this.#listening) if (open.get(connection) !== listening.device) this.#listening.delete(connection);
  }

  async #tell(workspaces: readonly string[]): Promise<void> {
    if (!this.endpoint || this.#closed) return;
    this.#prune();
    const told: Promise<unknown>[] = [];
    for (const [connection, listening] of this.#listening) {
      for (const workspace of workspaces) {
        if (!listening.workspaces.has(workspace)) continue;
        told.push(this.endpoint.ask({ device: connection }, { type: this.type, workspace }, "ok", { timeoutMs: TELL_TIMEOUT }).catch((error: unknown) => {
          const refused = error instanceof MeshError && (error.status === 400 || error.status === 404);
          if (refused && this.#listening.get(connection) === listening) listening.workspaces.delete(workspace);
        }));
      }
    }
    await Promise.all(told);
  }
}
