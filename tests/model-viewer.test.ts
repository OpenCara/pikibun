import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { hostMessage, modelViewerLimits, modelViewerPage, modelViewerPolicy, viewerMessage } from "../packages/shared/src/model-viewer.js";

test("the bundled viewer is built from apps/model-viewer as it is: `pnpm model-viewer:build` after changing it", () => {
  const check = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/build-model-viewer.mjs", import.meta.url)), "--check"], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr);
});

test("the viewer's messages are read exactly, and anything else is dropped", () => {
  assert.deepEqual(viewerMessage("{\"t\":\"ready\"}"), { t: "ready" });
  assert.deepEqual(viewerMessage("{\"t\":\"lost\"}"), { t: "lost" });
  assert.deepEqual(viewerMessage(JSON.stringify({ t: "need", id: 3, uri: "robot.bin" })), { t: "need", id: 3, uri: "robot.bin" });
  assert.deepEqual(viewerMessage(JSON.stringify({ t: "loaded", triangles: 12, points: 0, animations: 1 })), { t: "loaded", triangles: 12, points: 0, animations: 1 });
  assert.deepEqual(viewerMessage(JSON.stringify({ t: "error", message: "Nope" })), { t: "error", message: "Nope" });
  for (const data of ["", "ready", "[]", "null", JSON.stringify({ t: "ready", extra: 1 }), JSON.stringify({ t: "need", id: 0, uri: "a.bin" }),
    JSON.stringify({ t: "need", id: 1, uri: "" }), JSON.stringify({ t: "need", id: 1.5, uri: "a.bin" }), JSON.stringify({ t: "need", id: 1, uri: "x".repeat(2049) }),
    JSON.stringify({ t: "loaded", triangles: -1, points: 0, animations: 0 }), JSON.stringify({ t: "error", message: "x".repeat(501) }), JSON.stringify({ t: "begin", id: 0, size: 1 })]) {
    assert.equal(viewerMessage(data), undefined, data);
  }
});

test("the app's messages to the viewer are read exactly too", () => {
  assert.deepEqual(hostMessage(JSON.stringify({ t: "begin", id: 0, size: 10 })), { t: "begin", id: 0, size: 10 });
  assert.deepEqual(hostMessage(JSON.stringify({ t: "chunk", id: 2, data: "YWJj" })), { t: "chunk", id: 2, data: "YWJj" });
  assert.deepEqual(hostMessage(JSON.stringify({ t: "end", id: 2 })), { t: "end", id: 2 });
  assert.deepEqual(hostMessage(JSON.stringify({ t: "fail", id: 1, message: "Gone" })), { t: "fail", id: 1, message: "Gone" });
  for (const data of [{ t: "begin", id: 0, size: 1 }, "nsh-token", JSON.stringify({ t: "begin", id: 0, size: modelViewerLimits.maxBytes + 1 }),
    JSON.stringify({ t: "chunk", id: 0, data: "abc" }), JSON.stringify({ t: "chunk", id: 0, data: "a*c=" }), JSON.stringify({ t: "end", id: -1 }),
    JSON.stringify({ t: "ready" }), JSON.stringify({ t: "end", id: 0, more: true })]) {
    assert.equal(hostMessage(data), undefined, JSON.stringify(data));
  }
});

test("the viewer's page keeps to itself: no network, its script inline in the apps or from the web app's own origin", () => {
  const colors = { background: "#101010", text: "#fafafa", muted: "#999999", accent: "#7c8cff" };
  const inline = modelViewerPage({ format: "GLB", name: "a \"robot\" <b>.glb", colors, script: { inline: "console.log('</script><img>')" } });
  assert.match(inline, /^<!doctype html><html lang="en" data-format="glb" data-name="a &quot;robot&quot; &lt;b&gt;\.glb">/);
  assert.ok(inline.includes("console.log('<\\/script><img>')"), "a closing script tag in the bundle can't end its element");
  assert.ok(inline.includes(`content="${modelViewerPolicy({ inline: "" })}"`));
  assert.ok(inline.includes("--bg:#101010"));
  const policy = modelViewerPolicy({ inline: "" });
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /connect-src data: blob:;/);
  assert.match(policy, /script-src 'unsafe-inline' 'wasm-unsafe-eval';/);
  const web = modelViewerPage({ format: "obj", name: "cube.obj", colors: { ...colors, background: "red;}</style><script>x()</script>" }, script: { src: "https://pikibun.example/model-viewer.js" } });
  assert.ok(web.includes("<script src=\"https://pikibun.example/model-viewer.js\"></script>"));
  assert.match(modelViewerPolicy({ src: "https://pikibun.example/model-viewer.js" }), /script-src https:\/\/pikibun\.example 'wasm-unsafe-eval';/);
  assert.ok(!web.includes("x()"), "a color that isn't one is dropped");
  assert.ok(web.includes("--bg:#808080"));
});
