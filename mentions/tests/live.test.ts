import { expect, test } from 'bun:test';
import { fixture } from '../../notifications/tests/fixture';
import { createManagedMentions } from '../src';
test.skipIf(!process.env.DISPATCH_TEST_DATABASE_URL)(
	'verified source, one durable entry across concurrent records',
	async () => {
		const { tenant, db, inbox, c, email } = await fixture();
		try {
			await inbox.setChoice('news', { email: true, inApp: true }, null);
			const record = createManagedMentions({
				kind: 'news',
				verifySource: async (s) => s.tenant === tenant && s.author === 'bob',
				resolve: async () => inbox,
				compose: async () => ({ inApp: 'mention', email }),
			});
			const source = {
				tenant,
				author: 'bob',
				id: 'comment',
				revision: 'v1',
				body: 'hi @alice',
				expires: Date.now() + 60000,
			};
			await expect(record({ ...source, author: 'eve' })).rejects.toThrow();
			await Promise.all([record(source), record(source)]);
			expect((await inbox.history()).rows.length).toBe(1);
			expect((await inbox.history()).rows[0]?.mention?.author).toBe('bob');
			expect(c.calls).toBe(0);
			const pending = await inbox.pending();
			expect(pending.rows.length).toBe(1);
			await inbox.deliver(pending.rows[0]!.id, async () => {});
			expect(c.calls).toBe(1);
			await expect(
				record({ ...source, body: 'changed @alice' })
			).rejects.toThrow();
		} finally {
			await db.close();
		}
	}
);
