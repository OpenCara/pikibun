import { browserUnavailableReason, type BrowserUnavailableReason, type HostBrowserStatus } from "../../../../packages/shared/src/browser.js";
import type { ComputerUnavailableReason } from "../../../../packages/shared/src/computer.js";
import { offeredRemoteTools, type WorkspaceExtensionsAnswer, type WorkspaceSkills } from "../../../../packages/shared/src/host-extensions.js";
import { documentKindsOff, extensionSwitchOn, sessionToolExtensions, sessionToolsOff } from "../../../../packages/shared/src/piki-extensions.js";
import { programInstallStep } from "../../../../packages/shared/src/program-install.js";
import type { DocumentKind } from "../../../../packages/shared/src/sources.js";
import type { ProgramToolDefinition, ToolDefinition } from "../../../../packages/shared/src/tool-definitions.js";
import { forgeWriteTools, unknownToolGroup, type MemberToolGroup } from "../../../../packages/shared/src/tool-groups.js";
import { tunnelUnavailableReason, type HostTunnelStatus, type TunnelUnavailableReason } from "../../../../packages/shared/src/tunnel.js";
import type { RunnerBinding } from "../../../../packages/shared/src/types.js";
import { computerDriver, type ComputerDriver } from "../computer-driver.js";
import { sandboxMissingPrograms } from "../program-availability.js";
import { RunnerError } from "../protocol.js";
import { pythonPrograms } from "../python-command.js";
import type { SandboxBackendConfig } from "../sandbox-backend.js";
import { Sandbox } from "../sandbox.js";
import type { SessionWorkspace } from "../workspace.js";
import { hostServicesSupported } from "../platform.js";
import type { WorkspaceMemoryPrompt } from "../../../../packages/shared/src/workspace-memory.js";
import { agentToolGroup } from "../../../../packages/shared/src/workspace-agents.js";

function ownerGroupRefusal(tool: string, group: string): string {
  return `${tool} isn't among the tools of this session's owner (${group}). Workspace owners and admins choose each member's tools under Workspaces → the workspace → Tools → Who can use what. Nothing ran.`;
}

function agentRefusal(tool: string, agent: string): string {
  return `${tool} isn't among the tools of ${agent}, the workspace's agent this session was started as. Workspace owners and admins choose an agent's tools under Workspaces → the workspace → Agents, for sessions started after. Nothing ran.`;
}

export interface ToolAvailabilityOptions {
  binding: RunnerBinding;
  config: {
    extensions?: { workspace(workspaceId: string): Promise<WorkspaceExtensionsAnswer>; lastKnown?(workspaceId: string): WorkspaceExtensionsAnswer | undefined };
    sandboxBackend?: SandboxBackendConfig;
    browserStatus?: () => HostBrowserStatus | undefined;
    tunnels?: { status(): HostTunnelStatus | undefined };
    computer?: () => ComputerDriver | undefined;
  };
  sandbox: SessionWorkspace;
  onHost: boolean;
  platform?: NodeJS.Platform;
  definitions(): readonly ToolDefinition[];
  toolNames(): string[];
}

const onOwnHost = (binding: Pick<RunnerBinding, "session" | "owner">): boolean => binding.session.connectorOwnerId === binding.owner.id;

export function offeredSkills(answer: Pick<WorkspaceExtensionsAnswer, "skills" | "ownerSkills"> | undefined, binding: Pick<RunnerBinding, "session" | "owner">): WorkspaceSkills[] {
  return [...answer?.skills ?? [], ...(onOwnHost(binding) ? answer?.ownerSkills ?? [] : [])];
}

export class ToolAvailability {
  constructor(private readonly options: ToolAvailabilityOptions) {}

  browserUnavailable(): BrowserUnavailableReason | undefined {
    const { config, onHost, sandbox } = this.options;
    if (sandbox.browser) return undefined;
    if (onHost) { if (!this.hostServices()) return "on-host"; }
    else if (config.sandboxBackend) return "sandbox";
    const status = config.browserStatus?.();
    if (!status) return undefined;
    return browserUnavailableReason(status.state) ?? "missing";
  }

  tunnelUnavailable(): TunnelUnavailableReason | undefined {
    const { config, onHost, sandbox } = this.options;
    if (!config.tunnels) return undefined;
    if (onHost) { if (!this.hostServices()) return "on-host"; }
    else if (config.sandboxBackend || !(sandbox instanceof Sandbox)) return "sandbox";
    const status = config.tunnels.status();
    return status ? tunnelUnavailableReason(status.state) : "missing";
  }

  computerUnavailable(): ComputerUnavailableReason | undefined {
    if (!this.options.onHost) return "sandbox";
    if (!onOwnHost(this.options.binding)) return "owner";
    return this.computerDriver() ? undefined : "missing";
  }

  computerDriver(): ComputerDriver | undefined {
    return (this.options.config.computer ?? computerDriver)();
  }

  private hostServices(): boolean {
    return hostServicesSupported(this.options.platform ?? process.platform);
  }

  linuxSandbox(): Sandbox | undefined {
    const { config, onHost, sandbox } = this.options;
    return !onHost && !config.sandboxBackend && sandbox instanceof Sandbox ? sandbox : undefined;
  }

  missingPrograms(off: ReadonlySet<string>): { tool: string; source: string; programs: string[] }[] {
    const sandbox = this.linuxSandbox();
    if (!sandbox) return [];
    const node = sandbox.nodePrograms;
    const tools = [
      ...this.options.definitions().filter((definition): definition is ProgramToolDefinition => definition.kind === "program" && !off.has(definition.name))
        .map(definition => ({ tool: definition.name, source: definition.extensions[0] ?? `piki:${definition.name}`, programs: sandboxMissingPrograms(definition, node) })),
      ...(this.options.toolNames().includes("python") && !off.has("python")
        ? [{ tool: "python", source: "piki:python", programs: sandboxMissingPrograms({ programs: pythonPrograms, path: "/usr/local/bin" }) }] : []),
    ];
    return tools.filter(item => item.programs.length);
  }

  programMissing(tool: { programs: readonly string[]; path: string | readonly string[]; toolchain?: "node" }, program: string): string | undefined {
    const sandbox = this.linuxSandbox();
    if (!sandbox || !sandboxMissingPrograms({ ...tool, programs: [program] }, sandbox.nodePrograms).length) return undefined;
    return `${program} isn't installed on this host where the session's sandbox sees it, so the call would fail with "command not found". `
      + `The host's owner installs it for the whole system, as the sandbox sees only the host's /usr: ${programInstallStep(program) ?? "the distribution's package"}. `
      + "Tell the user so, and use what this session has meanwhile where you can.";
  }

  tunnelOffered(): boolean {
    return !!this.options.config.tunnels && this.tunnelUnavailable() === undefined;
  }

  definedToolsOff(off: Set<string>, extensions: Parameters<typeof sessionToolsOff>[0], remoteTools?: readonly ToolDefinition[]): Set<string> {
    for (const definition of this.options.definitions()) {
      off.delete(definition.name);
      if (!definition.extensions.some(extension => extensionSwitchOn(extension, extensions))) off.add(definition.name);
      if (definition.kind === "brokered" && definition.inputSchema && !remoteTools?.some(item => item.name === definition.name)) off.add(definition.name);
    }
    return off;
  }

  async sessionToolsOff(senderId?: string): Promise<Set<string>> {
    const { binding } = this.options;
    const config = this.options.config.extensions;
    const workspaceId = binding.session.workspaceId;
    const answer = config ? await config.workspace(workspaceId).catch(() => undefined) : undefined;
    const extensions = answer?.extensions ?? [];
    const ownersMessage = senderId === undefined || senderId === binding.owner.id;
    const off = this.definedToolsOff(sessionToolsOff(extensions), extensions, offeredRemoteTools(answer, onOwnHost(binding) && ownersMessage));
    for (const tool of agentToolGroup(binding.workspaceAgent)?.off ?? []) off.add(tool);
    for (const tool of (await this.memberToolGroup(binding.owner.id))?.off ?? []) off.add(tool);
    if (!ownersMessage) {
      for (const tool of (await this.memberToolGroup(senderId))?.off ?? []) off.add(tool);
    }
    if (!config) return off;
    const last = config.lastKnown?.(workspaceId);
    if (last) for (const tool of sessionToolsOff(last.extensions, { failClosedOnly: true })) off.add(tool);
    return off;
  }

  async memberToolGroup(userId: string): Promise<MemberToolGroup | undefined> {
    const config = this.options.config.extensions;
    if (!config) return undefined;
    const workspaceId = this.options.binding.session.workspaceId;
    const answer = await config.workspace(workspaceId).catch(() => undefined);
    if (!config.lastKnown) return answer?.toolGroups?.[userId];
    const last = config.lastKnown(workspaceId);
    return last ? last.toolGroups?.[userId] : unknownToolGroup;
  }

  requireAgentTool(tool: string): void {
    const agent = agentToolGroup(this.options.binding.workspaceAgent);
    if (agent?.off.includes(tool)) throw new RunnerError(403, agentRefusal(tool, agent.name));
  }

  async requireOwnerTool(tool: string): Promise<void> {
    this.requireAgentTool(tool);
    const group = await this.memberToolGroup(this.options.binding.owner.id);
    if (group?.off.includes(tool)) throw new RunnerError(403, ownerGroupRefusal(tool, group.name));
  }

  async forgeWrites(senderId: string): Promise<boolean> {
    const agent = agentToolGroup(this.options.binding.workspaceAgent);
    if (agent && forgeWriteTools.some(tool => agent.off.includes(tool))) return false;
    for (const userId of new Set([this.options.binding.owner.id, senderId])) {
      const group = await this.memberToolGroup(userId);
      if (group && forgeWriteTools.some(tool => group.off.includes(tool))) return false;
    }
    return true;
  }

  async requireSenderTool(tool: string, senderId: string): Promise<void> {
    if (senderId === this.options.binding.owner.id) return;
    const answer = await this.options.config.extensions?.workspace(this.options.binding.session.workspaceId).catch(() => undefined);
    if (answer?.ownerTools?.some(item => item.name === tool) && !answer.remoteTools?.some(item => item.name === tool)) {
      throw new RunnerError(403, `${tool} comes from an MCP server of this session's owner, called with their own account: only their own messages run it. Nothing ran.`);
    }
    const group = await this.memberToolGroup(senderId);
    if (!group?.off.includes(tool)) return;
    throw new RunnerError(403, `${tool} isn't among the tools of the person who sent this message (${group.name}): a message runs only the tools both its sender and the session's owner have. Workspace owners and admins choose each member's tools under Workspaces → the workspace → Tools → Who can use what. Nothing ran.`);
  }

  async skillsListed(): Promise<boolean> {
    const config = this.options.config.extensions;
    if (!config) return false;
    const answer = await config.workspace(this.options.binding.session.workspaceId).catch(() => undefined);
    return !!answer && extensionSwitchOn("piki:skills", answer.extensions);
  }

  async workspaceMemory(): Promise<WorkspaceMemoryPrompt | undefined> {
    const config = this.options.config.extensions;
    if (!config) return undefined;
    const { session, owner } = this.options.binding;
    const answer = await config.workspace(session.workspaceId).catch(() => undefined);
    const memory = session.connectorOwnerId === owner.id ? answer?.memory : answer?.membersMemory;
    return memory && answer && extensionSwitchOn("piki:memory", answer.extensions) ? memory : undefined;
  }

  async offeredSkills(): Promise<WorkspaceSkills[]> {
    const config = this.options.config.extensions;
    if (!config) return [];
    return offeredSkills(await config.workspace(this.options.binding.session.workspaceId).catch(() => undefined), this.options.binding);
  }

  async ownerInstructions(): Promise<string | undefined> {
    const config = this.options.config.extensions;
    if (!config) return undefined;
    const { session, owner } = this.options.binding;
    if (session.connectorOwnerId !== owner.id) return undefined;
    const answer = await config.workspace(session.workspaceId).catch(() => undefined);
    return answer?.ownerInstructions;
  }

  async documentKindsOff(): Promise<Set<DocumentKind>> {
    const config = this.options.config.extensions;
    if (!config) return new Set();
    const answer = await config.workspace(this.options.binding.session.workspaceId).catch(() => undefined);
    return answer ? documentKindsOff(answer.extensions) : new Set();
  }

  async requireSessionTool(tool: string): Promise<void> {
    if (!(await this.sessionToolsOff()).has(tool)) return;
    this.requireAgentTool(tool);
    const group = await this.memberToolGroup(this.options.binding.owner.id);
    if (group?.off.includes(tool)) throw new RunnerError(403, ownerGroupRefusal(tool, group.name));
    const defined = this.options.definitions().find(item => item.name === tool);
    const extensions = defined ? [...defined.extensions] : sessionToolExtensions(tool).map(item => item.source);
    throw new RunnerError(403, `${tool} is turned off in this workspace${extensions.length ? ` (${extensions.join(", ")})` : ""}. Its owners and admins add it under Workspaces → the workspace → Tools → Extensions.`);
  }
}
