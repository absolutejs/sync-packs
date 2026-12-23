import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { ChatAdapter } from "@absolutejs/chat";
import { refreshChatHistory } from "../src";
import { createSQLiteChatHistoryStore } from "../src/sqlite";
test("history-only refreshes commit edits and removals after a complete scan", async () => {
  const db = new Database(":memory:");
  try {
    const store = createSQLiteChatHistoryStore(db, { synthetic: true });
    let text = "first";
    const chat: ChatAdapter = {
      account: { provider: "slack", connectionId: "binding" },
      listConversations: async () => ({
        items: [{ id: "C" }],
        nextCursor: null,
      }),
      listMessages: async () => ({
        items: text
          ? [{ id: "1", conversationId: "C", sentAt: new Date(1000), text }]
          : [],
        nextCursor: null,
      }),
    };
    await refreshChatHistory(chat, store, 2, { synthetic: true });
    const before = await store.getCheckpoint(chat.account);
    text = "edited";
    await expect(
      refreshChatHistory(chat, store, 1, { synthetic: true }),
    ).rejects.toThrow("budget");
    expect((await store.listMessages(chat.account))[0]?.text).toBe("first");
    await refreshChatHistory(chat, store, 2, { synthetic: true });
    expect((await store.listMessages(chat.account))[0]?.text).toBe("edited");
    expect(await store.getCheckpoint(chat.account)).not.toBe(before);
    text = "";
    await refreshChatHistory(chat, store, 2, { synthetic: true });
    expect(await store.listMessages(chat.account)).toEqual([]);
  } finally {
    db.close();
  }
});
