import { lstat, readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import type { MeshEndpoint } from "../../../../packages/shared/src/mesh-endpoint.js";
import type { DeviceSigner } from "../../../../packages/shared/src/mesh-keys.js";
import { OPERATION_ID } from "../../../../packages/shared/src/mesh-log.js";
import type { LogStore } from "../../../../packages/shared/src/mesh-log-store.js";
import { MeshLogs, recoveryFile } from "../../../../packages/shared/src/mesh-logs.js";
import type { LogLine } from "../failure-log.js";
import { meshReporter } from "./iroh.js";
import { FileKeep } from "./storage.js";

export async function recoverySaved(directory: string): Promise<boolean> {
  try {
    const value = JSON.parse(await readFile(join(directory, "person.json"), "utf8")) as { log?: unknown };
    return typeof value?.log === "string" && OPERATION_ID.test(value.log) && (await lstat(join(directory, recoveryFile(value.log)))).isFile();
  } catch {
    return false;
  }
}

export class HostLogs extends MeshLogs {
  readonly #files: FileKeep;

  constructor(readonly directory: string, store: LogStore, signer: DeviceSigner, endpoint: MeshEndpoint | undefined, options: { name?: string; log?: LogLine; pulled?: () => void; now?: () => number } = {}) {
    const files = new FileKeep(directory);
    super(files, store, signer, endpoint, {
      kind: "host", name: options.name ?? hostname(), report: meshReporter(options.log), ...(options.pulled ? { pulled: options.pulled } : {}), ...(options.now ? { now: options.now } : {}),
    });
    this.#files = files;
  }

  recoveryPath(person: string): string { return this.#files.path(recoveryFile(person)); }
}
