import { Storage } from "nsh";
import type { ShareContent, ShareModule } from "../../src/lib/share";

export const SHARES_KEY = "pikibun.test.shares";

export function shareStandIn(answer: unknown): ShareModule {
  return {
    available: async () => true,
    async show(content: ShareContent) {
      if (answer === "broken") throw new Error("the share sheet broke");
      const before = JSON.parse(await Storage.getItem(SHARES_KEY) ?? "[]") as ShareContent[];
      await Storage.setItem(SHARES_KEY, JSON.stringify([...before, content]));
      return { action: answer === "dismissed" ? "dismissed" : "shared", target: null };
    },
  };
}

export const sharesOf = (app: { storage(): Record<string, string> }): ShareContent[] => JSON.parse(app.storage()[SHARES_KEY] ?? "[]") as ShareContent[];
