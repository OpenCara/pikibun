import { readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
export const viewerBundle = join(root, "apps", "nsh", "src", "assets", "model-viewer.js");
export const viewerNotices = join(root, "apps", "nsh", "src", "assets", "model-viewer.NOTICES.txt");

const text = {
  name: "text",
  setup(builder) {
    builder.onResolve({ filter: /\?text$/ }, async args => {
      const found = await builder.resolve(args.path.slice(0, -"?text".length), { kind: args.kind, resolveDir: args.resolveDir });
      if (found.errors.length) return { errors: found.errors };
      return { path: found.path, namespace: "text" };
    });
    builder.onLoad({ filter: /.*/, namespace: "text" }, async args => ({ contents: await readFile(args.path, "utf8"), loader: "text" }));
  },
};

export async function bundled() {
  const result = await build({
    entryPoints: [join(root, "apps", "model-viewer", "viewer.ts")],
    absWorkingDir: root,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["es2020"],
    minify: true,
    legalComments: "none",
    charset: "ascii",
    write: false,
    logLevel: "silent",
    loader: { ".wasm": "binary" },
    define: { "process.env.NODE_ENV": "\"production\"", "import.meta.url": "\"https://model-viewer.invalid/loaders/\"" },
    plugins: [text],
  });
  return result.outputFiles[0].text;
}

export function notices() {
  const three = JSON.parse(readFileSync(join(root, "node_modules", "three", "package.json"), "utf8")).version;
  return [
    "The 3D model viewer (model-viewer.js) bundles these works, built from apps/model-viewer by scripts/build-model-viewer.mjs.",
    "",
    `three.js ${three} (https://threejs.org), its loaders and controls:`,
    "",
    readFileSync(join(root, "node_modules", "three", "LICENSE"), "utf8").trim(),
    "",
    "meshoptimizer's decoder (https://github.com/zeux/meshoptimizer), as three.js ships it: MIT License, Copyright (C) 2016-2026 Arseny Kapoulkine.",
    "",
    "fflate (https://github.com/101arrowz/fflate), as three.js ships it: MIT License, Copyright (c) 2023 Arjun Barrett.",
    "",
    "Draco's glTF decoder (https://github.com/google/draco), as three.js ships it: Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0).",
    "",
  ].join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const wanted = await bundled();
  const wantedNotices = notices();
  const read = path => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
  if (process.argv.includes("--check")) {
    if (read(viewerBundle) !== wanted || read(viewerNotices) !== wantedNotices) {
      console.error("apps/nsh/src/assets/model-viewer.js is out of date: run `pnpm model-viewer:build`.");
      process.exit(1);
    }
  } else {
    if (read(viewerBundle) !== wanted) writeFileSync(viewerBundle, wanted);
    if (read(viewerNotices) !== wantedNotices) writeFileSync(viewerNotices, wantedNotices);
    console.error(`The model viewer is in apps/nsh/src/assets/model-viewer.js (${Math.round(wanted.length / 1024)} KB).`);
  }
}
