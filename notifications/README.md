# @absolutejs/sync-pack-notifications 0.7

Stop legacy writers before cutover. Create INBOX_SCHEMA and wrap a PostgreSQL transaction runner with postgresInboxStore. A custom InboxStore must serialize by tenant and actor, provide read-your-writes and roll back the whole transaction on failure. Use a separate pool for preference verification during a transaction. Supply a protected authenticated codec with independent host keys.

```ts
const inbox = createActorInbox({
  tenant, actor, store, codec, permission, verify, verifyAdoption,
  email: {adapter, protection, preferences}
})
engine.registerPack(createManagedNotificationsPack({table: 'alerts', resolve}))
```

Resolve a fresh inbox from verified server identity per request. Authorize every operation with permission and verify the exact source, actor, destination and approval with verify. Configure Dispatch 0.14.1 protection and Compliance preference preparation and verification for email. Use distinct operation IDs. Revalidate subscriptions after writes and at expiry.

Call setChoice(kind, {inApp, email}, expectedRevision) with null for first use. Missing choices disable both channels. Call publish(intent, revision) to commit history and the email intent together. Use pending() to page ordinary email work and deliver(id, check) with a live authorization check that throws on denial. Scheduled deliveries belong to Queue. A started entry requires reconcile(id), which only reads Dispatch receipts. Missing proof stays held for review. Acceptance records provider acceptance only.

Use verifyAdoption with documented independent evidence for adoptHistory and historical choice imports. Import only original unexpired records. History never schedules email. Quarantine old queues and unknown grants. Withdrawal leaves unexpired history visible. Apply a host retention policy to protected storage while preserving unresolved work and replay records. Legacy factories including persistent packs require synthetic: true for offline tests.

For comment.mention, bind visibleMention to the managed Comments service on every inbox instance. Missing or stale visibility blocks new alerts, history, marking as read and delivery.

Version 0.7.2 re-exports the same PostgreSQL schema and store through Sync Pack Utils. Existing inbox keys and rows stay unchanged.
