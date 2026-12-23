import type { Database } from "bun:sqlite";
import type { ChatAccount, ChatChange, ChatMessage } from "@absolutejs/chat";
import type { ChatHistoryStore } from "./index.js";

/** Run schema installation once; share this database with the Sync SQLite change source. */
export function createSQLiteChatHistoryStore(
  db: Database,
  options: { synthetic: true },
): ChatHistoryStore {
  if (options?.synthetic !== true) throw Error("Offline fixture only");
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      provider TEXT NOT NULL, connection_id TEXT NOT NULL, conversation_id TEXT NOT NULL, message_id TEXT NOT NULL,
      sender_id TEXT, sent_at INTEGER NOT NULL, body TEXT,
      PRIMARY KEY(provider, connection_id, conversation_id, message_id)
    );
    CREATE TABLE IF NOT EXISTS chat_checkpoints (
      provider TEXT NOT NULL, connection_id TEXT NOT NULL, checkpoint TEXT NOT NULL,
      PRIMARY KEY(provider, connection_id)
    );
  `);
  const checkpoint = db.query<{ checkpoint: string }, [string, string]>(
    "SELECT checkpoint FROM chat_checkpoints WHERE provider=? AND connection_id=?",
  );
  const put = db.query(
    "INSERT INTO chat_messages VALUES(?,?,?,?,?,?,?) ON CONFLICT(provider,connection_id,conversation_id,message_id) DO UPDATE SET sender_id=excluded.sender_id,sent_at=excluded.sent_at,body=excluded.body",
  );
  const remove = db.query(
    "DELETE FROM chat_messages WHERE provider=? AND connection_id=? AND conversation_id=? AND message_id=?",
  );
  const advance = db.query(
    "INSERT INTO chat_checkpoints VALUES(?,?,?) ON CONFLICT(provider,connection_id) DO UPDATE SET checkpoint=excluded.checkpoint",
  );
  const rooms = db.query<{ conversation_id: string }, [string, string]>(
    "SELECT DISTINCT conversation_id FROM chat_messages WHERE provider=? AND connection_id=? ORDER BY conversation_id",
  );
  type Row = {
    conversation_id: string;
    message_id: string;
    sender_id: string | null;
    sent_at: number;
    body: string | null;
  };
  const select =
    "SELECT conversation_id,message_id,sender_id,sent_at,body FROM chat_messages WHERE provider=? AND connection_id=?";
  const order = " ORDER BY sent_at,conversation_id,message_id";
  const all = db.query<Row, [string, string]>(select + order);
  const one = db.query<Row, [string, string, string]>(
    select + " AND conversation_id=?" + order,
  );
  const write = (
    { provider, connectionId }: ChatAccount,
    expected: string | null,
    next: string,
    changes: readonly ChatChange[],
    replace: boolean,
  ) =>
    db
      .transaction(() => {
        if (
          (checkpoint.get(provider, connectionId)?.checkpoint ?? null) !==
          expected
        )
          return false;
        if (replace)
          db.query(
            "DELETE FROM chat_messages WHERE provider=? AND connection_id=?",
          ).run(provider, connectionId);
        for (const change of changes) {
          if (change.kind === "delete")
            remove.run(
              provider,
              connectionId,
              change.conversationId,
              change.messageId,
            );
          else {
            const m = change.message;
            if (!Number.isFinite(m.sentAt.getTime()))
              throw new Error("Invalid chat message timestamp");
            put.run(
              provider,
              connectionId,
              m.conversationId,
              m.id,
              m.senderId ?? null,
              m.sentAt.getTime(),
              m.text ?? null,
            );
          }
        }
        advance.run(provider, connectionId, next);
        return true;
      })
      .immediate();
  return {
    getCheckpoint: async ({ provider, connectionId }) =>
      checkpoint.get(provider, connectionId)?.checkpoint ?? null,
    commit: async (account, expected, page) =>
      write(account, expected, page.nextCheckpoint, page.changes, false),
    replaceSnapshot: async (account, expected, next, messages) =>
      write(
        account,
        expected,
        next,
        messages.map((message) => ({ kind: "upsert", message })),
        true,
      ),
    listMessages: async ({ provider, connectionId }, room) => {
      const rows =
        room === undefined
          ? all.all(provider, connectionId)
          : one.all(provider, connectionId, room);
      return rows.map(
        (r): ChatMessage => ({
          id: r.message_id,
          conversationId: r.conversation_id,
          sentAt: new Date(r.sent_at),
          senderId: r.sender_id ?? undefined,
          text: r.body ?? undefined,
        }),
      );
    },
    listConversationIds: async ({ provider, connectionId }) =>
      rooms.all(provider, connectionId).map((r) => r.conversation_id),
  };
}
