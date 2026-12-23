import { createHash } from 'node:crypto';
import {
	createDispatcher,
	lookupEmailReceipt,
	notificationRequest,
	DispatchSuppressedError,
	type EmailAdapter,
	type DispatchProtection,
	type EmailMessage,
	type NotificationPolicy,
	type NotificationRequest,
} from '@absolutejs/dispatch';
export type InboxOwner = { tenant: string; actor: string };
export type InboxTransaction = {
	get(key: string): Promise<string | undefined>;
	put(key: string, value: string): Promise<void>;
	list(prefix: string, limit: number, before?: string): Promise<string[]>;
};
export type InboxStore = {
	durable: true;
	transaction<T>(
		owner: InboxOwner,
		work: (tx: InboxTransaction) => Promise<T>,
	): Promise<T>;
};
type Runner = {
	transaction<T>(
		work: (tx: {
			query(
				q: string,
				params: unknown[],
			): Promise<{ rows: Record<string, unknown>[] }>;
		}) => Promise<T>,
	): Promise<T>;
};
export const INBOX_SCHEMA = `CREATE TABLE IF NOT EXISTS absolute_sync_alerts(owner_key text NOT NULL,k text NOT NULL,content text NOT NULL,PRIMARY KEY(owner_key,k))`;
function need(x: unknown): asserts x {
	if (!x) throw Error('Notification denied, stale or awaiting review');
}
function fields(...x: string[]) {
	need(
		x.every(
			(v) =>
				typeof v === 'string' && v.trim() === v && v.length && v.length <= 1024,
		),
	);
}
function hash(...x: unknown[]) {
	return createHash('sha256').update(JSON.stringify(x)).digest('hex');
}
export function postgresInboxStore(runner: Runner): InboxStore {
	return {
		durable: true,
		transaction: ({ tenant, actor }, work) => {
			fields(tenant, actor);
			const owner = hash(tenant, actor);
			return runner.transaction(async (sql) => {
				await sql.query(
					'SELECT pg_advisory_xact_lock(hashtextextended($1,5264))',
					[owner],
				);
				return work({
					async get(k) {
						return (
							await sql.query(
								'SELECT content FROM absolute_sync_alerts WHERE owner_key=$1 AND k=$2',
								[owner, k],
							)
						).rows[0]?.content as string | undefined;
					},
					async put(k, v) {
						await sql.query(
							'INSERT INTO absolute_sync_alerts VALUES($1,$2,$3) ON CONFLICT(owner_key,k) DO UPDATE SET content=excluded.content',
							[owner, k, v],
						);
					},
					async list(prefix, limit, before) {
						return (
							await sql.query(
								'SELECT k FROM absolute_sync_alerts WHERE owner_key=$1 AND starts_with(k,$2) AND ($3::text IS NULL OR k<$3) ORDER BY k DESC LIMIT $4',
								[owner, prefix, before ?? null, limit],
							)
						).rows.map((x) => String(x.k));
					},
				});
			});
		},
	};
}
type Approval = { evidence: string; purpose: string; essential: boolean };
export type AlertIntent = {
	mention?: {
		author: string;
		sourceId: string;
		revision: string;
		username: string;
	};
	scheduled?: true;
	id: string;
	kind: string;
	expires: number;
	source: string;
	inApp?: string;
	email?: {
		message: Pick<EmailMessage, 'to' | 'from' | 'subject' | 'text' | 'html'>;
		approval: Approval;
	};
};
type Choice = {
	inApp: boolean;
	email: boolean;
	revision: string;
	since: number;
};
type Status = 'pending' | 'started' | 'accepted' | 'suppressed' | 'empty';
type Entry = {
	binding: string;
	status: Status;
	revision: string;
	intent: AlertIntent;
	provider: string;
	account: string;
	cutover: string;
	created: number;
	readAt?: number;
};
export type InboxOptions = InboxOwner & {
	store: InboxStore;
	visibleMention?: (
		scope: InboxOwner,
		mention: NonNullable<AlertIntent['mention']>,
	) => Promise<boolean>;
	verifyAdoption?: (
		owner: InboxOwner,
		kind: string,
		choice: { email: boolean; inApp: boolean; since: number; review: string },
	) => Promise<boolean>;
	codec: {
		seal(binding: string, plaintext: string): Promise<string>;
		open(binding: string, ciphertext: string): Promise<string>;
	};
	permission: (scope: InboxOwner, step: string, id: string) => Promise<boolean>;
	verify: (scope: InboxOwner, entry: AlertIntent) => Promise<boolean>;
	email?: {
		adapter: EmailAdapter;
		protection: DispatchProtection;
		preferences: NotificationPolicy & {
			prepare: (r: NotificationRequest, a: Approval) => Promise<boolean>;
		};
	};
	now?: () => number;
};
export function createActorInbox(options: InboxOptions) {
	const {
		tenant,
		actor,
		permission,
		store,
		codec,
		verify,
		email,
		now = Date.now,
	} = options;
	fields(tenant, actor);
	need(
		store?.durable === true &&
			typeof codec?.open === 'function' &&
			typeof codec.seal === 'function',
	);
	const scope = Object.freeze({ tenant, actor });
	const guard = async (step: string, id: string) => {
		fields(id);
		need((await permission(scope, step, id)) === true);
	};
	const visible = async (intent: AlertIntent) =>
		intent.kind !== 'comment.mention' ||
		(!!intent.mention &&
			(await options.visibleMention?.(
				scope,
				structuredClone(intent.mention),
			)) === true);
	const transact = <T>(fn: (tx: InboxTransaction) => Promise<T>) =>
		store.transaction(scope, fn);
	const binding = (k: string) => hash(tenant, actor, k);
	async function put(tx: InboxTransaction, k: string, v: unknown) {
		const data = JSON.stringify(v);
		need(Buffer.byteLength(data) <= 1048576);
		const encrypted = await codec.seal(binding(k), data);
		need(
			typeof encrypted === 'string' &&
				encrypted.length &&
				encrypted !== data &&
				(await codec.open(binding(k), encrypted)) === data,
		);
		await tx.put(k, encrypted);
	}
	async function get<T>(
		tx: InboxTransaction,
		k: string,
	): Promise<T | undefined> {
		const data = await tx.get(k);
		if (data === undefined) return;
		return JSON.parse(await codec.open(binding(k), data));
	}
	const pref = (tx: InboxTransaction, kind: string) =>
		get<Choice>(tx, 'pref:' + hash(kind));
	const preference = async (kind: string) => {
		await guard('preferences', kind);
		return transact((tx) => pref(tx, kind));
	};
	const key = (id: string) => 'event:' + hash(id);
	const load = (tx: InboxTransaction, id: string) => get<Entry>(tx, key(id));
	const operation = (id: string) => hash(tenant, actor, id);
	function message(row: Entry): EmailMessage {
		const m = row.intent.email!.message;
		need(
			typeof m.to === 'string' &&
				typeof m.from === 'string' &&
				typeof m.subject === 'string' &&
				Object.keys(m).every((k) =>
					['to', 'from', 'subject', 'text', 'html'].includes(k),
				),
		);
		return {
			...m,
			tenant,
			idempotencyKey: row.cutover + ':' + operation(row.intent.id),
		};
	}
	async function setChoice(
		kind: string,
		values: { email: boolean; inApp: boolean },
		expected: string | null,
		adoption?: { since: number; review: string },
	) {
		const { email, inApp } = values;
		need(typeof email === 'boolean' && typeof inApp === 'boolean');
		const review = adoption && structuredClone(adoption);
		if (review) {
			fields(review.review);
			need(
				(await options.verifyAdoption?.(scope, kind, {
					email,
					inApp,
					...review,
				})) === true,
			);
			need(
				expected === null &&
					Number.isSafeInteger(review.since) &&
					review.since >= 0 &&
					review.since <= now(),
			);
		}
		return transact(async (tx) => {
			await guard(review ? 'adopt' : 'save', kind);
			const old = await pref(tx, kind);
			need((old?.revision ?? null) === expected);
			const next = {
				email,
				inApp,
				revision: crypto.randomUUID(),
				since: review?.since ?? (old?.email && email ? old.since : now()),
			};
			await put(tx, 'pref:' + hash(kind), next);
			if (review) await put(tx, 'review:' + next.revision, review);
			return next;
		});
	}
	async function publish(raw: AlertIntent, revision: string | null) {
		const intent = structuredClone(raw),
			{ id, kind, expires } = intent;
		fields(id, kind, intent.source);
		need(Number.isSafeInteger(expires) && expires > now());
		need(await visible(intent));
		const fingerprint = hash(intent, revision);
		await guard('publish', id);
		need((await verify(scope, structuredClone(intent))) === true);
		return transact(async (tx) => {
			const existing = await load(tx, id);
			if (existing) {
				need(existing.binding === fingerprint);
				return existing.status;
			}
			const choice = await pref(tx, kind);
			need((choice?.revision ?? null) === revision);
			const row: Entry = {
				intent,
				revision: revision ?? '',
				binding: fingerprint,
				created: now(),
				provider: email?.adapter.name ?? '',
				account: email?.protection.account ?? '',
				cutover: email?.protection.cutover ?? '',
				status: intent.email ? 'suppressed' : 'empty',
			};
			if (!choice?.inApp) delete intent.inApp;
			if (choice?.email && intent.email) {
				need(
					email &&
						email.protection.tenant === tenant &&
						intent.email.approval.purpose === kind,
				);
				need(
					(await email.preferences.prepare(
						notificationRequest(row.account, 'email', message(row)),
						structuredClone(intent.email.approval),
					)) === true,
				);
				row.status = 'pending';
			} else delete intent.email;
			await guard('publish', id);
			need(expires > now());
			await put(tx, key(id), row);
			if (intent.inApp)
				await put(
					tx,
					'history:' + String(row.created).padStart(16, '0') + ':' + hash(id),
					id,
				);
			return row.status;
		});
	}
	async function status(id: string) {
		await guard('inspect', id);
		return transact(async (tx) => (await load(tx, id))?.status);
	}
	async function finish(id: string, next: 'accepted' | 'suppressed') {
		return transact(async (tx) => {
			const row = await load(tx, id);
			need(row && (row.status === 'started' || row.status === next));
			row.status = next;
			delete row.intent.email;
			await put(tx, key(id), row);
			return next;
		});
	}
	async function deliver(
		id: string,
		check: () => Promise<void>,
		scheduled = false,
	) {
		await guard('deliver', id);
		await check();
		const row = await transact(async (tx) => {
			const r = await load(tx, id);
			need(r);
			need((r.intent.scheduled === true) === scheduled);
			if (r.status !== 'pending') return r;
			const p = await pref(tx, r.intent.kind);
			if (
				!(await visible(r.intent)) ||
				!p?.email ||
				p.revision !== r.revision ||
				now() >= r.intent.expires
			) {
				r.status = 'suppressed';
				delete r.intent.email;
			} else r.status = 'started';
			await put(tx, key(id), r);
			return { ...r, claimed: true };
		});
		if (row.status !== 'started') return row.status;
		need(
			'claimed' in row &&
				email &&
				row.account === email.protection.account &&
				row.provider === email.adapter.name &&
				row.cutover === email.protection.cutover &&
				tenant === email.protection.tenant,
		);
		const current = async (request: NotificationRequest) => {
			if (
				!(await visible(row.intent)) ||
				(await email.preferences.verify(request)) !== true ||
				(await verify(scope, structuredClone(row.intent))) !== true
			)
				return false;
			await guard('deliver', id);
			await check();
			const choice = await transact((tx) => pref(tx, row.intent.kind));
			await check();
			return (
				choice?.revision === row.revision &&
				choice.email &&
				row.intent.expires > now()
			);
		};
		const dispatcher = createDispatcher({
			email: email.adapter,
			onError: () => {},
			protection: { ...email.protection, preferences: { verify: current } },
		});
		try {
			await dispatcher.email(message(row));
		} catch (e) {
			if (e instanceof DispatchSuppressedError) return finish(id, 'suppressed');
			throw Error('Verify Dispatch receipt before closure');
		}
		return finish(id, 'accepted');
	}
	async function reconcile(id: string) {
		await guard('reconcile', id);
		const row = await transact((tx) => load(tx, id));
		if (!row || row.status !== 'started') return row?.status;
		need(
			email &&
				row.account === email.protection.account &&
				email.protection.tenant === tenant &&
				row.cutover === email.protection.cutover,
		);
		const result = await lookupEmailReceipt(
			email.protection,
			row.provider,
			message(row),
			() => permission(scope, 'reconcile', id),
		);
		need(result?.kind !== 'invalid');
		return result ? finish(id, result.kind) : 'started';
	}
	async function history(limit = 50, before?: string) {
		need(Number.isSafeInteger(limit) && limit > 0 && limit <= 200);
		await guard('list', actor);
		return transact(async (tx) => {
			const keys = await tx.list('history:', limit, before),
				rows = [];
			for (const k of keys) {
				const id = await get<string>(tx, k);
				need(id);
				const row = await load(tx, id);
				need(row);
				if (
					row.intent.expires > now() &&
					row.intent.inApp &&
					(await visible(row.intent)) &&
					(await permission(scope, 'read', id)) === true
				)
					rows.push({
						id,
						...(row.intent.mention
							? { mention: structuredClone(row.intent.mention) }
							: {}),
						kind: row.intent.kind,
						body: row.intent.inApp,
						created: row.created,
						expires: row.intent.expires,
						readAt: row.readAt ?? null,
					});
			}
			return { rows, before: keys.at(-1) };
		});
	}
	async function markRead(id: string) {
		return transact(async (tx) => {
			await guard('read', id);
			const row = await load(tx, id);
			need(
				row?.intent.inApp &&
					row.intent.expires > now() &&
					(await visible(row.intent)),
			);
			row.readAt ??= now();
			await put(tx, key(id), row);
			return row.readAt;
		});
	}
	async function pending(limit = 50, before?: string) {
		need(Number.isSafeInteger(limit) && limit > 0 && limit <= 200);
		await guard('pending', actor);
		return transact(async (tx) => {
			const keys = await tx.list('event:', limit, before),
				rows = [];
			for (const k of keys) {
				const row = await get<Entry>(tx, k);
				need(row);
				if (
					!row.intent.scheduled &&
					(row.status === 'started' || row.status === 'pending')
				)
					rows.push({
						id: row.intent.id,
						status: row.status,
						expires: row.intent.expires,
					});
			}
			return { rows, before: keys.at(-1) };
		});
	}
	async function adoptHistory(
		value: {
			id: string;
			kind: string;
			body: string;
			source: string;
			created: number;
			expires: number;
			review: string;
		},
		verifyHistory: (
			scope: InboxOwner,
			record: typeof value,
		) => Promise<boolean>,
	) {
		const v = structuredClone(value);
		fields(v.id, v.kind, v.source, v.review);
		need(
			typeof v.body === 'string' &&
				v.body.length &&
				Number.isSafeInteger(v.created) &&
				v.created >= 0 &&
				v.created <= now() &&
				Number.isSafeInteger(v.expires) &&
				v.expires > now(),
		);
		await guard('adopt', v.id);
		need((await verifyHistory(scope, structuredClone(v))) === true);
		return transact(async (tx) => {
			need(!(await load(tx, v.id)));
			const entry: Entry = {
				intent: {
					id: v.id,
					kind: v.kind,
					source: v.source,
					expires: v.expires,
					inApp: v.body,
				},
				created: v.created,
				revision: 'legacy',
				provider: '',
				account: '',
				cutover: '',
				status: 'empty',
				binding: hash('history', v),
			};
			await put(tx, key(v.id), entry);
			await put(tx, 'review:' + hash(v.id), v.review);
			await put(
				tx,
				'history:' + String(v.created).padStart(16, '0') + ':' + hash(v.id),
				v.id,
			);
		});
	}
	return Object.freeze({
		scope,
		adoptHistory,
		pending,
		preference,
		setChoice,
		publish,
		status,
		deliver,
		reconcile,
		history,
		markRead,
	});
}
export type ActorInbox = ReturnType<typeof createActorInbox>;
