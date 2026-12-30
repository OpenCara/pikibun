import { host, ORIGIN, server, sessionRecord, view, workspace } from "./fixtures";

const now = Date.now();
export const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
export const team = { ...workspace, id: "w2", name: "Difference Engine" };
export const done = { ...sessionRecord, id: "s1", title: "Fix the flaky login test", activity: "done", activityAt: ago(90), pullRequest: { url: "https://github.com/OpenCara/pikibun/pull/7", number: 7, state: "open" } };
export const asks = { ...sessionRecord, id: "s4", title: "Install Postgres", activity: "waiting", activityAt: ago(4), workspaceId: "w2" };
export const failed = { ...sessionRecord, id: "s5", title: "Bump the runtime", activity: "failed", activityAt: ago(200), agent: "keeper" };
const working = { ...sessionRecord, id: "s6", title: "Write the changelog", activity: "working", activityAt: ago(12), workspaceId: "w2" };
const theirs = { ...sessionRecord, id: "s7", title: "Grace's spike", activity: "done", activityAt: ago(30), ownerId: "u2", ownerName: "Grace Hopper", workspaceId: "w2" };
export const mention = { workspaceId: "w2", messageId: "m".repeat(22), author: "u2", authorName: "Grace Hopper", text: "@ada is **1 October** still right?", at: ago(20) };
export const request = { workspaceId: "w1", person: "p".repeat(43), name: "Dan", device: "d".repeat(43), at: ago(60) };
export const offer = { workspaceId: "w2", id: "o".repeat(43), kind: "host", name: "desk", memberId: "u2", memberName: "Grace Hopper" };

export const everything = (more: Record<string, unknown> = {}) => server({
  [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [workspace, team] } },
  [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [done, asks, failed, working, theirs] } },
  [`GET ${ORIGIN}/api/sessions/s1/reply?at=*`]: { body: { text: "The test **races** the cookie. I fixed it in `auth.ts`.", replies: ["Merge #7", "Wait, I'll review it first"] } },
  [`GET ${ORIGIN}/api/sessions/s5/reply?at=*`]: { body: { text: null } },
  [`GET ${ORIGIN}/api/waiting`]: { body: { mentions: [mention], requests: [request], offers: [offer] } },
  ...more,
});

const head = "c".repeat(40);
const patch = (lines: readonly string[]) => `@@ -1,${lines.filter(line => !line.startsWith("+")).length} +1,${lines.filter(line => !line.startsWith("-")).length} @@\n${lines.join("\n")}`;
const changes = {
  repositories: [{ directory: "app", branch: "fix-login", head }], directory: "app", commit: null, additions: 5, deletions: 1,
  commits: [{ sha: head, message: "Wait for the redirect", author: "Ada", date: ago(100), unpushed: true }],
  files: [
    { path: "src/auth/login.ts", status: "modified", additions: 2, deletions: 1, patch: patch([" import { get } from \"./http\";", " ", "-const user = get(\"/api/me\");", "+await redirected();", "+const user = get(\"/api/me\");", " export { user };"]) },
    { path: "src/auth/redirect.ts", status: "added", additions: 1, deletions: 0, patch: patch(["+export const redirected = () => wait(\"/home\");"]) },
    { path: "tests/login.test.ts", status: "added", additions: 2, deletions: 0, patch: patch(["+test(\"logs in\", () => {});", "+export {};"]) },
  ],
};
const { pullRequest: _pull, ...unopened } = done;
export const atWork = (more: Record<string, unknown> = {}) => everything({
  [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [unopened, asks, failed, working, theirs] } },
  [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: { ...unopened, viewable: true } } },
  [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, approvals: [], busy: false, queue: [], activity: "done", stoppable: false }, revision: "r1" } },
  [`GET ${ORIGIN}/api/sessions/s1/changes*`]: { body: { changes } },
  ...more,
});

export const studio = { ...host, id: "c1", name: "studio-mac", role: "owner", workspaceIds: ["w1", "w2"], connectedWorkspaceIds: ["w1", "w2"], mesh: { state: "listed", creates: true, link: { method: "direct", network: "lan", rttMs: 3 } } };
export const attic = { ...host, id: "c2", name: "attic-mini", role: "owner", online: false, workspaceIds: [], connectedWorkspaceIds: [], models: [{ provider: "openai", modelId: "gpt", name: "GPT" }] };
export const desk = { ...host, id: "c3", name: "desk", ownerId: "u2", ownerName: "Grace Hopper", workspaceIds: ["w1", "w2"], models: [{ provider: "qwen", modelId: "coder", name: "Qwen Coder" }] };
export const machines = (more: Record<string, unknown> = {}) => everything({
  [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, room: true }, team] } },
  [`GET ${ORIGIN}/api/workspaces/w1/room`]: { body: { home: { device: "c1", name: "studio-mac", owner: "u1", yours: true }, posts: true, manages: true, choices: [] } },
  [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [{ ...done, connectorId: "c1" }, { ...working, connectorId: "c1" }, { ...failed, connectorId: "c2" }, { ...theirs, connectorId: "c3" }] } },
  [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [studio, attic, { ...desk, connectedWorkspaceIds: ["w1", "w2"] }] } },
  [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [studio, desk] } },
  [`GET ${ORIGIN}/api/workspaces/w2/connectors`]: { body: { connectors: [studio, desk] } },
  ...more,
});
