# You and your devices

Pikibun has no accounts to sign in to. You are a set of devices: hosts, apps and browsers, each with a key of its own, and a log they sign that says which keys are yours ([how it works](how-it-works.md)).

## Becoming someone

- **A host** that is nobody's device makes you an identity the first time it starts, with itself as your first device (`pikibun connect`, see [Hosts](hosts.md#starting-one-and-whose-it-is)).
- **An app** on a phone, tablet or computer asks, on its first screen, for a code from one of your devices, or founds a new identity where you ask it to. A browser only enrols.

Whichever made the identity saved its **recovery code**. Write it down, then delete it there: `pikibun mesh recovery` and `pikibun mesh recovery --forget` on a host, or **You → Devices → Recovery code** in the app, which reminds you until you have. The code is made once and can't be changed. It outranks every device: with it you remove any of them, and make a new host yours when the others are lost (`pikibun mesh recover PERSON ADDRESS`, which asks for the code; `--recovery-code -` reads it from standard input and `--recovery-code-file FILE` from a file. A code typed after `--recovery-code` itself still works, with a warning, since it shows in the list of processes and your shell's history). Without it, nobody removes your oldest device.

## A backup of your identity

`pikibun mesh backup FILE` on a host writes one file, sealed with a passphrase you choose (twelve characters at least), that holds your ID, your recovery code, your log and your workspaces' logs. `pikibun mesh restore FILE` on a new host makes it one of your devices from that file alone, with no other device of yours running, and gives it your workspaces back. Whoever opens the file holds your recovery code, so keep it, and the passphrase, apart and off your computers; once you have one, `pikibun mesh recovery --forget` deletes the code where the host still keeps it. A backup made before stays good, since the code never changes ([how they work](design/mesh-backup.md)). Restore it with a current Pikibun: an older one may refuse a backup a newer one made ([which](backups.md#backups-restores-and-exports)).

In the app, **You → Devices → Backup** makes the same file: type the passphrase twice, and the recovery code if the device no longer keeps it. A browser downloads the file; a phone or a Mac hands it to the share sheet, to save in Files, a drive or a message; on Windows and Linux you choose where to save it; in a terminal it is written to the app's data folder, whose path the app shows, for you to copy elsewhere. An app that is nobody's device yet offers **Restore from a backup** on its first screen: choose the file, type its passphrase, and the app becomes one of your devices with your workspaces, with none of your other devices running ([in the app](design/mesh-preferences.md)). A browser isn't restored from a backup: enrol it with a code.

A backup also holds your theme, your language and the order of your workspaces, as below.

An [account service](self-hosting.md) can keep the file for you instead: `pikibun mesh account sign-in URL` (with GitHub, or `--username NAME`), then `pikibun mesh account backup`. On a new host, sign in the same way and run `pikibun mesh account restore`. The service can't open the backup: choose a passphrase that isn't your account's password ([how](design/mesh-account-backup.md)). Once a host of yours is signed in, the app's **You → Devices → Backup** keeps a backup there too, through that host.

## More devices

**You → Devices** lists your devices, and shows a code that enrols another as text, a link and a QR code; on a host, `pikibun mesh enrol` does. A code works once, for fifteen minutes, and only while the device that showed it stays open.

- An app or a host is enrolled until you remove it. A browser is enrolled for seven days by a code made for one (You → Devices → Enrol a browser in the app, or `pikibun mesh enrol --browser` on a host), and its key can't be copied out of it. A browser starts and uses sessions on your hosts, and keeps your notifications and preferences, but your hosts refuse it Git accounts and credentials, model keys, MCP servers and document accounts, a host's settings, the account service a host is signed in to (and the backup kept there), claims, skills and plugins, and former sessions: use the app or the host for those ([why](design/mesh-browser.md#what-else-limits-a-browsers-key-proposed)).
- A device removes the ones enrolled after it, and itself. The recovery code removes any.
- A removal reaches a host when it next hears of it; until then that host still answers the removed device ([what that means](design/mesh.md#what-it-doesnt-protect-against)).

## Your own pages

**You**, behind your picture at the top right (on a phone, at the foot), has a tab each for your **Profile**, your **Devices**, your **Accounts**, what your **Sessions** are given, and your **Preferences**. They hold:

- **Identity**: on the Profile tab, your **Name**, and the **Commit as** name and **Commit email** that commits in sessions you own are made with. All three are settings of your log, which everyone you share a workspace with reads. Without the last two you commit by your name, at an address that leads nowhere. New sessions pick up a change.
- **Environment**, on the Sessions tab: values your hosts give every session they start for you, one `NAME=value` a line, such as `APP_TEAM=platform`. Names start with `APP_`, and at most 32 are kept. It is one of your private preferences, so it isn't in your log, and another member's host never has it. It isn't for secrets: a session's commands read every value, so names with `TOKEN`, `SECRET`, `PASSWORD`, `PRIVATE_KEY` or `API_KEY` in them are refused. Keep secrets as Git accounts, model keys, MCP servers or documents, which your hosts use outside the sandbox.
- **Instructions**, also on the Sessions tab: your own AGENTS.md, which your hosts add after the workspace's own instructions to every session of yours, in every workspace, within a minute of a change. At most 8,000 characters. It is a private preference too: another member's session never gets it, and a session of yours on another member's host runs without it, since that host doesn't have it.
- **Your skills**, there too: skills and plugins of your own, which your hosts pass between them and write into every session of yours, in every workspace ([Hosts](hosts.md#skills-and-plugins)). Paste a `SKILL.md` to add one; a folder or a plugin is added with `pikibun mesh library add` on a host.
- **Models**, on the Accounts tab: your own keys for model providers, an API key or a Claude subscription's token, which your hosts keep and run your sessions on, and which you may lend to a workspace ([Hosts](hosts.md#your-own-model-keys)). They are in no log.
- **Git accounts**: the tokens your hosts keep for Git hosts, added and forgotten from any of your devices ([Hosts](hosts.md#tokens-for-git-hosts)). They are in no log.
- **Documents** and **Remote MCP servers**: the document accounts and the MCP servers you sign in to, which one of your hosts keeps the same way and makes each call with itself ([Hosts](hosts.md#mcp-servers-and-documents)).
- **Devices** and the **Recovery code**, as above.
- Your **ID**, which names you where your name doesn't, under **Profile → Advanced settings**.

**You → Preferences** switches between the Light, Dark, Pikibun and System themes, and chooses the language. Those two, the order of your workspaces, the ones you hide, your sessions' environment, your own instructions (You → Sessions), your hosts' defaults (Machines → Defaults), and the host, model and reasoning level you chatted with last are your **private preferences**: your own hosts pass them between your devices, so a theme chosen on your phone shows on your computer, and they go into your backup. Nobody else sees them, and they are in no log. A browser you enrolled sets them as your other devices do, your sessions' environment and instructions and your hosts' defaults included, and what it set stays on your hosts after the browser is removed, until you change it. A device with none of your hosts up keeps them until one is ([how](design/mesh-preferences.md#a-persons-private-preferences)).

## Signing in with GitHub or a password

Nothing you do in Pikibun needs it. [What is left of the Pikibun server](self-hosting.md) still signs people in with GitHub or a username and password, for an account that keeps the encrypted backup of your identity ([decision 13](design/mesh.md#decisions)), as above. A host signs in from the command line; no screen of the app signs in yet, and **You → Devices → Backup** shows where that will go.
