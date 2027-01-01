import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { createChatPack } from "../src";
import { createSQLiteChatHistoryStore } from "../src/sqlite";
test("a failed page rolls back its rows; stale workers and other accounts are isolated", async () => {
  const db = new Database(":memory:");
  try {
    const store = createSQLiteChatHistoryStore(db, { synthetic: true });
    const account = { provider: "matrix", connectionId: "a" };
    const m = {
      id: "1",
      conversationId: "room",
      sentAt: new Date(100),
      text: "hello",
    };
    const change = { kind: "upsert" as const, message: m };
    await expect(
      store.commit(account, null, {
        kind: "page",
        nextCheckpoint: "bad",
        changes: [
          change,
          { ...change, message: { ...m, id: "2", sentAt: new Date(NaN) } },
        ],
      }),
    ).rejects.toThrow();
    expect(await store.listMessages(account)).toEqual([]);
    expect(
      await store.commit(account, null, {
        kind: "page",
        nextCheckpoint: "ok",
        changes: [change],
      }),
    ).toBe(true);
    expect(
      await store.commit(account, null, {
        kind: "page",
        nextCheckpoint: "stale",
        changes: [],
      }),
    ).toBe(false);
    expect(
      await store.listMessages({ ...account, connectionId: "other" }),
    ).toEqual([]);
    const pack = createChatPack({
      synthetic: true,
      store,
      resolveAccount: async (id, ctx: { user: string }) =>
        id === "a" && ctx.user === "owner" ? account : null,
    });
    const coll = pack.collections!.find((c) => c.name === "chatMessages")!;
    const params = { connectionId: "a", conversationId: "room" };
    expect(await coll.hydrate(params, { user: "other" })).toEqual([]);
    expect(
      Array.from(await coll.hydrate(params, { user: "owner" })),
    ).toHaveLength(1);
    expect(
      await store.commit(account, "ok", {
        kind: "page",
        nextCheckpoint: "next",
        changes: [{ kind: "delete", conversationId: "room", messageId: "1" }],
      }),
    ).toBe(true);
    expect(await store.listMessages(account)).toEqual([]);
  } finally {
    db.close();
  }
});

test("snapshot recovery commits once and feeds only persisted changes to subscribers", async () => {
  const { createSyncEngine } = await import("@absolutejs/sync/engine");
  const { parseOutboxRow } = await import("@absolutejs/sync/sqlite");
  const { refreshChatHistory } = await import("../src");
  const db = new Database(":memory:");
  try {
    const store = createSQLiteChatHistoryStore(db, { synthetic: true });
    // Keep the outbox local to this synthetic insert test. Sync 4.11
    // removed the legacy trigger generator from its SQLite exports.
    db.exec(`
      CREATE TEMP TABLE absolute_sync_changelog (
        seq INTEGER PRIMARY KEY, tbl TEXT, op TEXT, payload TEXT
      );
      CREATE TEMP TRIGGER chat_insert AFTER INSERT ON chat_messages
      BEGIN
        INSERT INTO absolute_sync_changelog (tbl, op, payload)
        VALUES ('chat_messages', 'insert', json_object(
          'provider', NEW.provider, 'connection_id', NEW.connection_id,
          'message_id', NEW.message_id, 'conversation_id', NEW.conversation_id
        ));
      END;
    `);
    const account = { provider: "matrix", connectionId: "owned" };
    const adapter = {
      account,
      readChanges: async () => ({
        kind: "page" as const,
        changes: [],
        nextCheckpoint: "baseline",
      }),
      listConversations: async () => ({
        items: [{ id: "room" }],
        nextCursor: null,
      }),
      listMessages: async () => ({
        items: [
          {
            id: "m1",
            conversationId: "room",
            sentAt: new Date(1234),
            text: "hi",
          },
        ],
        nextCursor: null,
      }),
    };
    const pack = createChatPack({
      synthetic: true,
      store,
      resolveAccount: async (id, ctx: { user: string }) =>
        id === account.connectionId && ctx.user === "owner" ? account : null,
    });
    const engine = createSyncEngine();
    engine.registerPack(pack);
    const updates: unknown[] = [];
    const subscription = await engine.subscribe({
      collection: "chatMessages",
      params: { connectionId: "owned", conversationId: "room" },
      ctx: { user: "owner" },
      onDiff: (diff) => updates.push(diff),
    });
    try {
      await expect(
        refreshChatHistory(adapter, store, 1, { synthetic: true }),
      ).rejects.toThrow("budget");
      expect(await store.listMessages(account)).toEqual([]);
      expect(
        await refreshChatHistory(adapter, store, 2, { synthetic: true }),
      ).toBe("applied");
      const rows = db
        .query<
          { seq: number; tbl: string; op: string; payload: string },
          []
        >("select * from absolute_sync_changelog order by seq")
        .all();
      expect(rows.length).toBe(1);
      for (const row of rows) {
        const parsed = parseOutboxRow(row)!;
        await engine.applyChange(parsed.table, parsed.change);
      }
      expect(updates).toHaveLength(1);
      expect(JSON.stringify(updates)).toContain("hi");
    } finally {
      subscription.unsubscribe();
    }
  } finally {
    db.close();
  }
});
