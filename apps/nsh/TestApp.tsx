import { host as embedder, mount } from "nsh";
import { Root } from "./src/Root";
import { provideStandIn } from "./tests/harness/mesh";
import { PushHarness } from "./tests/harness/push";

const params = (embedder.params ?? {}) as { harness?: unknown; nobody?: unknown; removed?: unknown; browser?: unknown; recoverySaved?: unknown; busy?: unknown };

provideStandIn({
  enrolled: params.nobody !== true && params.removed !== true, removed: params.removed === true, recoverySaved: params.recoverySaved === true,
  ...(params.browser === true ? { kind: "browser" as const } : {}), ...(params.busy === true ? { busy: true } : {}),
});
mount(params.harness === "push" ? PushHarness : Root);
