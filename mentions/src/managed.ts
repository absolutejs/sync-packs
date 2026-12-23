import { createHash } from 'node:crypto';
import { parseMentions } from './index';
import type {
	ActorInbox,
	AlertIntent,
} from '@absolutejs/sync-pack-notifications';

type Source = {
	tenant: string;
	author: string;
	id: string;
	revision: string;
	body: string;
	expires: number;
};
type Options = {
	verifySource: (source: Source) => Promise<boolean>;
	resolve: (
		source: Source,
		username: string
	) => Promise<ActorInbox | undefined>;
	compose: (
		source: Source,
		actor: string
	) => Promise<Pick<AlertIntent, 'inApp' | 'email'>>;
	kind: string;
};
const hash = (...values: unknown[]) =>
	createHash('sha256').update(JSON.stringify(values)).digest('hex');
export function createManagedMentions({
	verifySource,
	resolve,
	compose,
	kind,
}: Options) {
	return async (raw: Source) => {
		const source = structuredClone(raw);
		const { tenant, author, id, revision, body, expires } = source;
		const check = async () => {
			if (
				![tenant, author, id, revision, kind].every(
					(s) => typeof s === 'string' && s.trim()
				) ||
				typeof body !== 'string' ||
				Buffer.byteLength(body) > 131072 ||
				!Number.isSafeInteger(expires) ||
				expires <= Date.now() ||
				(await verifySource(structuredClone(source))) !== true
			)
				throw Error('Unverified mention');
		};
		await check();
		const matches = parseMentions(body);
		if (matches.length > 100) throw Error('Too many mentions');
		const seen = new Set<string>(),
			result = [];
		for (const { username } of matches) {
			await check();
			const inbox = await resolve(structuredClone(source), username);
			if (!inbox) continue;
			const actor = inbox.scope.actor;
			if (inbox.scope.tenant !== tenant) throw Error('Mention tenant mismatch');
			if (author === actor || seen.has(actor)) continue;
			seen.add(actor);
			const eventId = hash('mention', tenant, id, revision, actor);
			const pref = await inbox.preference(kind);
			const content =
				pref?.email || pref?.inApp
					? await compose(structuredClone(source), actor)
					: {};
			await check();
			const status = await inbox.publish(
				{
					id: eventId,
					kind,
					expires,
					mention: { author, sourceId: id, revision, username },
					source: hash(tenant, author, id, revision, body),
					...(content.inApp ? { inApp: content.inApp } : {}),
					...(content.email ? { email: content.email } : {}),
				},
				pref?.revision ?? null
			);
			result.push({ id: eventId, actor, status });
		}
		return result;
	};
}
