# @absolutejs/sync-pack-chat

Register createChatPack({store, resolveAccount}) on the Sync engine. resolveAccount must verify the authenticated principal can access the requested connection. The live collections are chatConversations (connectionId) and chatMessages (connectionId and conversationId). Rooms appear when they contain stored messages. Configure Sync database change capture for chat_messages to refetch after committed writes across workers.

Import createSQLiteChatHistoryStore from the /sqlite entry point or implement ChatHistoryStore on the host database. ingestChatPage(adapter, store) reads one incremental page. SQLite commits its compare-and-swap checkpoint, updates and deletions in the same transaction. On expired, recheck authorization and rebuild the account before serving stale history. The optional schedule takes a cron pattern and a host enqueue callback; run provider I/O in the worker. Index committed data through store.listMessages(account).

For initial import or explicit recovery, call refreshChatHistory(adapter, store, maxPages) after checking the account's access. It captures a baseline, walks all visible conversations and message pages, and atomically replaces the account's history. An incomplete read leaves the old data and checkpoint intact. Suspend reads while recovering revoked access. Use a page budget appropriate for the connection.

With SQLite, install the triggers from sqliteChangelogSchema({tables:{chat_messages:["provider","connection_id","conversation_id","message_id"]}}) from @absolutejs/sync/sqlite. Connect its polling change source to the engine. The changelog needs row identifiers only; the collections re-read authorized rows on change.

For history-only adapters such as Slack, refreshChatHistory replaces the stored snapshot after a complete read and uses a local revision to detect concurrent refreshes. A failed page preserves the previous snapshot. Schedule full refreshes within the provider’s rate limits.

## Health checks

With `@absolutejs/sync` 4.4.2 or later, the history store is recorded under
`sync_pack_stores` (`chat.getCheckpoint`, `chat.replaceSnapshot`, ...) and a
history refresh records the provider's reads under `sync_source_reads`
(`chat.provider.listConversations`, ...), from `@absolutejs/sync/health`.
