#!/usr/bin/env node
import { writeFileSync } from "node:fs";

const TOKEN = /^[A-Za-z0-9._~-]{16,200}$/;
const out = process.argv.indexOf("--out");
const target = out > 0 && process.argv[out + 1] ? process.argv[out + 1] : new URL("../packages/shared/src/relay-token.ts", import.meta.url);
const required = process.argv.includes("--required");
const token = process.env.PIKIBUN_RELAY_TOKEN ?? "";

if (!token) {
  if (required) {
    console.error("PIKIBUN_RELAY_TOKEN is empty: the release would ship without the token relay.pikibun.com admits Pikibun's builds by. Set the repository secret PIKIBUN_RELAY_TOKEN (docs/relays.md).");
    process.exit(1);
  }
  console.log("No PIKIBUN_RELAY_TOKEN: this build carries no relay token, and relay.pikibun.com will refuse it (it falls back to iroh's public relays).");
  process.exit(0);
}
if (!TOKEN.test(token)) {
  console.error("PIKIBUN_RELAY_TOKEN must be 16 to 200 letters, digits or . _ ~ - (it travels in a URL's query from a browser).");
  process.exit(1);
}
writeFileSync(target, `export const PIKIBUN_RELAY_TOKEN: string = ${JSON.stringify(token)};\n`);
console.log("This build carries the relay token for relay.pikibun.com.");
