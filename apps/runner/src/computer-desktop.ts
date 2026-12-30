import type { ComputerRequest } from "../../../packages/shared/src/computer.js";

const SNAPSHOTS_KEPT = 64;
export const DESKTOP_IDLE_MS = 10 * 60_000;
export const LOOK_CHARACTERS = 24_000;

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;
const text = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined;

export function envelopeOf(answer: string): Fields | undefined {
  try { return fields(JSON.parse(answer)); } catch { return undefined; }
}

function option(args: readonly string[], name: string): string | undefined {
  const end = args.indexOf("--");
  const list = end < 0 ? args : args.slice(0, end);
  for (let index = 0; index < list.length; index++) {
    if (list[index] === name) return text(list[index + 1]);
    if (list[index]!.startsWith(`${name}=`)) return text(list[index]!.slice(name.length + 1));
  }
  return undefined;
}

export class ComputerWindows {
  readonly #windows = new Map<string, string>();

  note(request: ComputerRequest, envelope: Fields | undefined): void {
    const data = fields(envelope?.data);
    const snapshot = text(data?.snapshot_id);
    const window = text(fields(data?.window)?.id) ?? option(request.args, "--window-id");
    if (!snapshot || !window) return;
    this.#windows.delete(snapshot);
    this.#windows.set(snapshot, window);
    while (this.#windows.size > SNAPSHOTS_KEPT) this.#windows.delete(this.#windows.keys().next().value!);
  }

  target(request: ComputerRequest, envelope: Fields | undefined): string[] | undefined {
    const data = fields(envelope?.data);
    const ref = request.args.map(arg => /^@([A-Za-z0-9_-]+):e\d+$/.exec(arg)?.[1]).find(snapshot => snapshot !== undefined && this.#windows.has(snapshot));
    const surface = Array.isArray(data?.surfaces) ? data.surfaces.map(fields).find(item => item?.type === "window") : undefined;
    const window = option(request.args, "--window-id") ?? (ref ? this.#windows.get(ref) : undefined) ?? text(surface?.id) ?? text(fields(data?.window)?.id);
    if (window) return ["--window-id", window];
    const app = option(request.args, "--app");
    return app ? ["--app", app] : undefined;
  }
}

export function lookResult(envelope: Fields | undefined, characters: number): Fields {
  const data = fields(envelope?.data);
  if (envelope?.ok !== true || !data) {
    const error = fields(envelope?.error);
    return { unseen: `The window couldn't be read after this${text(error?.code) ? ` (${text(error?.code)})` : ""}: it may have closed. Look with list-windows.` };
  }
  if (characters <= LOOK_CHARACTERS) return data;
  const { tree: _, ...about } = data;
  return { ...about, unseen: `The window has too much in it to show after each action (${characters} characters). Look at the part you need with find, or with snapshot and --root or --skeleton.` };
}

export interface DesktopHolder {
  session: string;
  workspace: string;
  title: string;
  run: string;
  working(): Promise<boolean>;
}

export function desktopBusy(holder: DesktopHolder, workspace: string): string {
  const who = holder.workspace === workspace ? `Another session of yours, "${holder.title}",` : "A session of yours in another workspace";
  return `${who} is using this computer's desktop now. Nothing ran. Looking still works; to act, wait until its message is done or stop it, or tell the user it is busy.`;
}

export class DesktopTurns {
  #held: { holder: DesktopHolder; used: number } | undefined;

  constructor(private readonly now: () => number = Date.now) {}

  async take(holder: DesktopHolder): Promise<DesktopHolder | undefined> {
    for (;;) {
      const held = this.#held;
      if (held && held.holder.session !== holder.session && this.now() - held.used < DESKTOP_IDLE_MS && await held.holder.working().catch(() => false)) return held.holder;
      if (this.#held !== held) continue;
      this.#held = { holder, used: this.now() };
      return undefined;
    }
  }

  used(holder: DesktopHolder): void {
    if (this.#held?.holder === holder) this.#held.used = this.now();
  }
}

export const desktopTurns = new DesktopTurns();
