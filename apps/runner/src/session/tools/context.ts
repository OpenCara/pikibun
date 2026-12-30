import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import type { BrowserUnavailableReason } from "../../../../../packages/shared/src/browser.js";
import type { ComputerUnavailableReason } from "../../../../../packages/shared/src/computer.js";
import type { SessionsToolRequest, SessionsToolResult } from "../../../../../packages/shared/src/cross-session.js";
import type { HostConfig } from "../../../../../packages/shared/src/host-config.js";
import type { EgressGrant } from "../../../../../packages/shared/src/network.js";
import type { HostTunnelStatus, TunnelUnavailableReason } from "../../../../../packages/shared/src/tunnel.js";
import type { BrokeredToolDefinition } from "../../../../../packages/shared/src/tool-definitions.js";
import type { GitHubIssueView, GitHubReadRequest, RunnerBinding, ScheduleToolRequest, ScheduleToolResult } from "../../../../../packages/shared/src/types.js";
import type { ComputerDriver } from "../../computer-driver.js";
import type { StoredOperation } from "../../operation-record.js";
import type { BuildCacheMount } from "../../build-caches.js";
import type { SessionWorkspace } from "../../workspace.js";
import type { WholeResults } from "../whole-results.js";
import type { HostCommandPolicy } from "../host-commands.js";
import type { SessionOperations } from "../operations.js";
import type { Metadata } from "../state.js";
import type { SessionTunnel } from "../tunnel.js";
import type { ToolCalls } from "./calls.js";

export interface ToolsConfig {
  githubRead?: (request: GitHubReadRequest) => Promise<GitHubIssueView>;
  githubWaitPollMs?: number;
  brokered?: (route: string, request: Record<string, unknown>) => Promise<unknown>;
  schedules?: (request: ScheduleToolRequest) => Promise<ScheduleToolResult>;
  crossSessions?: (request: SessionsToolRequest) => Promise<SessionsToolResult>;
  tunnels?: { status(): HostTunnelStatus | undefined };
  privateEnvironment?: readonly string[];
}

export interface ToolContext {
  binding: RunnerBinding;
  config: ToolsConfig;
  sandbox: SessionWorkspace;
  onHost: boolean;
  calls: ToolCalls;
  hostCommands: HostCommandPolicy;
  wholeResults: WholeResults;
  operations: Pick<SessionOperations, "run" | "internalGitHub" | "internalBroker">;
  requireSessionTool(tool: string): Promise<void>;
  remoteDefinition(name: string): Promise<BrokeredToolDefinition | undefined>;
  requireSenderTool(tool: string, senderId: string): Promise<void>;
  metadata(): Promise<Metadata>;
  mutate(change: (state: Metadata) => void): Promise<void>;
  authorize(actorId: string, permission: "write"): Promise<unknown>;
  hostConfig(): Promise<HostConfig>;
  programMissing(tool: { programs: readonly string[]; path: string | readonly string[]; toolchain?: "node" }, program: string): string | undefined;
  browserUnavailable(): BrowserUnavailableReason | undefined;
  tunnelUnavailable(): TunnelUnavailableReason | undefined;
  computerUnavailable(): ComputerUnavailableReason | undefined;
  computerDriver(): ComputerDriver | undefined;
  tunnel(): SessionTunnel | undefined;
  startTunnel(): SessionTunnel;
  grant(): Promise<EgressGrant>;
  forgeAccess?(): Promise<"owner" | "host" | undefined>;
  buildCaches?(sender: string): Promise<readonly BuildCacheMount[]>;
}

export const text = (value: unknown) => ({ output: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }] });
export const approvalText = (approval: StoredOperation) => text({ ...approval, admissionId: undefined, callId: undefined });
export const commandText = async (context: ToolContext, approval: StoredOperation, api: ToolExecutionApi, tool: string) =>
  text(await context.calls.shownApproval(approval, api, tool));
