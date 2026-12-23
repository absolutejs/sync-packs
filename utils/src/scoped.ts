import { createHash } from "node:crypto";
export type ScopedOwner = { tenant: string; actor: string };
export type ScopedTransaction = {
  get(key: string): Promise<string | undefined>;
  put(key: string, value: string): Promise<void>;
  list(prefix: string, limit: number, before?: string): Promise<string[]>;
};
export type ScopedStore = {
  durable: true;
  transaction<T>(
    owner: ScopedOwner,
    work: (tx: ScopedTransaction) => Promise<T>,
  ): Promise<T>;
};
export type ScopedRunner = {
  transaction<T>(
    work: (tx: {
      query(
        q: string,
        params: unknown[],
      ): Promise<{ rows: Record<string, unknown>[] }>;
    }) => Promise<T>,
  ): Promise<T>;
};
export const SCOPED_SCHEMA = `CREATE TABLE IF NOT EXISTS absolute_sync_alerts(owner_key text NOT NULL,k text NOT NULL,content text NOT NULL,PRIMARY KEY(owner_key,k))`;
function need(x: unknown): asserts x {
  if (!x) throw Error("Invalid scoped state");
}
function fields(...x: string[]) {
  need(
    x.every(
      (v) =>
        typeof v === "string" && v.trim() === v && v.length && v.length <= 1024,
    ),
  );
}
function hash(...x: unknown[]) {
  return createHash("sha256").update(JSON.stringify(x)).digest("hex");
}
export function postgresScopedStore(runner: ScopedRunner): ScopedStore {
  return {
    durable: true,
    transaction: ({ tenant, actor }, work) => {
      fields(tenant, actor);
      const owner = hash(tenant, actor);
      return runner.transaction(async (sql) => {
        await sql.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,5264))",
          [owner],
        );
        return work({
          async get(k) {
            return (
              await sql.query(
                "SELECT content FROM absolute_sync_alerts WHERE owner_key=$1 AND k=$2",
                [owner, k],
              )
            ).rows[0]?.content as string | undefined;
          },
          async put(k, v) {
            await sql.query(
              "INSERT INTO absolute_sync_alerts VALUES($1,$2,$3) ON CONFLICT(owner_key,k) DO UPDATE SET content=excluded.content",
              [owner, k, v],
            );
          },
          async list(prefix, limit, before) {
            return (
              await sql.query(
                "SELECT k FROM absolute_sync_alerts WHERE owner_key=$1 AND starts_with(k,$2) AND ($3::text IS NULL OR k<$3) ORDER BY k DESC LIMIT $4",
                [owner, prefix, before ?? null, limit],
              )
            ).rows.map((x) => String(x.k));
          },
        });
      });
    },
  };
}

export type PackIdentity = { tenant: string; workspace: string; actor: string };
export type Resource = { resourceKind: string; resourceId: string };
export type StateRow<S> = Resource & { id: string; revision: number; value: S };
export type StateChange<D> = Resource & { expected: number; desired: D };
export type StateRequest<D> = {
  binding: string;
  request: string;
  changes: StateChange<D>[];
};
export type LegacyState<S> = Resource & {
  actorId: string;
  id: string;
  value: S;
};
export type StateOptions<C, S> = {
  store: ScopedStore;
  codec: {
    seal(binding: string, plain: string): Promise<string>;
    open(binding: string, cipher: string): Promise<string>;
  };
  identify(ctx: C): Promise<PackIdentity>;
  authorize(
    identity: PackIdentity,
    action: "read" | "write" | "adopt",
    resource: Resource,
  ): Promise<boolean>;
  verifyAdoption(
    identity: PackIdentity,
    rows: LegacyState<S>[],
    evidence: string,
  ): Promise<boolean>;
  dependencies?: string[];
  now?: () => number;
};
export function scopedId(...parts: string[]) {
  fields(...parts);
  return hash("sync.v2", ...parts);
}
export function packIdentity(raw: PackIdentity) {
  const { tenant, workspace, actor } = raw;
  fields(tenant, workspace, actor);
  return Object.freeze({ tenant, workspace, actor });
}
export function resourceState<C, S, D, V>(
  name: string,
  options: StateOptions<C, S>,
  policy: {
    validate: (value: S, now: number) => S;
    apply: (previous: S | undefined, desired: D, now: number) => S;
    project: (scope: PackIdentity, row: StateRow<S>, now: number) => Promise<V>;
  },
) {
  const { store, codec, identify, authorize, now = Date.now } = options;
  need(
    store.durable === true &&
      typeof codec?.seal === "function" &&
      typeof codec.open === "function",
  );
  const namespace = (s: PackIdentity) =>
    scopedId(name, s.tenant, s.workspace, s.actor);
  const target = ({ resourceKind, resourceId }: Resource) => {
    fields(resourceKind, resourceId);
    return { resourceKind, resourceId };
  };
  const key = (s: PackIdentity, r: Resource) =>
    scopedId(namespace(s), r.resourceKind, r.resourceId);
  const current = async (ctx: C) => packIdentity(await identify(ctx));
  async function bound<T>(
    ctx: C,
    fn: (
      s: PackIdentity,
      tx: ScopedTransaction,
      check: () => Promise<void>,
    ) => Promise<T>,
  ) {
    const s = await current(ctx);
    const check = async () =>
      need(namespace(await current(ctx)) === namespace(s));
    return store.transaction(
      { tenant: s.tenant, actor: namespace(s) },
      async (tx) => {
        const at = (k: string) => scopedId(namespace(s), k);
        const result = await fn(
          s,
          {
            async get(k) {
              const data = await tx.get(k);
              if (data === undefined) return;
              return codec.open(at(k), data);
            },
            async put(k, text) {
              need(Buffer.byteLength(text) <= 65536);
              const data = await codec.seal(at(k), text);
              need(
                typeof data === "string" &&
                  data.length > 0 &&
                  text !== data &&
                  (await codec.open(at(k), data)) === text,
              );
              await tx.put(k, data);
            },
            list: (prefix, limit, before) => tx.list(prefix, limit, before),
          },
          check,
        );
        await check();
        return result;
      },
    );
  }
  async function adopt(ctx: C, raw: LegacyState<S>[], evidence: string) {
    fields(evidence);
    need(Array.isArray(raw) && raw.length <= 5000);
    const rows = structuredClone(raw);
    return bound(ctx, async (s, tx, check) => {
      need((await tx.get("cutover")) === undefined);
      const verify = async () => {
        await check();
        need(
          (await options.verifyAdoption(s, structuredClone(rows), evidence)) ===
            true,
        );
      };
      await verify();
      const ids = new Set<string>();
      for (const row of rows) {
        const r = target(row),
          id = key(s, r);
        need(
          row.actorId === s.actor &&
            row.id === [s.actor, r.resourceKind, r.resourceId].join(":") &&
            !ids.has(row.id),
        );
        ids.add(row.id);
        need(
          (await authorize(s, "adopt", r)) === true &&
            (await authorize(s, "read", r)) === true,
        );
        need((await tx.get("row:" + id)) === undefined);
        await tx.put(
          "row:" + id,
          JSON.stringify({
            ...r,
            id,
            revision: 1,
            value: policy.validate(row.value, now()),
          }),
        );
      }
      await verify();
      await tx.put(
        "cutover",
        JSON.stringify({ evidence, inventory: hash(rows), time: now() }),
      );
    });
  }
  async function checkRequest(ctx: C, cmd: StateRequest<D>, s: PackIdentity) {
    need(cmd.binding === namespace(s));
    for (const item of cmd.changes) {
      const r = target(item);
      need(
        (await authorize(s, "read", r)) === true &&
          (await authorize(s, "write", r)) === true,
      );
    }

    need(namespace(await current(ctx)) === namespace(s));
    return true;
  }
  function request(raw: StateRequest<D>) {
    need(
      Array.isArray(raw?.changes) &&
        raw.changes.length > 0 &&
        raw.changes.length <= 500,
    );
    const cmd = structuredClone(raw);
    fields(cmd.request);
    need(Buffer.byteLength(JSON.stringify(cmd)) <= 262144);
    return cmd;
  }
  async function change(ctx: C, raw: StateRequest<D>) {
    const cmd = request(raw);
    return bound(ctx, async (s, tx) => {
      need(await tx.get("cutover"));
      const permit = () => checkRequest(ctx, cmd, s);
      await permit();
      const receipt = "request:" + hash(cmd.request),
        old = await tx.get(receipt),
        fingerprint = hash(cmd);
      if (old !== undefined) {
        const v = JSON.parse(old);
        need(v.fingerprint === fingerprint);
        await permit();
        return v.result as { id: string; revision: number }[];
      }
      const result: { id: string; revision: number }[] = [],
        seen = new Set<string>(),
        time = now();
      need(Number.isSafeInteger(time) && time >= 0);
      for (const item of cmd.changes) {
        const r = target(item),
          id = key(s, r),
          k = "row:" + id;
        need(!seen.has(id));
        seen.add(id);
        const data = await tx.get(k),
          row: StateRow<S> | undefined =
            data === undefined ? undefined : JSON.parse(data);
        if (row) need(row.id === id && key(s, row) === id);
        need(
          item.expected === (row?.revision ?? 0) &&
            Number.isSafeInteger(item.expected + 1),
        );
        const value = policy.validate(
            policy.apply(row?.value, item.desired, time),
            time,
          ),
          revision = item.expected + 1;
        await tx.put(k, JSON.stringify({ ...r, id, revision, value }));
        result.push({ id, revision });
      }
      await tx.put(receipt, JSON.stringify({ fingerprint, result }));
      await permit();
      return result;
    });
  }
  async function list(ctx: C, before?: string, limit = 100) {
    need(
      Number.isSafeInteger(limit) &&
        limit >= 1 &&
        limit <= 500 &&
        (before === undefined || /^row:[a-f0-9]{64}$/.test(before)),
    );
    return bound(ctx, async (s, tx, check) => {
      need(await tx.get("cutover"));
      const keys = await tx.list("row:", limit, before),
        rows: V[] = [];
      for (const k of keys) {
        const raw = await tx.get(k);
        need(raw);
        const row: StateRow<S> = JSON.parse(raw),
          r = target(row);
        need(
          k === "row:" + row.id &&
            key(s, r) === row.id &&
            Number.isSafeInteger(row.revision) &&
            row.revision > 0,
        );
        if ((await authorize(s, "read", r)) !== true) continue;
        await check();
        const projected = await policy.project(s, row, now());
        if ((await authorize(s, "read", r)) === true) rows.push(projected);
      }
      return { rows, before: keys.length === limit ? keys.at(-1) : undefined };
    });
  }
  return {
    allowed: async (ctx: C, input: StateRequest<D>) =>
      checkRequest(ctx, request(input), await current(ctx)),
    adopt,
    change,
    list,
    current,
    binding: async (ctx: C) => namespace(await current(ctx)),
  };
}
import {
  defineCollection,
  defineMutation,
  defineSyncPack,
} from "@absolutejs/sync/engine";
export function resourcePack<C, D, V extends { id: string }>(
  name: string,
  version: string,
  dependencies: string[],
  api: {
    allowed(ctx: C, cmd: StateRequest<D>): Promise<boolean>;
    change(ctx: C, cmd: StateRequest<D>): Promise<unknown>;
    list(ctx: C, before?: string, limit?: number): Promise<{ rows: V[] }>;
  },
) {
  type Params = { before?: string; limit?: number };
  const table = "managed_" + name;
  return defineSyncPack({
    name: "@absolutejs/sync-pack-" + name + "/managed",
    version,
    ownsTables: [table],
    readsTables: dependencies,
    collections: [
      defineCollection<V, Params, C>({
        name: table,
        key: (r) => r.id,
        tables: [table, ...dependencies],
        hydrate: async (p, c) => {
          try {
            return (await api.list(c, p?.before, p?.limit)).rows;
          } catch {
            return [];
          }
        },
      }),
    ],
    mutations: [
      defineMutation<StateRequest<D>, C, unknown>({
        name: table + ":set",
        authorize: (a, c) => api.allowed(c, a),
        handler: async (cmd, c, actions) => {
          const receipt = await api.change(c, cmd);
          await actions.change(table, { op: "update", row: { id: "refresh" } });
          return receipt;
        },
      }),
    ],
  });
}
