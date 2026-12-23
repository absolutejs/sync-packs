import { SQL } from 'bun';
import {
	createActorInbox,
	postgresInboxStore,
	INBOX_SCHEMA,
	type InboxOptions,
} from '../src';
import {
	createPostgresDispatchLedger,
	DISPATCH_SCHEMA_SQL,
	type DispatchRecord,
	consumeDispatchPermit,
	recheckDispatchPermit,
} from '@absolutejs/dispatch';
export async function fixture() {
	const db = new SQL(process.env.DISPATCH_TEST_DATABASE_URL!);
	const runner = {
		transaction: async <T>(
			fn: (tx: {
				query: (
					q: string,
					args?: readonly unknown[]
				) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
			}) => Promise<T>
		) =>
			db.begin(async (tx) =>
				fn({
					query: async (q, args) => {
						const rows = await tx.unsafe(q, [...(args ?? [])] as never);
						return { rows, rowCount: rows.count };
					},
				})
			) as Promise<T>,
	};
	await db.unsafe(INBOX_SCHEMA + ';' + DISPATCH_SCHEMA_SQL).simple();
	const vault = new Map<string, string>(),
		tenant = crypto.randomUUID(),
		actor = 'alice',
		account = 'mail',
		receipts = new Map<string, DispatchRecord>();
	const store = postgresInboxStore(runner);
	const c = {
		calls: 0,
		lost: false,
		now: 100,
		allowed: true,
		loseFinish: false,
		permit: true,
	};
	const permissions = new Map<string, string>();
	const preferences = {
		prepare: async (r: { operation: string; fingerprint: string }) => {
			permissions.set(r.operation, r.fingerprint);
			return true;
		},
		verify: async (r: { operation: string; fingerprint: string }) =>
			c.permit && permissions.get(r.operation) === r.fingerprint,
	};
	const ledger = createPostgresDispatchLedger({
		tenant,
		account,
		runner,
		verifyReview: async () => false,
		results: {
			load: async (k) => receipts.get(k)!,
			save: async (k, v) => {
				receipts.set(k, v);
			},
		},
	});
	const options: InboxOptions = {
		tenant,
		actor,
		now: () => c.now,
		store,
		verifyAdoption: async (_s, _k, e) => e.review === 'proof',
		verify: async () => c.allowed,
		permission: async () => c.allowed,
		codec: {
			seal: async (b, v) => {
				if (c.loseFinish && JSON.parse(v)?.status === 'accepted')
					throw Error('lost commit');
				const k = crypto.randomUUID();
				vault.set(b + k, v);
				return k;
			},
			open: async (b, k) => vault.get(b + k)!,
		},
		email: {
			preferences,
			adapter: {
				name: 'offline',
				send: async (m) => {
					await recheckDispatchPermit(consumeDispatchPermit(m, 'offline'));
					c.calls++;
					if (c.lost) throw Error('unknown');
					return { at: Date.now(), id: 'verified', provider: 'offline' };
				},
			},
			protection: {
				ledger,
				preferences,
				tenant,
				account,
				cutover: 'v1',
				authorize: async () => true,
				approve: async (a) => ({
					...a,
					authorizationId: crypto.randomUUID(),
					expiresAt: Date.now() + 30000,
				}),
				retriesDisabled: async () => true,
				verifyAcceptance: async (_a, r) => r.id === 'verified',
			},
		},
	};
	const inbox = createActorInbox(options);
	const email = {
		message: {
			to: 'alice@example.invalid',
			from: 'service@example.invalid',
			subject: 'private',
			text: 'hello',
		},
		approval: { evidence: 'proof', purpose: 'news', essential: false },
	};
	return { db, c, inbox, options, store, tenant, email };
}
