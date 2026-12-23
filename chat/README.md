# @absolutejs/sync-pack-chat 0.3

Stop old ingestion and local timers. Keep legacy tables offline for review. Install CHAT_HISTORY_SCHEMA for postgresChatStore(query), or use sqliteChatStore(db) with a durable file. Custom ManagedChatStore implementations must atomically compare the independent version and replace the entire protected snapshot. Do not use the provider cursor as a version.

```ts
const chat = createManagedChat({
  scope, store, codec, authorize, verifyAdapter, verifyReview
})
await chat.rebuild(adapter, 100, {expected: null, evidence: reviewId})
engine.registerPack(createManagedChatPack({resolve, dependencies: ["memberships"]}))
```

Derive scope from verified tenant, actor, provider, connectionId and immutable account revision. Verify the actual adapter instance against that exact binding on each provider step. Require current room access as well as account access. Resolve the current managed client from the authenticated Sync context on every read. Use a host-owned authenticated codec with binding as associated data. Rebuild each new binding using independent operator evidence. Never adopt unverified legacy cursors. Keep old accounts inaccessible after replacement.

Call chat.refresh(adapter, maxPages) for a delta or a full history-only scan. The provider must support a consistent baseline and replay of changes since that baseline. Expiry blocks reads until a verified rebuild with the current version from chat.version(). Treat a revision conflict as a reason to re-read state. Duplicate records, ambiguous change sequences and incomplete scans fail closed. Maximum snapshot size is 8 MiB, with 10,000 messages, 1,000 rooms during full scans and a host budget up to 10,000 pages. Use smaller scoped integrations for larger histories.

For scheduled refreshes use chat.schedule(adapter, maxPages, options) with a unique Queue schedule per binding, a durable schedule store and Agency. Adopt reviewed schedules offline. Queue uses the snapshot revision at preparation and verifies the occurrence receipt after commit. Install Queue's Elysia and Health peers. Fixture-only createChatPack, refreshChatHistory, ingestChatPage and createSQLiteChatHistoryStore require explicit synthetic mode.

Subscribe to chatConversations with connectionId or chatMessages with connectionId and conversationId. Invalidate managed_chat_history on commit, binding changes and permission withdrawal. Use only the binding key for change capture. Invalidate all affected worker subscriptions and clear cached client data on logout. A denied refetch returns an empty collection.
