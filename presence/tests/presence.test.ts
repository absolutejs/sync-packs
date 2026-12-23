/**
 * Behavioral tests for `@absolutejs/sync-pack-presence` against an
 * in-memory sync engine. Exercises:
 *
 * - heartbeat upserts (insert then update preserves identity)
 * - leave removes only the calling actor's row
 * - cleanup deletes rows past their TTL
 * - per-channel scoping on the collection
 * - per-scope (workspace) filtering
 * - prefix produces distinct table + collection + mutation names
 * - two pack instances with different prefixes coexist on one engine
 * - permission rejects a forged actorId
 */

import { describe, expect, test } from 'bun:test';
import { createSyncEngine } from '@absolutejs/sync/engine';
import { expectRejection } from '@absolutejs/sync/testing';
import {
	createInMemoryPresenceStore,
	createPresencePack,
	isCurrentlyTyping,
	type PresenceRow
} from '../src';

type Ctx = { userId: string; workspaceId?: string };

describe('createPresencePack', () => {
	test('heartbeat inserts then updates without duplicating rows', async () => {
		const engine = createSyncEngine();
		let clock = 1000;
		engine.registerPack(
			createPresencePack<Ctx>({
				synthetic: true,
				heartbeatTtlSec: 10,
				now: () => clock
			})
		);

		await engine.runMutation(
			'presence:heartbeat',
			{ channel: 'doc-1', state: { typing: false } },
			{ userId: 'alice' }
		);
		clock = 4000;
		await engine.runMutation(
			'presence:heartbeat',
			{ channel: 'doc-1', state: { typing: true } },
			{ userId: 'alice' }
		);

		const subscription = await engine.subscribe<
			PresenceRow,
			{ channel: string }
		>({
			collection: 'presence',
			params: { channel: 'doc-1' },
			ctx: { userId: 'alice' },
			onDiff: () => {}
		});
		expect(subscription.initial.length).toBe(1);
		expect(subscription.initial[0]).toMatchObject({
			actorId: 'alice',
			channel: 'doc-1',
			state: { typing: true },
			heartbeatAt: 4000,
			expiresAt: 14000
		});
	});

	test('leave removes only the calling actor (not other actors in the channel)', async () => {
		const engine = createSyncEngine();
		engine.registerPack(
			createPresencePack<Ctx>({ synthetic: true, heartbeatTtlSec: 60 })
		);

		await engine.runMutation(
			'presence:heartbeat',
			{ channel: 'doc-1', state: null },
			{ userId: 'alice' }
		);
		await engine.runMutation(
			'presence:heartbeat',
			{ channel: 'doc-1', state: null },
			{ userId: 'bob' }
		);
		await engine.runMutation(
			'presence:leave',
			{ channel: 'doc-1' },
			{ userId: 'alice' }
		);

		const subscription = await engine.subscribe<
			PresenceRow,
			{ channel: string }
		>({
			collection: 'presence',
			params: { channel: 'doc-1' },
			ctx: { userId: 'alice' },
			onDiff: () => {}
		});
		const ids = subscription.initial.map((r) => r.actorId);
		expect(ids).toEqual(['bob']);
	});

	test('the cleanup schedule deletes expired rows', async () => {
		const engine = createSyncEngine();
		const store = createInMemoryPresenceStore({ synthetic: true });
		let clock = 1000;
		engine.registerPack(
			createPresencePack<Ctx>({
				synthetic: true,
				heartbeatTtlSec: 10,
				now: () => clock,
				store
			})
		);

		// alice heartbeats at t=1000, expires at 11000
		await engine.runMutation(
			'presence:heartbeat',
			{ channel: 'doc-1', state: null },
			{ userId: 'alice' }
		);
		// bob heartbeats at t=2000, expires at 12000
		clock = 2000;
		await engine.runMutation(
			'presence:heartbeat',
			{ channel: 'doc-1', state: null },
			{ userId: 'bob' }
		);

		expect((store.reader.all({}) as PresenceRow[]).length).toBe(2);

		// Advance past alice's TTL but not bob's, then fire cleanup.
		clock = 11500;
		await engine.runSchedule('presence:cleanup');

		const remaining = store.reader.all({}) as PresenceRow[];
		expect(remaining.length).toBe(1);
		expect(remaining[0]?.actorId).toBe('bob');
	});

	test('subscriptions are scoped to (channel, scope) — two workspaces never see each other', async () => {
		const engine = createSyncEngine();
		engine.registerPack(
			createPresencePack<Ctx>({
				synthetic: true,
				heartbeatTtlSec: 60,
				scope: (ctx) => ctx.workspaceId ?? null
			})
		);

		await engine.runMutation(
			'presence:heartbeat',
			{ channel: 'doc-1', state: null },
			{ userId: 'alice', workspaceId: 'ws-a' }
		);
		await engine.runMutation(
			'presence:heartbeat',
			{ channel: 'doc-1', state: null },
			{ userId: 'bob', workspaceId: 'ws-b' }
		);

		const aliceView = await engine.subscribe<PresenceRow, { channel: string }>({
			collection: 'presence',
			params: { channel: 'doc-1' },
			ctx: { userId: 'alice', workspaceId: 'ws-a' },
			onDiff: () => {}
		});
		const bobView = await engine.subscribe<PresenceRow, { channel: string }>({
			collection: 'presence',
			params: { channel: 'doc-1' },
			ctx: { userId: 'bob', workspaceId: 'ws-b' },
			onDiff: () => {}
		});

		expect(aliceView.initial.map((r) => r.actorId)).toEqual(['alice']);
		expect(bobView.initial.map((r) => r.actorId)).toEqual(['bob']);
	});

	test('two presence packs with different prefixes coexist on one engine', async () => {
		const engine = createSyncEngine();
		engine.registerPack(
			createPresencePack<Ctx>({
				synthetic: true,
				prefix: 'docs_',
				heartbeatTtlSec: 60
			})
		);
		engine.registerPack(
			createPresencePack<Ctx>({
				synthetic: true,
				prefix: 'chat_',
				heartbeatTtlSec: 60
			})
		);

		await engine.runMutation(
			'docs_presence:heartbeat',
			{ channel: 'doc-1', state: null },
			{ userId: 'alice' }
		);
		await engine.runMutation(
			'chat_presence:heartbeat',
			{ channel: 'room-1', state: null },
			{ userId: 'alice' }
		);

		const docsView = await engine.subscribe<PresenceRow, { channel: string }>({
			collection: 'docs_presence',
			params: { channel: 'doc-1' },
			ctx: { userId: 'alice' },
			onDiff: () => {}
		});
		const chatView = await engine.subscribe<PresenceRow, { channel: string }>({
			collection: 'chat_presence',
			params: { channel: 'room-1' },
			ctx: { userId: 'alice' },
			onDiff: () => {}
		});

		expect(docsView.initial.length).toBe(1);
		expect(chatView.initial.length).toBe(1);

		const inspection = engine.inspect();
		expect(inspection.packs.length).toBe(2);
		expect(inspection.packs.map((p) => p.ownsTables.join(','))).toEqual([
			'docs_presence',
			'chat_presence'
		]);
	});

	test('expired rows are not delivered to a fresh subscription', async () => {
		const engine = createSyncEngine();
		let clock = 1000;
		engine.registerPack(
			createPresencePack<Ctx>({
				synthetic: true,
				heartbeatTtlSec: 10,
				now: () => clock
			})
		);

		await engine.runMutation(
			'presence:heartbeat',
			{ channel: 'doc-1', state: null },
			{ userId: 'alice' }
		);
		clock = 20000; // way past 11000 expiry

		const subscription = await engine.subscribe<
			PresenceRow,
			{ channel: string }
		>({
			collection: 'presence',
			params: { channel: 'doc-1' },
			ctx: { userId: 'alice' },
			onDiff: () => {}
		});
		expect(subscription.initial.length).toBe(0);
	});

	test('writes are rejected when getActorId returns nothing', async () => {
		const engine = createSyncEngine();
		engine.registerPack(
			createPresencePack<Ctx>({ synthetic: true, heartbeatTtlSec: 60 })
		);

		const error = await expectRejection(() =>
			engine.runMutation(
				'presence:heartbeat',
				{ channel: 'doc-1', state: null },
				{} // no userId
			)
		);
		expect((error as Error).message).toMatch(
			/getActorId\(ctx\) returned no actor id/
		);
	});

	// ─── 0.2 — cursor updates ────────────────────────────────────────────

	test('presence:cursor patches state.cursor without resetting TTL', async () => {
		const engine = createSyncEngine();
		let clock = 1000;
		engine.registerPack(
			createPresencePack<Ctx>({
				synthetic: true,
				heartbeatTtlSec: 10,
				now: () => clock
			})
		);

		await engine.runMutation(
			'presence:heartbeat',
			{ channel: 'doc-1', state: { name: 'alice', typing: false } },
			{ userId: 'alice' }
		);

		// Cursor update some time later — does NOT bump expiresAt.
		clock = 3000;
		await engine.runMutation(
			'presence:cursor',
			{ channel: 'doc-1', cursor: { x: 42, y: 7 } },
			{ userId: 'alice' }
		);

		const view = await engine.subscribe<PresenceRow, { channel: string }>({
			collection: 'presence',
			ctx: { userId: 'alice' },
			onDiff: () => {},
			params: { channel: 'doc-1' }
		});
		expect(view.initial[0]).toMatchObject({
			state: {
				cursor: { x: 42, y: 7 },
				name: 'alice',
				typing: false
			},
			// Critically: heartbeatAt / expiresAt unchanged from the original
			// heartbeat at t=1000.
			heartbeatAt: 1000,
			expiresAt: 11000
		});
	});

	test('presence:cursor without a prior heartbeat throws', async () => {
		const engine = createSyncEngine();
		engine.registerPack(
			createPresencePack<Ctx>({ synthetic: true, heartbeatTtlSec: 60 })
		);

		const error = await expectRejection(() =>
			engine.runMutation(
				'presence:cursor',
				{ channel: 'doc-1', cursor: { x: 1, y: 2 } },
				{ userId: 'alice' }
			)
		);
		expect((error as Error).message).toMatch(/no heartbeat for/);
	});

	test('engine.inspect() surfaces the pack and its owned table', () => {
		const engine = createSyncEngine();
		engine.registerPack(createPresencePack<Ctx>({ synthetic: true }));

		const inspection = engine.inspect();
		expect(inspection.packs).toEqual([
			{
				name: '@absolutejs/sync-pack-presence',
				version: '0.3.0',
				ownsTables: ['presence'],
				readsTables: []
			}
		]);
		expect(inspection.readers).toContain('presence');
		expect(inspection.writers).toContain('presence');
		expect(inspection.mutations).toContain('presence:heartbeat');
		expect(inspection.mutations).toContain('presence:leave');
		expect(inspection.mutations).toContain('presence:typing');
		expect(inspection.schedules.map((s) => s.name)).toContain(
			'presence:cleanup'
		);
		expect(inspection.collections.map((c) => c.name)).toContain('presence');
	});

	test('presence:typing patches state.typing + state.typingExpiresAt without bumping heartbeat TTL', async () => {
		const engine = createSyncEngine();
		let clock = 1_000;
		engine.registerPack(
			createPresencePack<Ctx, { typing?: boolean }>({
				synthetic: true,
				getActorId: (ctx) => ctx.userId,
				heartbeatTtlSec: 60,
				now: () => clock,
				typingTtlSec: 5
			})
		);

		await engine.runMutation(
			'presence:heartbeat',
			{ channel: 'doc-1', state: {} },
			{ userId: 'alice' }
		);

		clock = 3_000;
		const typingRow = (await engine.runMutation(
			'presence:typing',
			{ channel: 'doc-1', typing: true },
			{ userId: 'alice' }
		)) as PresenceRow<{ typing: boolean; typingExpiresAt: number | null }>;
		expect(typingRow.state.typing).toBe(true);
		expect(typingRow.state.typingExpiresAt).toBe(3_000 + 5_000);
		// Heartbeat TTL stays anchored to the original heartbeat at t=1000.
		expect(typingRow.expiresAt).toBe(1_000 + 60_000);

		// The helper agrees with the timestamp.
		expect(isCurrentlyTyping(typingRow, 4_000)).toBe(true);
		expect(isCurrentlyTyping(typingRow, 8_001)).toBe(false);

		// Clearing typing flips both flag + timestamp.
		const cleared = (await engine.runMutation(
			'presence:typing',
			{ channel: 'doc-1', typing: false },
			{ userId: 'alice' }
		)) as PresenceRow<{ typing: boolean; typingExpiresAt: number | null }>;
		expect(cleared.state.typing).toBe(false);
		expect(cleared.state.typingExpiresAt).toBeNull();
		expect(isCurrentlyTyping(cleared, 4_000)).toBe(false);
	});

	test('presence:typing without a prior heartbeat throws', async () => {
		const engine = createSyncEngine();
		engine.registerPack(
			createPresencePack<Ctx>({
				synthetic: true,
				getActorId: (ctx) => ctx.userId
			})
		);
		const error = await expectRejection(() =>
			engine.runMutation(
				'presence:typing',
				{ channel: 'doc-1', typing: true },
				{ userId: 'alice' }
			)
		);
		expect((error as Error).message).toMatch(/no heartbeat for/);
	});

	test('isCurrentlyTyping returns false for rows without typing state', () => {
		const row: PresenceRow<{ cursor?: unknown }> = {
			id: 'doc-1:alice',
			channel: 'doc-1',
			actorId: 'alice',
			scope: null,
			state: { cursor: { x: 1, y: 2 } },
			expiresAt: 9_999,
			heartbeatAt: 1_000
		};
		expect(isCurrentlyTyping(row, 5_000)).toBe(false);
	});
});
