import { sql } from "drizzle-orm";
import type { PgAsyncDatabase } from "drizzle-orm/pg-core";
import { postgresScopedStore } from "./scoped";
/** Only the fixed statements of postgresScopedStore are translated. Values stay bound. */
export function drizzleScopedStore(db: PgAsyncDatabase<any, any>) {
  return postgresScopedStore({
    transaction: (work) =>
      db.transaction(async (tx) =>
        work({
          async query(statement, values) {
            const parts = statement
              .split(/(\$\d+)/g)
              .map((part, i) =>
                i % 2
                  ? sql`${values[Number(part.slice(1)) - 1]}`
                  : sql.raw(part),
              );
            const result = await tx.execute(sql.join(parts, sql.raw("")));
            const rows = Array.isArray(result)
              ? result
              : (result as { rows: unknown[] }).rows;
            if (!Array.isArray(rows))
              throw Error("Drizzle runner did not return rows");
            return { rows: rows as Record<string, unknown>[] };
          },
        }),
      ),
  });
}
