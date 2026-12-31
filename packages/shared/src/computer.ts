export const computerReadCommands = Object.freeze(["status", "list-apps", "list-windows", "list-displays", "list-surfaces", "snapshot", "find", "get", "is", "screenshot", "wait"] as const);
export const computerActCommands = Object.freeze(["click", "double-click", "triple-click", "right-click", "type", "set-value", "clear", "focus", "select", "toggle", "check", "uncheck",
  "expand", "collapse", "scroll", "scroll-to", "press", "hover", "drag", "mouse-move", "mouse-click", "mouse-wheel", "launch", "close-app", "focus-window", "resize-window",
  "move-window", "minimize", "maximize", "restore", "permissions"] as const);
export const computerCommands = Object.freeze([...computerReadCommands, ...computerActCommands] as const);
export type ComputerCommand = (typeof computerCommands)[number];

export const computerLookedAfter: readonly ComputerCommand[] = Object.freeze(["click", "double-click", "triple-click", "right-click", "type", "set-value", "clear", "focus", "select", "toggle",
  "check", "uncheck", "expand", "collapse", "scroll", "scroll-to", "press", "hover", "drag", "mouse-click", "mouse-wheel", "launch"]);

export const computerLimits = Object.freeze({ arguments: 64, argument: 10_000, timeoutSeconds: Object.freeze({ min: 1, max: 300, default: 60 }) });

export interface ComputerRequest {
  command: ComputerCommand;
  args: string[];
  headed: boolean;
}

const refusedOptions: Readonly<Record<string, string>> = Object.freeze({
  "--headed": "pass headed: true instead",
  "--session": "the tool keeps no agent-desktop session",
  "--trace": "the tool writes no traces",
  "--trace-strict": "the tool writes no traces",
  "--debug": "the tool writes no debug files",
  "--screenshot": "use the screenshot command",
  "--stdin": "pass the text as an argument",
});

const surfaceCommands: readonly unknown[] = ["snapshot", "find", "wait"];
const surfaces: readonly (string | undefined)[] = ["window", "focused", "menu", "menubar", "sheet", "popover", "alert", "toolbar", "any"];

const screenshotOptions: readonly string[] = ["--app", "--window-id", "--screen"];

export function computerHelp(args: readonly string[]): boolean {
  return args.length === 1 && args[0] === "--help";
}

export function computerRequest(value: unknown): ComputerRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("A computer call is {command, args?, headed?}");
  const { command, args = [], headed = false } = value as Record<string, unknown>;
  if (!(computerCommands as readonly unknown[]).includes(command)) throw new Error(`command is one of ${computerCommands.join(", ")}`);
  if (!Array.isArray(args) || args.length > computerLimits.arguments || args.some(arg => typeof arg !== "string" || arg.length > computerLimits.argument || arg.includes("\0"))) {
    throw new Error(`args is a list of at most ${computerLimits.arguments} strings of at most ${computerLimits.argument} characters`);
  }
  if (typeof headed !== "boolean") throw new Error("headed is true or false");
  const list = args as string[];
  const end = list.indexOf("--");
  const options = end < 0 ? list : list.slice(0, end);
  for (const [index, arg] of options.entries()) {
    const name = arg.split("=", 1)[0]!;
    if (Object.hasOwn(refusedOptions, name)) throw new Error(`${name} isn't taken: ${refusedOptions[name]}`);
    if (command === "wait" && name === "--notification") throw new Error("--notification isn't taken: the tool doesn't read the notifications");
    if (surfaceCommands.includes(command) && name === "--surface" && !surfaces.includes(arg === name ? options[index + 1] : arg.slice(name.length + 1))) {
      throw new Error(`--surface is one of ${surfaces.join(", ")}: the tool reads the surfaces of a window and its app, not the system's`);
    }
  }
  if (command === "screenshot" && !computerHelp(list)) {
    for (let index = 0; index < list.length; index++) {
      const name = list[index]!.split("=", 1)[0]!;
      if (!screenshotOptions.includes(name)) throw new Error(`screenshot takes ${screenshotOptions.join(", ")} and answers with the image, never a file`);
      if (!list[index]!.includes("=")) index++;
    }
  }
  return { command: command as ComputerCommand, args: [...list], headed };
}

export const computerOwnWords = "The desktop is used only for a message the host's owner sent themselves, and for a session's schedule whose prompt they wrote: not for a message from another session, "
  + "a workspace's schedule, or a schedule an agent wrote on such a message or someone else ran. Tell them what you would do there, so they ask for it in a message of their own once this work is done. Nothing ran.";

export const computerUnavailableReasons = Object.freeze(["sandbox", "owner", "missing"] as const);
export type ComputerUnavailableReason = (typeof computerUnavailableReasons)[number];

const computerUnavailableTexts: Readonly<Record<ComputerUnavailableReason, string>> = Object.freeze({
  sandbox: "This session runs in a sandbox, which has no desktop: the computer tool works in a session its host's owner starts with Where it runs set to On this host.",
  owner: "Only the host's owner controls its desktop, in a session of their own.",
  missing: "This host has no agent-desktop, which the computer tool drives the desktop with. Its owner installs it as the user Pikibun runs as: npm install -g agent-desktop.",
});

export function computerUnavailableText(reason: string): string {
  return computerUnavailableTexts[reason as ComputerUnavailableReason] ?? "This session can't control its host's desktop.";
}
