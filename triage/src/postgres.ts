import { and, eq, sql } from "drizzle-orm";
import {
  pgTable,
  text,
  jsonb,
  type PgAsyncDatabase,
} from "drizzle-orm/pg-core";
import type { TriageRow, TriageStore, TriagePatch } from "./index";

export const createTriageTable = (name = "triage") => {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name))
    throw new Error("Invalid triage table name");
  return pgTable(name, {
    id: text().primaryKey(),
    actorId: text("actor_id").notNull(),
    resourceKind: text("resource_kind").notNull(),
    resourceId: text("resource_id").notNull(),
    data: jsonb().$type<TriageRow>().notNull(),
  });
};
export const triageTable = createTriageTable();
type Database = PgAsyncDatabase<any, any>;
/** Include the exported table in the host's Drizzle migrations. Writes require
 * the transaction supplied by Sync, so failed mutation batches roll back. */
export const createPostgresTriageStore = <Ctx>(options: {
  synthetic: true;
  db: Database;
  getActorId: (ctx: Ctx) => string | undefined;
  table?: ReturnType<typeof createTriageTable>;
}): TriageStore<Ctx> => {
  if (options?.synthetic !== true)
    throw Error("Legacy store requires an offline fixture");
  const table = options.table ?? triageTable;
  const transaction = (value: unknown): Database => {
    if (
      !value ||
      typeof value !== "object" ||
      !("insert" in value) ||
      !("select" in value)
    )
      throw new Error("Postgres triage requires a Sync transaction");
    return value as Database;
  };
  const get = async (database: Database, id: string) => {
    const [row] = await database
      .select({ data: table.data })
      .from(table)
      .where(eq(table.id, id));
    return row?.data as TriageRow | undefined;
  };
  const patch = async (
    base: TriageRow,
    change: TriagePatch,
    _ctx: Ctx,
    handle: unknown,
    expected?: TriagePatch,
  ) => {
    const tx = transaction(handle);
    const conditions = [
      eq(table.actorId, base.actorId),
      eq(table.resourceKind, base.resourceKind),
      eq(table.resourceId, base.resourceId),
    ];
    if (expected) conditions.push(sql`${table.data} @> ${expected}::jsonb`);
    if (expected) {
      const [updated] = await tx
        .update(table)
        .set({
          data: sql`${table.data} || ${{ ...change, updatedAt: base.updatedAt }}::jsonb`,
        })
        .where(and(eq(table.id, base.id), ...conditions))
        .returning({ data: table.data });
      if (updated) return updated.data as TriageRow;
      const current = await get(tx, base.id);
      if (
        !current ||
        current.actorId !== base.actorId ||
        current.resourceKind !== base.resourceKind ||
        current.resourceId !== base.resourceId
      )
        throw new Error("Triage row no longer exists");
      return current;
    }
    const [written] = await tx
      .insert(table)
      .values({
        id: base.id,
        actorId: base.actorId,
        resourceKind: base.resourceKind,
        resourceId: base.resourceId,
        data: base,
      })
      .onConflictDoUpdate({
        target: table.id,
        set: {
          data: sql`${table.data} || ${{ ...change, updatedAt: base.updatedAt }}::jsonb`,
        },
        setWhere: and(...conditions),
      })
      .returning({ data: table.data });
    if (written) return written.data as TriageRow;
    const current = await get(tx, base.id);
    if (
      !current ||
      current.actorId !== base.actorId ||
      current.resourceKind !== base.resourceKind ||
      current.resourceId !== base.resourceId
    )
      throw new Error("Triage identity conflict");
    return current;
  };
  return {
    due: async (at) => {
      const rows = await options.db
        .select({ data: table.data })
        .from(table)
        .where(
          sql`${table.data}->>'status' = 'snoozed' and (${table.data}->>'snoozedUntil')::double precision <= ${at}`,
        )
        .orderBy(sql`(${table.data}->>'snoozedUntil')::double precision`)
        .limit(1000);
      return rows.map((row) => row.data as TriageRow);
    },
    all: async (ctx) => {
      const actor = options.getActorId(ctx);
      if (!actor) return [];
      const rows = await options.db
        .select({ data: table.data })
        .from(table)
        .where(eq(table.actorId, actor));
      return rows.map((row) => row.data as TriageRow);
    },
    getById: (id) => get(options.db, id),
    patch,
    writer: {
      insert: (base, ctx, tx) => patch(base, base, ctx, tx),
      update: (base, ctx, tx) => patch(base, base, ctx, tx),
      delete: async (data, _ctx, tx) => {
        if (
          !data ||
          typeof data !== "object" ||
          !("id" in data) ||
          typeof data.id !== "string"
        )
          throw new Error("Invalid triage identity");
        await transaction(tx).delete(table).where(eq(table.id, data.id));
      },
    },
  };
};
