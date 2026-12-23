# @absolutejs/sync-pack-counters

Subscribe to `counter:openTasks` to receive a single row with `id`, `key`, `value` and `computedAt` in milliseconds. The pack owns no tables. Supply Sync 4.6 readers and publish changes for every tracked table.

## Migrating from 0.2

Replace bare compute functions and implicit user ID checks with verified scope and explicit visibility. Here the host verifies the session, checks the named counter and limits reads to the actor's own workspace tasks.

```ts
engine.registerPack(createCountersPack({
  identify: (ctx, key) => sessions.verifyCounterScope(ctx, key),
  allowRow: (scope, table, row) =>
    table === 'tasks' && isTask(row) &&
    row.tenant === scope.tenant && row.workspace === scope.workspace &&
    row.owner === scope.actor,
  counters: {
    openTasks: {
      visibility: 'private',
      authorize: (_, scope) => permissions.canCountTasks(scope),
      compute: async ({db}) =>
        (await db.where<Task>('tasks', task => !task.done)).length
    }
  }
}))
```

Return nonblank strings for tenant, workspace, actor and permissionRevision. Only explicit public counters accept a null actor. Verify public access and restrict public rows too. Change the revision on every visibility change and call `engine.invalidateReactivePermissions('counter:openTasks')` across replicas to clear active views immediately. Refresh the session before subscribing again. Counts must be nonnegative safe integers.

Use trusted readers scoped at the database boundary. The pack additionally filters all, get and where results before exposing them to compute. A where predicate runs over allowed rows with a full-table dependency. Keep compute read-only and use its verified scope. Prefix collections with the optional prefix field. Reserve `synthetic: true` for offline fixtures using the old function form.
