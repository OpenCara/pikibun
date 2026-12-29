import { stageParts, type StagePartId } from "../src/session-panel/stage";

interface Pressed { press(target: string): Promise<unknown>; shows(target: string): boolean; waitFor(target: string): Promise<unknown> }

export async function openPart(app: Pressed, part: StagePartId): Promise<void> {
  await app.waitFor(`id:stage-tab-${stageParts[part]}`);
  await app.press(`id:stage-tab-${stageParts[part]}`);
  await app.waitFor("id:session-panel");
  if (app.shows(`id:stage-part-${part}`)) await app.press(`id:stage-part-${part}`);
}
