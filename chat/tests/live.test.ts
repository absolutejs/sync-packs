import {
  createAgency,
  allowAllPolicy,
  createMemoryAgencyStore,
  createMemoryAgencyResults,
} from "@absolutejs/agency";
import {
  createPostgresScheduleStore,
  scheduleMigration,
  adoptSchedule,
  inventorySchedules,
} from "@absolutejs/queue";
import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { SQL } from "bun";
import { createSyncEngine } from "@absolutejs/sync/engine";
import {
  CHAT_HISTORY_SCHEMA,
  postgresChatStore,
  sqliteChatStore,
  createManagedChat,
  createManagedChatPack,
  createChatPack,
} from "../src";
import type { ChatAdapter } from "@absolutejs/chat";
test("no implicit fixtures", () =>
  expect(() => createChatPack({} as never)).toThrow());
for (const postgres of [false, true])
  test.skipIf(postgres && !process.env.DISPATCH_TEST_DATABASE_URL)(
    "migration, revocation, expiry and stale refresh " +
      (postgres ? "postgres" : "sqlite"),
    async () => {
      const db = new Database(":memory:");
      const pg = postgres
        ? new SQL(process.env.DISPATCH_TEST_DATABASE_URL!)
        : null;
      try {
        db.exec(
          "create table chat_messages(body text);insert into chat_messages values('legacy')",
        );
        if (pg) await pg.unsafe(CHAT_HISTORY_SCHEMA);
        const store = pg
          ? postgresChatStore(async (q, a) => ({ rows: await pg.unsafe(q, a) }))
          : sqliteChatStore(db);
        const account = { connectionId: "c", provider: "test" },
          scope = {
            ...account,
            tenant: crypto.randomUUID(),
            actor: "u",
            revision: "r",
          };
        const map = new Map<string, string>();
        let allowed = true,
          room = true,
          expired = false;
        const options = {
          scope,
          store,
          codec: {
            seal: async (b: string, s: string) => {
              map.set(b, s);
              return b;
            },
            open: async (b: string, s: string) => {
              expect(b).toBe(s);
              return map.get(b)!;
            },
          },
          authorize: async (_s: unknown, _a: string, r?: string) =>
            allowed && (!r || room),
          verifyAdapter: async (s: typeof scope, a: ChatAdapter) =>
            s.revision === "r" &&
            a.account.connectionId === account.connectionId,
          verifyReview: async (_s: unknown, _v: unknown, e: string) =>
            e === "review",
        };
        const c = createManagedChat(options);
        const m = {
          conversationId: "room",
          id: "m",
          text: "private",
          sentAt: new Date(100),
        };
        const adapter: ChatAdapter = {
          account,
          readChanges: async () =>
            expired
              ? { kind: "expired" }
              : { kind: "page", nextCheckpoint: "same", changes: [] },
          listConversations: async () => ({
            items: [{ id: "room" }],
            nextCursor: null,
          }),
          listMessages: async () => ({ items: [m], nextCursor: null }),
        };
        const review = { expected: null, evidence: "review" };
        await expect(c.history()).rejects.toThrow();
        await expect(
          c.rebuild(adapter, 2, { ...review, evidence: "other" }),
        ).rejects.toThrow();
        const v = await c.rebuild(adapter, 2, review);
        expect((await c.history()).length).toBe(1);
        const engine = createSyncEngine();
        engine.registerPack(createManagedChatPack({ resolve: async () => c }));
        const sub = await engine.subscribe({
          collection: "chatMessages",
          params: { connectionId: "c", conversationId: "room" },
          ctx: {},
          onDiff: () => {},
        });
        expect(sub.initial).toHaveLength(1);
        sub.unsubscribe();
        await expect(
          createManagedChat({
            ...options,
            scope: { ...scope, revision: "new" },
          }).history(),
        ).rejects.toThrow();
        room = false;
        expect(await c.history()).toEqual([]);
        await expect(c.history("room")).rejects.toThrow();
        room = true;
        const late = createManagedChat({
          ...options,
          store: {
            ...store,
            read: async (key) => {
              const h = await store.read(key);
              allowed = false;
              return h;
            },
          },
        });
        await expect(late.history()).rejects.toThrow();
        allowed = true;
        const started = Promise.withResolvers<void>(),
          resume = Promise.withResolvers<void>();
        const slow = c.rebuild(
          {
            ...adapter,
            listMessages: async () => {
              started.resolve();
              await resume.promise;
              return { items: [m], nextCursor: null };
            },
          },
          2,
          { expected: v, evidence: "review" },
        );
        await started.promise;
        const next = await c.rebuild(
          {
            ...adapter,
            listMessages: async () => ({ items: [], nextCursor: null }),
          },
          2,
          { expected: v, evidence: "review" },
        );
        resume.resolve();
        await expect(slow).rejects.toThrow();
        expect(await c.history()).toEqual([]);
        expired = true;
        await expect(c.refresh(adapter, 2)).rejects.toThrow();
        expired = false;
        await expect(createManagedChat(options).history()).rejects.toThrow();
        await expect(
          c.rebuild(adapter, 2, { expected: next, evidence: "review" }),
        ).rejects.toThrow();
        await c.rebuild(adapter, 2, {
          expected: await c.version(),
          evidence: "review",
        });
        await c.refresh(
          {
            ...adapter,
            readChanges: async () => ({
              kind: "page",
              nextCheckpoint: "after",
              changes: [
                { kind: "delete", conversationId: "room", messageId: "m" },
              ],
            }),
          },
          1,
        );
        expect(await c.history()).toEqual([]);
        if (pg) {
          const { tenant } = scope;
          await pg.unsafe(scheduleMigration).simple();
          const client = createAgency({
            tenantId: tenant,
            authorize: () => true,
            policyRevision: () => "1",
            policy: allowAllPolicy(),
            store: createMemoryAgencyStore(),
            results: createMemoryAgencyResults(),
            now: () => 100,
          });
          const scheduler = c.schedule(
            {
              ...adapter,
              readChanges: async () => ({
                kind: "page",
                nextCheckpoint: "scheduled",
                changes: [{ kind: "upsert", message: m }],
              }),
            },
            1,
            {
              id: "chat",
              configuration: "r",
              now: () => 100,
              authorize: async () => true,
              verifyReview: async () => true,
              store: createPostgresScheduleStore({
                query: async (q, a) => pg.unsafe(q, a),
              }),
              agency: {
                tenant,
                client,
                durable: true,
                actor: { userId: "u", agentId: "agent", scopes: ["execute"] },
                executor: "worker",
                effects: ["write"],
              },
            },
          );
          const entry = inventorySchedules({
            tenant,
            wake: { entries: [{ entry: { tenant, id: "chat", every: 100 } }] },
          })[0]!;
          await adoptSchedule({
            scheduler,
            entry,
            baseline: 0,
            ttlMs: 5000,
            workersStopped: true,
            actor: "admin",
            evidence: "verified",
            configuration: "r",
            catchUp: "latest",
            review: async () => true,
          });
          expect(await scheduler.tick()).toBe("completed");
          expect(await c.history()).toHaveLength(1);
        }
      } finally {
        db.close();
        await pg?.close();
      }
    },
  );
