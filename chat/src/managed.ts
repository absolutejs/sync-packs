import { createHash } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { ChatAdapter, ChatMessage, ChatPage } from "@absolutejs/chat";
import { defineCollection, defineSyncPack } from "@absolutejs/sync/engine";
import {
  createManagedScheduler,
  type ManagedSchedulerOptions,
} from "@absolutejs/queue";

export type ChatBinding = {
  tenant: string;
  actor: string;
  provider: string;
  connectionId: string;
  revision: string;
};
type Head = { version: string; payload: string };
export type ManagedChatStore = {
  durable: true;
  read(key: string): Promise<Head | null>;
  compare(key: string, expected: string | null, next: Head): Promise<boolean>;
};
export const CHAT_HISTORY_SCHEMA =
  "CREATE TABLE IF NOT EXISTS managed_chat_history (binding text primary key,version text not null,payload text not null)";
const insert =
  "INSERT INTO managed_chat_history(binding,version,payload) VALUES($1,$2,$3) ON CONFLICT(binding) DO NOTHING";
const update =
  "UPDATE managed_chat_history SET version=$2,payload=$3 WHERE binding=$1 AND version=$4";
const select =
  "SELECT version,payload FROM managed_chat_history WHERE binding=$1";
type Query = (q: string, args: string[]) => Promise<{ rows: Head[] }>;
export function postgresChatStore(query: Query): ManagedChatStore {
  return {
    durable: true,
    read: async (key) => (await query(select, [key])).rows[0] ?? null,
    compare: async (k, v, h) =>
      (
        await query((v === null ? insert : update) + " RETURNING version", [
          k,
          h.version,
          h.payload,
          ...(v === null ? [] : [v]),
        ])
      ).rows.length === 1,
  };
}
export function sqliteChatStore(db: Database): ManagedChatStore {
  db.exec(CHAT_HISTORY_SCHEMA);
  const get = db.query<Head, [string]>(select.replace("$1", "?"));
  return {
    durable: true,
    read: async (key) => get.get(key),
    compare: async (k, v, h) =>
      v === null
        ? db
            .query(
              "INSERT INTO managed_chat_history VALUES(?,?,?) ON CONFLICT(binding) DO NOTHING",
            )
            .run(k, h.version, h.payload).changes === 1
        : db
            .query(
              "UPDATE managed_chat_history SET version=?,payload=? WHERE binding=? AND version=?",
            )
            .run(h.version, h.payload, k, v).changes === 1,
  };
}
type Message = Omit<ChatMessage, "sentAt"> & { sentAt: number };
type Snapshot = {
  blocked: boolean;
  checkpoint: string | null;
  rows: Message[];
  review: string;
  receipt?: string;
};
export type ChatAccess = {
  scope: ChatBinding;
  store: ManagedChatStore;
  codec: {
    seal: (binding: string, text: string) => Promise<string>;
    open: (binding: string, data: string) => Promise<string>;
  };
  authorize: (
    scope: ChatBinding,
    action: string,
    room?: string,
  ) => Promise<boolean>;
  verifyAdapter: (scope: ChatBinding, adapter: ChatAdapter) => Promise<boolean>;
  verifyReview: (
    scope: ChatBinding,
    version: string | null,
    evidence: string,
  ) => Promise<boolean>;
};
function need(v: unknown): asserts v {
  if (!v) throw Error("Invalid, stale or unauthorized chat history");
}
const valid = (v: string) =>
  typeof v === "string" && v.length > 0 && v.length <= 512 && !!v.trim();
const digest = (...v: unknown[]) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
const id = (room: string, message: string) => {
  need(valid(room) && valid(message));
  return digest(room, message);
};
const limit = 8 * 1024 * 1024;
function message(m: ChatMessage): Message {
  id(m.conversationId, m.id);
  need(
    m.sentAt instanceof Date &&
      Number.isSafeInteger(m.sentAt.getTime()) &&
      (m.text === undefined ||
        (typeof m.text === "string" && m.text.length <= 65536)) &&
      (m.senderId === undefined || valid(m.senderId)),
  );
  return {
    conversationId: m.conversationId,
    id: m.id,
    sentAt: m.sentAt.getTime(),
    senderId: m.senderId,
    text: m.text,
  };
}
export function createManagedChat({
  scope: raw,
  store,
  codec,
  authorize,
  verifyAdapter,
  verifyReview,
}: ChatAccess) {
  const { tenant, actor, provider, connectionId, revision } = raw,
    scope = Object.freeze({ tenant, actor, provider, connectionId, revision });
  need(
    Object.values(scope).every(valid) &&
      store.durable === true &&
      typeof codec?.open === "function" &&
      typeof codec?.seal === "function",
  );
  const key = digest(scope);
  async function guard(step: string, room?: string) {
    need((await authorize(scope, step, room)) === true);
  }
  async function read() {
    const head = await store.read(key);
    if (!head) return null;
    need(valid(head.version) && Buffer.byteLength(head.payload) <= limit * 2);
    const data = await codec.open(digest(key, head.version), head.payload);
    need(Buffer.byteLength(data) <= limit);
    return { version: head.version, state: JSON.parse(data) as Snapshot };
  }
  async function write(
    expected: string | null,
    state: Snapshot,
    check: () => Promise<void>,
  ) {
    const data = JSON.stringify(state),
      version = crypto.randomUUID(),
      binding = digest(key, version);
    need(Buffer.byteLength(data) <= limit);
    const payload = await codec.seal(binding, data);
    need(
      payload !== data &&
        Buffer.byteLength(payload) <= limit * 2 &&
        (await codec.open(binding, payload)) === data,
    );
    await check();
    need(await store.compare(key, expected, { version, payload }));
    return version;
  }
  async function history(room?: string) {
    if (room !== undefined) need(valid(room));
    await guard("read", room);
    const h = await read();
    need(h && h.state.blocked === false);
    const rows = h.state.rows.filter(
      (m) => room === undefined || room === m.conversationId,
    );
    const rooms = new Set(rows.map((m) => m.conversationId));
    for (const r of rooms)
      if ((await authorize(scope, "read", r)) !== true) rooms.delete(r);
    need((await store.read(key))?.version === h.version);
    await guard("read", room);
    return rows
      .filter((m) => rooms.has(m.conversationId))
      .sort((a, b) => a.sentAt - b.sentAt)
      .map((m) => ({ ...m, sentAt: new Date(m.sentAt) }));
  }
  async function version() {
    await guard("inspect");
    return (await read())?.version ?? null;
  }
  async function sync(
    adapter: ChatAdapter,
    maxPages: number,
    review?: { expected: string | null; evidence: string },
    job?: { input: string; receipt: string; authorize: () => Promise<void> },
  ) {
    need(Number.isSafeInteger(maxPages) && maxPages > 0 && maxPages <= 10000);
    const check = async (room?: string) => {
      await guard("sync", room);
      need((await verifyAdapter(scope, adapter)) === true);
      await job?.authorize();
      need(
        adapter.account.provider === provider &&
          adapter.account.connectionId === connectionId,
      );
    };
    await check();
    const h = await read(),
      expected = h?.version ?? null;
    if (job) need(job.input === digest(key, expected));
    if (review) {
      need(
        valid(review.evidence) &&
          expected === review.expected &&
          (await verifyReview(scope, expected, review.evidence)) === true,
      );
    } else need(h && h.state.blocked === false);
    const full = !!review || !adapter.readChanges;
    const current = full ? null : h!.state.checkpoint;
    if (!full) need(current !== null);
    await check();
    const page = await adapter.readChanges?.(current);
    if (page?.kind === "expired") {
      if (h)
        await write(
          expected,
          { ...h.state, blocked: true, rows: [], checkpoint: null },
          async () => {},
        );
      throw Error("Expired history requires reviewed rebuild");
    }
    await check();
    need(
      !adapter.readChanges ||
        (page?.kind === "page" &&
          typeof page.nextCheckpoint === "string" &&
          page.nextCheckpoint.length > 0 &&
          page.nextCheckpoint.length <= 8192 &&
          Array.isArray(page.changes) &&
          page.changes.length <= 10000),
    );
    const rows = new Map<string, Message>(),
      rooms = new Set<string>();
    let size = 0;
    function put(m: Message) {
      const k = id(m.conversationId, m.id);
      size += Buffer.byteLength(JSON.stringify(m));
      need(size <= limit);
      rows.set(k, m);
      need(rows.size <= 10000);
    }
    if (full) {
      let pages = 0;
      async function* walk<T>(
        load: (cursor: string | null) => Promise<ChatPage<T>>,
        room?: string,
      ) {
        let cursor: string | null = null;
        const seen = new Set<string>();
        do {
          need(++pages <= maxPages);
          await check(room);
          const p: ChatPage<T> = await load(cursor);
          await check(room);
          need(Array.isArray(p.items) && p.items.length <= 10000);
          cursor = p.nextCursor;
          if (cursor !== null) {
            need(
              typeof cursor === "string" &&
                cursor.length > 0 &&
                cursor.length <= 8192 &&
                !seen.has(cursor),
            );
            seen.add(cursor);
          }
          yield* p.items;
        } while (cursor !== null);
      }
      for await (const r of walk((c) => adapter.listConversations(c))) {
        const room = r.id;
        need(valid(room) && !rooms.has(room) && rooms.size < 1000);
        rooms.add(room);
        for await (const m of walk(
          (c) => adapter.listMessages(room, c),
          room,
        )) {
          need(m.conversationId === room && !rows.has(id(room, m.id)));
          put(message(m));
        }
      }
    } else {
      need(page && (!page.changes.length || page.nextCheckpoint !== current));
      for (const m of h!.state.rows) put(m);
      const touched = new Set<string>();
      for (const change of page.changes) {
        need(change.kind === "delete" || change.kind === "upsert");
        const room =
          change.kind === "delete"
            ? change.conversationId
            : change.message.conversationId;
        const k = id(
          room,
          change.kind === "delete" ? change.messageId : change.message.id,
        );
        need(!touched.has(k));
        touched.add(k);
        rooms.add(room);
        if (change.kind === "delete") rows.delete(k);
        else put(message(change.message));
      }
    }
    return write(
      expected,
      {
        blocked: false,
        checkpoint: page?.nextCheckpoint ?? null,
        rows: [...rows.values()],
        review: review ? digest(expected, review.evidence) : h!.state.review,
        receipt: job?.receipt ?? h?.state.receipt,
      },
      async () => {
        need(rooms.size <= 1000);
        for (const r of rooms) await check(r);
        await check();
      },
    );
  }
  function schedule(
    adapter: ChatAdapter,
    maxPages: number,
    options: Omit<ManagedSchedulerOptions, "task" | "tenant" | "synthetic">,
  ) {
    need(options.agency && options.store.durable === true);
    return createManagedScheduler({
      ...options,
      synthetic: undefined,
      tenant,
      task: {
        prepare: async () => digest(key, await version()),
        execute: async (o) => {
          await sync(adapter, maxPages, undefined, {
            input: o.input,
            receipt: digest(o.key, o.input),
            authorize: async () => {
              o.signal.throwIfAborted();
              await o.authorize();
              o.signal.throwIfAborted();
            },
          });
        },
        lookup: async (o) => {
          await guard("inspect");
          return (await read())?.state.receipt === digest(o.key, o.input)
            ? "complete"
            : "unknown";
        },
      },
    });
  }
  return Object.freeze({
    scope,
    history,
    version,
    schedule,
    refresh: (adapter: ChatAdapter, maxPages: number) =>
      sync(adapter, maxPages),
    rebuild: (
      adapter: ChatAdapter,
      maxPages: number,
      review: { expected: string | null; evidence: string },
    ) => sync(adapter, maxPages, structuredClone(review)),
  });
}
export function createManagedChatPack<C>({
  resolve,
  dependencies = [],
}: {
  resolve: (
    connectionId: string,
    ctx: C,
  ) => Promise<ReturnType<typeof createManagedChat> | undefined>;
  dependencies?: string[];
}) {
  type P = { connectionId: string; conversationId?: string };
  const tables = ["managed_chat_history", ...dependencies];
  async function current(p: P, ctx: C) {
    need(valid(p.connectionId));
    const chat = await resolve(p.connectionId, ctx);
    need(chat?.scope.connectionId === p.connectionId);
    return chat;
  }
  async function load(p: P, ctx: C, room?: string) {
    try {
      const c = await current(p, ctx);
      const rows = await c.history(room);
      need(digest((await current(p, ctx)).scope) === digest(c.scope));
      return rows;
    } catch {
      return [];
    }
  }
  return defineSyncPack({
    name: "@absolutejs/sync-pack-chat/managed",
    version: "0.3.0",
    ownsTables: [tables[0]!],
    readsTables: dependencies,
    collections: [
      defineCollection<{ id: string }, P, C>({
        name: "chatConversations",
        tables,
        key: (r) => r.id,
        hydrate: async (p, c) =>
          [...new Set((await load(p, c)).map((m) => m.conversationId))].map(
            (id) => ({ id }),
          ),
      }),
      defineCollection<ChatMessage, P, C>({
        name: "chatMessages",
        tables,
        key: (r) => r.id,
        hydrate: async (p, c) => {
          need(p.conversationId && valid(p.conversationId));
          return load(p, c, p.conversationId);
        },
      }),
    ],
  });
}
