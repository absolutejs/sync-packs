import { beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { ChatAdapter } from "@absolutejs/chat";
import { clearSyncHealthLog, syncHealthEvents } from "@absolutejs/sync/health";
import { refreshChatHistory } from "../src";
import { createSQLiteChatHistoryStore } from "../src/sqlite";

beforeEach(() => clearSyncHealthLog());

const seen = (series: "source" | "store") =>
  syncHealthEvents(series).map(
    (event) => `${event.key}:${event.ok ? "ok" : event.kind}`,
  );

test("a history refresh records the store and the provider's reads", async () => {
  const db = new Database(":memory:");
  try {
    const store = createSQLiteChatHistoryStore(db, { synthetic: true });
    let refused = false;
    const chat: ChatAdapter = {
      account: { provider: "slack", connectionId: "binding" },
      listConversations: async () => {
        if (refused)
          throw Object.assign(new Error("invalid_auth"), { status: 401 });
        return { items: [{ id: "C" }], nextCursor: null };
      },
      listMessages: async () => ({ items: [], nextCursor: null }),
    };
    await refreshChatHistory(chat, store, 2, { synthetic: true });
    refused = true;
    await expect(
      refreshChatHistory(chat, store, 2, { synthetic: true }),
    ).rejects.toThrow();
    expect(seen("store")).toEqual(
      expect.arrayContaining([
        "chat.getCheckpoint:ok",
        "chat.replaceSnapshot:ok",
      ]),
    );
    expect(seen("source")).toEqual(
      expect.arrayContaining([
        "chat.provider.listConversations:ok",
        "chat.provider.listConversations:credentials",
      ]),
    );
  } finally {
    db.close();
  }
});
