# You and your devices

Pikibun has no accounts to sign in to. You are a set of devices: hosts, apps and browsers, each with a key of its own, and a log they sign that says which keys are yours ([how it works](how-it-works.md)).

## Becoming someone

- **A host** that is nobody's device makes you an identity the first time it starts, with itself as your first device (`pikibun connect`, see [Hosts](hosts.md#starting-one-and-whose-it-is)).
- **An app** on a phone, tablet or computer asks, on its first screen, for a code from one of your devices, or founds a new identity where you ask it to. A browser only enrols.

Whichever made the identity saved its **recovery code**. Write it down, then delete it there: `pikibun mesh recovery` and `pikibun mesh recovery --forget` on a host, or **Settings → Profile → Recovery code** in the app, which reminds you until you have. The code is made once and can't be changed. It outranks every device: with it you remove any of them, and make a new host yours when the others are lost (`pikibun mesh recover PERSON ADDRESS --recovery-code CODE`). Without it, nobody removes your oldest device.

## More devices

**Settings → Profile → Devices** lists your devices, and shows a code that enrols another as text, a link and a QR code; on a host, `pikibun mesh enrol` does. A code works once, for fifteen minutes, and only while the device that showed it stays open.

- An app or a host is enrolled until you remove it. A browser is enrolled for seven days by a code made for one (`pikibun mesh enrol --browser` on a host), and its key can't be copied out of it.
- A device removes the ones enrolled after it, and itself. The recovery code removes any.
- A removal reaches a host when it next hears of it; until then that host still answers the removed device ([what that means](design/mesh.md#what-it-doesnt-protect-against)).

## Your profile

**Settings → Profile** holds:

- **Identity**: your **Display name**, and the **Git author name** and **Git author email** that commits in sessions you own are made with. All three are settings of your log, which everyone you share a workspace with reads. Without the last two you commit by your name, at an address that leads nowhere. New sessions pick up a change.
- **Git accounts**: the tokens your hosts keep for Git hosts, added and forgotten from any of your devices ([Hosts](hosts.md#tokens-for-git-hosts)). They are in no log.
- **Devices** and the **Recovery code**, as above.
- Your **ID**, which names you where your name doesn't.

Environment variables for your sessions, document accounts and MCP connections [aren't built](design/mesh.md#what-went-with-the-pikibun-server).

**Settings → Appearance** switches between the Light, Dark and System themes.

## Signing in with GitHub or a password

Nothing you do in Pikibun needs it. [What is left of the Pikibun server](self-hosting.md) still signs people in with GitHub or a username and password, for an account that is to keep an encrypted backup of your identity ([decision 13](design/mesh.md#decisions)). That backup isn't built, and no screen of the app signs in.
