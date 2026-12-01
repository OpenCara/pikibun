import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { RestoreInput } from "../../packages/shared/src/connector.js";
import type { RunnerAction, RunnerBinding } from "../../packages/shared/src/types.js";
import { ViewRevisions } from "../../packages/shared/src/view-patch.js";
import { assertId, controlPlane, permissionFor, RunnerError, stableJson, verifyRunnerTicket } from "../../apps/runner/src/protocol.js";
import { actOnSession, type RunnerService, type SessionAction } from "../../apps/runner/src/server.js";

function failureContext(method: string, url: string): string {
  const path = new URL(url).pathname;
  const session = /^\/v1\/sessions\/([A-Za-z0-9_-]{1,128})\/([a-z]+)/.exec(path);
  return session ? `Session ${session[1]}: ${session[2]} failed` : `Runner: ${method} ${path} failed`;
}

export function createRunnerApp(service: RunnerService): Hono {
  const app = new Hono();
  const revisions = new WeakMap<object, ViewRevisions>();
  app.use("*", bodyLimit({ maxSize: 1024 * 1024, onError: c => c.json({ error: "Request too large" }, 413) }));
  app.onError((error, c) => {
    if (error instanceof SyntaxError) return c.json({ error: "Invalid JSON" }, 400);
    if (!(error instanceof RunnerError) || error.status >= 500) service.reportFailure(failureContext(c.req.method, c.req.url), error);
    if (error instanceof RunnerError) return c.json({ error: error.message }, error.status as 400);
    return c.json({ error: "Runner operation failed" }, 500);
  });
  app.get("/health", c => c.json({ ok: true, runtime: "node24", execution: "pi-durable", faux: service.config.allowFaux }));
  app.post("/v1/sessions", async c => {
    const body = await c.req.text();
    const input = JSON.parse(body) as RunnerBinding;
    const id = assertId(input?.session?.id ?? "");
    const token = c.req.header("authorization")?.match(/^Bearer ([^ ]+)$/)?.[1] ?? "";
    const ticket = await verifyRunnerTicket(token, controlPlane(service.config).secret, "create", id, body);
    service.assertConnector(ticket);
    const session = await service.provision(input, ticket);
    return c.json({ session: session.binding.session }, 201);
  });
  app.all("/v1/sessions/:id/*", async c => {
    const id = assertId(c.req.param("id"));
    const url = new URL(c.req.url);
    const prefix = `/v1/sessions/${id}/`;
    if (!url.pathname.startsWith(prefix) || url.search) throw new RunnerError(400, "Invalid path");
    const route = url.pathname.slice(prefix.length);
    const since = /^view\/([0-9a-f]{32})$/.exec(route)?.[1];
    const actions: Record<string, RunnerAction> = { submit: "submit", ask: "ask", view: "view", restart: "restart", backup: "backup", restore: "restore", stop: "stop", files: "files", changes: "changes", revert: "revert", fork: "fork", pack: "pack", unpack: "unpack", withdraw: "withdraw", upload: "upload", tunnel: "tunnel", image: "image", sudo: "sudo", attach: "attach", portable: "portable", artifacts: "artifacts", title: "title", resources: "resources" };
    const action = since ? "view" : actions[route];
    if (!action) throw new RunnerError(404, "Unknown runner endpoint");
    if (c.req.method !== (action === "view" ? "GET" : "POST")) throw new RunnerError(405, "Method not allowed");
    const body = await c.req.text();
    const token = c.req.header("authorization")?.match(/^Bearer ([^ ]+)$/)?.[1] ?? "";
    const ticket = await verifyRunnerTicket(token, controlPlane(service.config).secret, action, id, body);
    service.assertConnector(ticket);
    if (action === "restore") {
      const input = JSON.parse(body) as RestoreInput;
      const binding = await service.restore(input, ticket);
      return c.json({ session: binding.session, restore: { id: input.restore.id, sha256: input.restore.sha256, targetSessionId: id } }, 201);
    }
    if (action === "attach") return c.json(await service.attach(JSON.parse(body), ticket), 201);
    if (action === "pack" || action === "unpack") {
      if (body && stableJson(JSON.parse(body)) !== "{}") throw new RunnerError(400, `Invalid ${action} request`);
      const session = await service.get(id);
      if (ticket.ownerId !== session.binding.owner.id) throw new RunnerError(403, "Ticket owner mismatch");
      return c.json(action === "pack" ? await service.pack(id, ticket) : await service.unpack(id, ticket));
    }
    const session = await service.get(id);
    if (action !== "view") return c.json(await actOnSession(service, session, action as SessionAction, ticket, () => (body ? JSON.parse(body) : {})));
    if (ticket.ownerId !== session.binding.owner.id) throw new RunnerError(403, "Ticket owner mismatch");
    await session.authorize(ticket.actorId, permissionFor(action), ticket.policyVersion);
    let views = revisions.get(session);
    if (!views) revisions.set(session, views = new ViewRevisions());
    const current = views.record(await session.view());
    const patch = since === undefined ? null : views.since(since, current);
    return c.json(patch ? { patch } : { view: current.view, revision: current.revision });
  });
  app.notFound(c => c.json({ error: "Not found" }, 404));
  return app;
}
