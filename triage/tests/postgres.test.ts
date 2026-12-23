import { expect, test } from "bun:test";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { sql } from "drizzle-orm";
import { createSyncEngine } from "@absolutejs/sync/engine";
import { createTriagePack, type TriageRow } from "../src/index";
import { createTriageTable, createPostgresTriageStore } from "../src/postgres";

test.skipIf(process.env.RUN_DATABASE_TESTS !== "1")(
  "Postgres patches preserve concurrent state and participate in batch rollback",
  async () => {
    const connection = new SQL(process.env.DATABASE_DIRECT_URL!);
    const db = drizzle({ client: connection });
    const prefix = `test_${crypto.randomUUID().replaceAll("-", "")}_`,
      name = `${prefix}triage`;
    const table = createTriageTable(name);
    try {
      await db.execute(
        sql.raw(
          `CREATE TABLE "${name}" (id text PRIMARY KEY,actor_id text NOT NULL,resource_kind text NOT NULL,resource_id text NOT NULL,data jsonb NOT NULL)`,
        ),
      );
      const store = createPostgresTriageStore<{ userId: string }>({
        synthetic: true,
        db,
        table,
        getActorId: (ctx) => ctx.userId,
      });
      const original = store.getById;
      let reads = 0;
      const gate = Promise.withResolvers<void>();
      store.getById = async (id) => {
        const row = await original(id);
        if (reads++ < 2) {
          if (reads === 2) gate.resolve();
          await gate.promise;
        }
        return row;
      };
      const engine = createSyncEngine({
        transaction: (run) => db.transaction(run),
      });
      engine.registerPack(
        createTriagePack({
          synthetic: true,
          store,
          prefix,
          mode: "refetch",
          wakeCron: null,
        }),
      );
      const args = { resourceId: "message", resourceKind: "mail" },
        ctx = { userId: "alice" };
      await Promise.all([
        engine.runMutation(`${name}:seen`, args, ctx),
        engine.runMutation(`${name}:mute`, args, ctx),
      ]);
      let [row] = await store.all(ctx);
      expect(typeof row?.lastSeenAt).toBe("number");
      expect(typeof row?.mutedAt).toBe("number");
      expect(await store.all({ userId: "bob" })).toEqual([]);
      await engine.runMutation(`${name}:unmute`, args, ctx);
      await expect(
        engine.runMutations(
          [
            { name: `${name}:mute`, args },
            {
              name: `${name}:snooze`,
              args: { ...args, snoozedUntil: "invalid" },
            },
          ],
          ctx,
        ),
      ).rejects.toThrow();
      [row] = await store.all(ctx);
      expect(row?.mutedAt).toBeNull();
      expect(typeof row?.lastSeenAt).toBe("number");
      await engine.runMutation(`${name}:dismiss`, args, ctx);
      const stale = {
        ...row!,
        status: "active" as const,
        updatedAt: Date.now(),
      };
      await db.transaction(async (tx) =>
        store.patch!(stale, { status: "active" }, ctx, tx, {
          status: "snoozed",
          snoozedAt: 1,
        }),
      );
      [row] = await store.all(ctx);
      expect(row?.status).toBe("dismissed");
      expect(JSON.stringify(row)).not.toContain("$triagePatch");
      const rows = (await engine.hydrate(name, {}, ctx)) as TriageRow[];
      expect(rows).toHaveLength(1);
      const stored = await db.execute<{ kind: string; status: string }>(
        sql.raw(
          `SELECT jsonb_typeof(data) AS kind, data->>'status' AS status FROM "${name}"`,
        ),
      );
      expect([...stored]).toEqual([{ kind: "object", status: "dismissed" }]);
    } finally {
      await db.execute(sql.raw(`DROP TABLE IF EXISTS "${name}"`));
      await connection.close();
    }
  },
  30000,
);
