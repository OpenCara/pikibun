import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const BLOCKER_LABELS = ["release-blocker", "priority: P0"];

const API = "https://api.github.com";
const TIMEOUT_MS = 20_000;

export function releaseOver(text = "") {
  const words = text.split(/[\s,]+/).filter(Boolean);
  const wrong = words.filter(word => !/^#?[1-9][0-9]*$/.test(word));
  if (wrong.length > 0) throw new Error(`release-over takes issue numbers, such as 837 or "837, 606", not ${wrong.join(", ")}`);
  return [...new Set(words.map(word => Number(word.replace(/^#/, ""))))];
}

function nextPage(link) {
  const next = /<([^>]+)>;\s*rel="next"/.exec(link ?? "")?.[1];
  if (next && new URL(next).origin !== API) throw new Error(`GitHub's next page is outside ${API}: ${next}`);
  return next;
}

export async function openBlockers({ repository, token, fetcher = fetch, labels = BLOCKER_LABELS }) {
  const found = new Map();
  for (const label of labels) {
    let url = `${API}/repos/${repository}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100`;
    while (url) {
      const response = await fetcher(url, {
        headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new Error(`GitHub answered HTTP ${response.status} for the open issues labelled ${label}`);
      }
      const page = await response.json();
      if (!Array.isArray(page)) throw new Error(`GitHub's answer for the open issues labelled ${label} isn't a list`);
      for (const issue of page) {
        if (issue?.pull_request) continue;
        if (!Number.isInteger(issue?.number)) throw new Error(`GitHub listed an issue labelled ${label} without its number`);
        const known = found.get(issue.number);
        if (known) known.labels.push(label);
        else found.set(issue.number, { number: issue.number, title: String(issue.title ?? ""), labels: [label] });
      }
      url = nextPage(response.headers.get("link"));
    }
  }
  return [...found.values()].sort((a, b) => a.number - b.number);
}

function describe(blocker) {
  return `#${blocker.number} ${JSON.stringify(blocker.title)} (${blocker.labels.join(", ")})`;
}

export async function main(env = process.env, fetcher = fetch) {
  if (!env.GITHUB_REPOSITORY) throw new Error("Set GITHUB_REPOSITORY (owner/name)");
  const labelled = BLOCKER_LABELS.map(label => `"${label}"`).join(" or ");
  let over;
  try {
    over = releaseOver(env.RELEASE_OVER);
  } catch (error) {
    console.log(`::error::${error instanceof Error ? error.message : String(error)}.`);
    return 1;
  }
  let blockers;
  try {
    blockers = await openBlockers({ repository: env.GITHUB_REPOSITORY, token: env.GH_TOKEN, fetcher });
  } catch (error) {
    console.log(`::error::Couldn't list the open issues labelled ${labelled} (${error instanceof Error ? error.message : String(error)}), so nothing is released unchecked: run this again once GitHub answers.`);
    return 1;
  }
  const holding = blockers.filter(blocker => !over.includes(blocker.number));
  for (const blocker of blockers.filter(blocker => over.includes(blocker.number))) console.log(`::warning::Released over ${describe(blocker)}, which release-over names.`);
  for (const number of over.filter(number => !blockers.some(blocker => blocker.number === number))) {
    console.log(`::notice::release-over names #${number}, which is not an open issue labelled ${labelled}.`);
  }
  for (const blocker of holding) console.log(`::error::${describe(blocker)} is open, and holds this release.`);
  if (holding.length > 0) {
    console.log(`${holding.length === 1 ? "An open issue holds" : `${holding.length} open issues hold`} this release. Fix it first; or, to release anyway, remove its label, or start this workflow by hand on the tag with release-over set to ${holding.map(blocker => blocker.number).join(", ")}.`);
    return 1;
  }
  console.log(blockers.length > 0 ? "Every open release blocker is released over, as release-over asks." : `No open issue is labelled ${labelled}.`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
