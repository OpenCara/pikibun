import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildVersion } from "../../../packages/shared/src/version.js";
import { defaultStateDir } from "./connect-setup.js";
import { loadBuiltin } from "./extensions/load.js";
import type { PikiExtension } from "./extensions/piki/index.js";
import { meshDirectory } from "./mesh/host.js";
import { HostSettings } from "./mesh/host-settings.js";
import { ConnectorSetupError } from "./protocol.js";

export const UNKNOWN_HOST_OPTION = `Unknown option. Run "pikibun host --help".`;

export function hostStateDir(given: string | undefined): string {
  return given === undefined ? defaultStateDir() : given.startsWith("~/") ? join(homedir(), given.slice(2)) : given;
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/[\x00-\x1f\x7f]+/g, " ").slice(0, 500);

export async function checkHost(args: string[], pikiExtensions?: readonly PikiExtension[]): Promise<string> {
  let given: string | undefined;
  try { given = parseArgs({ args, strict: true, allowPositionals: false, options: { "state-dir": { type: "string" }, check: { type: "boolean" } } }).values["state-dir"]; }
  catch { throw new ConnectorSetupError(UNKNOWN_HOST_OPTION); }
  const stateDir = hostStateDir(given);
  try { await new HostSettings(meshDirectory(stateDir)).config(); }
  catch (error) { throw new ConnectorSetupError(`This host's configuration in ${stateDir} can't be read: ${reason(error)}`); }
  let loaded;
  try { loaded = await loadBuiltin(pikiExtensions); }
  catch (error) { throw new ConnectorSetupError(`The extensions built into pikibun didn't load: ${reason(error)}`); }
  const failed = loaded.flatMap(item => {
    const error = item.summary.error ?? item.summary.modules.find(module => module.error)?.error;
    return error ? [`${item.summary.source}: ${reason(error)}`] : [];
  });
  if (failed.length) throw new ConnectorSetupError(`Extensions built into pikibun didn't load: ${failed.join("; ")}`);
  return `pikibun ${buildVersion ?? "(development build)"} starts here: this host's configuration and the ${loaded.length} extensions built into it load.`;
}
