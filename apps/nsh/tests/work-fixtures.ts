import { ORIGIN, server, sessionRecord, workspace } from "./fixtures";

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
  [`GET ${ORIGIN}/api/sessions/s1/reply?at=*`]: { body: { text: "The test **races** the cookie. I fixed it in `auth.ts`." } },
  [`GET ${ORIGIN}/api/sessions/s5/reply?at=*`]: { body: { text: null } },
  [`GET ${ORIGIN}/api/waiting`]: { body: { mentions: [mention], requests: [request], offers: [offer] } },
  ...more,
});
