import { beforeEach, describe, expect, test } from 'bun:test';
import {
	clearSyncHealthLog,
	createSyncHealthChecks,
	syncHealthEvents
} from '@absolutejs/sync/health';
import { createSyncEngine } from '@absolutejs/sync/engine';
import { createCommentsPack, createInMemoryCommentsStore } from '../src';

type Ctx = { userId?: string };

beforeEach(() => clearSyncHealthLog());

describe('comments health recording', () => {
	test('a store that keeps failing fails sync_pack_stores and names the call', async () => {
		const memory = createInMemoryCommentsStore({synthetic:true});
		const store = {
			...memory,
			writer: {
				...memory.writer,
				insert: () => {
					throw Object.assign(new Error('could not extend file'), {
						code: '53100'
					});
				}
			}
		};
		const engine = createSyncEngine();
		engine.registerPack(
			createCommentsPack<Ctx>({ synthetic:true,
				canReadResource: () => true,
				getActorId: (ctx) => ctx.userId,
				now: () => 1_000,
				store
			})
		);
		for (let attempt = 0; attempt < 3; attempt += 1)
			await expect(
				engine.runMutation(
					'comments:create',
					{ body: 'first', resourceId: 'doc-1' },
					{ userId: 'alice' }
				)
			).rejects.toThrow();
		expect(
			syncHealthEvents('store')
				.filter((event) => !event.ok)
				.map((event) => `${event.key}:${event.kind}`)
		).toContain('comments.writer.insert:full');
		const check = createSyncHealthChecks(engine, { graceMs: 0 }).find(
			(entry) => entry.name === 'sync_pack_stores'
		);
		const result = await check?.check();
		expect(result?.status).toBe('fail');
		expect(result?.observed?.failing).toEqual(['comments.writer.insert']);
	});
});
