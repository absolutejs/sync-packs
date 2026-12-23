import {
  defineCollection,
  defineMutation,
  defineSyncPack,
} from "@absolutejs/sync/engine";
import {
  scopedId,
  packIdentity,
  type PackIdentity,
} from "@absolutejs/sync-pack-utils";
import { createHash } from "node:crypto";
export type PresenceSession = PackIdentity & {
  session: string;
  connection: string;
  expires: number;
};
type Step = "read" | "heartbeat" | "cursor" | "typing" | "leave" | "visible";
export type Pulse = { binding: string; channel: string; sequence: number } & (
  | { action: "heartbeat"; state: unknown }
  | { action: "cursor"; cursor: unknown }
  | { action: "typing"; typing: boolean }
  | { action: "leave" }
);
type View = {
  id: string;
  actor: string;
  state: unknown;
  cursor?: unknown;
  typingUntil?: number;
  expires: number;
};
type Slot = {
  channel: string;
  owner: PresenceSession;
  sequence: number;
  fingerprint: string;
  view?: View;
  left: boolean;
};
export type ManagedPresenceOptions<C> = {
  identify: (ctx: C) => Promise<PresenceSession>;
  authorize: (
    identity: PresenceSession,
    channel: string,
    step: Step,
  ) => Promise<boolean>;
  maxLifetimeMs: number;
  maxRows: number;
  ttlMs: number;
  typingMs?: number;
  now?: () => number;
  dependencies?: string[];
};
function need(v: unknown): asserts v {
  if (!v) throw Error("Invalid, stale or unauthorized presence");
}
export function createManagedPresence<C>({
  identify,
  authorize,
  maxLifetimeMs,
  maxRows,
  ttlMs,
  typingMs = 5000,
  now = Date.now,
  dependencies = [],
}: ManagedPresenceOptions<C>) {
  need(
    [maxLifetimeMs, maxRows, ttlMs, typingMs].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    ) && ttlMs <= maxLifetimeMs,
  );
  const slots = new Map<string, Slot>();
  let seen = 0;
  function time() {
    const n = now();
    need(Number.isSafeInteger(n) && n >= seen);
    seen = n;
    return n;
  }
  async function current(ctx: C) {
    const raw = await identify(ctx);
    const { session, connection, expires } = raw;
    const owner = Object.freeze({
      ...packIdentity(raw),
      session,
      connection,
      expires,
    });
    scopedId(session, connection);
    const t = time();
    need(
      Number.isSafeInteger(expires) &&
        expires > t &&
        expires - t <= maxLifetimeMs,
    );
    return owner;
  }
  const key = (s: PresenceSession, channel: string) =>
    scopedId(
      "presence",
      s.tenant,
      s.workspace,
      s.actor,
      s.session,
      s.connection,
      channel,
    );
  function sweep() {
    const t = time();
    for (const [k, v] of slots) {
      if (v.owner.expires <= t) slots.delete(k);
      else if (v.view && v.view.expires <= t) delete v.view;
    }
  }
  async function verify(
    ctx: C,
    s: PresenceSession,
    channel: string,
    step: Step,
  ) {
    scopedId(channel);
    need((await authorize(s, channel, step)) === true);
    const latest = await current(ctx);
    need(
      key(latest, channel) === key(s, channel) && s.expires === latest.expires,
    );
  }
  async function send(ctx: C, input: Pulse) {
    const text = JSON.stringify(input);
    need(typeof text === "string" && Buffer.byteLength(text) <= 8192);
    const cmd = JSON.parse(text) as Pulse;
    const { action, channel, sequence } = cmd;
    need(
      ["heartbeat", "leave", "cursor", "typing"].includes(action) &&
        Number.isSafeInteger(sequence) &&
        sequence > 0,
    );
    const owner = await current(ctx),
      id = key(owner, channel);
    need(cmd.binding === id);
    await verify(ctx, owner, channel, action);
    sweep();
    const t = time(),
      old = slots.get(id),
      fingerprint = createHash("sha256").update(text).digest("hex");
    need(t < owner.expires && (!old || old.owner.expires === owner.expires));
    if (old?.sequence === sequence) {
      need(fingerprint === old.fingerprint);
      return { id, sequence };
    }
    need(
      !old?.left &&
        sequence > (old?.sequence ?? 0) &&
        (old || slots.size < maxRows),
    );
    let view = old?.view;
    if (action === "leave") view = undefined;
    else if (action === "heartbeat") {
      need(cmd.state !== undefined);
      view = {
        ...view,
        id,
        actor: owner.actor,
        state: cmd.state,
        expires: Math.min(owner.expires, t + ttlMs),
      };
    } else {
      need(view && view.expires > t);
      if (action === "cursor") {
        need(cmd.cursor !== undefined);
        view = { ...view, cursor: cmd.cursor };
      } else {
        need(typeof cmd.typing === "boolean");
        view = {
          ...view,
          typingUntil: cmd.typing
            ? Math.min(t + typingMs, view.expires)
            : undefined,
        };
      }
    }
    slots.set(id, {
      channel,
      owner,
      view,
      sequence,
      fingerprint,
      left: action === "leave",
    });
    return { id, sequence };
  }
  async function list(ctx: C, channel: string) {
    const s = await current(ctx);
    await verify(ctx, s, channel, "read");
    sweep();
    const candidates = [...slots.values()].filter(
      (v) =>
        v.view &&
        v.owner.tenant === s.tenant &&
        v.owner.workspace === s.workspace &&
        v.channel === channel,
    );
    const visible: Slot[] = [];
    for (const slot of candidates)
      if ((await authorize(slot.owner, channel, "visible")) === true)
        visible.push(slot);
    await verify(ctx, s, channel, "read");
    const t = time(),
      out: View[] = [];
    for (const slot of visible) {
      const r = slot.view;
      if (!r || r.expires <= t || slots.get(r.id) !== slot) continue;
      const copy = structuredClone(r);
      if ((copy.typingUntil ?? 0) <= t) delete copy.typingUntil;
      out.push(copy);
    }
    return out;
  }
  const table = "managed_presence";
  const pack = defineSyncPack({
    name: "@absolutejs/sync-pack-presence/managed",
    version: "0.8.0",
    ownsTables: [table],
    readsTables: dependencies,
    collections: [
      defineCollection<View, { channel: string }, C>({
        name: table,
        tables: [table, ...dependencies],
        key: (r) => r.id,
        hydrate: (p, c) => list(c, p.channel).catch(() => []),
      }),
    ],
    mutations: [
      defineMutation<Pulse, C, unknown>({
        name: table + ":send",
        authorize: async (a, c) => {
          const owner = await current(c);
          need(key(owner, a.channel) === a.binding);
          await verify(c, owner, a.channel, a.action);
          return true;
        },
        handler: async (a, c, actions) => {
          const receipt = await send(c, a);
          await actions.change(table, {
            op: "update",
            row: { id: receipt.id },
          });
          return receipt;
        },
      }),
    ],
  });
  return {
    send,
    list,
    sweep,
    pack,
    binding: async (ctx: C, channel: string) =>
      key(await current(ctx), channel),
  };
}
