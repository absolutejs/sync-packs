# @absolutejs/sync-pack-mentions 0.5

Stop legacy onMention callbacks. Use the PostgreSQL or equivalent transactional inbox from Notifications 0.7. Verify the original source revision, tenant, author, body and expiry against the authoritative source. Resolve usernames only inside that tenant and check access to the source.

```ts
const record = createManagedMentions({kind, verifySource, resolve, compose})
await record({tenant, author, id, revision, body, expires})
```

Compose returns optional inApp text and an optional approved email for the same kind. Each recipient gets one protected record containing the mention and notification intent in a single transaction. Different recipients commit separately. Keep composition deterministic for retries. Route pending email through the inbox Dispatch worker. Never send inside compose or resolve.

Review historical ownership and source evidence offline. Only adopt unexpired history using inbox.adoptHistory. Quarantine uncertain deliveries and never replay legacy hooks. createMentionsPack requires synthetic: true for offline fixtures. parseMentions remains available without storage.
