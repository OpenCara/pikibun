import { pageAt, placeAt, workspaceTabs, type WorkspacePageId } from "../src/lib/workspace-tabs";

interface Pressed { press(target: string): Promise<unknown>; shows(target: string): boolean; waitFor(target: string): Promise<unknown> }

export async function openWorkspaces(app: Pressed): Promise<void> {
  await app.waitFor("id:open-work");
  if (!app.shows("id:bottom-bar")) await app.press("id:place-more");
  await app.press("id:open-workspaces");
  await app.waitFor("id:workspaces-page");
}

export async function openWorkspacePage(app: Pressed, page: WorkspacePageId, id = "w1"): Promise<void> {
  await app.waitFor("id:open-work");
  if (app.shows("id:bottom-bar")) {
    await openWorkspaces(app);
    await app.waitFor(`id:workspace-row-${id}`);
    await app.press(`id:workspace-row-${id}`);
  } else {
    await app.waitFor(`id:place-${id}`);
    await app.press(`id:place-${id}`);
  }
  await showWorkspacePage(app, page);
}

export async function showWorkspacePage(app: Pressed, page: WorkspacePageId): Promise<void> {
  const at = workspaceTabs.flatMap(tab => (tab.parts ? tab.parts.map(part => placeAt(tab.value, part.value)) : [placeAt(tab.value)])).find(item => pageAt(item) === page)!;
  await app.waitFor(`id:workspace-tabs-${at.tab}`);
  await app.press(`id:workspace-tabs-${at.tab}`);
  if (at.part) await app.press(`id:workspace-parts-${at.part}`);
  if (page !== "room") await app.waitFor(`id:workspace-tab-${page}`);
}
