import { test, expect } from "bun:test";
import { fixture } from "../../notifications/tests/fixture";
import { createManagedFavorites, createFavoritesPack } from "../src";
import { createSyncEngine } from "@absolutejs/sync/engine";
test("legacy favorites require an explicit fixture", () =>
  expect(() => createFavoritesPack({} as never)).toThrow());
test.skipIf(!process.env.DISPATCH_TEST_DATABASE_URL)(
  "reviewed cutover, colliding tuples, atomic requests and scoped joins",
  async () => {
    const { tenant, db, options, store } = await fixture();
    try {
      const one = { resourceKind: "project:item", resourceId: "1" },
        two = { resourceKind: "project", resourceId: "item:1" };
      const ctx = { tenant, workspace: "a", actor: "user" };
      let allow = true,
        mismatch = false;
      const api = createManagedFavorites({
        store,
        codec: options.codec,
        identify: async (c: typeof ctx) => c,
        authorize: async () => allow,
        verifyAdoption: async (_, __, e) => e === "ok",
        joinResource: async (_, r) => ({
          ...r,
          label: "label",
          resourceKind: mismatch ? "wrong" : r.resourceKind,
        }),
      });
      const old = {
        ...one,
        id: "user:project:item:1",
        actorId: "user",
        value: { saved: true, pinned: false, createdAt: 1, pinnedAt: null },
      };
      const binding = await api.binding(ctx),
        desired = { saved: true, pinned: true };
      const command = {
        binding,
        request: "job",
        changes: [
          { ...one, expected: 1, desired },
          { ...two, expected: 0, desired },
        ],
      };
      await expect(api.change(ctx, command)).rejects.toThrow();
      await expect(api.adopt(ctx, [old], "bad")).rejects.toThrow();
      await expect(
        api.adopt(ctx, [old, { ...old, ...two }], "ok"),
      ).rejects.toThrow();
      await api.adopt(ctx, [old], "ok");
      await expect(api.adopt(ctx, [], "ok")).rejects.toThrow();
      const [first, second] = await Promise.all([
        api.change(ctx, command),
        api.change(ctx, command),
      ]);
      expect(first).toEqual(second);
      expect(first[0]?.id).not.toBe(first[1]?.id);
      await expect(
        api.change(ctx, { ...command, changes: [] }),
      ).rejects.toThrow();
      await expect(
        api.change(ctx, { ...command, changes: command.changes.slice(0, 1) }),
      ).rejects.toThrow();
      const other = { ...ctx, workspace: "b" };
      await api.adopt(other, [], "ok");
      await expect(
        api.change(other, { ...command, changes: command.changes.slice(1) }),
      ).rejects.toThrow();
      expect((await api.list(other)).rows).toHaveLength(0);
      const engine = createSyncEngine();
      engine.registerPack(api.pack);
      const sub = await engine.subscribe({
        collection: "managed_favorites",
        params: {},
        ctx,
        onDiff: () => {},
      });
      expect(sub.initial).toHaveLength(2);
      sub.unsubscribe();
      mismatch = true;
      await expect(api.list(ctx)).rejects.toThrow();
      mismatch = false;
      const remove = {
        ...one,
        expected: 2,
        desired: { saved: false, pinned: false },
      };
      await expect(
        api.change(ctx, {
          binding,
          request: "bad",
          changes: [remove, command.changes[1]!],
        }),
      ).rejects.toThrow();
      expect((await api.list(ctx)).rows.every((r) => r.value.saved)).toBe(true);
      const result = await Promise.allSettled(
        ["r1", "r2"].map((request) =>
          api.change(ctx, { binding, request, changes: [remove] }),
        ),
      );
      expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await api.change(ctx, command)).toEqual(first);
      expect(
        (await api.list(ctx)).rows.filter((r) => r.value.saved),
      ).toHaveLength(1);
      allow = false;
      expect((await api.list(ctx)).rows).toHaveLength(0);
      await expect(api.change(ctx, command)).rejects.toThrow();
      expect(
        JSON.stringify(await db.unsafe("select * from absolute_sync_alerts")),
      ).not.toContain("project:item");
    } finally {
      await db.close();
    }
  },
);
