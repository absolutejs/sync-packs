# @absolutejs/sync-pack-triage 0.7

```ts
const triage = createManagedTriage({
  identify, authorize, verifyAdoption, store, codec, activity
})
engine.registerPack(triage.pack)
const binding = await triage.binding(ctx)
await triage.change(ctx, {
  binding, request, changes: [{
    resourceKind: "thread", resourceId, expected: 0,
    desired: {seen: true, status: "snoozed", snoozedUntil: until}
  }]
})
```

Use @absolutejs/sync-pack-utils 0.1.8 for transactional PostgreSQL and Drizzle storage. Require verified tenant, workspace and actor from identify. Check read, write and adopt per resource. Return the verified latest activity time in epoch milliseconds or null from activity. Future activity fails closed.

Subscribe to managed_triage and write managed_triage:set. Submit explicit seen, muted, status or a combination. Supported status values are active, dismissed and snoozed. A null snoozedUntil sleeps until new activity. Dismissal persists until explicitly changed. Read effective and unread from list(ctx, before, limit) and continue while before exists. Changes use revision zero for a new row and the exact current revision thereafter. Keep the original owner binding, stable request ID and exact ordered changes together across retries. On conflicts review fresh state.

## Live invalidation

Use createTriageWake with a unique Queue managed schedule per tenant and workspace. Supply a durable store, Agency, authorization, review and configuration, plus workspace, invalidate and confirmed. Invalidate the managed_triage view for that workspace and persist the operation acknowledgement. Confirm only from independent durable lookup. Uncertain outcomes stay held in Queue. The task never mutates saved state. Also invalidate on activity and ACL changes, direct writes and commits on other workers.

## Offline cutover

Stop legacy writers and wake schedules. Review the original actor, tenant, workspace, resource kind, resource ID and timestamps from independent evidence. Quarantine conflicting or incomplete records and interrupted operations. Pass adopt(ctx, records, evidence) the verified original id, actorId, resourceKind, resourceId and value containing status, updatedAt, lastSeenAt, mutedAt, dismissedAt, snoozedAt and snoozedUntil. Use null for absent timestamps. Verify empty inventories too. Use fresh request IDs. The legacy factories including the old PostgreSQL patch adapter require synthetic: true for offline tests.
