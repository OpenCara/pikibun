import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RELEASE_VERSION } from "./release-versions.mjs";

export const APP_ASSET_SUFFIXES = ["macos-arm64.dmg", "windows-x64-setup.exe", "linux-x86_64.tar.gz"];
export const APP_NPM_PACKAGE = "@pikibun/tui";

const TIMEOUT_MS = 20_000;
const MANIFEST_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

export function releaseLine(prefix, root = fileURLToPath(new URL("..", import.meta.url))) {
  if (prefix === "cli-") return { kind: "npm", package: "pikibun" };
  if (prefix === "server-") return { kind: "image" };
  if (prefix === "app-") return { kind: "app" };
  const extension = /^ext-([a-z0-9][a-z0-9-]*)-$/.exec(prefix)?.[1];
  if (extension) {
    const path = join(root, "extensions", extension, "package.json");
    if (!existsSync(path)) throw new Error(`There is no Pi extension extensions/${extension}`);
    return { kind: "npm", package: JSON.parse(readFileSync(path, "utf8")).name };
  }
  throw new Error(`Unknown release line ${prefix}: cli-, server-, app- or ext-<name>-`);
}

export function appAssets(version) {
  return APP_ASSET_SUFFIXES.flatMap(suffix => [`Pikibun-${version}-${suffix}`, `Pikibun-${version}-${suffix}.sig`]);
}

async function npmPublished(fetcher, name, version) {
  const response = await fetcher(`https://registry.npmjs.org/${name.replace("/", "%2f")}/${encodeURIComponent(version)}`,
    { headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  await response.body?.cancel();
  if (response.status === 200) return { state: "released", detail: `npm has ${name}@${version}` };
  if (response.status === 404) return { state: "missing", detail: `npm has no ${name}@${version}` };
  return { state: "unknown", detail: `npm answered HTTP ${response.status} for ${name}@${version}` };
}

async function imagePublished(fetcher, repository, version) {
  const image = repository.toLowerCase();
  const tokenResponse = await fetcher(`https://ghcr.io/token?service=ghcr.io&scope=${encodeURIComponent(`repository:${image}:pull`)}`,
    { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (tokenResponse.status !== 200) {
    await tokenResponse.body?.cancel();
    return { state: "unknown", detail: `GHCR gave no anonymous pull token for ${image} (HTTP ${tokenResponse.status}); is the package private?` };
  }
  const token = (await tokenResponse.json())?.token;
  if (typeof token !== "string" || !token) return { state: "unknown", detail: `GHCR gave no anonymous pull token for ${image}` };
  const response = await fetcher(`https://ghcr.io/v2/${image}/manifests/${encodeURIComponent(version)}`,
    { method: "HEAD", headers: { authorization: `Bearer ${token}`, accept: MANIFEST_TYPES }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  await response.body?.cancel();
  if (response.status === 200) return { state: "released", detail: `GHCR has ghcr.io/${image}:${version}` };
  if (response.status === 404) return { state: "missing", detail: `GHCR has no ghcr.io/${image}:${version}` };
  return { state: "unknown", detail: `GHCR answered HTTP ${response.status} for ghcr.io/${image}:${version}` };
}

async function appPublished(fetcher, repository, tag, version, token) {
  const response = await fetcher(`https://api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(tag)}`, {
    headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return { state: "missing", detail: `GitHub has no release ${tag}` };
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    return { state: "unknown", detail: `GitHub answered HTTP ${response.status} for the release ${tag}` };
  }
  const release = await response.json();
  if (release?.draft === true) return { state: "missing", detail: `GitHub's release ${tag} is a draft` };
  const names = new Set(Array.isArray(release?.assets) ? release.assets.filter(asset => asset?.state === "uploaded").map(asset => asset.name) : []);
  const lacking = appAssets(version).filter(name => !names.has(name));
  if (lacking.length > 0) return { state: "missing", detail: `GitHub's release ${tag} lacks ${lacking.join(", ")}` };
  const terminal = await npmPublished(fetcher, APP_NPM_PACKAGE, version);
  if (terminal.state === "missing") return { state: "missing", detail: `GitHub's release ${tag} is complete, but ${terminal.detail} (the terminal app)` };
  if (terminal.state === "unknown") return terminal;
  return { state: "released", detail: `GitHub's release ${tag} has every platform's package and signature, and ${terminal.detail}` };
}

export async function releaseState(options) {
  const { prefix, version, repository, token, fetcher = fetch, root } = options;
  if (!RELEASE_VERSION.test(version)) throw new Error(`Not a release version: ${version}`);
  const line = releaseLine(prefix, root);
  try {
    if (line.kind === "npm") return await npmPublished(fetcher, line.package, version);
    if (line.kind === "image") return await imagePublished(fetcher, repository, version);
    return await appPublished(fetcher, repository, `${prefix}v${version}`, version, token);
  } catch (error) {
    return { state: "unknown", detail: `the lookup failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export async function main(argv = process.argv.slice(2), env = process.env, fetcher = fetch) {
  const [prefix, version, ...more] = argv;
  if (!prefix || !version || more.length > 0) throw new Error("usage: release-published.mjs <prefix such as cli-> <version such as 1.2.3>");
  if (!env.GITHUB_REPOSITORY) throw new Error("Set GITHUB_REPOSITORY (owner/name)");
  const tag = `${prefix}v${version}`;
  const result = await releaseState({ prefix, version, repository: env.GITHUB_REPOSITORY, token: env.GH_TOKEN, fetcher });
  if (result.state === "released") console.log(`::notice::${tag} is released already (${result.detail}): this run publishes nothing. Start the workflow by hand with force to release it again.`);
  else if (result.state === "unknown") console.log(`::warning::Couldn't tell whether ${tag} is released (${result.detail}); releasing it.`);
  else console.log(`${tag} is not released yet: ${result.detail}.`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `released=${result.state === "released"}\n`);
  return result;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();
