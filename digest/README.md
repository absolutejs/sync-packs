# @absolutejs/sync-pack-digest 0.5

Stop old cron workers. Provision one stable Queue managed schedule ID per tenant, actor and digest kind, using a durable schedule store and Agency. Use the same durable InboxStore and verified actor inbox as Notifications 0.7.

```ts
const scheduler = createManagedDigest({
  inbox, store, kind, schedule,
  build: async ({tenant, actor, since, through, signal}) =>
    buildApprovedEmail({tenant, actor, since, through, signal})
})
```

Build only activity after since through the due time. Return null for no content or {source, email: {message, approval}} with approval purpose equal to kind. Enforce the exact audience and source in the inbox verifier. Configure the Queue supervisor, live authorization, review checks and Agency actions for both enqueue and execution. Optional enqueue receives only the occurrence after protected persistence. Deliver via the same scheduler on the worker. The verified Dispatch acceptance advances the cursor. Unknown outcomes require receipt reconciliation and review.

Use adoptDigestCursor only for an independently verified high-water mark with a review reference. Quarantine pending legacy sends and never import them as new work. New opt-ins reset the earliest activity time. For previews use createDigestPack with dryRun: true, listActors, buildDigest and onActorPreview. Callback senders are restricted to explicit synthetic fixtures.
