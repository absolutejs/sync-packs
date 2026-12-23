import { test, expect } from 'bun:test';
import {
	createAgency,
	allowAllPolicy,
	createMemoryAgencyStore,
	createMemoryAgencyResults,
} from '@absolutejs/agency';
import {
	createPostgresScheduleStore,
	scheduleMigration,
	adoptSchedule,
	inventorySchedules,
	type ScheduleOccurrence,
} from '@absolutejs/queue';
import { fixture } from '../../notifications/tests/fixture';
import {
	createManagedDigest,
	adoptDigestCursor,
	createDigestPack,
} from '../src';
test('reject unprotected delivery', () =>
	expect(() => createDigestPack({} as never)).toThrow());
test.skipIf(!process.env.DISPATCH_TEST_DATABASE_URL)(
	'Queue handoff freezes approval, verifies re-enrollment boundary and never replays on restart',
	async () => {
		const { c, db, inbox, store, tenant, email } = await fixture();
		try {
			await db.unsafe(scheduleMigration).simple();
			const client = createAgency({
				tenantId: tenant,
				authorize: () => true,
				policyRevision: () => '1',
				policy: allowAllPolicy(),
				store: createMemoryAgencyStore(),
				results: createMemoryAgencyResults(),
				now: () => c.now,
			});
			const choice = { email: true, inApp: false };
			const v = await inbox.setChoice('news', choice, null, {
				since: 5,
				review: 'proof',
			});
			const jobs: ScheduleOccurrence[] = [],
				windows: number[] = [];
			const make = () =>
				createManagedDigest({
					kind: 'news',
					inbox,
					store,
					build: async (w) => {
						windows.push(w.since);
						return { email, source: 'verified' };
					},
					schedule: {
						id: 'alice',
						configuration: 'weekly',
						store: createPostgresScheduleStore({
							query: async (q, a) => db.unsafe(q, a),
						}),
						agency: {
							tenant,
							client,
							durable: true,
							actor: { userId: 'alice', agentId: 'agent', scopes: ['execute'] },
							executor: 'worker',
							effects: ['write'],
						},
						now: () => c.now,
						authorize: async () => true,
						verifyReview: async () => true,
						enqueue: async (job) => {
							jobs.push(job);
						},
					},
				});
			const scheduler = make();
			await adoptDigestCursor(
				store,
				inbox,
				'news',
				20,
				'verified',
				async () => true
			);
			await expect(
				adoptDigestCursor(
					store,
					inbox,
					'news',
					21,
					'verified',
					async () => true
				)
			).rejects.toThrow();
			const entry = inventorySchedules({
				tenant,
				wake: { entries: [{ entry: { tenant, id: 'alice', every: 100 } }] },
			})[0]!;
			await adoptSchedule({
				scheduler,
				entry,
				baseline: 0,
				ttlMs: 5000,
				workersStopped: true,
				actor: 'admin',
				evidence: 'verified',
				configuration: 'weekly',
				catchUp: 'latest',
				review: async () => true,
			});
			expect(await scheduler.tick()).toBe('queued');
			expect(JSON.stringify(jobs)).not.toContain('private');
			expect((await inbox.pending()).rows.length).toBe(0);
			c.now = 110;
			const revoked = await inbox.setChoice(
				'news',
				{ ...choice, email: false },
				v.revision
			);
			c.now = 120;
			await inbox.setChoice('news', choice, revoked.revision);
			await make().processJob(jobs[0]!);
			expect(c.calls).toBe(0);
			expect(await scheduler.tick()).toBe('completed');
			c.now = 200;
			expect(await make().tick()).toBe('queued');
			await make().processJob(jobs[1]!);
			await make().processJob(jobs[1]!);
			expect(await make().tick()).toBe('completed');
			expect(c.calls).toBe(1);
			c.now = 300;
			expect(await make().tick()).toBe('queued');
			expect(windows).toEqual([20, 120, 200]);
		} finally {
			await db.close();
		}
	}
);
