import { beforeEach, describe, expect, test } from 'bun:test';
import { clearSyncHealthLog, syncHealthEvents } from '@absolutejs/sync/health';
import { createSyncEngine } from '@absolutejs/sync/engine';
import { createDigestPack, type DigestPayload } from '../src';

type Ctx = { userId?: string };

const seen = (series: 'send' | 'store') =>
	syncHealthEvents(series).map(
		(event) => `${event.key}:${event.ok ? 'ok' : event.kind}`
	);

beforeEach(() => clearSyncHealthLog());

describe('digest health recording', () => {
	test('sends, digest builds, actor lists and cursor writes are recorded', async () => {
		const engine = createSyncEngine();
		engine.registerPack(
			createDigestPack<Ctx>({ synthetic:true,
				buildDigest: async (actorId): Promise<DigestPayload> => ({
					body: 'digest',
					subject: 'daily',
					to: `${actorId}@example.com`
				}),
				listActors: () => ['alice', 'bob'],
				now: () => 10_000,
				onActorFailure: () => {},
				send: async (message) => {
					if (message.to.startsWith('bob'))
						throw Object.assign(new Error('Too Many Requests'), {
							status: 429
						});
				}
			})
		);
		await engine.runSchedule('digest:fire');
		expect(seen('send')).toEqual(['digest.send:ok', 'digest.send:busy']);
		expect(seen('store')).toEqual(
			expect.arrayContaining([
				'digest.listActors:ok',
				'digest.buildDigest:ok',
				'digest.writer.insert:ok'
			])
		);
	});
});
