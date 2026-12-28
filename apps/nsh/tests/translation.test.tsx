import { describe, expect, open, test } from "nsh/test";
import { host, ORIGIN, server, sessionRecord, signedIn, view } from "./fixtures";

const reply = "The test races the cookie:\n\n```ts\nawait login();\n```";
const idle = {
  ...view, translates: true, approvals: [], busy: false, activity: "idle", queue: [],
  entries: [
    { id: "0:1", kind: "message", role: "user", text: "Why does it fail?", actorId: "u1", conversationId: "0" },
    { id: "0:2", kind: "message", role: "assistant", text: reply, conversationId: "0", durationMs: 4200 },
  ],
};
const haiku = { provider: "anthropic", modelId: "claude-haiku", name: "Claude Haiku" };
const chosen = { model: { provider: "anthropic", modelId: "claude-haiku" }, language: "ja" };
const translateUrl = `${ORIGIN}/api/sessions/s1/translate`;

type Asked = { method: string; url: string; body?: string | null };
const bodies = (app: { requests(): Asked[] }, method: string, url: string) => app.requests().filter(item => item.method === method && item.url === url).map(item => JSON.parse(item.body ?? "null"));

const desktop = (overrides: Record<string, unknown> = {}, translation: unknown = chosen) => open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
  [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: idle, revision: "r1" } },
  [`GET ${ORIGIN}/api/me/preferences`]: { body: { preferences: translation ? { translation } : {} } },
  [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [{ ...host, models: [...host.models, haiku] }] } },
  [`POST ${translateUrl}`]: { body: { text: "テストがクッキーと競合しています：\n\n[[CODE_1]]" } },
  ...overrides,
}) });

describe("translating a message", () => {
  test("asks the chosen model, leaves the code out, and goes back to the original", async () => {
    const app = await desktop();
    await app.press("id:session-row-s1");
    await app.waitFor("id:message-translate-0-2");
    await app.press("id:message-translate-0-2");
    await app.waitFor("text:Translated by Claude Haiku");
    expect(bodies(app, "POST", translateUrl)).toEqual([{ text: "The test races the cookie:\n\n[[CODE_1]]", language: "ja", provider: "anthropic", modelId: "claude-haiku" }]);
    await app.waitFor("text:await login();");
    await app.waitFor("label:Show original");
    await app.press("id:message-translate-0-2");
    await app.waitUntil(() => !app.shows("id:message-translation-note"));
    await app.press("id:message-translate-0-2");
    await app.waitFor("text:Translated by Claude Haiku");
    expect(bodies(app, "POST", translateUrl).length).toBe(1);
  });

  test("warns where the session's host doesn't offer the chosen model, and asks no other", async () => {
    const app = await desktop({ [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [host] } } });
    await app.press("id:session-row-s1");
    await app.waitFor("id:message-translate-0-2");
    await app.press("id:message-translate-0-2");
    await app.waitFor("text:Your translation model anthropic/claude-haiku isn't available on this session's host. Nothing was translated.");
    expect(bodies(app, "POST", translateUrl)).toEqual([]);
    await app.press("id:message-translation-settings");
    await app.waitFor("id:translation-model");
  });

  test("warns the same where the host refuses the model", async () => {
    const app = await desktop({ [`POST ${translateUrl}`]: { status: 422, body: { error: "This session's host doesn't offer it" } } });
    await app.press("id:session-row-s1");
    await app.waitFor("id:message-translate-0-1");
    await app.press("id:message-translate-0-1");
    await app.waitFor("text:Your translation model anthropic/claude-haiku isn't available on this session's host. Nothing was translated.");
  });

  test("asks for a model to be chosen where none is", async () => {
    const app = await desktop({}, null);
    await app.press("id:session-row-s1");
    await app.waitFor("id:message-translate-0-2");
    await app.press("id:message-translate-0-2");
    await app.waitFor("text:Choose a translation model first. Nothing was translated.");
    expect(bodies(app, "POST", translateUrl)).toEqual([]);
  });

  test("isn't offered by a host that can't, or to someone who only reads", async () => {
    const old = await desktop({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...idle, translates: undefined }, revision: "r1" } } });
    await old.press("id:session-row-s1");
    await old.waitFor("id:message-copy-0-2");
    expect(old.shows("id:message-translate-0-2")).toBe(false);
    old.dispose();
    const reader = await desktop({ [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: { ...sessionRecord, ownerId: "u2", permissions: ["read", "ask"], viewable: true } } } });
    await reader.press("id:session-row-s1");
    await reader.waitFor("id:message-copy-0-2");
    expect(reader.shows("id:message-translate-0-2")).toBe(false);
  });
});

describe("the translation settings", () => {
  test("choose a model and a language, kept as a private preference", async () => {
    let translation: unknown = null;
    const app = await desktop({
      [`GET ${ORIGIN}/api/me/preferences`]: () => ({ body: { preferences: translation ? { translation } : {} } }),
      [`PUT ${ORIGIN}/api/me/preferences`]: (request: Asked) => { ({ translation } = JSON.parse(request.body ?? "{}")); return { body: { preferences: { translation } } }; },
    });
    await app.press("id:open-settings");
    await app.press("id:settings-section-appearance");
    await app.waitFor("id:translation-model");
    await app.waitUntil(() => app.requests().some(item => item.url === `${ORIGIN}/api/workspaces/w1/models`));
    await app.press("id:translation-model");
    await app.waitFor("text:Claude Sonnet");
    await app.press("text:Claude Sonnet");
    await app.waitUntil(() => bodies(app, "PUT", `${ORIGIN}/api/me/preferences`).length === 1);
    expect(bodies(app, "PUT", `${ORIGIN}/api/me/preferences`)[0]).toEqual({ translation: { model: { provider: "anthropic", modelId: "claude-sonnet" } } });
    await app.waitUntil(() => app.enabled("id:translation-language"));
    await app.press("id:translation-language");
    await app.press("text:Español");
    await app.waitUntil(() => bodies(app, "PUT", `${ORIGIN}/api/me/preferences`).length === 2);
    expect(bodies(app, "PUT", `${ORIGIN}/api/me/preferences`)[1]).toEqual({ translation: { model: { provider: "anthropic", modelId: "claude-sonnet" }, language: "es" } });
  });

  test("are found by searching the settings", async () => {
    const app = await desktop();
    await app.press("id:open-settings");
    await app.waitFor("id:settings-search");
    await app.type("id:settings-search", "translate messages");
    await app.submit("id:settings-search");
    await app.waitFor("id:translation-model");
  });

  test("warn when no host offers the chosen model", async () => {
    const app = await desktop();
    await app.press("id:open-settings");
    await app.press("id:settings-section-appearance");
    await app.waitFor("id:translation-model-missing");
  });
});
