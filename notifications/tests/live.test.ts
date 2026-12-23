import { expect, test } from 'bun:test';
import {
	createActorInbox,
	createNotificationsPack,
	createManagedNotificationsPack,
} from '../src';
import { fixture } from './fixture';
import { createSyncEngine } from '@absolutejs/sync/engine';
test('legacy callbacks require explicit isolation', () =>
	expect(() => createNotificationsPack({} as never)).toThrow());
test.skipIf(!process.env.DISPATCH_TEST_DATABASE_URL)(
	'adoption, withdrawal, retained history, sealed content and lost completion',
	async () => {
		const { db, c, inbox: i, options, email } = await fixture();
		try {
			const choice = { email: true, inApp: true };
			const raw = {
				id: 'one',
				kind: 'news',
				source: 'a',
				expires: 300,
				email,
				inApp: 'private',
			};
			expect(await i.publish({ ...raw, id: 'off' }, null)).toBe('suppressed');
			expect((await i.history()).rows).toHaveLength(0);
			await expect(
				i.setChoice('news', choice, null, { since: 1, review: '?' })
			).rejects.toThrow();
			const { revision } = await i.setChoice('news', choice, null, {
				since: 1,
				review: 'proof',
			});
			await expect(i.setChoice('news', choice, null)).rejects.toThrow();
			await i.publish(raw, revision);
			const off = await i.setChoice(
				'news',
				{ inApp: false, email: false },
				revision
			);
			const engine = createSyncEngine();
			engine.registerPack(
				createManagedNotificationsPack({
					table: 'alerts',
					resolve: async () => i,
				})
			);
			const view = await engine.subscribe({
				collection: 'alerts',
				ctx: {},
				params: undefined,
				onDiff: () => {},
			});
			expect(view.initial.length).toBe(1);
			const next = await i.setChoice('news', choice, off.revision);
			const check = async () => {};
			expect(await i.deliver('one', check)).toBe('suppressed');
			expect(c.calls).toBe(0);
			await i.publish({ ...raw, id: 'two' }, next.revision);
			await expect(
				i.publish({ ...raw, id: 'two', source: 'different' }, next.revision)
			).rejects.toThrow();
			c.loseFinish = true;
			await Promise.allSettled([
				i.deliver('two', check),
				createActorInbox(options).deliver('two', check),
			]);
			expect(c.calls).toBe(1);
			c.loseFinish = false;
			expect(await createActorInbox(options).reconcile('two')).toBe('accepted');
			await i.deliver('two', check);
			expect(c.calls).toBe(1);
			c.lost = true;
			await i.publish({ ...raw, id: 'lost' }, next.revision);
			await expect(i.deliver('lost', check)).rejects.toThrow();
			expect(await i.reconcile('lost')).toBe('started');
			await expect(i.deliver('lost', check)).rejects.toThrow();
			expect(c.calls).toBe(2);
			expect(
				JSON.stringify(
					await db.unsafe('select content from absolute_sync_alerts')
				)
			).not.toContain('private');
			const legacy = {
				id: 'history',
				kind: 'news',
				body: 'earlier',
				source: 'review',
				review: 'proof',
				created: 1,
				expires: 300,
			};
			await expect(i.adoptHistory(legacy, async () => false)).rejects.toThrow();
			await i.adoptHistory(legacy, async () => true);
			expect((await i.history()).rows.some((r) => r.id === legacy.id)).toBe(
				true
			);
			expect((await i.pending()).rows.some((r) => r.id === legacy.id)).toBe(
				false
			);
			c.now = 300;
			expect((await i.history()).rows.length).toBe(0);
		} finally {
			await db.close();
		}
	}
);
