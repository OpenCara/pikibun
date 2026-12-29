import { stageParts, type StagePartId } from "../src/session-panel/stage";

interface Pressed { press(target: string): Promise<unknown>; shows(target: string): boolean; waitFor(target: string): Promise<unknown>; waitUntil(done: () => boolean): Promise<unknown> }

export async function showWork(app: Pressed): Promise<void> {
  await app.waitUntil(() => app.shows("id:session-work") || app.shows("id:stage-tab-chat"));
  if (app.shows("id:session-work") && !app.shows("id:session-panel")) await app.press("id:session-work");
}

export async function openPart(app: Pressed, part: StagePartId): Promise<void> {
  await showWork(app);
  await app.waitFor(`id:stage-tab-${stageParts[part]}`);
  await app.press(`id:stage-tab-${stageParts[part]}`);
  await app.waitFor("id:session-panel");
  if (app.shows(`id:stage-part-${part}`)) await app.press(`id:stage-part-${part}`);
}
