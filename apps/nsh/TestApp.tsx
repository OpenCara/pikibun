import { host as embedder, mount } from "nsh";
import { Root } from "./src/Root";
import { configureShare } from "./src/lib/share";
import { provideStandIn } from "./tests/harness/mesh";
import { PushHarness } from "./tests/harness/push";
import { shareStandIn } from "./tests/harness/share";

const params = (embedder.params ?? {}) as { harness?: unknown; nobody?: unknown; removed?: unknown; browser?: unknown; recoverySaved?: unknown; share?: unknown };

provideStandIn({
  enrolled: params.nobody !== true && params.removed !== true, removed: params.removed === true, recoverySaved: params.recoverySaved === true,
  ...(params.browser === true ? { kind: "browser" as const } : {}),
});
if (params.share !== undefined) configureShare(shareStandIn(params.share));
mount(params.harness === "push" ? PushHarness : Root);
