import { createRequire } from "node:module";
import type { MeshReport } from "../../../../packages/shared/src/mesh-endpoint.js";
import type { MeshTransport } from "../../../../packages/shared/src/mesh-transport.js";
import { FailureLog, type LogLine } from "../failure-log.js";
import { ConnectorSetupError } from "../protocol.js";
import { irohTransportOf, type Iroh } from "./iroh-transport.js";

export type { Iroh } from "./iroh-transport.js";

let loaded: Iroh | undefined;

export function loadIroh(): Iroh {
  if (loaded) return loaded;
  try { loaded = createRequire(import.meta.url)("@number0/iroh") as Iroh; }
  catch (error) {
    throw new ConnectorSetupError(`Pikibun's network can't start on this computer: iroh, which carries it, has no build for ${process.platform} ${process.arch}, or its package isn't installed. `
      + "It is built for Linux (x64, arm64 and 32-bit ARM), Windows (x64 and arm64) and Macs with Apple silicon. Reinstall pikibun (npm install -g pikibun@latest) if this computer is one of those.", { cause: error });
  }
  return loaded;
}

export function meshReporter(log?: LogLine): MeshReport {
  const failures = new FailureLog(log);
  return (context, error) => failures.report(context, error);
}

export function irohTransport(iroh: Iroh = loadIroh()): MeshTransport {
  return irohTransportOf(iroh);
}
