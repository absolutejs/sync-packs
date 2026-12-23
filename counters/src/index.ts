import {
  defineReactiveQuery,
  defineSyncPack,
  type CollectionContext,
  type ReadHandle,
  type SyncPack,
} from "@absolutejs/sync/engine";

export type CounterRow = {
  id: string;
  key: string;
  value: number;
  computedAt: number;
};
export type CounterScope = Readonly<{
  tenant: string;
  workspace: string;
  actor: string | null;
  permissionRevision: string;
}>;
export type CounterContext<Ctx> = {
  db: ReadHandle;
  ctx: Ctx;
  scope: CounterScope;
};
export type CounterCompute<Ctx> = (
  context: CounterContext<Ctx>,
) => number | Promise<number>;
export type CounterDefinition<Ctx = CollectionContext> = {
  visibility: "private" | "public";
  compute: CounterCompute<Ctx>;
  authorize: (ctx: Ctx, scope: CounterScope) => boolean | Promise<boolean>;
};
export type CounterEntry<Ctx = CollectionContext> = CounterDefinition<Ctx>;
type FixtureEntry<C> =
  | CounterCompute<C>
  | {
      compute: CounterCompute<C>;
      authorize?: (ctx: C) => boolean | Promise<boolean>;
    };
export type CountersPackConfig<C = CollectionContext> = { prefix?: string } & (
  | {
      synthetic?: false;
      identify: (ctx: C, key: string) => CounterScope | Promise<CounterScope>;
      allowRow: (
        scope: CounterScope,
        table: string,
        row: unknown,
        key: string,
      ) => boolean | Promise<boolean>;
      counters: Record<string, CounterDefinition<C>>;
    }
  | {
      synthetic: true;
      getActorId?: (ctx: C) => string | undefined;
      counters: Record<string, FixtureEntry<C>>;
    }
);

function scoped(
  db: ReadHandle,
  allow: (table: string, row: unknown) => Promise<boolean>,
): ReadHandle {
  const all = async <T>(table: string) => {
    const result: T[] = [];
    for (const row of await db.all<T>(table)) {
      if (await allow(table, row)) result.push(structuredClone(row));
    }
    return result;
  };
  return {
    all,
    get: async <T>(table: string, key: string | number | bigint) => {
      const row = await db.get<T>(table, key);
      return row !== undefined && (await allow(table, row))
        ? structuredClone(row)
        : undefined;
    },
    where: async <T>(table: string, predicate: (row: T) => boolean) =>
      (await all<T>(table)).filter(predicate),
  };
}
const valid = (id: unknown) => typeof id === "string" && id.trim().length > 0;
const denied = () => new Error("Counter access denied");
export const createCountersPack = <C = CollectionContext>(
  config: CountersPackConfig<C>,
): SyncPack => {
  config = Object.freeze({ ...config });
  const prefix = config.prefix ?? "";
  if (
    config.synthetic !== true &&
    (typeof config.identify !== "function" ||
      typeof config.allowRow !== "function")
  )
    throw Error("Live counters require identify and allowRow");
  const reactiveQueries = Object.keys(config.counters).map((key) => {
    if (!valid(key)) throw Error("Invalid counter key");
    const live =
      config.synthetic === true
        ? undefined
        : Object.freeze({ ...config.counters[key]! });
    const entry = config.synthetic === true ? config.counters[key] : undefined;
    const compute =
      typeof entry === "function" ? entry : (entry?.compute ?? live?.compute);
    if (
      typeof compute !== "function" ||
      (config.synthetic !== true &&
        (!live ||
          !["private", "public"].includes(live.visibility) ||
          typeof live.authorize !== "function"))
    )
      throw Error("Declare counter visibility, authorize and compute");
    const resolve = async (ctx: C): Promise<CounterScope> => {
      if (config.synthetic === true) {
        const actor = config.getActorId
          ? config.getActorId(ctx)
          : (ctx as CollectionContext).userId;
        const allowed =
          typeof entry === "object" && entry.authorize
            ? await entry.authorize(ctx)
            : valid(actor);
        if (allowed !== true) throw denied();
        return {
          tenant: "fixture",
          workspace: "fixture",
          actor: typeof actor === "string" ? actor : null,
          permissionRevision: "fixture",
        };
      }
      const { tenant, workspace, actor, permissionRevision } =
        await config.identify(ctx, key);
      const scope = Object.freeze({
        tenant,
        workspace,
        actor,
        permissionRevision,
      });
      if (
        !valid(tenant) ||
        !valid(workspace) ||
        !valid(permissionRevision) ||
        (!valid(actor) && !(actor === null && live?.visibility === "public")) ||
        (await live!.authorize(ctx, scope)) !== true
      )
        throw denied();
      return scope;
    };
    return defineReactiveQuery<CounterRow, void, CollectionContext>({
      name: prefix + "counter:" + key,
      key: (row) => row.id,
      accessScope: async (_, ctx) => {
        const scope = await resolve(ctx as C);
        return {
          scope: JSON.stringify(scope),
          permissionRevision: scope.permissionRevision,
        };
      },
      run: async ({ ctx, db, access }) => {
        if (!access) throw denied();
        const scope: CounterScope = Object.freeze(JSON.parse(access.scope));
        const reader =
          config.synthetic === true
            ? db
            : scoped(
                db,
                async (table, row) =>
                  (await config.allowRow(scope, table, row, key)) === true,
              );
        const value = await compute({ ctx: ctx as C, db: reader, scope });
        if (!Number.isSafeInteger(value) || value < 0)
          throw Error("Invalid counter value");
        return [{ computedAt: Date.now(), id: key, key, value }];
      },
    });
  });
  return defineSyncPack({
    name: "@absolutejs/sync-pack-counters",
    ownsTables: [],
    readsTables: [],
    version: "0.3.0",
    reactiveQueries,
  });
};
