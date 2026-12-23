import { test, expect } from "bun:test";
import { createSyncEngine } from "@absolutejs/sync/engine";
import {
  createCountersPack,
  type CounterRow,
  type CounterScope,
  type CountersPackConfig,
} from "../src";
const scope = {
  tenant: "t",
  workspace: "w",
  actor: "a",
  permissionRevision: "1",
};
const setup = (
  overrides: Partial<Extract<CountersPackConfig, { identify: unknown }>> = {},
) => {
  const e = createSyncEngine();
  const rows = [
    scope,
    { ...scope, tenant: "other" },
    { ...scope, actor: "b" },
    { ...scope, workspace: "x" },
  ];
  e.registerReader("items", {
    all: () => rows,
    get: (key) => rows[Number(key)],
  });
  e.registerPack(
    createCountersPack({
      identify: () => scope,
      allowRow: (s, _, r) => {
        const x = r as CounterScope;
        return (
          s.tenant === x.tenant &&
          s.actor === x.actor &&
          s.workspace === x.workspace
        );
      },
      counters: {
        n: {
          visibility: "private",
          authorize: () => true,
          compute: async ({ db }) => (await db.all("items")).length,
        },
      },
      ...overrides,
    }),
  );
  return e;
};
const options = {
  collection: "counter:n",
  ctx: {},
  params: undefined,
  onDiff: () => {},
};
test("requires live wiring, including for old configurations", () => {
  expect(() => createCountersPack({ counters: {} } as never)).toThrow();
  expect(() => setup({ counters: { n: (() => 1) as never } })).toThrow();
});
test("filters all, get and where before the predicate sees a row", async () => {
  let seen = 0;
  const e = setup({
    counters: {
      n: {
        visibility: "private",
        authorize: () => true,
        compute: async ({ db }) => {
          const rows = await db.all("items"),
            matches = await db.where("items", () => {
              seen++;
              return true;
            });
          return (
            rows.length + matches.length + Number(!!(await db.get("items", 1)))
          );
        },
      },
    },
  });
  const sub = await e.subscribe<CounterRow>(options);
  expect(sub.initial[0]!.value).toBe(2);
  expect(seen).toBe(1);
  sub.unsubscribe();
});
test("visibility is explicit and requires host approval even for public reads", async () => {
  const identify = () => ({ ...scope, actor: null });
  await expect(setup({ identify }).subscribe(options)).rejects.toThrow();
  for (const allowed of [false, true]) {
    const e = setup({
      identify,
      counters: {
        n: { visibility: "public", authorize: () => allowed, compute: () => 0 },
      },
    });
    if (allowed) (await e.subscribe(options)).unsubscribe();
    else await expect(e.subscribe(options)).rejects.toThrow();
  }
});
test("same enumerable user in two tenants stays isolated and revision changes end access", async () => {
  const a = {},
    b = {},
    seen: number[] = [];
  let revision = "1";
  const e = setup({
    identify: (ctx) => ({
      ...scope,
      tenant: ctx === a ? "t" : "other",
      permissionRevision: revision,
    }),
    counters: {
      n: {
        visibility: "private",
        authorize: () => true,
        compute: async ({ db, scope }) => {
          await db.all("items");
          return scope.tenant === "t" ? 1 : 2;
        },
      },
    },
  });
  for (const [ctx, v] of [
    [a, 1],
    [b, 2],
  ] as const) {
    const sub = await e.subscribe<CounterRow>({
      ...options,
      ctx,
      onDiff: (d) => seen.push(d.removed.length),
    });
    expect(sub.initial[0]!.value).toBe(v);
  }
  revision = "2";
  await e.applyChange("items", { op: "insert", row: scope });
  expect(seen).toEqual([1, 1]);
});
test("bad counts never reach subscribers", async () => {
  for (const n of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(
      setup({
        counters: {
          n: { visibility: "private", authorize: () => true, compute: () => n },
        },
      }).subscribe(options),
    ).rejects.toThrow();
  }
});

test("a permission outage clears rows once and releases the subscription", async () => {
  let online = true;
  const e = setup({
    identify: async () => {
      if (!online) throw Error("unavailable");
      return scope;
    },
  });
  const removed: number[] = [];
  await e.subscribe<CounterRow>({
    ...options,
    onDiff: (d) => removed.push(d.removed.length),
  });
  online = false;
  await e.applyChange("items", { op: "insert", row: scope });
  online = true;
  await e.applyChange("items", { op: "insert", row: scope });
  expect(removed).toEqual([1]);
  expect(e.metrics().subscriptions.total).toBe(0);
});
test("an approval withdrawal while a tracked read is pending blocks the initial count", async () => {
  let active = true;
  const e = setup({
    allowRow: async () => {
      active = false;
      return true;
    },
    counters: {
      n: {
        visibility: "private",
        authorize: () => active,
        compute: async ({ db }) => (await db.all("items")).length,
      },
    },
  });
  await expect(e.subscribe(options)).rejects.toThrow();
  expect(e.metrics().subscriptions.total).toBe(0);
});
test("missing and blank bindings reject before compute", async () => {
  for (const key of ["tenant", "actor", "workspace", "permissionRevision"]) {
    let touched = false;
    const e = setup({
      identify: () => ({ ...scope, [key]: " " }),
      allowRow: () => {
        touched = true;
        return true;
      },
    });
    await expect(e.subscribe(options)).rejects.toThrow();
    expect(touched).toBe(false);
  }
});
