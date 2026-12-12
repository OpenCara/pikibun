import assert from "node:assert/strict";
import test from "node:test";
import { app } from "../apps/server/src/index.js";
import type { Env } from "../apps/server/src/types.js";
import { MCP_HOST_CALLBACK, MCP_HOST_CLIENT_PATH } from "../packages/shared/src/remote-mcp.js";

test("the account service serves the client ID document hosts sign in to MCP servers with, naming its own address and the host's loopback callback", async () => {
  const env = { APP_ORIGIN: "https://pikibun.example" } as Env;
  const response = await app.request(MCP_HOST_CLIENT_PATH, {}, env);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const document = await response.json() as Record<string, unknown>;
  assert.deepEqual(document, {
    client_id: `https://pikibun.example${MCP_HOST_CLIENT_PATH}`, client_name: "Pikibun", client_uri: "https://pikibun.example", redirect_uris: [MCP_HOST_CALLBACK],
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", application_type: "native",
  });
});
