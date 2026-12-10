import { expect, test } from "bun:test";
import { getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { createTriageTable, triageTable } from "../src/postgres";

// Typecheck proof: the exported declarations must be PgTable under the
// drizzle-orm version this package peers on (rc.5+ added `isAlias`).
const tables: PgTable[] = [triageTable, createTriageTable("triage_custom")];

test("exported triage tables are drizzle PgTables", () => {
  expect(tables.map((table) => getTableName(table))).toEqual([
    "triage",
    "triage_custom",
  ]);
});
