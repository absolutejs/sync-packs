import { createHash } from 'node:crypto';
import {
	createManagedScheduler,
	type ManagedSchedulerOptions,
	type ScheduleOccurrence,
	type ScheduleTask,
} from '@absolutejs/queue';
import type {
	ActorInbox,
	InboxStore,
	AlertIntent,
} from '@absolutejs/sync-pack-notifications';
type Window = {
	tenant: string;
	actor: string;
	since: number;
	through: number;
	signal: AbortSignal;
};
type Options = {
	inbox: ActorInbox;
	kind: string;
	store: InboxStore;
	schedule: Omit<ManagedSchedulerOptions, 'task' | 'tenant' | 'synthetic'>;
	build: (
		window: Window
	) => Promise<{
		email: NonNullable<AlertIntent['email']>;
		source: string;
	} | null>;
};
function ensure(v: unknown): asserts v {
	if (!v) throw Error('Digest schedule or cursor requires review');
}
const hash = (...values: unknown[]) =>
	createHash('sha256').update(JSON.stringify(values)).digest('hex');
export function createManagedDigest({
	inbox,
	kind,
	store,
	schedule,
	build,
}: Options) {
	const { actor, tenant } = inbox.scope,
		{ id, configuration, enqueue, now = Date.now } = schedule;
	ensure(
		schedule.agency &&
			store.durable === true &&
			schedule.store.durable === true &&
			kind.trim()
	);
	const cursor = 'digest:' + hash(tenant, actor, kind);
	const read = () =>
		store.transaction(inbox.scope, async (tx) => {
			const n = Number((await tx.get(cursor)) ?? 0);
			ensure(Number.isSafeInteger(n) && n >= 0);
			return n;
		});
	async function advance(time: number) {
		await store.transaction(inbox.scope, async (tx) => {
			const old = Number((await tx.get(cursor)) ?? 0);
			ensure(
				Number.isSafeInteger(old) && Number.isSafeInteger(time) && time <= now()
			);
			if (time > old) await tx.put(cursor, String(time));
		});
	}
	const event = (o: ScheduleOccurrence) =>
		hash(tenant, actor, kind, id, o.key, o.input, o.due);
	async function snapshot() {
		const pref = await inbox.preference(kind);
		const start = Math.max(pref?.since ?? 0, await read());
		return {
			pref,
			start,
			input: hash(
				tenant,
				actor,
				id,
				kind,
				configuration,
				pref?.revision ?? null,
				start
			),
		};
	}
	async function freeze(
		o: ScheduleOccurrence,
		signal: AbortSignal,
		guard: () => Promise<void>
	) {
		signal.throwIfAborted();
		ensure(
			o.tenant === tenant &&
				o.id === id &&
				o.configuration === configuration &&
				o.expires > now()
		);
		const existing = await inbox.status(event(o));
		if (existing) return;
		const { pref, start, input } = await snapshot();
		await guard();
		const payload =
			pref?.email && input === o.input && o.due > start
				? await build({ tenant, actor, since: start, through: o.due, signal })
				: null;
		signal.throwIfAborted();
		await guard();
		ensure(now() < o.expires);
		await inbox.publish(
			{
				scheduled: true,
				id: event(o),
				kind,
				expires: o.expires,
				source: payload?.source ?? o.key,
				...(payload ? { email: payload.email } : {}),
			},
			pref?.revision ?? null
		);
	}
	const task: ScheduleTask = {
		prepare: async () => (await snapshot()).input,
		execute: async (job) => {
			if (!enqueue) await freeze(job, job.signal, job.authorize);
			await job.authorize();
			const state = await inbox.deliver(event(job), job.authorize, true);
			ensure(
				state === 'accepted' || state === 'suppressed' || state === 'empty'
			);
		},
		lookup: async (o) => {
			const state = await inbox.reconcile(event(o));
			if (state === 'accepted') await advance(o.due);
			return state === 'accepted' || state === 'empty' || state === 'suppressed'
				? 'complete'
				: 'unknown';
		},
	};
	const scheduler = createManagedScheduler({
		...schedule,
		tenant,
		task,
		...(enqueue
			? {
					enqueue: async (o: ScheduleOccurrence, signal: AbortSignal) => {
						const guard = async () => {
							signal.throwIfAborted();
							ensure(
								o.expires > now() &&
									(await schedule.authorize(
										{ tenant, id },
										'enqueue',
										structuredClone(o)
									)) === true
							);
						};
						await freeze(o, signal, guard);
						await guard();
						await enqueue(o, signal);
					},
				}
			: {}),
	});
	return scheduler;
}
export async function adoptDigestCursor(
	store: InboxStore,
	inbox: ActorInbox,
	kind: string,
	through: number,
	review: string,
	verify: (evidence: {
		tenant: string;
		actor: string;
		kind: string;
		through: number;
		review: string;
	}) => Promise<boolean>
) {
	const { tenant, actor } = inbox.scope;
	ensure(
		store.durable === true &&
			kind.trim() &&
			review.trim() &&
			Number.isSafeInteger(through) &&
			through >= 0 &&
			through <= Date.now() &&
			(await verify({ tenant, actor, kind, through, review })) === true
	);
	const k = 'digest:' + hash(tenant, actor, kind);
	await store.transaction(inbox.scope, async (tx) => {
		ensure((await tx.get(k)) === undefined);
		await tx.put(k, String(through));
		await tx.put(k + ':review', hash(review, through));
	});
}
