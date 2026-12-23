# @absolutejs/sync-packs

Feature packs for [`@absolutejs/sync`](https://github.com/absolutejs/sync) — a
private workspace monorepo. Each pack is published as its own npm package and
plugs into a `SyncEngine` with one `engine.registerPack(...)` call. See
[`syncPacks.design.md`](https://github.com/absolutejs/sync/blob/main/src/engine/syncPacks.design.md)
for the API rationale.

| Pack         | Package                            | What it ships                                                      | Status     |
| ------------ | ---------------------------------- | ------------------------------------------------------------------ | ---------- |
| `presence/` | `@absolutejs/sync-pack-presence` | Scoped ephemeral sessions and leave handling | 0.8.0 |
| `comments/` | `@absolutejs/sync-pack-comments` | Revisioned threads and managed alerts | 0.9.0 |
| `chat/` | `@absolutejs/sync-pack-chat` | Managed SQLite and PostgreSQL history | 0.3.0 |
| `digest/` | `@absolutejs/sync-pack-digest` | Managed Queue and Dispatch digests | 0.5.0 |
| `notifications/` | `@absolutejs/sync-pack-notifications` | Protected actor inbox | 0.7.2 |
| `favorites/` | `@absolutejs/sync-pack-favorites` | Scoped saved and pinned resources | 0.6.0 |
| `counters/`  | `@absolutejs/sync-pack-counters`   | Read-set-tracked live counters via `defineReactiveQuery`           | ✅ 0.1.0    |
| `mentions/` | `@absolutejs/sync-pack-mentions` | Verified mentions with atomic notification intents | 0.5.0 |
| `triage/` | `@absolutejs/sync-pack-triage` | Revisioned triage and managed wake invalidation | 0.7.0 |
| `utils/` | `@absolutejs/sync-pack-utils` | Transactional state, identity and storage helpers | 0.1.8 |

## Why packs

Convex's "Components" model bundles schema + mutations + scheduled jobs +
permissions as a reusable unit, and it's their stickiest moat — pulling one
out means rewriting the application. Sync packs ship the same productivity
**as a portable unit**: one npm install, one factory call. No lock-in.

## Design rules (locked, do not re-debate)

- **Register the managed pack.** For Presence, Favorites and Triage register the factory result’s `pack` field. See each README for migration instructions.
  Namespacing (table prefix) and config injection (host's user table,
  `getActorId`, `scope`) are the pack's job — the engine does not rewrite
  names.
- **Composition is subscription-only.** Packs subscribe to each other's
  collections. Packs MUST NOT call cross-pack `engine.runMutation`.
- **Plain data + identity helper.** A pack is the `SyncPack` record returned
  from `defineSyncPack(pack)` — JSON-inspectable, no classes.
- **Generic params are `any`, not `unknown`.** TypeScript function-parameter
  contravariance forces this; matches the engine's internal maps.
- **0.x through pack #3.** Don't promote `SyncPack` to v1 until presence +
  comments + digest all ship and the API has been exercised.

The [chat pack](./chat) exposes account-scoped live conversations and message history, with a transactional SQLite store shared by ingestion workers and Sync readers.
