import { createRequire } from "node:module";
import type * as Bindings from "@number0/iroh";
import { ConnectorSetupError } from "../protocol.js";

export type Iroh = typeof Bindings;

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
