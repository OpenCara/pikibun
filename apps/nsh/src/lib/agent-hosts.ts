import type { AgentHost } from "../../../../packages/shared/src/workspace-agents";
import { hostAsking } from "../hosts";
import type { ConnectorInfo, MeshHost, SessionRecord } from "../shared";

export function agentHosts(connectors: readonly ConnectorInfo[], sessions: readonly SessionRecord[], userId: string): AgentHost[] {
  const busyOn = (id: string) => sessions.filter(item => item.connectorId === id && item.status !== "archived" && (item.activity === "working" || item.activity === "waiting")).length;
  return connectors.filter(item => !item.revokedAt).sort((a, b) => Number(b.ownerId === userId) - Number(a.ownerId === userId)).map(item => ({
    device: item.id, name: item.name, models: item.models, active: busyOn(item.id),
    state: hostAsking(item) ? "checking" : !item.online ? "away" : (item as Partial<MeshHost>).mesh?.creates === false ? "refuses" : item.capabilities.workspaceAgents ? "ready" : "older",
  }));
}
