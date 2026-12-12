import type { ImageContent, Message, Model, TextContent } from "@earendil-works/pi-ai";
import type { ExtensionModuleSummary, ExtensionSettings } from "../../../../packages/shared/src/host-extensions.js";

export interface ExtensionToolDescription {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  executionMode?: "sequential" | "parallel";
  promptSnippet?: string;
  promptGuidelines?: string[];
  namespace?: { name: string; description: string; instructions?: string };
}

export interface ExtensionCommandDescription {
  name: string;
  description?: string;
}

export type CommandAnswer = { notices: string[]; messages: string[] };

export interface ExtensionSkillFile {
  path: string;
  text: string;
}

export interface ListedSkill {
  name: string;
  description: string;
  location: string;
}

export interface ExtensionSkill {
  name: string;
  description: string;
  disableModelInvocation: boolean;
  file: string;
  files: ExtensionSkillFile[];
}

export interface RequestContext {
  model?: Model<string>;
  thinkingLevel?: string;
  run?: string;
}

export interface Scoped {
  source: string;
  settings: ExtensionSettings;
}

export type InputAnswer = {
  result: { action: "continue" } | { action: "handled" } | { action: "transform"; text?: unknown; images?: unknown };
  notices: string[];
  errors: string[];
};

export type ToolResultEvent = {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  content: (TextContent | ImageContent)[];
  isError: boolean;
  details?: unknown;
};

export type ToolOutput = { content: (TextContent | ImageContent)[]; details?: unknown };

export interface CompleteRequest {
  source: string;
  model?: { provider: string; id: string };
  systemPrompt?: string;
  messages: { role: "user"; content: (TextContent | ImageContent)[]; timestamp?: number }[];
  maxTokens?: number;
}

export interface CompleteAnswer {
  content: TextContent[];
  stopReason: string;
  errorMessage?: string;
}

export type CompleteHandler = (request: CompleteRequest, signal: AbortSignal) => Promise<CompleteAnswer>;

export type StoredEntry = { id: string; timestamp: string; customType: string; data: string };

export type AppendedHandler = (source: string, entry: unknown) => void;

export type UsedHandler = (source: string, record: unknown) => void;

export interface ExtensionRequests {
  open: [{ source: string; files: string[]; models: Model<string>[]; mount?: string; modelCalls?: true; skills?: string[] },
    { errors: string[]; tools: ExtensionToolDescription[]; commands?: ExtensionCommandDescription[] }];
  restore: [{ source: string; entries: StoredEntry[] }, null];
  command: [Scoped & { name: string; args: string }, CommandAnswer];
  emit: [Scoped & { event: { type: string } & Record<string, unknown> }, null];
  input: [Scoped & { text: string; images: ImageContent[]; inputSource: "interactive" | "rpc" }, InputAnswer];
  beforeAgentStart: [Scoped & { prompt: string; images?: ImageContent[]; skills?: ListedSkill[] }, string];
  toolCall: [Scoped & { id: string; name: string; input: Record<string, unknown> }, { block?: string; input: Record<string, unknown> }];
  toolResult: [Scoped & { event: ToolResultEvent }, { content?: (TextContent | ImageContent)[]; isError?: boolean; details?: unknown } | null];
  context: [Scoped & { messages: Message[] }, Message[] | null];
  messageEnd: [Scoped & { message: Message }, null];
  turnEnd: [Scoped & { turnIndex: number }, null];
  beforeSettle: [Scoped, { continue: boolean; text: string }];
  compact: [Scoped & { reason: string; instructions?: string; messages: Message[] }, { cancel?: true; summary?: string } | null];
  execute: [Scoped & { tool: string; callId: string; args: Record<string, unknown> }, ToolOutput];
  skills: [Scoped, ExtensionSkill[]];
  describe: [{ root: string; files: string[]; mount?: string }, ExtensionModuleSummary[]];
  shutdown: [Record<string, never>, null];
}

export type ExtensionMethod = keyof ExtensionRequests;
export type ExtensionParams<M extends ExtensionMethod> = ExtensionRequests[M][0] & { context?: RequestContext; toolsSeen?: string };
export interface ExtensionAnswer<M extends ExtensionMethod> { value: ExtensionRequests[M][1]; handlers?: string[]; tools?: ExtensionToolDescription[]; toolsSignature?: string; pending?: true }

export interface ExtensionChannel {
  readonly sandboxed?: boolean;
  call<M extends ExtensionMethod>(method: M, params: ExtensionParams<M>, signal?: AbortSignal): Promise<ExtensionAnswer<M>>;
  ready?(): Promise<void>;
  mount?(paths: readonly (string | undefined)[]): void;
  restart?(reason: string): void;
  close(): Promise<void>;
}
