# @absolutejs/sync-pack-favorites 0.6

```ts
const favorites = createManagedFavorites({
  store, codec, identify, authorize, verifyAdoption, joinResource
})
engine.registerPack(favorites.pack)
const binding = await favorites.binding(ctx)
await favorites.change(ctx, {
  binding, request, changes: [{
    resourceKind: "project", resourceId, expected: 0,
    desired: {saved: true, pinned: false}
  }]
})
```

Use the PostgreSQL or Drizzle store in @absolutejs/sync-pack-utils 0.1.8 and the reviewed cutover below. Return trusted tenant, workspace and actor from identify. Authorize read, write and adopt per exact resource. Optional joinResource receives the verified owner and target and must return matching resourceKind, resourceId and a safe label.

Subscribe to managed_favorites and write managed_favorites:set. Use zero for a new revision and the returned revision for later changes. Pinning requires saved state. Unsaving retains an inactive row and revision. Filter on value.saved for display. Generate a unique request per operation and retain the original binding with the exact command across retries. Resolve conflicts against a fresh read. Continue list(ctx, before, limit) while before exists, including empty pages. Invalidate other workers and direct writes after commit and on permission changes.

## Offline cutover

Stop all old writers. Quarantine queued toggles, records with missing ownership and ambiguous old IDs. Verify full original columns and independent workspace membership. Use adopt(ctx, records, evidence) once per owner with the old id, actorId, resourceKind, resourceId and value containing saved, pinned, createdAt and pinnedAt. Absent timestamps are null. Import only reviewed saved rows. Verify an empty inventory for new owners too. Use fresh request IDs. Old factories are offline fixtures requiring synthetic: true.
