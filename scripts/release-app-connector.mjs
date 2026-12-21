import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { releasedCli, VERSION } from "./app-version.mjs";
import { releaseState } from "./release-published.mjs";

export const NPM_LOOKS = { every: 30_000, within: 15 * 60_000 };

const pause = milliseconds => new Promise(done => setTimeout(done, milliseconds));

export async function connectorOnNpm({ version, fetcher = fetch, every = NPM_LOOKS.every, within = NPM_LOOKS.within, sleep = pause, log = console.log }) {
  const looks = Math.floor(within / every) + 1;
  for (let look = 1; ; look++) {
    const result = await releaseState({ prefix: "cli-", version, repository: "", fetcher });
    if (result.state === "released" || look >= looks) return { ...result, looks: look };
    log(`${result.detail}: looking again in ${every / 1000} seconds (${look} of ${looks}).`);
    await sleep(every);
  }
}

export async function main(argv = process.argv.slice(2), options = {}) {
  const [version, ...more] = argv;
  if (!version || !VERSION.test(version) || more.length > 0) throw new Error("usage: release-app-connector.mjs <the app's version, such as 1.2.3 or 1.2.3-beta.1>");
  const connector = releasedCli(version, options.cwd);
  console.log(`The app ${version} installs pikibun ${connector}, from cli-v${connector}: the latest ${version.includes("-") ? "" : "non-prerelease "}cli-v tag at or before this commit.`);
  const result = await connectorOnNpm({ version: connector, ...options });
  if (result.state === "released") {
    console.log(`${result.detail}.`);
    return 0;
  }
  console.log(`::error::The app ${version} installs pikibun ${connector}, and ${result.detail} (looked ${result.looks} times): tag cli-v${connector} and wait for npm first. Once npm has it, re-run this run's failed jobs.`);
  return 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
