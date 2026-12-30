import assert from "node:assert/strict";
import test from "node:test";
import { settleToolNames } from "../apps/runner/src/extensions/adapter.js";
import { builtinExtensions } from "../packages/shared/src/host-config.js";
import type { InstalledExtension, WorkspaceExtension } from "../packages/shared/src/host-extensions.js";
import { pikiSessionToolExtensions } from "../packages/shared/src/piki-extensions.js";
import { renamedToolNames } from "../packages/shared/src/types.js";
import { descriptionSummary, extensionLabel, extensionOffer, PIKIBUN, pikibunToolDescriptions, workspaceTools } from "../packages/shared/src/workspace-tools.js";

const own = pikiSessionToolExtensions().filter(item => !item.retired);
const sessionTools = [...new Set([...own.filter(item => item.core), ...own.filter(item => !item.core)].flatMap(item => item.sessionTools ?? []))];
const enabled = (source: string, tools: WorkspaceExtension["tools"] = "approval"): WorkspaceExtension => ({ source, enabled: true, tools, settings: {} });
const disabled = (source: string): WorkspaceExtension => ({ source, enabled: false, tools: "approval", settings: {} });
const pikibuns = (name: string) => sessionTools.includes(name) || name in renamedToolNames;
const installed = (source: string, tools: string[], extra: Partial<InstalledExtension> = {}): InstalledExtension => ({
  source, dev: false, modules: [{ path: "index.js", tools: tools.filter(name => !pikibuns(name)).map(name => ({ name, description: `${name} does things.` })),
    events: [], flags: [], noops: [], ignored: tools.filter(pikibuns).map(name => `tool ${name} (one of Pikibun's own)`) }], ...extra,
});

test("Pikibun describes each of its own tools, the session's and code mode's, for the workspace page", () => {
  const own = [...sessionTools, ...builtinExtensions.flatMap(item => item.tools)];
  assert.deepEqual(Object.keys(pikibunToolDescriptions).sort(), [...new Set(own)].sort());
  for (const name of own) assert.ok(pikibunToolDescriptions[name]!.length > 10, name);
});

test("a workspace that chose nothing gives its sessions every tool of Pikibun's own and code mode, but the opt-in tunnel, computer use, workspace management, memory and artifacts", () => {
  const usable = workspaceTools([], []);
  assert.deepEqual(usable.tools.map(tool => tool.name), [...sessionTools.filter(name => !["tunnel", "computer", "workspace", "memory", "publish_artifact"].includes(name)), "codemode"]);
  assert.deepEqual(usable.tools.slice(0, 3).map(tool => tool.name), ["identity", "ls", "read"]);
  assert.ok(usable.tools.every(tool => tool.origin === (tool.name === "codemode" ? "builtin" : "session") && tool.description));
  assert.equal(usable.tools.find(tool => tool.name === "git_push")?.source, "piki:git");
  assert.equal(usable.tools.find(tool => tool.name === "codemode")?.source, "pi:codemode");
  assert.deepEqual(usable.off, [{ name: "tunnel", source: "piki:tunnel" }, { name: "computer", source: "piki:computer" }, { name: "workspace", source: "piki:workspace" }, { name: "memory", source: "piki:memory" },
    { name: "publish_artifact", source: "piki:artifacts" }], "the tunnel, workspace management, memory and artifacts are off until the workspace turns them on");
  assert.deepEqual(workspaceTools([enabled("piki:tunnel"), enabled("piki:computer"), enabled("piki:workspace"), enabled("piki:memory"), enabled("piki:artifacts")], []).off, []);
  assert.ok(workspaceTools([enabled("piki:memory")], []).tools.some(tool => tool.name === "memory" && tool.source === "piki:memory"));
  assert.ok(workspaceTools([enabled("piki:workspace")], []).tools.some(tool => tool.name === "workspace" && tool.source === "piki:workspace"));
  assert.ok(workspaceTools([enabled("piki:artifacts")], []).tools.some(tool => tool.name === "publish_artifact" && tool.source === "piki:artifacts"));
  assert.ok(workspaceTools([enabled("piki:tunnel")], []).tools.some(tool => tool.name === "tunnel" && tool.source === "piki:tunnel"));
  assert.deepEqual(usable.shadowed, []);
  assert.deepEqual(usable.unreported, []);
  assert.ok(!usable.tools.some(tool => tool.name === "bash" || tool.name === "host_bash"));
});

test("session tools a workspace turns off leave the list, except the core ones it can't turn off", () => {
  const usable = workspaceTools([disabled("piki:git"), disabled("piki:files"), disabled("piki:shell")], []);
  assert.deepEqual(usable.off, [{ name: "git", source: "piki:git" }, { name: "git_push", source: "piki:git" }, { name: "tunnel", source: "piki:tunnel" }, { name: "computer", source: "piki:computer" },
    { name: "workspace", source: "piki:workspace" }, { name: "memory", source: "piki:memory" }, { name: "publish_artifact", source: "piki:artifacts" }]);
  assert.ok(!usable.tools.some(tool => tool.name === "git" || tool.name === "git_push"));
  assert.ok(usable.tools.some(tool => tool.name === "read"));
});

test("source_read comes with one extension per kind of document source: on while any is, off once all are", () => {
  const kinds = ["piki:notion", "piki:google-drive", "piki:dropbox", "piki:onedrive", "piki:feishu", "piki:tencent-docs"];
  assert.equal(workspaceTools([], []).tools.find(tool => tool.name === "source_read")?.source, "piki:notion");
  const notionOff = workspaceTools([disabled("piki:notion")], []);
  assert.equal(notionOff.tools.find(tool => tool.name === "source_read")?.source, "piki:google-drive", "listed with the first kind that has it on");
  assert.equal(notionOff.tools.filter(tool => tool.name === "source_read").length, 1, "listed once");
  const sourcesOff = (extensions: WorkspaceExtension[]) => workspaceTools(extensions, []).off.filter(item => item.name === "source_read");
  assert.deepEqual(sourcesOff(kinds.map(disabled)), [{ name: "source_read", source: "piki:notion" }]);
  assert.deepEqual(sourcesOff([disabled("piki:sources")]), [{ name: "source_read", source: "piki:notion" }]);
  assert.equal(workspaceTools([disabled("piki:sources"), enabled("piki:feishu")], []).tools.find(tool => tool.name === "source_read")?.source, "piki:feishu");
});

test("enabled extensions add the tools hosts report, with how they run; disabled, unreported and broken ones add none", () => {
  const usable = workspaceTools([
    enabled("npm:pi-web-access@0.46.0", "automatic"), disabled("npm:pi-web-search@1.7.0"), enabled("npm:cc-safety-net@2.7.2"),
    enabled("npm:never-reported@1.0.0"), enabled("npm:other-version@2.0.0"), enabled("npm:broken@1.0.0"),
  ], [
    installed("npm:pi-web-access@0.46.0", ["web_search", "fetch_content"], { description: "Web search and page reading." }),
    installed("npm:pi-web-search@1.7.0", ["web_search"]),
    installed("npm:cc-safety-net@2.7.2", []),
    installed("npm:other-version@1.0.0", ["older"]),
    installed("npm:broken@1.0.0", ["broken"], { error: "Cannot find module" }),
  ]);
  const extension = usable.tools.filter(tool => tool.origin === "extension");
  assert.deepEqual(extension.map(tool => [tool.name, tool.source, tool.mode]),
    [["web_search", "npm:pi-web-access@0.46.0", "automatic"], ["fetch_content", "npm:pi-web-access@0.46.0", "automatic"]]);
  assert.equal(extension[0]!.description, "web_search does things.");
  assert.deepEqual(usable.unreported, ["npm:never-reported@1.0.0", "npm:other-version@2.0.0", "npm:broken@1.0.0"]);
  assert.deepEqual(usable.shadowed, []);
  assert.equal(extensionOffer("npm:pi-web-access@0.46.0", [installed("npm:pi-web-access@0.46.0", ["web_search"], { description: "Web search." })])?.description, "Web search.");
});

test("names are settled as sessions settle them: Pikibun's own first, even turned off, then the workspace's order; an extension replaces code mode", () => {
  const extensions = [
    disabled("piki:node"),
    enabled("npm:first@1.0.0"), enabled("npm:second@1.0.0"), enabled("npm:third@1.0.0"), enabled("npm:modes@1.0.0"),
  ];
  const reports = [
    installed("npm:first@1.0.0", ["web_search", "read_file", "read", "find", "node"]),
    installed("npm:second@1.0.0", ["web_search", "fetch"]),
    installed("npm:third@1.0.0", ["web_search"]),
    installed("npm:modes@1.0.0", ["codemode"]),
  ];
  const usable = workspaceTools(extensions, reports);
  assert.deepEqual(usable.shadowed, [
    { name: "read_file", source: "npm:first@1.0.0", by: "piki:files", kind: "own" },
    { name: "read", source: "npm:first@1.0.0", by: "piki:files", kind: "own" },
    { name: "find", source: "npm:first@1.0.0", by: "piki:files", kind: "own" },
    { name: "node", source: "npm:first@1.0.0", by: "piki:node", kind: "own" },
    { name: "web_search", source: "npm:second@1.0.0", by: "npm:first@1.0.0", kind: "extension" },
    { name: "web_search", source: "npm:third@1.0.0", by: "npm:first@1.0.0", kind: "extension" },
    { name: "codemode", source: "pi:codemode", by: "npm:modes@1.0.0", kind: "builtin" },
  ]);
  assert.deepEqual(extensionOffer("npm:first@1.0.0", reports)?.tools, [
    { name: "web_search", description: "web_search does things." },
    { name: "read_file", description: "", own: true }, { name: "read", description: "", own: true }, { name: "find", description: "", own: true }, { name: "node", description: "", own: true }]);
  assert.deepEqual(usable.tools.filter(tool => tool.origin !== "session").map(tool => `${tool.source} ${tool.name}`),
    ["npm:first@1.0.0 web_search", "npm:second@1.0.0 fetch", "npm:modes@1.0.0 codemode"], "an extension's find is left out: Pikibun has its own");
  assert.ok(!usable.tools.some(tool => tool.name === "node"));
  const settled = settleToolNames(reports.map(report => ({ source: report.source, tools: report.modules.flatMap(module => module.tools.map(tool => tool.name)) })), sessionTools);
  assert.deepEqual(settled.flatMap(item => item.kept.map(name => `${item.source} ${name}`)),
    usable.tools.filter(tool => tool.origin === "extension").map(tool => `${tool.source} ${tool.name}`));
});

test("two extensions that both offer a built-in's tool are a clash between them, apart from the built-in the first replaces", () => {
  const usable = workspaceTools([enabled("npm:a@1.0.0"), enabled("npm:b@1.0.0")],
    [installed("npm:a@1.0.0", ["codemode"]), installed("npm:b@1.0.0", ["codemode"])]);
  assert.deepEqual(usable.shadowed, [
    { name: "codemode", source: "npm:b@1.0.0", by: "npm:a@1.0.0", kind: "extension" },
    { name: "codemode", source: "pi:codemode", by: "npm:a@1.0.0", kind: "builtin" },
  ]);
  assert.deepEqual(usable.tools.filter(tool => tool.name === "codemode").map(tool => tool.source), ["npm:a@1.0.0"]);
});

test("a tool named like one of Pikibun's own that this version doesn't know is still left out, as Pikibun's", () => {
  const report: InstalledExtension = { source: "npm:x@1.0.0", dev: false,
    modules: [{ path: "index.js", tools: [], events: [], flags: [], noops: [], ignored: ["tool future_tool (one of Pikibun's own)", "user_bash event"] }] };
  const usable = workspaceTools([enabled("npm:x@1.0.0")], [report]);
  assert.deepEqual(usable.shadowed, [{ name: "future_tool", source: "npm:x@1.0.0", by: PIKIBUN, kind: "own" }]);
  assert.ok(!usable.tools.some(tool => tool.name === "future_tool"));
});

test("Pikibun's own extensions describe themselves without a host's report, and its command-line ones name their tool", () => {
  const gh = extensionOffer("piki:gh", []);
  assert.deepEqual(gh?.tools.map(tool => tool.name), ["gh"]);
  assert.match(gh!.description!, /GitHub CLI/);
  assert.deepEqual(extensionOffer("piki:prompt-audit", [])?.tools, []);
  assert.deepEqual(extensionOffer("piki:github", [])?.tools.map(tool => tool.name), ["github_read", "github_comment", "github_issue", "github_merge"]);
  const reported = extensionOffer("piki:gh", [installed("piki:gh", ["gh"], { description: "Reported." })]);
  assert.equal(reported?.tools[0]?.description, "gh does things.");
  assert.match(reported!.description!, /GitHub CLI/);
  const usable = workspaceTools([enabled("piki:gh"), enabled("piki:prompt-audit")], []);
  assert.deepEqual(usable.tools.filter(tool => tool.origin === "extension").map(tool => tool.name), ["gh"]);
  assert.deepEqual(usable.unreported, []);
});

test("extensions get short labels, and long descriptions a summary", () => {
  assert.equal(extensionLabel("piki:git"), "Git");
  assert.equal(extensionLabel("pi:codemode"), "Code mode");
  assert.equal(extensionLabel("npm:@scope/pkg@1.2.3"), "@scope/pkg");
  assert.equal(extensionLabel(`git:https://github.com/acme/guard@${"a".repeat(40)}`), "guard");
  assert.equal(extensionLabel("local:/home/me/ext"), "local:/home/me/ext");
  assert.equal(descriptionSummary("Short.\n\nMore detail."), "Short.");
  assert.equal(descriptionSummary("  Spaced\n  out  "), "Spaced out");
  const long = `${"word ".repeat(30)}ends here. ${"more ".repeat(40)}`;
  assert.equal(descriptionSummary(long, 200), `${"word ".repeat(30)}ends here.`);
  const unbroken = "x".repeat(150) + " " + "y".repeat(100);
  assert.equal(descriptionSummary(unbroken, 200), `${"x".repeat(150)}…`);
  assert.equal(descriptionSummary(""), "");
});
