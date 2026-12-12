# A person's claims: which GitHub account is theirs

Status: built on the cut-over branch of [the mesh](mesh.md). Decision 5 says a GitHub login is a claim attached to
an identity, not the identity. This is that claim. What it changes for people is marked **Proposed**.

In the mesh a person is a log their devices sign, with an ID nobody can read a name from. Their co-members see the
name they chose, which anyone may choose. A Pikibun server showed who a member was on GitHub, because they had
signed in with it. With no sign-in, a person says which account is theirs, and shows it in a way others can check
without trusting them.

## What a claim is

A setting of the person's own log, `claim.github`: the account's login, its number, and the ID of **a public gist
of that account** which holds, on a line of its own:

```
pikibun-person:<the person's ID>
```

The log says "I am this account" and is signed by the person's devices. The gist says "this identity is me" and can
only have been written by whoever holds the account. Either alone proves nothing; the two together are what a
co-member's host checks. The account's number is kept beside its login so that a login given up and taken by
someone else isn't believed.

## Making one

`pikibun mesh claim github`, on a host that keeps a token for github.com ([credentials](mesh-credentials.md)): the
host asks GitHub who the token is, publishes the gist with it, and signs the setting. A token that may not make
gists is refused in words that say what to do: make the gist by hand and name it (`--gist ID`), which the host
reads and checks before it signs anything. `--remove` takes the setting away, and leaves the gist to be deleted on
GitHub.

From the app, `PUT /api/me/claims/github` asks one of the person's hosts to do the same, a trusted one first, and
`DELETE` signs the removal on the device itself.

## Checking one

A host reads the gist from GitHub's API and believes the claim when the gist is public, is owned by the account the
claim names (the same number, and the same login whatever its case), and has the line for that person's ID in a
file GitHub sent whole. It asks with its person's token for github.com where it keeps one, which only raises
GitHub's limit, and without one otherwise. A claim that held is believed for an hour, and one that didn't is tried
again five minutes later.

`pikibun mesh members` shows each member's account where the host confirmed it, and says so where it couldn't. The
app has no way of its own to ask GitHub ([it has no HTTP client](mesh-app-screens.md#one-door-and-a-table-behind-it)),
so its door asks one of its person's hosts (`own`, action `claims-check`) and shows a member's login only once a
host confirmed it; until then, and with no host up, it shows none. A person's own profile shows what their own log
says.

## Proposed

- **A claim is public to everyone the person shares a workspace with**, as their whole log is. It is also public on
  GitHub: the gist carries the person's ID, which by itself reaches nothing.
- **Nothing decides by a claim.** No role, offer or session reads it. It tells people who someone is and nothing
  more, which is what decision 5 asks: the identity is the log.
- **A host's own check is its own word.** Two members' hosts may disagree for an hour after a gist is deleted.
- **GitHub only.** The setting's name leaves room for others (`claim.<what>`), and none is built.

## What was checked

`tests/mesh-claims.test.ts`, against a stand-in for GitHub's API: the setting, strictly parsed; a gist that proves
a claim and the ones that don't (missing, another account's, a renamed account's, no owner, not public, the line
inside a sentence, another identity's line, a file GitHub cut short); a host publishing a claim, refusing without a
token and with one that can't make gists, taking a gist made by hand; a co-member's host checking it and
remembering the answer; a host refusing to check for another person's device; the command and the app's door.

## Not checked

- **GitHub itself**: no real gist was made or read.
- **GitHub's rate limit** on a host with no token, where a workspace has many members with claims.
