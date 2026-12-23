import {
  syncChatPage,
  type ChatAccount,
  type ChatAdapter,
  type ChatMessage,
  type ChatPage,
  type ChatSyncStore,
} from "@absolutejs/chat";
import {
  defineCollection,
  defineSchedule,
  defineSyncPack,
  type CollectionContext,
} from "@absolutejs/sync/engine";
import { watchSyncCalls, watchSyncStore } from "@absolutejs/sync/health";

export interface ChatHistoryStore extends ChatSyncStore {
  replaceSnapshot(
    account: ChatAccount,
    expected: string | null,
    next: string,
    messages: readonly ChatMessage[],
  ): Promise<boolean>;
  listMessages(
    account: ChatAccount,
    conversationId?: string,
  ): Promise<ChatMessage[]>;
  listConversationIds(account: ChatAccount): Promise<string[]>;
}

export interface ChatPackOptions<Ctx> {
  store: ChatHistoryStore;
  /** Resolve access from the authenticated principal. Called again during refetch. */
  resolveAccount(connectionId: string, ctx: Ctx): Promise<ChatAccount | null>;
  schedule?: { pattern: string; enqueue: () => Promise<void> };
}

export function createChatPack<Ctx = CollectionContext>(
  options: ChatPackOptions<Ctx> & { synthetic: true },
) {
  fixture(options);
  const { resolveAccount } = options;
  // Recorded for `sync_pack_stores` in @absolutejs/sync/health.
  const store = watchSyncStore("store", "chat", options.store);
  type Params = { connectionId: string; conversationId: string };
  const table = "chat_messages";
  return defineSyncPack({
    name: "@absolutejs/sync-pack-chat",
    version: "0.3.0",
    ownsTables: [table, "chat_checkpoints"],
    collections: [
      defineCollection<{ id: string }, Pick<Params, "connectionId">, Ctx>({
        name: "chatConversations",
        tables: [table],
        authorize: async ({ connectionId }, ctx) =>
          !!(await resolveAccount(connectionId, ctx)),
        hydrate: async ({ connectionId }, ctx) => {
          const account = await resolveAccount(connectionId, ctx);
          return account
            ? (await store.listConversationIds(account)).map((id) => ({ id }))
            : [];
        },
      }),
      defineCollection<ChatMessage, Params, Ctx>({
        name: "chatMessages",
        tables: [table],
        authorize: async ({ connectionId }, ctx) =>
          !!(await resolveAccount(connectionId, ctx)),
        hydrate: async ({ connectionId, conversationId }, ctx) => {
          const account = await resolveAccount(connectionId, ctx);
          return account && typeof conversationId === "string"
            ? store.listMessages(account, conversationId)
            : [];
        },
      }),
    ],
    schedules: options.schedule
      ? [
          defineSchedule({
            name: "chatIngest",
            pattern: options.schedule.pattern,
            run: options.schedule.enqueue,
          }),
        ]
      : [],
  });
}

/** Commit one provider page. Expiry is returned for explicit recovery. */
type Fixture = { synthetic: true };
function fixture(f: Fixture) {
  if (f?.synthetic !== true) throw Error("Offline fixture only");
}
export function ingestChatPage(
  adapter: ChatAdapter,
  store: ChatHistoryStore,
  options: Fixture,
) {
  fixture(options);
  return syncChatPage(adapter, store);
}

/** Rebuild visible history after first link or expiry. No rows are replaced until the full read succeeds. */
export async function refreshChatHistory(
  adapter: ChatAdapter,
  store: ChatHistoryStore,
  maxPages: number,
  options: Fixture,
) {
  fixture(options);
  if (!Number.isSafeInteger(maxPages) || maxPages < 1)
    throw new Error("Expected a positive history page budget");
  // Recorded in @absolutejs/sync/health: the history store under
  // `sync_pack_stores`, the provider's reads under `sync_source_reads`.
  store = watchSyncStore("store", "chat", store);
  adapter = watchSyncCalls("source", adapter, { prefix: "chat.provider." });
  const expected = await store.getCheckpoint(adapter.account);
  const baseline = await adapter.readChanges?.(null);
  if (baseline?.kind === "expired")
    throw new Error("Chat provider could not establish a baseline");
  const messages: ChatMessage[] = [];
  let pages = 0;
  async function* items<T>(
    read: (cursor: string | null) => Promise<ChatPage<T>>,
  ) {
    let cursor: string | null = null;
    const seen = new Set<string>();
    do {
      if (++pages > maxPages)
        throw new Error("Chat history exceeds the page budget");
      const page = await read(cursor);
      yield* page.items;
      cursor = page.nextCursor;
      if (cursor !== null) {
        if (seen.has(cursor)) throw new Error("Repeated chat history cursor");
        seen.add(cursor);
      }
    } while (cursor !== null);
  }
  for await (const room of items((cursor) =>
    adapter.listConversations(cursor),
  )) {
    for await (const message of items((cursor) =>
      adapter.listMessages(room.id, cursor),
    )) {
      if (message.conversationId !== room.id)
        throw new Error("Message belongs to a different room");
      messages.push(message);
    }
  }
  return (await store.replaceSnapshot(
    adapter.account,
    expected,
    baseline?.nextCheckpoint ?? "snapshot:" + crypto.randomUUID(),
    messages,
  ))
    ? "applied"
    : "conflict";
}
export * from "./managed.js";
