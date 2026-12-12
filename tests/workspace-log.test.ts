import assert from "node:assert/strict";
import test from "node:test";
import { publicKeyOf } from "../packages/shared/src/identity.js";
import { settingLimits, type Vouching } from "../packages/shared/src/log-rules.js";
import { buildLogGraph, logLimits, LogTooLarge, operationId, parseOperation, signOperation, verifyOperation, type LogEntry, type LogOperation } from "../packages/shared/src/mesh-log.js";
import {
  judgeWorkspace, parseWorkspaceAction, resolveWorkspace, successorFounding, UnknownRules, workspaceLog, workspaceQuota, WORKSPACE_RULES,
  type MemberRole, type WorkspaceAction, type WorkspaceFounding,
} from "../packages/shared/src/workspace-log.js";
import { generator, padded, shuffle, UnsignedLog } from "./helpers/logs.js";

type Entry = LogEntry<WorkspaceAction>;

const [fay, olga, otto, ada, abe, max, mia, vic, eve] = ["fay", "olga", "otto", "ada", "abe", "max", "mia", "vic", "eve"].map(padded) as [string, string, string, string, string, string, string, string, string];
const laptop = padded("laptop");
const page = padded("page");
const nonce = "workspace-log-test-nonce";
const everyone: Vouching = (_person, device) => device === page ? "browser" : "device";
const noBrowsers: Vouching = (_person, device) => device === page ? "unknown" : "device";
const resolve = (log: string, entries: Iterable<Entry>) => resolveWorkspace(log, entries, everyone);

class Workspace {
  readonly #log = new UnsignedLog<WorkspaceAction>();

  get entries(): Entry[] { return this.#log.entries; }

  get log(): string { return this.#log.log; }

  static async found(founder = fay, more: Partial<WorkspaceFounding> = {}, author = founder): Promise<Workspace> {
    const workspace = new Workspace();
    await workspace.#log.add({ actor: author, device: laptop }, { type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce, name: "Team", founder, ...more }, []);
    return workspace;
  }

  heads(): string[] { return this.#log.heads(); }

  act(actor: string, action: WorkspaceAction, seen: string[] = this.heads(), device = laptop): Promise<string> { return this.#log.add({ actor, device }, action, seen); }

  role(actor: string, member: string, role: MemberRole, seen?: string[], device?: string): Promise<string> { return this.act(actor, { type: "role", member, role }, seen, device); }

  state() { return resolve(this.log, this.entries); }

  reason(id: string) { return this.state().refused.find(refusal => refusal.id === id)?.reason; }
}

test("a founding operation names the founder, who is the first owner, and may carry owners and members in their order", async () => {
  const plain = await Workspace.found();
  assert.deepEqual(plain.state(), {
    log: plain.log, rules: 1, name: "Team", founder: fay, owners: [fay], roles: { [fay]: "owner" }, unconfirmed: {}, grants: { [fay]: plain.log }, settings: {}, offers: [], successors: [],
    heads: [plain.log], waiting: [], refused: [],
  });
  const carried = await Workspace.found(fay, { owners: [olga, otto], roles: { [ada]: "admin", [max]: "member", [vic]: "viewer" } });
  assert.deepEqual(carried.state().owners, [fay, olga, otto]);
  assert.deepEqual(carried.state().roles, { [ada]: "admin", [fay]: "owner", [max]: "member", [olga]: "owner", [otto]: "owner", [vic]: "viewer" });

  const handed = await Workspace.found(olga, {}, fay);
  assert.deepEqual(handed.state().roles, { [olga]: "owner" }, "whoever signs a founding operation gets nothing by it: the founder it names does");

  const newer = await Workspace.found(fay, { rules: 3 });
  assert.throws(() => newer.state(), (error: unknown) => error instanceof UnknownRules && error.rules === 3);
  assert.throws(() => resolve(plain.log, []), /founding operation is missing/);
});

test("rules 2 limit what one member signs of offers and changes to their own role; owners' and admins' management has no limit, and rules 1 none at all", async () => {
  const offers = async (team: Workspace, actor: string, count: number, device = laptop) => {
    const ids: string[] = [];
    for (let at = 0; at < count; at++) ids.push(await team.act(actor, { type: "offer", name: "skill.notes", value: { at } }, undefined, device));
    return ids;
  };
  const team = await Workspace.found(fay, { rules: 2, roles: { [vic]: "viewer", [max]: "member", [ada]: "admin" } });
  const forged = await offers(team, vic, 3, page);
  const judged = () => judgeWorkspace(team.log, team.entries, noBrowsers);
  const made = await offers(team, vic, workspaceQuota.offers + 1);
  let now = judged();
  const refused = new Map(now.state.refused.map(refusal => [refusal.id, refusal.reason]));
  assert.ok(forged.every(id => refused.get(id) === "device"));
  assert.ok(made.slice(0, -1).every(id => now.counted.has(id)), "a key that isn't the member's uses none of their limit");
  assert.equal(refused.get(made.at(-1)!), "quota", "one offer past the limit is refused");
  assert.equal(now.state.rules, 2);

  const lowered: string[] = [];
  for (let at = 0; at <= workspaceQuota.ownRoles; at++) lowered.push(await team.role(max, max, at % 2 ? "viewer" : "member"));
  now = judged();
  assert.ok(lowered.slice(0, -1).every(id => now.counted.has(id)));
  assert.equal(now.state.refused.find(refusal => refusal.id === lowered.at(-1))?.reason, "quota", "nor can a member fill the log with changes to their own role");

  const managed: string[] = [];
  for (let at = 0; at < 2 * workspaceQuota.ownRoles; at++) managed.push(await team.role(ada, eve, at % 2 ? "viewer" : "member"));
  for (let at = 0; at < 3; at++) managed.push(await team.act(fay, { type: "name", name: `Team ${at}` }));
  managed.push(await team.role(fay, vic, "none"));
  now = judged();
  assert.ok(managed.every(id => now.counted.has(id)), "an owner or admin managing the workspace is never limited");
  assert.equal(now.state.roles[vic], undefined, "so an owner can always remove the member who filled their share");

  const older = await Workspace.found(fay, { roles: { [vic]: "viewer" } });
  const before = await offers(older, vic, workspaceQuota.offers + 1);
  assert.ok(before.every(id => judgeWorkspace(older.log, older.entries, everyone).counted.has(id)), "rules 1 judge exactly as before");
});

test("nobody changes an equal or a senior: owners appoint admins, admins manage the roles below theirs, and the founder is fixed", async () => {
  const team = await Workspace.found();
  await team.role(fay, olga, "owner");
  await team.role(fay, ada, "admin");
  await team.role(fay, abe, "admin");
  await team.role(ada, max, "member");
  await team.role(olga, otto, "owner");
  assert.deepEqual(team.state().owners, [fay, olga, otto], "an owner is below whoever appointed them, and older owners outrank newer ones");
  assert.deepEqual(team.state().roles, { [abe]: "admin", [ada]: "admin", [fay]: "owner", [max]: "member", [olga]: "owner", [otto]: "owner" });

  const refused: [string, string, MemberRole, string][] = [
    [max, mia, "member", "a member adds nobody"],
    [ada, mia, "admin", "an admin appoints no admin"],
    [ada, mia, "owner", "nor an owner"],
    [ada, abe, "member", "an admin doesn't change another admin"],
    [ada, abe, "none", "or remove one"],
    [ada, otto, "none", "or touch an owner"],
    [otto, olga, "admin", "an owner doesn't change one above"],
    [otto, olga, "none", "or remove one"],
    [eve, mia, "member", "a stranger changes nothing"],
    [eve, eve, "owner", "and claims nothing"],
    [max, max, "owner", "nobody raises themselves"],
  ];
  for (const [actor, member, role, why] of refused) assert.equal(team.reason(await team.role(actor, member, role)), "unauthorised", why);
  assert.equal(team.reason(await team.role(olga, fay, "admin")), "founder", "nobody changes the founder");
  assert.equal(team.reason(await team.role(fay, fay, "none")), "founder", "who can't leave either");
  assert.deepEqual(team.state().owners, [fay, olga, otto]);
  assert.equal(team.state().roles[abe], "admin");

  await team.role(olga, otto, "member");
  await team.role(fay, abe, "collaborator");
  await team.role(ada, abe, "viewer");
  await team.role(ada, max, "none");
  assert.deepEqual(team.state().roles, { [abe]: "viewer", [ada]: "admin", [fay]: "owner", [olga]: "owner", [otto]: "member" });
  assert.deepEqual(team.state().owners, [fay, olga]);
});

test("a change by a senior beats what its target did that the senior hadn't seen, and what depended on it goes too", async () => {
  const team = await Workspace.found(fay, { owners: [olga], roles: { [ada]: "admin" } });
  const seenAdd = await team.role(ada, max, "member");
  await team.role(fay, ada, "none");
  assert.equal(team.state().roles[max], "member", "what the remover had seen stands");

  const backdated = await team.role(ada, mia, "member", [seenAdd]);
  assert.equal(team.reason(backdated), "overridden", "signed as if before the removal, which never named it");
  const after = await team.role(ada, mia, "member");
  assert.equal(team.reason(after), "unauthorised", "and signed after it, by someone who is no longer an admin");
  assert.equal(team.state().roles[mia], undefined);

  const other = await Workspace.found(fay, { owners: [olga] });
  const start = other.heads();
  const appoint = await other.role(olga, ada, "admin");
  const added = await other.role(ada, max, "member");
  await other.role(max, max, "viewer");
  assert.equal(other.state().roles[max], "viewer");
  await other.role(fay, olga, "none", start);
  assert.deepEqual(other.state().roles, { [fay]: "owner" }, "the owner's appointment went with her, and so did everything that stood on it");
  assert.deepEqual(other.state().refused.map(refusal => [refusal.id, refusal.reason]), [[appoint, "overridden"], [added, "unauthorised"]]);
});

test("someone removed and added again keeps what they did after, never what they did alongside the removal", async () => {
  const team = await Workspace.found(fay, { roles: { [ada]: "admin" } });
  const start = team.heads();
  const alongside = await team.role(ada, max, "member", start);
  await team.role(fay, ada, "none", start);
  await team.role(fay, ada, "admin");
  const later = await team.role(ada, mia, "member");
  assert.equal(team.reason(alongside), "overridden");
  assert.equal(team.reason(later), undefined);
  assert.deepEqual(team.state().roles, { [ada]: "admin", [fay]: "owner", [mia]: "member" });

  const stale = await team.role(ada, vic, "viewer", [alongside]);
  assert.equal(team.reason(stale), "overridden", "the old removal still beats what is signed as if beside it");
});

test("of two changes made without knowledge of each other the more senior author's stands, whichever arrives first", async () => {
  const team = await Workspace.found(fay, { owners: [olga], roles: { [ada]: "admin", [abe]: "admin", [max]: "member" } });
  const start = team.heads();
  await team.role(olga, max, "none", start);
  await team.role(fay, max, "admin", start);
  assert.equal(team.state().roles[max], "admin", "the first owner's change stands over the second's");
  assert.deepEqual(resolve(team.log, [...team.entries].reverse()), team.state());

  const next = team.heads();
  await team.role(ada, vic, "collaborator", next);
  await team.role(abe, vic, "viewer", next);
  assert.equal(team.state().roles[vic], "viewer", "between equals the lower role stands");
  await team.role(fay, vic, "member", next);
  assert.equal(team.state().roles[vic], "member", "and an owner's stands over both");

  await team.role(ada, vic, "none");
  assert.equal(team.state().roles[vic], undefined, "a later change by someone who saw them replaces them, whoever made them");
});

test("a later change stands on the one it saw: an older change it never saw doesn't come back", async () => {
  const team = await Workspace.found(fay, { owners: [olga, otto] });
  const start = team.heads();
  const first = await team.role(fay, max, "admin", start);
  await team.role(olga, max, "owner", start);
  assert.equal(team.state().roles[max], "admin");
  await team.role(otto, max, "member", [first]);
  assert.equal(team.state().roles[max], "member", "the third owner changed what the first decided, and the second's lost to the first");
  assert.deepEqual(team.state().owners, [fay, olga, otto]);
});

test("two people never validly remove each other", async () => {
  const team = await Workspace.found(fay, { owners: [olga, otto], roles: { [ada]: "admin", [abe]: "admin" } });
  const start = team.heads();
  const adaFirst = await team.role(ada, abe, "none", start);
  const abeFirst = await team.role(abe, ada, "none", start);
  const junior = await team.role(otto, olga, "none", start);
  const senior = await team.role(olga, otto, "none", start);
  assert.deepEqual([adaFirst, abeFirst, junior].map(id => team.reason(id)), ["unauthorised", "unauthorised", "unauthorised"]);
  assert.equal(team.reason(senior), undefined);
  assert.deepEqual(team.state().owners, [fay, olga]);
  assert.deepEqual([team.state().roles[ada], team.state().roles[abe]], ["admin", "admin"]);

  await team.role(ada, ada, "viewer");
  await team.role(abe, abe, "viewer");
  const afterStepDown = [await team.role(ada, abe, "none", start), await team.role(abe, ada, "none", start), await team.role(abe, ada, "none")];
  assert.deepEqual(afterStepDown.map(id => team.reason(id)), ["unauthorised", "unauthorised", "unauthorised"], "stepping down doesn't put anyone within reach of a former equal");
});

test("anyone may step down or leave, which changes what they do at once but not who may change them until someone above confirms it", async () => {
  const team = await Workspace.found(fay, { owners: [olga], roles: { [ada]: "admin", [abe]: "admin", [max]: "member" } });
  const start = team.heads();
  const stepped = await team.role(ada, ada, "member");
  assert.equal(team.state().roles[ada], "member");
  assert.deepEqual(team.state().unconfirmed, { [ada]: "admin" });
  assert.equal(team.reason(await team.role(ada, mia, "member")), "unauthorised", "a member adds nobody");
  assert.equal(team.reason(await team.role(abe, ada, "none")), "unauthorised", "and to another admin she is still an admin");

  const seenByOwner = team.heads();
  const asBefore = await team.role(ada, mia, "member", start);
  assert.equal(team.reason(asBefore), undefined, "until an owner confirms it, her key still acts as an admin by signing as if before");
  assert.equal(team.state().roles[mia], "member");

  await team.role(olga, ada, "member", seenByOwner);
  assert.deepEqual(team.state().unconfirmed, {});
  assert.equal(team.reason(asBefore), "overridden", "the owner's confirmation never saw it");
  assert.equal(team.state().roles[mia], undefined);
  assert.equal(team.reason(await team.role(abe, ada, "viewer")), undefined, "and now an admin manages her like any member");

  await team.role(max, max, "none");
  await team.role(olga, olga, "admin");
  assert.deepEqual(team.state().roles, { [abe]: "admin", [ada]: "viewer", [fay]: "owner", [olga]: "admin" });
  assert.deepEqual(team.state().unconfirmed, { [max]: "member", [olga]: "owner" });
  assert.deepEqual(team.state().owners, [fay]);
  assert.equal(team.reason(stepped), undefined);

  await team.role(fay, max, "collaborator");
  assert.equal(team.state().roles[max], "collaborator", "someone who left is added again by a change that saw them leave");

  const unseen = await Workspace.found(fay, { roles: { [ada]: "admin" } });
  const first = unseen.heads();
  const lowered = await unseen.role(mia, mia, "collaborator", first);
  await unseen.role(ada, mia, "viewer", [lowered]);
  await unseen.role(fay, mia, "owner", first);
  assert.equal(unseen.state().roles[mia], "collaborator", "a step-down stands until the change that decides the role is one that saw it: the admin's saw it and lost to the owner's, which hadn't");
  assert.deepEqual(unseen.state().unconfirmed, { [mia]: "owner" });
  assert.equal(unseen.reason(await unseen.role(mia, vic, "member")), "unauthorised");
  const promoted = await Workspace.found(fay, { roles: { [ada]: "admin" } });
  const base = promoted.heads();
  await promoted.role(ada, ada, "none", base);
  await promoted.role(fay, ada, "owner", base);
  assert.equal(promoted.state().roles[ada], undefined, "but one that hadn't seen it leaves them out: nobody is kept in against their word");
});

test("an appointed owner never outranks whoever appointed them, even one appointed by a change signed as if long ago", async () => {
  const team = await Workspace.found(fay, { owners: [olga] });
  const start = team.heads();
  await team.act(fay, { type: "name", name: "Older" });
  await team.role(fay, otto, "owner");
  await team.role(fay, ada, "owner");
  const early = await team.role(olga, max, "owner", start);
  assert.equal(team.reason(early), undefined);
  assert.deepEqual(team.state().owners, [fay, olga, max, otto, ada], "at best right below their appointer, above owners appointed since");
  assert.equal(team.reason(await team.role(max, olga, "none")), "unauthorised");
  assert.equal(team.reason(await team.role(max, otto, "none")), undefined);
  await team.role(fay, max, "none");
  assert.deepEqual(team.state().owners, [fay, olga, ada]);
});

test("owners and admins name the workspace, and the more senior name stands between two given at once", async () => {
  const team = await Workspace.found(fay, { roles: { [ada]: "admin", [max]: "member" } });
  const start = team.heads();
  assert.equal(team.reason(await team.act(max, { type: "name", name: "Mine" })), "unauthorised");
  await team.act(ada, { type: "name", name: "Ada's" }, start);
  assert.equal(team.state().name, "Ada's");
  await team.act(fay, { type: "name", name: "Fay's" }, start);
  assert.equal(team.state().name, "Fay's");
  await team.act(ada, { type: "name", name: "Ours" });
  assert.equal(team.state().name, "Ours");
});

test("the first owner hands the workspace over by founding its successor, where the former founder's key holds only what the new one gives", async () => {
  const team = await Workspace.found(fay, { owners: [olga], roles: { [ada]: "admin", [max]: "member" } });
  await team.act(ada, { type: "name", name: "Renamed" });
  assert.throws(() => successorFounding(team.state(), { founder: eve, nonce }), /one of its members/);
  const founding = successorFounding(team.state(), { founder: ada, nonce });
  assert.deepEqual(founding, {
    type: "found", kind: "workspace", rules: 1, nonce, name: "Renamed", founder: ada, owners: [olga], roles: { [fay]: "admin", [max]: "member" },
    predecessor: { log: team.log, heads: team.heads() },
  });
  assert.deepEqual(parseWorkspaceAction(founding, true), founding);

  const successor = await Workspace.found(ada, founding, fay);
  assert.deepEqual(successor.state().owners, [ada, olga]);
  assert.deepEqual(successor.state().roles, { [ada]: "owner", [fay]: "admin", [max]: "member", [olga]: "owner" });
  assert.deepEqual(successor.state().predecessor, founding.predecessor);
  assert.equal(successor.reason(await successor.role(fay, ada, "none")), "founder", "the former founder can't touch the new one");
  assert.equal(successor.reason(await successor.act(fay, { type: "succeed", successor: team.log })), "unauthorised");
  await successor.role(ada, fay, "none");
  assert.equal(successor.state().roles[fay], undefined, "and is removed like anyone else");

  assert.equal(team.reason(await team.act(olga, { type: "succeed", successor: successor.log })), "unauthorised", "only the founder names a successor");
  await team.act(fay, { type: "succeed", successor: successor.log });
  assert.deepEqual(team.state().successors, [successor.log]);
  const rival = await Workspace.found(olga, successorFounding(team.state(), { founder: olga, nonce: `${nonce}-rival`, former: "none" }), fay);
  await team.act(fay, { type: "succeed", successor: rival.log }, [team.log]);
  assert.deepEqual(team.state().successors, [successor.log, rival.log].sort(), "two successors are both listed: which to follow isn't the log's to say");
  assert.deepEqual(rival.state().roles, { [ada]: "admin", [max]: "member", [olga]: "owner" });

  assert.deepEqual(successorFounding(team.state(), { founder: ada, nonce, former: "owner" }).owners, [fay, olga]);
  assert.deepEqual(successorFounding(team.state(), { founder: fay, nonce }).roles, { [ada]: "admin", [max]: "member" }, "a founder can also hand it to themselves, to start a shorter log");
});

test("the state is the same whatever order operations arrive in, and operations whose past is missing wait", async () => {
  const team = await Workspace.found(fay, { owners: [olga], roles: { [ada]: "admin" } });
  const start = team.heads();
  await team.role(ada, max, "member", start);
  await team.role(olga, ada, "member", start);
  const third = await team.role(fay, mia, "admin", start);
  await team.role(mia, vic, "viewer");
  await team.act(fay, { type: "name", name: "Merged" });
  const expected = team.state();
  for (let round = 0; round < 20; round++) {
    const shuffled = shuffle(team.entries);
    assert.deepEqual(resolve(team.log, [...shuffled, ...shuffled]), expected);
  }
  const without = team.entries.filter(entry => entry.id !== third);
  const partial = resolve(team.log, without);
  assert.equal(partial.waiting.length, 2, "what named the missing operation waits, and so does what named that");
  assert.equal(partial.roles[mia], undefined);
  assert.equal(partial.name, "Team");

  const foreign = await Workspace.found(olga);
  const stray = await foreign.role(olga, max, "admin");
  assert.deepEqual(resolve(team.log, [...team.entries, ...foreign.entries]).waiting, [foreign.log, stray].sort(), "another log's operations are never this one's");
  assert.deepEqual({ ...resolve(team.log, [...team.entries, ...foreign.entries]), waiting: [] }, expected);
});

test("a browser's key counts for less than its person's role: it changes no owner or admin, hands nothing over, sets no reserved key, and ranks as an admin's", async () => {
  const team = await Workspace.found(fay, { owners: [olga], roles: { [ada]: "admin", [abe]: "admin", [max]: "member", [vic]: "viewer" } });
  const start = team.heads();
  const refused: [string, WorkspaceAction, string][] = [
    [fay, { type: "role", member: mia, role: "admin" }, "a browser appoints no admin"],
    [fay, { type: "role", member: mia, role: "owner" }, "nor an owner"],
    [fay, { type: "role", member: ada, role: "none" }, "it removes no admin"],
    [fay, { type: "role", member: ada, role: "member" }, "or changes one"],
    [fay, { type: "role", member: olga, role: "none" }, "or an owner"],
    [fay, { type: "setting", key: "reserved.plan", value: "mine" }, "it sets no reserved key"],
    [fay, { type: "succeed", successor: padded("successor") }, "and hands the workspace to nobody"],
    [olga, { type: "role", member: abe, role: "viewer" }, "whichever owner's browser it is"],
  ];
  for (const [actor, action, why] of refused) assert.equal(team.reason(await team.act(actor, action, start, page)), "browser", why);
  assert.equal(team.reason(await team.role(ada, abe, "none", start, page)), "unauthorised", "what its person may not do either is refused as before");
  assert.equal(team.reason(await team.role(max, mia, "member", start, page)), "unauthorised");
  assert.deepEqual(team.state().owners, [fay, olga]);
  assert.deepEqual(team.state().roles, { [abe]: "admin", [ada]: "admin", [fay]: "owner", [max]: "member", [olga]: "owner", [vic]: "viewer" });
  assert.deepEqual([team.state().settings, team.state().successors], [{}, []]);

  const allowed = [
    await team.role(fay, mia, "member", start, page), await team.role(olga, vic, "collaborator", start, page), await team.role(ada, max, "viewer", start, page),
    await team.act(fay, { type: "name", name: "From a browser" }, start, page), await team.act(ada, { type: "setting", key: "theme", value: "dark" }, start, page),
  ];
  assert.deepEqual(allowed.map(id => team.reason(id)), [undefined, undefined, undefined, undefined, undefined], "a member added or changed, a name and a setting are what is left");
  assert.deepEqual(team.state().roles, { [abe]: "admin", [ada]: "admin", [fay]: "owner", [max]: "viewer", [mia]: "member", [olga]: "owner", [vic]: "collaborator" });
  assert.deepEqual([team.state().name, team.state().settings], ["From a browser", { theme: "dark" }]);

  const merged = team.heads();
  await team.role(olga, olga, "member", merged, page);
  await team.role(ada, ada, "none", merged, page);
  await team.role(max, max, "none", merged, page);
  assert.deepEqual([team.state().roles[olga], team.state().roles[ada], team.state().roles[max]], ["owner", "admin", undefined], "an owner or an admin doesn't step down or leave from a browser, and a member does");
  assert.deepEqual(team.state().unconfirmed, { [max]: "viewer" });
  assert.deepEqual(team.state().owners, [fay, olga]);
  await team.role(fay, ada, "member", merged);
  assert.equal(team.state().roles[ada], undefined, "once an owner made her a member without having seen it, what her browser signed is a member's leaving");

  const contested = await Workspace.found(fay, { owners: [olga], roles: { [ada]: "admin", [max]: "member" } });
  const base = contested.heads();
  await contested.role(fay, max, "collaborator", base, page);
  assert.equal(contested.state().roles[max], "collaborator");
  await contested.role(ada, max, "viewer", base);
  assert.equal(contested.state().roles[max], "viewer", "against an admin's change made alongside, the first owner's browser is an equal: the lower role stands");
  await contested.act(fay, { type: "name", name: "The first owner's browser's" }, base, page);
  await contested.act(olga, { type: "name", name: "The second owner's" }, base);
  assert.equal(contested.state().name, "The second owner's", "and any owner's own device stands over it");
  await contested.role(olga, max, "member", base);
  assert.equal(contested.state().roles[max], "member");
  assert.deepEqual(resolve(contested.log, [...contested.entries].reverse()), contested.state());
  assert.deepEqual(resolve(team.log, shuffle(team.entries)), team.state());

  const kept: Vouching = (_person, device) => device === page ? { kept: [allowed[0]!], browser: true } : "device";
  const after = resolveWorkspace(team.log, team.entries, kept);
  assert.equal(after.roles[mia], "member", "a removed browser's operations count where its removal kept them");
  assert.equal(after.refused.find(refusal => refusal.id === allowed[1])?.reason, "device");
  const once: Vouching = (_person, device) => device === page ? { kept: team.heads(), browser: true } : "device";
  assert.deepEqual(resolveWorkspace(team.log, team.entries, once), team.state(), "and are a browser's still");
  assert.deepEqual(resolveWorkspace(team.log, team.entries, noBrowsers).owners, team.state().owners);
});

test("a member offers something to the workspace under a name of their own, and an owner or admin answers that offer", async () => {
  const team = await Workspace.found(fay, { roles: { [ada]: "admin", [max]: "member", [vic]: "viewer" } });
  const host = await team.act(max, { type: "offer", name: "host.one", value: { device: laptop } });
  assert.deepEqual(team.state().offers, [{ id: host, member: max, name: "host.one", value: { device: laptop } }], "an offer stands unanswered until someone who manages the workspace answers it");
  assert.equal(team.reason(await team.act(eve, { type: "offer", name: "host.one", value: 1 })), "unauthorised", "someone who isn't a member offers nothing");
  assert.equal(team.reason(await team.act(max, { type: "answer", offer: host, value: "accepted" })), "unauthorised", "a member doesn't answer an offer, their own included");
  assert.equal(team.reason(await team.act(vic, { type: "answer", offer: host, value: "accepted" })), "unauthorised");
  const viewers = await team.act(vic, { type: "offer", name: "host.one", value: { device: page } });
  assert.deepEqual(team.state().offers.map(offer => [offer.member, offer.name, offer.id]), [[max, "host.one", host], [vic, "host.one", viewers]], "a name is its member's own: two members' offers under one name are two offers");

  await team.act(ada, { type: "answer", offer: host, value: "accepted" });
  assert.deepEqual(team.state().offers[0], { id: host, member: max, name: "host.one", value: { device: laptop }, answer: "accepted", by: ada });
  await team.act(fay, { type: "answer", offer: host, value: "disabled" });
  assert.deepEqual([team.state().offers[0]!.answer, team.state().offers[0]!.by], ["disabled", fay], "the latest answer stands");
  await team.act(ada, { type: "answer", offer: host, value: null });
  assert.equal(team.state().offers[0]!.answer, undefined, "and an answer can be taken back");
  await team.act(ada, { type: "answer", offer: host, value: "accepted" });

  const changed = await team.act(max, { type: "offer", name: "host.one", value: { device: page } });
  assert.deepEqual(team.state().offers[0], { id: changed, member: max, name: "host.one", value: { device: page } }, "an answer is for the offer as it was: one that changed is unanswered again");
  await team.act(max, { type: "offer", name: "host.one", value: null });
  assert.deepEqual(team.state().offers.map(offer => offer.member), [vic], "an offer of null withdraws it");
  await team.act(ada, { type: "answer", offer: team.log, value: "accepted" });
  await team.act(ada, { type: "answer", offer: padded("nothing"), value: "accepted" });
  assert.equal(team.state().offers.length, 1, "an answer that names no offer answers nothing");
  assert.deepEqual(team.state().refused.map(refusal => refusal.reason), ["unauthorised", "unauthorised", "unauthorised"]);
});

test("of two answers given without knowledge of each other the more senior author's stands, and an offer leaves with its member", async () => {
  const team = await Workspace.found(fay, { owners: [olga], roles: { [ada]: "admin", [max]: "member" } });
  const offer = await team.act(max, { type: "offer", name: "credential.git", value: { host: "github.com" } });
  const start = team.heads();
  await team.act(ada, { type: "answer", offer, value: "accepted" }, start);
  await team.act(olga, { type: "answer", offer, value: "disallowed" }, start);
  assert.deepEqual([team.state().offers[0]!.answer, team.state().offers[0]!.by], ["disallowed", olga]);
  await team.act(ada, { type: "answer", offer, value: "accepted" });
  assert.deepEqual([team.state().offers[0]!.answer, team.state().offers[0]!.by], ["accepted", ada], "an answer that saw the other one replaces it, whoever gave it");

  const before = team.heads();
  await team.role(ada, max, "none", before);
  const unseen = await team.act(max, { type: "offer", name: "skill.notes", value: "text" }, before);
  assert.equal(team.reason(unseen), "overridden", "what a member offered without having seen their removal doesn't count");
  assert.deepEqual(team.state().offers, [], "and a removed member's offers are no longer the workspace's");
  await team.role(ada, max, "viewer");
  assert.deepEqual(team.state().offers.map(item => [item.id, item.answer]), [[offer, "accepted"]], "someone admitted again has the offers they had, answered as they were");
});

test("a workspace handed over keeps its members' offers and their answers, which are answered again by the ID they had", async () => {
  const team = await Workspace.found(fay, { roles: { [ada]: "admin", [max]: "member", [mia]: "member" } });
  const host = await team.act(max, { type: "offer", name: "host.one", value: { device: laptop } });
  const skill = await team.act(mia, { type: "offer", name: "skill.notes", value: "text" });
  await team.act(ada, { type: "answer", offer: host, value: "accepted" });
  const founding = successorFounding(team.state(), { founder: ada, nonce });
  assert.deepEqual(founding.offers, [
    { id: host, member: max, name: "host.one", value: { device: laptop }, answer: "accepted", by: ada }, { id: skill, member: mia, name: "skill.notes", value: "text" },
  ]);
  assert.deepEqual(parseWorkspaceAction(JSON.parse(JSON.stringify(founding)), true), founding);
  const next = await Workspace.found(ada, founding);
  assert.deepEqual(next.state().offers, founding.offers);
  await next.act(ada, { type: "answer", offer: skill, value: "disabled" });
  await next.act(fay, { type: "answer", offer: host, value: "disallowed" });
  assert.deepEqual(next.state().offers.map(offer => [offer.id, offer.answer, offer.by]), [[host, "disallowed", fay], [skill, "disabled", ada]]);
  const again = await next.act(max, { type: "offer", name: "host.one", value: { device: page } });
  assert.deepEqual(next.state().offers[0], { id: again, member: max, name: "host.one", value: { device: page } }, "an offer made again in the successor replaces the one it carried");

  const left = successorFounding(team.state(), { founder: max, nonce, former: "none" });
  assert.deepEqual(left.offers?.map(offer => offer.member), [max, mia]);
  await team.role(fay, mia, "none");
  assert.deepEqual(successorFounding(team.state(), { founder: ada, nonce }).offers?.map(offer => offer.member), [max], "someone who is no longer a member carries no offer over");

  for (const [offers, why] of [
    [[{ id: host, member: max, name: "host.one", value: null }], "an offer of nothing"],
    [[{ id: host, member: max, name: "Host", value: 1 }], "a name that isn't a key"],
    [[{ id: host, member: max, name: "host.one", value: 1 }, { id: skill, member: max, name: "host.one", value: 2 }], "one name twice for one member"],
    [[{ id: host, member: max, name: "host.one", value: 1 }, { id: host, member: mia, name: "host.one", value: 2 }], "one ID twice"],
    [[{ id: host, member: max, name: "host.one", value: 1, by: ada }], "an answerer without an answer"],
    [[{ id: host, member: max, name: "host.one", value: 1, answer: "yes" }], "an answer that isn't one"],
    [Array.from({ length: 257 }, (_, place) => ({ id: host, member: max, name: `host.n${place}`, value: 1 })), "more than 256"],
  ] as const) {
    assert.throws(() => parseWorkspaceAction({ type: "found", kind: "workspace", rules: 1, nonce, name: "Team", founder: fay, offers }, true), /Invalid workspace operation/, why);
  }
  for (const action of [{ type: "offer", name: "Host", value: 1 }, { type: "offer", name: "host.one" }, { type: "answer", offer: "short", value: "accepted" }, { type: "answer", offer: host, value: "yes" },
    { type: "answer", offer: host }, { type: "offer", name: "host.one", value: "x".repeat(settingLimits.valueBytes) }]) {
    assert.throws(() => parseWorkspaceAction(action, false), /Invalid workspace operation/);
  }
});

async function randomWorkspace(seed: number, size: number): Promise<Workspace> {
  const random = generator(seed);
  const devices = generator(seed + 0x5bd1e995);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const people = [fay, olga, otto, ada, abe, max, mia, vic, eve];
  const contested = seed % 3 === 0;
  const roles: MemberRole[] = contested ? ["owner", "owner", "admin", "member", "none"] : ["owner", "admin", "admin", "collaborator", "member", "viewer", "none", "none"];
  const team = await Workspace.found(fay, random() < 0.5 ? { owners: [olga], roles: { [ada]: "admin", [max]: "member" } } : { roles: { [ada]: "admin", [abe]: "admin" } });
  for (let step = 0; step < size; step++) {
    const known = team.entries.map(entry => entry.id);
    const seen = random() < (contested ? 0.35 : 0.55) ? team.heads() : [...new Set(Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(known)))];
    const now = team.state().roles;
    const managers = people.filter(member => now[member] === "owner" || now[member] === "admin");
    const actor = random() < 0.7 ? pick(managers) : pick(people);
    const roll = random();
    const device = seed % 4 && devices() < 0.3 ? page : laptop;
    if (roll < 0.05) await team.act(actor, { type: "name", name: `Name ${step}` }, seen, device);
    else if (roll < 0.07) await team.act(actor, { type: "setting", key: pick(["theme", "reserved.plan"]), value: step % 5 ? step : null }, seen, device);
    else if (roll < 0.1) await team.act(actor, { type: "succeed", successor: pick(known) }, seen, device);
    else if (roll < 0.17) await team.act(pick(people), { type: "offer", name: pick(["host.one", "skill.notes"]), value: step % 6 ? { step } : null }, seen, device);
    else if (roll < 0.22) await team.act(actor, { type: "answer", offer: pick(known), value: pick(["accepted", "disabled", "disallowed", null]) }, seen, device);
    else await team.role(actor, roll < (contested ? 0.4 : 0.25) ? actor : pick(people.slice(0, -1)), pick(roles), seen, device);
  }
  return team;
}

test("random logs settle in one pass, whatever order they arrive in, and keep the rules' promises", { timeout: 300_000 }, async () => {
  let refusedSomewhere = 0;
  let overriddenSomewhere = 0;
  let offeredSomewhere = 0;
  let answeredSomewhere = 0;
  let browserSomewhere = 0;
  let browserCounted = 0;
  const managing = (roles: Record<string, string>) => Object.entries(roles).filter(([, role]) => role === "owner" || role === "admin").sort(([left], [right]) => (left < right ? -1 : 1));
  const reserved = (settings: Record<string, unknown>) => Object.entries(settings).filter(([key]) => key.startsWith("reserved."));
  const seeds = Number(process.env.WORKSPACE_LOG_SEEDS ?? 300);
  const longest = Number(process.env.WORKSPACE_LOG_SIZE ?? 60);
  for (let seed = 1; seed <= seeds; seed++) {
    const team = await randomWorkspace(seed, 20 + (seed % longest));
    const judged = judgeWorkspace(team.log, team.entries, everyone);
    const { state } = judged;
    for (const offer of state.offers) {
      assert.ok(state.roles[offer.member], `seed ${seed}: an offer listed is a member's`);
      assert.ok(offer.value !== null && (offer.answer === undefined) === (offer.by === undefined), `seed ${seed}: an offer listed has a value, and an answer has its author`);
      offeredSomewhere += 1;
      if (offer.answer) answeredSomewhere += 1;
    }
    assert.equal(judged.revisions, 0, `seed ${seed}: a verdict changed once every operation was judged`);
    assert.deepEqual(resolve(team.log, [...team.entries].reverse()), state, `seed ${seed}: reversed`);
    assert.deepEqual(resolve(team.log, shuffle(team.entries, generator(seed * 7919))), state, `seed ${seed}: shuffled`);

    assert.equal(state.owners[0], fay, `seed ${seed}: the founder is the first owner`);
    assert.deepEqual([...state.owners].sort(), Object.keys(state.roles).filter(member => state.roles[member] === "owner").sort(), `seed ${seed}: owners`);
    assert.equal(state.roles[eve], undefined, `seed ${seed}: nobody added the stranger, so nothing of theirs counts`);
    assert.ok(state.refused.every(refusal => refusal.reason !== "unsettled" && refusal.reason !== "malformed"), `seed ${seed}`);
    if (state.refused.length) refusedSomewhere++;
    if (state.refused.some(refusal => refusal.reason === "overridden")) overriddenSomewhere++;
    if (state.refused.some(refusal => refusal.reason === "browser")) browserSomewhere++;
    if (team.entries.some(entry => entry.operation.device === page && judged.counted.has(entry.id))) browserCounted++;

    const without = resolveWorkspace(team.log, team.entries, noBrowsers);
    assert.deepEqual(state.owners, without.owners, `seed ${seed}: the owners and their order are what they would be had no browser signed anything`);
    assert.deepEqual(managing(state.roles), managing(without.roles), `seed ${seed}: and so are the admins`);
    assert.deepEqual(managing(state.unconfirmed), managing(without.unconfirmed), `seed ${seed}: no owner or admin stepped down from a browser`);
    assert.deepEqual([reserved(state.settings), state.successors], [reserved(without.settings), without.successors], `seed ${seed}: reserved keys and successors`);

    const graph = buildLogGraph(team.log, team.entries);
    const author = (id: string) => team.entries.find(entry => entry.id === id)!.operation.actor ?? "";
    assert.equal(state.grants[fay], team.log, `seed ${seed}: a counted change to the founder`);
    for (const [member, grant] of Object.entries(state.grants)) {
      assert.ok(judged.counted.has(grant), `seed ${seed}: ${member}'s role comes from an operation that doesn't count`);
      const other = state.grants[author(grant)];
      if (grant === team.log || other === undefined || other === team.log || author(other) !== member) continue;
      assert.ok(!graph.concurrent(graph.index(grant)!, graph.index(other)!), `seed ${seed}: ${grant} and ${other} decide each other's authors, neither having seen the other`);
    }
  }
  assert.ok(refusedSomewhere > seeds * 0.9 && overriddenSomewhere > seeds * 0.3 && browserSomewhere > seeds * 0.3 && browserCounted > seeds * 0.3,
    `of ${seeds} random logs, ${refusedSomewhere} refuse something, ${overriddenSomewhere} override something, ${browserSomewhere} refuse a browser what its person may do and ${browserCounted} count something a browser signed`);
  assert.ok(offeredSomewhere > seeds * 0.5 && answeredSomewhere > 0, `the ${seeds} random logs end with ${offeredSomewhere} offers, ${answeredSomewhere} of them answered`);
});

test("owners and admins keep the workspace's settings, a key at a time, and a reserved key is an owner's", async () => {
  const team = await Workspace.found(fay, { owners: [olga], roles: { [ada]: "admin", [max]: "member" }, settings: { "sessions.preset": "balanced" } });
  const start = team.heads();
  assert.deepEqual(team.state().settings, { "sessions.preset": "balanced" }, "a founding operation can carry settings");
  assert.equal(team.reason(await team.act(max, { type: "setting", key: "sessions.preset", value: "open" }, start)), "unauthorised");
  await team.act(ada, { type: "setting", key: "sessions.preset", value: "locked" }, start);
  const network = await team.act(ada, { type: "setting", key: "network", value: { allow: ["example.com"], strict: true } }, start);
  assert.deepEqual(team.state().settings, { network: { allow: ["example.com"], strict: true }, "sessions.preset": "locked" });
  await team.act(olga, { type: "setting", key: "sessions.preset", value: "open" }, start);
  assert.equal(team.state().settings["sessions.preset"], "open", "of two values given without knowledge of each other the more senior author's stands");
  assert.deepEqual(resolve(team.log, [...team.entries].reverse()), team.state());

  assert.equal(team.reason(await team.act(ada, { type: "setting", key: "reserved.database", value: "mine" })), "unauthorised", "an admin doesn't set a reserved key");
  await team.act(olga, { type: "setting", key: "reserved.database", value: { tls: "require" } });
  await team.act(ada, { type: "setting", key: "sessions.preset", value: null });
  assert.deepEqual(team.state().settings, { network: { allow: ["example.com"], strict: true }, "reserved.database": { tls: "require" } }, "null takes a key away");
  assert.deepEqual(successorFounding(team.state(), { founder: fay, nonce }).settings, team.state().settings, "a successor starts with them");

  await team.role(fay, ada, "none", [network]);
  assert.deepEqual(team.state().settings, { network: { allow: ["example.com"], strict: true }, "reserved.database": { tls: "require" }, "sessions.preset": "open" },
    "what an admin set that her removal hadn't seen goes with her, and the value it replaced is back");
});

test("an operation is canonical, signed by the device key it names, and named by its hash", async () => {
  const pair = async () => {
    const keys = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
    return { privateKey: keys.privateKey, publicKey: await publicKeyOf(keys.publicKey) };
  };
  const [device, stranger] = [await pair(), await pair()];
  const at = "2026-11-30T00:00:00.000Z";
  const founding: LogOperation<WorkspaceAction> = {
    actor: fay, device: device.publicKey, seen: [], at,
    action: { type: "found", kind: "workspace", rules: 1, nonce, name: "Signed", founder: fay },
  };
  const first = await signOperation(device.privateKey, founding, workspaceLog);
  assert.match(first.id, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(first.id, await operationId(first.operation));
  assert.deepEqual(await verifyOperation(JSON.parse(JSON.stringify(first)), workspaceLog), first);
  const reordered = { signature: first.signature, operation: Object.fromEntries(Object.entries(first.operation).reverse()) };
  assert.equal((await verifyOperation(reordered, workspaceLog)).id, first.id, "the order of its fields isn't part of it");

  const second = await signOperation(device.privateKey, { log: first.id, actor: fay, device: device.publicKey, seen: [first.id], at, action: { type: "name", name: "Renamed" } }, workspaceLog);
  assert.equal(resolve(first.id, [await verifyOperation(second, workspaceLog), first]).name, "Renamed");

  await assert.rejects(verifyOperation({ ...first, operation: { ...first.operation, at: "2026-11-30T00:00:01.000Z" } }, workspaceLog), /Invalid signature/);
  await assert.rejects(verifyOperation({ ...first, operation: { ...first.operation, actor: olga } }, workspaceLog), /Invalid signature/, "who it acts for is signed too");
  await assert.rejects(verifyOperation({ ...first, operation: { ...first.operation, device: stranger.publicKey } }, workspaceLog), /Invalid signature/);
  await assert.rejects(verifyOperation({ ...first, id: second.id }, workspaceLog), /Invalid operation/);
  await assert.rejects(signOperation(stranger.privateKey, founding, workspaceLog), /names another device/);

  const valid = second.operation;
  const deep = Array.from({ length: settingLimits.depth + 1 }).reduce<unknown>(inner => [inner], 1);
  const invalid: unknown[] = [
    null, [], { ...valid, extra: 1 }, { ...valid, actor: "short" }, { ...valid, actor: undefined }, { ...valid, device: "short" }, { ...valid, device: { key: device.publicKey } },
    { ...valid, at: "yesterday" }, { ...valid, seen: [] }, { ...valid, log: undefined },
    { ...valid, seen: [first.id, first.id] }, { ...valid, seen: [second.id, first.id].sort().reverse() }, { ...valid, seen: Array.from({ length: logLimits.seen + 1 }, () => first.id) },
    { ...founding, seen: [first.id] }, { ...founding, action: valid.action }, { ...valid, action: founding.action }, { ...valid, action: { type: "name", name: " " } },
    { ...valid, action: { type: "name", name: "x".repeat(101) } }, { ...valid, action: { type: "role", member: olga, role: "boss" } },
    { ...valid, action: { type: "role", member: "short", role: "admin" } }, { ...valid, action: { type: "succeed", successor: "short" } },
    { ...valid, action: { type: "vote", member: olga } }, { ...valid, action: { type: "name", name: "x", more: true } },
    { ...valid, action: { type: "setting", key: "Theme", value: 1 } }, { ...valid, action: { type: "setting", key: "theme" } }, { ...valid, action: { type: "setting", key: "a..b", value: 1 } },
    { ...valid, action: { type: "setting", key: "theme", value: "x".repeat(settingLimits.valueBytes) } }, { ...valid, action: { type: "setting", key: "theme", value: deep } },
    { ...valid, action: { type: "setting", key: "theme", value: Number.NaN } }, { ...valid, action: { type: "setting", key: "x".repeat(settingLimits.key + 1), value: 1 } },
    { ...founding, action: { ...founding.action, rules: 0 } }, { ...founding, action: { ...founding.action, nonce: "short" } },
    { ...founding, action: { ...founding.action, owners: [fay] } }, { ...founding, action: { ...founding.action, owners: [olga, olga] } },
    { ...founding, action: { ...founding.action, owners: [olga], roles: { [olga]: "admin" } } },
    { ...founding, action: { ...founding.action, roles: { [olga]: "owner" } } }, { ...founding, action: { ...founding.action, kind: "user" } },
    { ...founding, action: { ...founding.action, settings: { theme: null } } }, { ...founding, action: { ...founding.action, settings: [] } },
    { ...founding, action: { ...founding.action, predecessor: { log: first.id, heads: [] } } }, { ...founding, action: { ...founding.action, predecessor: { log: first.id } } },
  ];
  for (const value of invalid) assert.throws(() => parseOperation(value, workspaceLog), /Invalid (workspace )?operation/, JSON.stringify(value)?.slice(0, 120));
  assert.deepEqual(parseOperation({ ...valid, action: { type: "setting", key: "theme.dark-mode", value: { on: [true, null, 1.5, "x"] } } }, workspaceLog).action, { type: "setting", key: "theme.dark-mode", value: { on: [true, null, 1.5, "x"] } });
});

test("a log is read through its graph: heights, what came before what, its open ends, and a limit on its size", async () => {
  const team = await Workspace.found();
  const left = await team.role(fay, ada, "admin", [team.log]);
  const right = await team.role(fay, abe, "admin", [team.log]);
  const merged = await team.role(fay, max, "member", [left, right]);
  const graph = buildLogGraph(team.log, team.entries);
  const at = (id: string) => graph.index(id)!;
  assert.deepEqual(graph.entries.map(entry => graph.heights[at(entry.id)]), [0, 1, 1, 2]);
  assert.equal(graph.entries[0]!.id, team.log);
  assert.ok(graph.ancestor(at(team.log), at(merged)) && graph.ancestor(at(left), at(merged)) && !graph.ancestor(at(merged), at(left)));
  assert.ok(graph.concurrent(at(left), at(right)) && !graph.concurrent(at(left), at(merged)) && !graph.concurrent(at(left), at(left)));
  assert.deepEqual(graph.heads, [merged]);

  const long = await Workspace.found();
  let last = long.log;
  for (let step = 0; step < 40; step++) last = await long.act(fay, { type: "name", name: `Name ${step}` }, [last]);
  const many = Array.from({ length: logLimits.operations + 1 }, (_, index): Entry => {
    const entry = long.entries[1 + (index % 40)]!;
    const id = String(index).padStart(43, "0");
    return { ...entry, id, operation: { ...entry.operation, seen: [index === 0 ? long.log : String(index - 1).padStart(43, "0")] } };
  });
  assert.throws(() => buildLogGraph(long.log, [long.entries[0]!, ...many]), LogTooLarge);
});
