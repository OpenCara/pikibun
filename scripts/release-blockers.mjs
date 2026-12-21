import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const BLOCKER_LABELS = ["release-blocker", "priority: P0"];

const TIMEOUT_MS = 20_000;
const PER_PAGE = 100;
const MAX_PAGES = 10;

export function parseReleaseOver(text = "") {
  const words = text.split(/[\s,]+/).filter(Boolean);
  const numbers = words.map(word => /^#?([1-9][0-9]*)$/.exec(word)?.[1]);
  const wrong = words.filter((_, index) => numbers[index] === undefined);
  if (wrong.length > 0) throw new Error(`release-over takes issue numbers, such as "823 830": not ${wrong.map(word => JSON.stringify(word)).join(", ")}`);
  return [...new Set(numbers.map(Number))];
}

async function labelled(fetcher, repository, token, label) {
  const found = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `https://api.github.com/repos/${repository}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=${PER_PAGE}&page=${page}`;
    const response = await fetcher(url, {
      headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error(`GitHub answered HTTP ${response.status} for the open issues labelled ${label}`);
    }
    const items = await response.json();
    if (!Array.isArray(items)) throw new Error(`GitHub answered no list for the open issues labelled ${label}`);
    found.push(...items.filter(item => item && typeof item.number === "number" && !item.pull_request));
    if (items.length < PER_PAGE) return found;
  }
  throw new Error(`GitHub lists more than ${PER_PAGE * MAX_PAGES} open issues labelled ${label}`);
}

export async function openBlockers(options) {
  const { repository, token, fetcher = fetch } = options;
  const blockers = new Map();
  for (const label of BLOCKER_LABELS) {
    for (const issue of await labelled(fetcher, repository, token, label)) {
      const known = blockers.get(issue.number) ?? { number: issue.number, title: String(issue.title ?? ""), labels: [] };
      known.labels.push(label);
      blockers.set(issue.number, known);
    }
  }
  return [...blockers.values()].sort((a, b) => a.number - b.number);
}

function describe(blocker) {
  return `#${blocker.number} ${blocker.title} (${blocker.labels.join(", ")})`;
}

export async function main(env = process.env, fetcher = fetch) {
  if (!env.GITHUB_REPOSITORY) throw new Error("Set GITHUB_REPOSITORY (owner/name)");
  const releaseOver = parseReleaseOver(env.RELEASE_OVER);
  const blockers = await openBlockers({ repository: env.GITHUB_REPOSITORY, token: env.GH_TOKEN, fetcher });
  const holding = blockers.filter(blocker => !releaseOver.includes(blocker.number));
  for (const blocker of blockers.filter(blocker => releaseOver.includes(blocker.number))) {
    console.log(`::notice::Released over ${describe(blocker)}, which this run was started to release over (release-over).`);
  }
  for (const number of releaseOver.filter(number => !blockers.some(blocker => blocker.number === number))) {
    console.log(`::warning::release-over names #${number}, which is not an open issue labelled ${BLOCKER_LABELS.join(" or ")}.`);
  }
  if (holding.length === 0) {
    if (blockers.length === 0) console.log(`No open issue is labelled ${BLOCKER_LABELS.join(" or ")}.`);
    return 0;
  }
  for (const blocker of holding) console.log(`::error::Open release blocker: ${describe(blocker)}`);
  console.log(`::error::${holding.length === 1 ? "An open issue holds" : `${holding.length} open issues hold`} this release: fix ${holding.length === 1 ? "it" : "them"} first, `
    + `or, to release over ${holding.length === 1 ? "it" : "them"} knowingly, start this workflow by hand on the tag with release-over set to ${holding.map(blocker => blocker.number).join(" ")}, or remove the label.`);
  return 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) process.exitCode = await main();
