# @absolutejs/sync-pack-comments 0.9

Stop legacy writers and callbacks before migration. Run COMMENTS_SCHEMA in PostgreSQL and pass a transaction runner to postgresCommentsStore. This reuses the Notifications transactional key store. An equivalent InboxStore must serialize the entire callback per owner, commit atomically and roll back on error. Use a protected authenticated codec with host keys. Allow independent connections for nested inbox and authorization reads.

```ts
const comments = createManagedComments({
  store, codec, identify, authorize, verifyAdoption, resolveMention,
  inbox, email, joinAuthor, crdt: true, topK: 20, dependencies: ["memberships"]
})
engine.registerPack(comments.pack)
```

Resolve tenant and actor from the session in identify. Require current read and write access, plus moderate permission for changes to another author's text or deletion. Authorize drain and adopt separately. Resolve mentions against trusted identities. Return only a verified id and public label from joinAuthor.

Adopt independently verified historical records once per resource using comments.adopt(ctx, resourceId, records, review). Supply parents first and preserve IDs, authors and creation times. Quarantine ambiguous records, old queued alerts and incomplete operations. Adoption emits no alerts. Migrate only verified materialized text and links. Old CRDT state and reactions need separate review. Legacy factories require synthetic: true and are only for offline fixtures.

Subscribe to managed_comments with resourceId and optional query. Search ranks literal case-insensitive matches within that resource. Invalidate after commit and membership changes, including across workers. Use the managed_comments:change mutation or comments.change(ctx, resourceId, command).

```ts
await comments.change(ctx, resourceId, {
  action: "create", id, request, expected: 0, body: "Hello @alice"
})
```

Keep request stable for exact retries. Use the current revision for edit, delete and react. React sets emoji and enabled explicitly. Replies reference parent on creation. Delete clears content, links, reactions, alert work and sequence state while retaining the thread position. With crdt enabled, splice accepts at, count and text in Unicode code points on a known base revision. Server-generated Sync sequence operations merge concurrent splices until a full replacement or deletion. Compact long editing histories with an authorized full edit. Each resource holds up to 5,000 rows and 8 MiB of encoded plaintext. Each sequence holds at most 20,000 elements including deleted ones.

## Alerts

Bind visibleMention on every createActorInbox instance to comments.visibleMention. Use Notifications 0.7.1 or later and the explicit comment.mention choice for each recipient. The inbox verifier must validate the exact source and approval. If email is configured, supply the approved recipient and sender with purpose comment.mention, subject "New mention" and text "You were mentioned in a comment." Content is fixed by the pack.

Run comments.drain(ctx, resourceId) under a verified worker identity. Scan changed resources and revisit pending resources after restart. Each call processes up to 50 current intents. Alerts expire after 24 hours. Use the managed Notifications worker to deliver pending mail and reconcile started entries. Acknowledge the Dispatch receipt separately from device delivery. Invalidate active inbox views when source visibility changes. Keep protected unresolved evidence until reviewed closure.

### Sync 4.9

Managed comments keep their existing revision and authorization checks. The legacy bodyCrdt option requires both an explicit synthetic Comments fixture and a syntheticCollaboration engine in Sync 4.9. Keep that wiring out of deployed services. Use createManagedComments for live comment editing.
