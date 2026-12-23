import { beforeEach, describe, expect, test } from 'bun:test';
import { clearSyncHealthLog, syncHealthEvents } from '@absolutejs/sync/health';
import { createSyncEngine } from '@absolutejs/sync/engine';
import { createMentionsPack } from '../src';

type Ctx = { userId?: string };

beforeEach(() => clearSyncHealthLog());

describe('mentions health recording', () => {
	test('the onMention hook is recorded as delivery, and the store as a pack store', async () => {
		const engine = createSyncEngine();
		let calls = 0;
		engine.registerPack(
			createMentionsPack<Ctx>({ synthetic:true,
				getActorId: (ctx) => ctx.userId,
				now: () => 1_000,
				onMention: () => {
					calls += 1;
					if (calls === 2)
						throw Object.assign(new Error('connect ECONNREFUSED'), {
							code: 'ECONNREFUSED'
						});
				}
			})
		);
		await engine.runMutation(
			'mentions:record',
			{
				body: '@bob and @carol look at this',
				sourceId: 'c-1',
				sourceKind: 'comment'
			},
			{ userId: 'alice' }
		);
		expect(
			syncHealthEvents('send').map(
				(event) => `${event.key}:${event.ok ? 'ok' : event.kind}`
			)
		).toEqual(['mentions.onMention:ok', 'mentions.onMention:down']);
		expect(
			syncHealthEvents('store').some(
				(event) => event.key === 'mentions.writer.insert' && event.ok
			)
		).toBe(true);
	});
});
