import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { pinnedCli, VERSION } from "./app-version.mjs";
import { releaseState } from "./release-published.mjs";

export const CONNECTOR_ATTEMPTS = 21;
export const CONNECTOR_INTERVAL_MS = 30_000;

export async function connectorOnNpm(options) {
  const { cli, fetcher = fetch, attempts = CONNECTOR_ATTEMPTS, intervalMs = CONNECTOR_INTERVAL_MS, sleep = delay } = options;
  for (let attempt = 1; ; attempt++) {
    const result = await releaseState({ prefix: "cli-", version: cli, repository: "", fetcher });
    if (result.state === "released" || attempt >= attempts) return { ...result, attempts: attempt };
    console.log(`Attempt ${attempt} of ${attempts}: ${result.detail}; asking again in ${intervalMs / 1000} seconds.`);
    await sleep(intervalMs);
  }
}

export async function main(argv = process.argv.slice(2), options = {}) {
  const [version, ...more] = argv;
  if (!version || more.length > 0 || !VERSION.test(version)) throw new Error("usage: release-app-connector.mjs <the app's version, such as 1.2.3>");
  const { fetcher = fetch, sleep = delay, cwd, attempts = CONNECTOR_ATTEMPTS, intervalMs = CONNECTOR_INTERVAL_MS } = options;
  const cli = pinnedCli(version, cwd);
  console.log(`The app ${version} installs pikibun ${cli}, the latest cli-v tag at its commit${version.includes("-") ? ", prereleases included" : ""} (scripts/app-version.mjs).`);
  const result = await connectorOnNpm({ cli, fetcher, attempts, intervalMs, sleep });
  if (result.state === "released") {
    console.log(`${result.detail}: the app's release goes on.`);
    return 0;
  }
  const waited = Math.round(((result.attempts - 1) * intervalMs) / 60_000);
  console.log(`::error::The app ${version} installs pikibun ${cli}, which npm still doesn't show after ${waited} minutes (${result.detail}). `
    + `Tag cli-v${cli} and wait for npm first: the tag is there, so see why release.yml's run of it hasn't published pikibun@${cli}, `
    + `and once npm shows it, re-run this workflow's failed jobs.`);
  return 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) process.exitCode = await main();
