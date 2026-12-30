# Quick start

Pikibun needs no server. You run a host, which is also where you become someone; the app becomes one of your devices by a code; and a workspace is something you found, on your host.

1. **Run a host.** On a Linux or WSL2 machine with Node.js 24, Pi configured with at least one model, and `bubblewrap`, Python 3, Git and `flock` installed (on macOS or Windows, see [Hosts](hosts.md#what-a-host-needs)):

   ```sh
   npx pikibun@latest connect
   ```

   Its first start makes you an identity, with this host as your first device, and saves a recovery code beside it: write it down (`pikibun mesh recovery`), then delete it there (`pikibun mesh recovery --forget`). `pikibun mesh name "Ada"` gives you a name others see.

2. **Found a workspace**: `pikibun mesh create "My team"`.

3. **Open the app and make it yours.** On the host, `pikibun mesh enrol` shows a code that works once, for fifteen minutes. Paste it on the app's first screen. For Pikibun in a browser, the code is `pikibun mesh enrol --browser`, and the browser is yours for seven days. The Mac, Windows and Linux app can also start a host on the computer itself, under **Machines → This Mac**.

4. **Add a repository**: **Workspaces →** your workspace **→ Tools → Repositories and documents → Add repository**, or `pikibun mesh repository "My team" https://github.com/owner/name`. A private one needs a token, which your host keeps and no log holds:

   ```sh
   gh auth token | npx pikibun@latest mesh credential github.com
   ```

5. **Start a session**: in **Work**, describe the task, choose the workspace and your host under the box, and press Enter. Press **Open session** to watch the agent's commands and commits run in the transcript; press **Ask aside** instead of the arrow for a question that should change nothing.

To bring in a teammate, show them a code: **Workspaces → the workspace → People → Invite**, or `pikibun mesh invite "My team" --role collaborator`. It admits one person, once, within fifteen minutes, while your host or app stays open. They use it on their own host (`pikibun mesh join CODE`) or in their app. Or let people ask: each workspace is a network named by its ID, and with `pikibun mesh requests "My team" --open` (or **Network → Requests to join** on its page) anyone given its link (`pikibun mesh link "My team"`) asks to join with `pikibun mesh join LINK`, and you answer with `pikibun mesh admit` or **Who waits**. The name a request shows is one the asker chose, so it is marked as not verified: go by the start of their ID beside it, which they can tell you.

Each workspace's page in the app shows it as a network on its **Network** tab: its ID, its members' devices and which hosts answer, and, where you are an owner or admin, requests to join and turning a device off in the workspace or deleting it from it ([the design](design/mesh-networks.md)). On a host without the app, `pikibun mesh peers` and `pikibun mesh peer` do the same. To let them run sessions on your machine, share your host with the workspace: **Machines →** your host **→ Sharing**, or `pikibun mesh share "My team"`. To let their sessions reach a private repository with your token, lend it: `pikibun mesh lend "My team" github.com`.

Coming from a Pikibun server? See [Moving from a Pikibun server](local.md).
