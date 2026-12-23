import { test, expect } from "bun:test";
import { fixture } from "../../notifications/tests/fixture";
import {
  createManagedTriage,
  createTriageWake,
  createTriagePack,
} from "../src";
import { drizzle } from "drizzle-orm/bun-sql";
import { drizzleScopedStore } from "@absolutejs/sync-pack-utils/drizzle";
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
test("no legacy implicit triage", () =>
  expect(() => createTriagePack({} as never)).toThrow());
test.skipIf(!process.env.DISPATCH_TEST_DATABASE_URL)(
  "Drizzle and SQL share revisions, effective snooze and managed wake receipts",
  async () => {
    const { db, options, tenant, store } = await fixture();
    try {
      const ctx = { tenant, workspace: "ws", actor: "u" };
      let t = 100,
        activity: number | null = null;
      const common = {
        identify: async (c: typeof ctx) => c,
        authorize: async () => true,
        codec: options.codec,
        verifyAdoption: async () => true,
        now: () => t,
        activity: async () => activity,
      };
      const api = createManagedTriage({
        ...common,
        store: drizzleScopedStore(drizzle({ client: db })),
      });
      const peer = createManagedTriage({ ...common, store });
      const one = { resourceKind: "project:item", resourceId: "1" },
        two = { resourceKind: "project", resourceId: "item:1" };
      const binding = await api.binding(ctx);
      await api.adopt(
        ctx,
        [
          {
            actorId: "u",
            id: "u:project:item:1",
            ...one,
            value: {
              status: "active",
              lastSeenAt: null,
              updatedAt: 1,
              snoozedAt: null,
              snoozedUntil: null,
              mutedAt: null,
              dismissedAt: null,
            },
          },
        ],
        "evidence",
      );
      const desired = { status: "snoozed" as const, snoozedUntil: 200 };
      const cmd = {
        binding,
        request: "a",
        changes: [
          { ...one, desired, expected: 1 },
          { ...two, desired, expected: 0 },
        ],
      };
      expect(await api.change(ctx, cmd)).toEqual(await peer.change(ctx, cmd));
      expect((await peer.list(ctx)).rows).toHaveLength(2);
      expect(
        (await api.list(ctx)).rows.every((r) => r.effective === "snoozed"),
      ).toBe(true);
      t = 110;
      activity = 105;
      expect(
        (await api.list(ctx)).rows.every((r) => r.effective === "active"),
      ).toBe(true);
      activity = null;
      t = 200;
      const writes = await Promise.allSettled(
        [api, peer].map((a, i) =>
          a.change(ctx, {
            binding,
            request: "b" + i,
            changes: [{ ...one, expected: 2, desired: { muted: !!i } }],
          }),
        ),
      );
      expect(writes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const before = (await api.list(ctx)).rows;
      expect(
        before.every(
          (r) => r.effective === "active" && r.value.status === "snoozed",
        ),
      ).toBe(true);
      await db.unsafe(scheduleMigration).simple();
      const client = createAgency({
        tenantId: tenant,
        authorize: () => true,
        policyRevision: () => "1",
        policy: allowAllPolicy(),
        store: createMemoryAgencyStore(),
        results: createMemoryAgencyResults(),
        now: () => 100,
      });
      const acknowledgements = new Set<string>();
      const scheduler = createTriageWake({
        tenant,
        workspace: "ws",
        id: "wake",
        configuration: "r",
        now: () => 100,
        authorize: async () => true,
        verifyReview: async () => true,
        store: createPostgresScheduleStore({
          query: async (q, a) => db.unsafe(q, a),
        }),
        agency: {
          tenant,
          client,
          durable: true,
          actor: { userId: "u", agentId: "agent", scopes: ["execute"] },
          executor: "worker",
          effects: ["write"],
        },
        invalidate: async (t, w, k) => {
          expect([t, w]).toEqual([tenant, "ws"]);
          acknowledgements.add(k);
        },
        confirmed: async (_t, _w, k) => acknowledgements.has(k),
      });
      const entry = inventorySchedules({
        tenant,
        wake: { entries: [{ entry: { tenant, id: "wake", every: 100 } }] },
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
      expect(acknowledgements.size).toBe(1);
      expect((await peer.list(ctx)).rows).toEqual(before);
    } finally {
      await db.close();
    }
  },
);
