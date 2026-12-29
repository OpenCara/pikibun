import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { DatabaseSync, type SQLOutputValue, type StatementSync } from "node:sqlite";
import { parseRoomMessage, type RoomMessage } from "../../../../packages/shared/src/workspace-room.js";

const VERSION = 1;
const NONCE = 12;
const TAG = 16;
export const ROOM_KEY_BYTES = 32;

const COLUMNS = "seq, id, author, at, text, reply_to, people, threads, edited_at, deleted_at";
const SCHEMA = `
  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    author TEXT NOT NULL,
    at TEXT NOT NULL,
    text ANY NOT NULL,
    reply_to TEXT,
    people TEXT,
    threads TEXT,
    edited_at TEXT,
    deleted_at TEXT
  ) STRICT;
  CREATE TABLE meta (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;`;

type Row = Record<string, SQLOutputValue>;
export interface Placed { seq: number; message: RoomMessage }

const aad = (id: string): Buffer => Buffer.from(`pikibun-room-v1\n${id}`);

function sealText(key: Uint8Array, id: string, text: string): Buffer {
  const nonce = randomBytes(NONCE);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad(id));
  return Buffer.concat([nonce, cipher.update(text, "utf8"), cipher.final(), cipher.getAuthTag()]);
}

function openText(key: Uint8Array, id: string, sealed: Uint8Array): string {
  const bytes = Buffer.from(sealed);
  if (bytes.length < NONCE + TAG) throw new Error(`Message ${id} is damaged`);
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, NONCE));
  decipher.setAAD(aad(id));
  decipher.setAuthTag(bytes.subarray(bytes.length - TAG));
  try { return Buffer.concat([decipher.update(bytes.subarray(NONCE, bytes.length - TAG)), decipher.final()]).toString("utf8"); }
  catch { throw new Error(`Message ${id} doesn't open with this room's key: it was changed, or encrypted with another key`); }
}

export class RoomStore {
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();
  #key: Uint8Array | undefined;

  constructor(readonly path: string, key?: Uint8Array) {
    this.#key = key;
    closeSync(openSync(path, "a", 0o600));
    this.#db = new DatabaseSync(path);
    try {
      this.#db.exec("PRAGMA secure_delete = ON; PRAGMA temp_store = MEMORY; PRAGMA synchronous = FULL;");
      const version = this.#db.prepare("PRAGMA user_version").get()!.user_version;
      if (version === 0) {
        this.#within(() => {
          this.#db.exec(SCHEMA);
          this.#set("epoch", randomBytes(6).toString("base64url"));
          this.#set("revision", "0");
          this.#db.exec(`PRAGMA user_version = ${VERSION}`);
        });
      } else if (version !== VERSION) throw new Error(`${path} was made by a newer Pikibun: update this host's connector`);
      if (this.encrypted && !key) throw new Error(`${path} holds encrypted messages, and the file with their key is gone`);
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  close(): void {
    if (this.#db.isOpen) this.#db.close();
  }

  get encrypted(): boolean { return this.#get("encrypted") === "1"; }
  get revision(): string { return `${this.#get("epoch")}.${this.#get("revision")}`; }
  get count(): number { return Number(this.#one("SELECT count(*) AS n FROM messages")!.n); }

  find(id: string): Placed | undefined {
    const row = this.#one(`SELECT ${COLUMNS} FROM messages WHERE id = ?`, id);
    return row && this.#placed(row);
  }

  before(seq: number | undefined, most: number): Placed[] {
    const rows = seq === undefined ? this.#all(`SELECT ${COLUMNS} FROM messages ORDER BY seq DESC LIMIT ?`, most) : this.#all(`SELECT ${COLUMNS} FROM messages WHERE seq < ? ORDER BY seq DESC LIMIT ?`, seq, most);
    return rows.reverse().map(row => this.#placed(row));
  }

  after(seq: number, most: number): Placed[] {
    return this.#all(`SELECT ${COLUMNS} FROM messages WHERE seq > ? ORDER BY seq LIMIT ?`, seq, most).map(row => this.#placed(row));
  }

  add(message: RoomMessage): void {
    this.#within(() => {
      this.#insert(Number(this.#one("SELECT coalesce(max(seq), 0) + 1 AS next FROM messages")!.next), message);
      this.#changed();
    });
  }

  replace(message: RoomMessage): void {
    this.#within(() => {
      this.#prepared("UPDATE messages SET text = ?, reply_to = ?, people = ?, threads = ?, edited_at = ?, deleted_at = ? WHERE id = ?")
        .run(this.#kept(message), ...this.#rest(message), message.id);
      this.#changed();
    });
  }

  encrypt(key: Uint8Array | undefined): void {
    const messages = this.#all("SELECT id, text FROM messages").map(row => ({ id: String(row.id), text: this.#text(row) }));
    const before = this.#key;
    this.#key = key;
    try {
      this.#within(() => {
        this.#set("encrypted", key ? "1" : "0");
        const update = this.#prepared("UPDATE messages SET text = ? WHERE id = ?");
        for (const message of messages) update.run(this.#kept(message), message.id);
      });
    } catch (error) {
      this.#key = before;
      throw error;
    }
    this.#db.exec("VACUUM");
  }

  precede(earlier: RoomStore): void {
    const rows = earlier.#all(`SELECT ${COLUMNS} FROM messages ORDER BY seq`).map(row => earlier.#placed(row));
    const last = rows.at(-1);
    if (!last) return;
    this.#within(() => {
      const first = Number(this.#one("SELECT coalesce(min(seq), 1) AS first FROM messages")!.first);
      for (const { seq, message } of rows) if (!this.#one("SELECT 1 AS here FROM messages WHERE id = ?", message.id)) this.#insert(seq - last.seq + first - 1, message);
      this.#changed();
    });
  }

  #insert(seq: number, message: RoomMessage): void {
    this.#prepared(`INSERT INTO messages (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(seq, message.id, message.author, message.at, this.#kept(message), ...this.#rest(message));
  }

  #rest(message: RoomMessage): (string | null)[] {
    return [message.replyTo ?? null, message.people ? JSON.stringify(message.people) : null, message.threads ? JSON.stringify(message.threads) : null, message.editedAt ?? null, message.deletedAt ?? null];
  }

  #kept({ id, text }: Pick<RoomMessage, "id" | "text">): string | Buffer {
    return this.#key && this.encrypted ? sealText(this.#key, id, text) : text;
  }

  #text(row: Row): string {
    if (typeof row.text === "string") return row.text;
    if (!(row.text instanceof Uint8Array) || !this.#key) throw new Error(`Message ${String(row.id)} can't be read: it is encrypted, and this room has no key`);
    return openText(this.#key, String(row.id), row.text);
  }

  #placed(row: Row): Placed {
    const listed = (value: SQLOutputValue | undefined): unknown => (typeof value === "string" ? JSON.parse(value) as unknown : undefined);
    const message = parseRoomMessage(Object.fromEntries(Object.entries({
      id: row.id, author: row.author, at: row.at, text: this.#text(row), replyTo: row.reply_to, people: listed(row.people), threads: listed(row.threads), editedAt: row.edited_at, deletedAt: row.deleted_at,
    }).filter(([, value]) => value !== undefined && value !== null)));
    if (!message) throw new Error(`${this.path} holds a message this host can't read`);
    return { seq: Number(row.seq), message };
  }

  #prepared(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) this.#statements.set(sql, statement = this.#db.prepare(sql));
    return statement;
  }

  #one(sql: string, ...values: (string | number)[]): Row | undefined {
    return this.#prepared(sql).get(...values) as Row | undefined;
  }

  #all(sql: string, ...values: (string | number)[]): Row[] {
    return this.#prepared(sql).all(...values) as Row[];
  }

  #get(name: string): string | undefined {
    const value = this.#one("SELECT value FROM meta WHERE name = ?", name)?.value;
    return typeof value === "string" ? value : undefined;
  }

  #set(name: string, value: string): void {
    this.#prepared("INSERT INTO meta (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value").run(name, value);
  }

  #changed(): void {
    this.#set("revision", String(Number(this.#get("revision")) + 1));
  }

  #within(work: () => void): void {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.#db.exec("COMMIT");
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw error;
    }
  }
}
