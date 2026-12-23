# @absolutejs/sync-pack-utils

Shared helpers for [`@absolutejs/sync`](https://github.com/absolutejs/sync)
packs. Each helper closes one repeated pattern that showed up across the six
official packs (presence, comments, digest, notifications, favorites,
counters). The goal: make new packs — first- or third-party — cheaper to
write and consistent with what's already shipped.

```bash
bun add @absolutejs/sync-pack-utils
```

## API

### Actor resolution

```ts
import {
	defaultGetActorId,
	resolveActor,
} from '@absolutejs/sync-pack-utils';

// (ctx) => ctx.userId — the conventional default.
const getActorId = config.getActorId ?? defaultGetActorId<MyCtx>();

// Inside a mutation handler: throws UnauthorizedError if no actor id.
// The context string ends up in the error message so logs name the op.
const actorId = resolveActor(getActorId, ctx, 'mypack:create');
```

### Permission builders

```ts
import {
	requireRowOwner,
	requireOwnerOrModerator,
} from '@absolutejs/sync-pack-utils';

permissions: {
	[table]: {
		read: ...,
		// Owner-only writes — uses row.actorId by default; override the
		// field name for packs that use authorId, userId, etc.
		insert: requireRowOwner(getActorId, 'actorId'),
		update: requireRowOwner(getActorId, 'actorId'),
		// Owner OR moderator delete. Falls back to store.getById when
		// actions.delete supplied only the row key (the common case).
		delete: requireOwnerOrModerator({
			actorIdField: 'actorId',
			canModerate,        // optional
			getActorId,
			store,              // { getById }
		}),
	},
},
```

`requireRowOwner` and `requireOwnerOrModerator` are higher-order — call
them once at pack-build time to receive the per-row predicate the engine
expects. Both reject when `getActorId(ctx)` is `undefined` (anonymous
callers can't own a row).

### In-memory store

```ts
import {
	createInMemoryStore,
	type InMemoryStore,
} from '@absolutejs/sync-pack-utils';

type FavoriteRow = { id: string; actorId: string; /* ... */ };

const store: InMemoryStore<FavoriteRow> =
	config.store ?? createInMemoryStore<FavoriteRow>();

engine.registerPack(defineSyncPack({
	// ...
	readers: { favorites: store.reader },
	writers: { favorites: store.writer },
	// store.getById is available for permission + mutation handler use.
}));
```

`createInMemoryStore<Row>()` returns:

- `reader: TableReader<CollectionContext>` — `all()` returns `[...rows.values()]`
- `writer: TableWriter<Row>` — upsert-by-id; `delete` removes by `row.id`
- `getById(id)` — point lookup
- `rows: Map<string, Row>` — direct access (treat as read-only)

Every official pack uses this as its default backing store and exposes a
`store?: ...` config field so consumers can swap in a Postgres / Drizzle /
Redis implementation when they need persistence.

## What's intentionally not here

- **`prefixed(prefix, ...)`**: just use template literals.
  ``${prefix}<my-collection>`` is fine.
- **`defineActorPack(...)`**: a Convex-style abstraction that wraps
  `defineSyncPack` with permission defaults. Decided against — it'd hide
  the engine surface, which is the thing pack authors learn first.
- **Validators / Zod adapters**: out of scope; sync's `field` helper +
  schema is the validation layer.

## Pairing with `@absolutejs/sync/testing`

Pack tests typically pair with `@absolutejs/sync/testing` (added in sync
1.9.2):

```ts
import { expectRejection } from '@absolutejs/sync/testing';
import { resolveActor } from '@absolutejs/sync-pack-utils';

const error = await expectRejection(() => {
	resolveActor(getActorId, {}, 'mypack:do');
	return Promise.resolve();
});
expect(error).toBeInstanceOf(UnauthorizedError);
```

## Versioning

This package stays 0.x indefinitely while the ecosystem settles. When the
six official packs are stable, the helpers will follow.

## Shared PostgreSQL state in 0.1.8

Install SCOPED_SCHEMA once. It preserves the existing absolute_sync_alerts table and Notifications key format. Existing inboxes need no rewrite. Use postgresScopedStore(runner) with a transaction callback providing query(sql, parameters) returning rows, or import drizzleScopedStore from @absolutejs/sync-pack-utils/drizzle and pass a PostgreSQL Drizzle database. Use PostgreSQL READ COMMITTED transactions and a separate connection pool for nested permission lookups. Custom ScopedStore implementations must serialize the complete callback per owner, read their own writes, list keys in descending order and roll back on any exception.

Favorites and Triage require authenticated host codecs. Bind seal(binding, plaintext) and open(binding, ciphertext) to the supplied associated data. Protect keys outside the database. Verify the exact offline inventory, including the original columns, in verifyAdoption. Never parse a legacy colon-delimited key to establish ownership. Independently check missing history, collisions and stopped writers before accepting an empty inventory. Adoption accepts up to 5,000 reviewed records per owner. Hold larger inventories for a planned cutover.

After adoption, scoped state keeps encrypted rows and replay receipts. Use at most 500 changes and 256 KiB per request, with 64 KiB per stored plaintext record. One stale or denied change rolls back the entire batch. Keep original receipts and inactive revisions to prevent replay. Scope client-side caches by the verified binding and clear them on account changes.
