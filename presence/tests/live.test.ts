import { expect, test } from "bun:test";
import {
  createManagedPresence,
  createPresencePack,
  type PresenceSession,
} from "../src";
import { createSyncEngine } from "@absolutejs/sync/engine";
test("session isolation, stale work, leave fencing, expiry and capacity", async () => {
  expect(() => createPresencePack({} as never)).toThrow();
  let t = 100,
    allowed = true;
  const p = createManagedPresence<PresenceSession>({
    identify: async (c) => c,
    authorize: async () => allowed,
    maxLifetimeMs: 500,
    maxRows: 3,
    ttlMs: 100,
    typingMs: 10,
    now: () => t,
  });
  const a = {
    tenant: "t",
    workspace: "a",
    actor: "u",
    session: "s",
    connection: "one",
    expires: 600,
  };
  const b = { ...a, workspace: "b" },
    tab = { ...a, connection: "two" };
  const channel = "project:1";
  const beat = async (c: PresenceSession) => ({
    binding: await p.binding(c, channel),
    action: "heartbeat" as const,
    state: { n: 1 },
    channel,
    sequence: 1,
  });
  const first = await beat(a);
  await p.send(a, first);
  await p.send(a, first);
  await expect(p.send(b, first)).rejects.toThrow();
  await expect(p.send(a, { ...first, state: 2 })).rejects.toThrow();
  await p.send(b, await beat(b));
  await p.send(tab, await beat(tab));
  expect(await p.list(a, channel)).toHaveLength(2);
  expect(await p.list(b, channel)).toHaveLength(1);
  await p.send(a, { ...first, sequence: 2, action: "typing", typing: true });
  t += 11;
  expect((await p.list(a, channel))[0]?.typingUntil).toBeUndefined();
  await p.send(a, { ...first, sequence: 3, action: "leave" });
  await expect(p.send(a, { ...first, sequence: 4 })).rejects.toThrow();
  expect(await p.list(a, channel)).toHaveLength(1);
  const extra = { ...a, connection: "new" };
  await expect(p.send(extra, await beat(extra))).rejects.toThrow();
  allowed = false;
  await expect(p.list(tab, channel)).rejects.toThrow();
  allowed = true;
  t = 201;
  expect(await p.list(tab, channel)).toEqual([]);
  await expect(
    p.send(tab, {
      ...(await beat(tab)),
      sequence: 2,
      action: "cursor",
      cursor: 1,
    }),
  ).rejects.toThrow();
  t = 600;
  await expect(p.send(a, first)).rejects.toThrow();
  extra.expires = 800;
  const engine = createSyncEngine();
  engine.registerPack(p.pack);
  let diffs = 0;
  const sub = await engine.subscribe({
    collection: "managed_presence",
    params: { channel },
    ctx: extra,
    onDiff: () => {
      diffs++;
    },
  });
  await engine.runMutation("managed_presence:send", await beat(extra), extra);
  expect(diffs).toBe(1);
  sub.unsubscribe();
  expect(await p.list(extra, channel)).toHaveLength(1);
});
