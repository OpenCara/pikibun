import { signal, untracked } from "nsh";
import { CLI_VERSION } from "../app-version";
import { commandAutoCheck } from "./this-computer";
import { compareVersions, isPrerelease, isVersion } from "./version";

const released = (version: string | undefined | null): version is string => typeof version === "string" && isVersion(version) && !isPrerelease(version);

export function newestRelease(candidates: readonly (string | undefined | null)[]): string | undefined {
  return candidates.filter(released).reduce<string | undefined>((best, next) => (!best || compareVersions(next, best) === 1 ? next : best), undefined);
}

const newestSeen = signal<string | undefined>(undefined);

export function noteConnectorVersions(versions: readonly (string | undefined)[]): void {
  const before = untracked(newestSeen);
  const next = newestRelease([before, ...versions]);
  if (next !== before) newestSeen.set(next);
}

export function newestConnector(): string | undefined {
  return newestRelease([CLI_VERSION, commandAutoCheck()?.latest, newestSeen()]);
}

export function connectorVersionLine(host: { version?: string }, newest: string | undefined): string {
  if (!host.version) return "pikibun version unknown";
  return newest && isVersion(host.version) && compareVersions(host.version, newest) === -1 ? `pikibun ${host.version}, older than ${newest}` : `pikibun ${host.version}`;
}

export interface ConnectorVersionShown {
  label: string;
  hint: string | undefined;
  behind: boolean;
}

export function connectorVersionShown(host: { version?: string; online: boolean }, newest: string | undefined, whose: "own" | "member"): ConnectorVersionShown {
  const version = host.version;
  if (!version) {
    return {
      label: "Unknown", behind: false,
      hint: !host.online ? "It says which version it runs once it is online"
        : whose === "own" ? "Connectors from 0.23 and older don't report it. Update with npx pikibun@latest connect"
          : "Its connector is too old to tell a workspace's owners and admins which version it runs",
    };
  }
  if (!isVersion(version)) return { label: version, behind: false, hint: "Not a release: a development build" };
  if (newest && compareVersions(version, newest) === -1) {
    return { label: version, behind: true, hint: `Older than pikibun ${newest}, the newest release this app knows of${whose === "own" ? ". Update with npx pikibun@latest connect" : ""}` };
  }
  return { label: version, behind: false, hint: newest && compareVersions(version, newest) === 0 ? "The newest release this app knows of" : undefined };
}
