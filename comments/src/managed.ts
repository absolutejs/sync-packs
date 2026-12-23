import { createHash } from "node:crypto";
import {
  createList,
  listOf,
  mergeListState,
  type ListState,
} from "@absolutejs/sync/crdt";
import {
  defineSyncPack,
  defineCollection,
  defineMutation,
} from "@absolutejs/sync/engine";
import {
  createManagedMentions,
  parseMentions,
} from "@absolutejs/sync-pack-mentions";
import type {
  ActorInbox,
  InboxStore,
  InboxOwner,
  InboxOptions,
  AlertIntent,
} from "@absolutejs/sync-pack-notifications";
import { validateCommentDraft, type CommentLink } from "./persistent";
export {
  postgresInboxStore as postgresCommentsStore,
  INBOX_SCHEMA as COMMENTS_SCHEMA,
} from "@absolutejs/sync-pack-notifications";

export const COMMENT_MENTION = "comment.mention";
const hash = (...v: unknown[]) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
function need(v: unknown): asserts v {
  if (!v) throw Error("Invalid, unauthorized or stale comment");
}
const valid = (v: string) =>
  typeof v === "string" && !!v.trim() && v === v.trim() && v.length <= 200;
type Scope = { tenant: string; resourceId: string };
type Identity = Scope & { actor: string };
type Alert = { actor: string; username: string };
type Doc = {
  epoch: number;
  state: ListState<string>;
  born: Record<string, number>;
  removed: Record<string, number>;
};
type Row = {
  id: string;
  parent: string | null;
  revision: number;
  depth: number;
  created: number;
  content?: {
    author: string;
    body: string;
    links: CommentLink[];
    reactions: { actor: string; emoji: string }[];
    doc?: Doc;
    intent?: {
      revision: string;
      by: string;
      expires: number;
      targets: Alert[];
      done: boolean;
    };
  };
};
type Thread = { rows: Row[]; review?: string };
export type CommentChange = {
  request: string;
  id: string;
  expected: number;
} & (
  | { action: "create"; body: string; parent?: string; links?: CommentLink[] }
  | { action: "edit"; body: string; links?: CommentLink[] }
  | { action: "delete" }
  | { action: "splice"; at: number; count: number; text: string }
  | { action: "react"; emoji: string; enabled: boolean }
);
type Legacy = {
  id: string;
  body: string;
  author: string;
  parent: string | null;
  created: number;
  links?: CommentLink[];
};
export type ManagedCommentsOptions<C> = {
  store: InboxStore;
  codec: InboxOptions["codec"];
  identify: (ctx: C) => Promise<{ tenant: string; actor: string }>;
  authorize: (
    identity: Identity,
    step: string,
    id?: string,
  ) => Promise<boolean>;
  verifyAdoption: (
    identity: Identity,
    records: Legacy[],
    review: string,
  ) => Promise<boolean>;
  resolveMention: (
    identity: Identity,
    username: string,
  ) => Promise<string | undefined>;
  inbox: (tenant: string, actor: string) => Promise<ActorInbox>;
  email?: (
    scope: Scope,
    actor: string,
  ) => Promise<NonNullable<AlertIntent["email"]>>;
  joinAuthor?: (
    viewer: Identity,
    author: string,
  ) => Promise<{ id: string; label: string } | undefined>;
  crdt?: boolean;
  topK?: number;
  dependencies?: string[];
};
function document(body: string, epoch: number): Doc {
  const seq = createList<string>(crypto.randomUUID());
  seq.insert(0, Array.from(body));
  return { epoch, state: seq.state(), born: {}, removed: {} };
}
// Reconstruct the observed base from server-authored operation lifetimes.
// Only positions and text cross the client boundary.
function splice(
  doc: Doc,
  cmd: Extract<CommentChange, { action: "splice" }>,
  revision: number,
) {
  need(
    cmd.expected >= doc.epoch &&
      cmd.expected < revision &&
      Number.isSafeInteger(cmd.at) &&
      cmd.at >= 0 &&
      Number.isSafeInteger(cmd.count) &&
      cmd.count >= 0 &&
      typeof cmd.text === "string" &&
      cmd.text.length <= 10000,
  );
  const base = {
    elements: doc.state.elements
      .filter((e) => (doc.born[e.id] ?? doc.epoch) <= cmd.expected)
      .map((e) => ({
        ...e,
        deleted: (doc.removed[e.id] ?? Infinity) <= cmd.expected,
      })),
  };
  const seq = createList<string>(crypto.randomUUID(), base);
  need(cmd.at + cmd.count <= seq.list().length);
  seq.delete(cmd.at, cmd.count);
  seq.insert(cmd.at, Array.from(cmd.text));
  const delta = seq.takeDelta();
  for (const e of delta.elements)
    if (e.deleted) doc.removed[e.id] ??= revision;
    else doc.born[e.id] = revision;
  doc.state = mergeListState(doc.state, delta);
  need(doc.state.elements.length <= 20000);
  return listOf(doc.state).join("");
}
const generic = "You were mentioned in a comment.";
export function createManagedComments<C>(options: ManagedCommentsOptions<C>) {
  const { store, codec, authorize, identify, crdt, topK = 20 } = options;
  need(
    store.durable === true &&
      Number.isSafeInteger(topK) &&
      topK >= 1 &&
      topK <= 100,
  );
  async function identity(ctx: C, resourceId: string) {
    const { actor, tenant } = await identify(ctx);
    need([actor, tenant, resourceId].every(valid));
    return Object.freeze({ tenant, resourceId, actor });
  }
  async function guard(w: Identity, step: string, id?: string) {
    need((await authorize({ ...w }, "read", id)) === true);
    if (step !== "read") need((await authorize({ ...w }, step, id)) === true);
  }
  async function run<T>(
    w: Identity,
    work: (
      thread: Thread,
      save: (check: () => Promise<void>) => Promise<void>,
      receipt: (request: string, value: string) => Promise<boolean>,
    ) => Promise<T>,
  ) {
    const k = hash("comments", w.tenant, w.resourceId);
    return store.transaction({ tenant: w.tenant, actor: k }, async (tx) => {
      const data = await tx.get("thread");
      const state: Thread =
        data === undefined
          ? { rows: [] }
          : JSON.parse(await codec.open(k, data));
      const save = async (check: () => Promise<void>) => {
        const text = JSON.stringify(state);
        need(Buffer.byteLength(text) <= 8388608 && state.rows.length <= 5000);
        const encrypted = await codec.seal(k, text);
        need(encrypted !== text && (await codec.open(k, encrypted)) === text);
        await check();
        await tx.put("thread", encrypted);
      };
      return work(state, save, async (request, value) => {
        const key = "comment-request:" + hash(w.actor, request);
        const old = await tx.get(key);
        if (old !== undefined) {
          need(old === value);
          return true;
        }
        await tx.put(key, value);
        return false;
      });
    });
  }
  async function change(ctx: C, resourceId: string, input: CommentChange) {
    const c = structuredClone(input);
    need(
      valid(c.request) &&
        valid(c.id) &&
        Number.isSafeInteger(c.expected) &&
        c.expected >= 0 &&
        ["create", "edit", "splice", "react", "delete"].includes(c.action),
    );
    const w = await identity(ctx, resourceId);
    await guard(w, "write", c.id);
    return run(w, async (t, save, receipt) => {
      let row = t.rows.find((r) => r.id === c.id);
      const check = async () => {
        const owner = await identity(ctx, resourceId);
        need(owner.actor === w.actor && owner.tenant === w.tenant);
        await guard(w, "write", c.id);
      };
      if (await receipt(c.request, hash(c))) {
        await check();
        return { id: c.id, replayed: true };
      }
      const author = row?.content?.author;
      const permit = async () => {
        if (author && author !== w.actor && c.action !== "react")
          await guard(w, "moderate", c.id);
        await check();
      };
      await permit();
      if (c.action === "create") {
        need(!row && c.expected === 0);
        const parent = t.rows.find((r) => r.id === c.parent);
        if (c.parent !== undefined)
          need(valid(c.parent) && parent?.content && parent.depth < 8);
        row = {
          id: c.id,
          parent: c.parent ?? null,
          depth: parent ? parent.depth + 1 : 0,
          revision: 1,
          created: Date.now(),
        };
        t.rows.push(row);
      } else {
        need(
          row?.content &&
            (row.revision === c.expected || c.action === "splice"),
        );
        row.revision++;
      }
      if (c.action === "delete") delete row.content;
      else if (c.action === "react") {
        need(
          row.content &&
            valid(c.emoji) &&
            c.emoji.length <= 32 &&
            typeof c.enabled === "boolean",
        );
        const list = row.content.reactions.filter(
          (r) => r.emoji !== c.emoji || r.actor !== w.actor,
        );
        if (c.enabled) list.push({ actor: w.actor, emoji: c.emoji });
        row.content.reactions = list;
      } else {
        let body: string,
          links: CommentLink[] | undefined,
          doc: Doc | undefined;
        if (c.action === "splice") {
          doc = row.content?.doc;
          need(crdt && doc);
          body = splice(doc, c, row.revision);
          links = row.content?.links;
        } else {
          body = c.body;
          links = c.links;
        }
        const draft = validateCommentDraft({ body, links, resourceId });
        if (crdt && !doc) doc = document(body, row.revision);
        const users = parseMentions(body);
        need(users.length <= 50);
        const targets: Alert[] = [];
        for (const { username } of users) {
          const actor = await options.resolveMention(w, username);
          if (!actor || actor === w.actor) continue;
          need(valid(actor));
          await guard({ ...w, actor }, "read", c.id);
          targets.push({ actor, username });
        }
        row.content = {
          body,
          links: draft.links,
          author: author ?? w.actor,
          reactions: row.content?.reactions ?? [],
          doc,
          intent: targets.length
            ? {
                revision: String(row.revision),
                by: w.actor,
                expires: Date.now() + 86400000,
                targets,
                done: false,
              }
            : undefined,
        };
      }
      await save(permit);
      return { id: c.id, replayed: false };
    });
  }
  async function list(ctx: C, resourceId: string, query?: string) {
    const w = await identity(ctx, resourceId);
    await guard(w, "read");
    if (query !== undefined) need(valid(query));
    return run(w, async (t) => {
      const hits = [];
      for (const r of t.rows) {
        const { id, parent, revision, created, depth, content: b } = r;
        const score = query
          ? (b?.body.toLowerCase().split(query.toLowerCase()).length ?? 1) - 1
          : 0;
        if (query && !score) continue;
        const user =
          b && options.joinAuthor
            ? await options.joinAuthor(w, b.author)
            : undefined;
        if (user) need(user.id === b?.author && valid(user.label));
        hits.push({
          id,
          parent,
          depth,
          created,
          revision,
          deleted: !b,
          ...(b
            ? {
                author: b.author,
                body: b.body,
                links: b.links,
                reactions: b.reactions,
                ...(user ? { label: user.label } : {}),
              }
            : {}),
          score,
        });
      }
      const fresh = await identity(ctx, resourceId);
      need(w.actor === fresh.actor && fresh.tenant === w.tenant);
      await guard(w, "read");
      return query
        ? hits.sort((a, b) => b.score - a.score).slice(0, topK)
        : hits;
    });
  }
  async function adopt(
    ctx: C,
    resourceId: string,
    raw: Legacy[],
    review: string,
  ) {
    const records = structuredClone(raw),
      w = await identity(ctx, resourceId);
    need(valid(review) && records.length <= 5000);
    const check = async () => {
      const current = await identity(ctx, resourceId);
      need(current.actor === w.actor && current.tenant === w.tenant);
      await guard(w, "adopt");
      need(
        (await options.verifyAdoption(w, structuredClone(records), review)) ===
          true,
      );
    };
    await check();
    return run(w, async (t, save) => {
      need(!t.review && !t.rows.length);
      for (const r of records) {
        const p = t.rows.find((row) => row.id === r.parent);
        need(
          valid(r.id) &&
            valid(r.author) &&
            !t.rows.some((row) => row.id === r.id) &&
            (r.parent === null || (p && p.depth < 8)) &&
            Number.isSafeInteger(r.created) &&
            r.created >= 0 &&
            r.created <= Date.now(),
        );
        const { links } = validateCommentDraft({
          resourceId,
          body: r.body,
          links: r.links,
        });
        t.rows.push({
          id: r.id,
          revision: 1,
          created: r.created,
          depth: p ? p.depth + 1 : 0,
          parent: r.parent,
          content: {
            author: r.author,
            body: r.body,
            links,
            reactions: [],
            doc: crdt ? document(r.body, 1) : undefined,
          },
        });
      }
      t.review = hash(review, records);
      await save(check);
    });
  }
  const source = (resource: string, id: string) =>
    JSON.stringify([resource, id]);
  const visibleMention: (scope: InboxOwner, mention: NonNullable<AlertIntent["mention"]>) => Promise<boolean> = async (
    { tenant, actor },
    m,
  ) => {
    const [resourceId, id] = JSON.parse(m.sourceId);
    need(
      valid(resourceId) && valid(id) && source(resourceId, id) === m.sourceId,
    );
    const w = { tenant, actor, resourceId };
    return run(w, async (t) => {
      const b = t.rows.find((r) => r.id === id)?.content,
        alert = b?.intent;
      return (
        !!alert &&
        alert.by === m.author &&
        alert.expires > Date.now() &&
        alert.revision === m.revision &&
        alert.targets.some(
          (x) => x.actor === actor && x.username === m.username,
        ) &&
        (await authorize(w, "read", id)) === true &&
        (await authorize({ ...w, actor: m.author }, "read", id)) === true &&
        (await authorize({ ...w, actor: m.author }, "write", id)) === true
      );
    });
  };
  async function drain(ctx: C, resourceId: string) {
    const w = await identity(ctx, resourceId);
    await guard(w, "drain");
    const batch = await run(w, async (t) =>
      t.rows
        .filter((r) => r.content?.intent && !r.content.intent.done)
        .slice(0, 50),
    );
    for (const row of batch) {
      const { id } = row,
        b = row.content!,
        intent = b.intent!;
      const current = async () => {
        const caller = await identity(ctx, resourceId);
        need(caller.actor === w.actor && caller.tenant === w.tenant);
        await guard(w, "drain", id);
        return run(
          w,
          async (t) =>
            t.rows.find((r) => r.id === id)?.content?.intent?.revision ===
              intent.revision &&
            (await authorize({ ...w, actor: intent.by }, "write", id)) === true,
        );
      };
      if (intent.expires > Date.now() && (await current())) {
        const publish = createManagedMentions({
          kind: COMMENT_MENTION,
          verifySource: current,
          resolve: async (_, username) => {
            const target = intent.targets.find((a) => a.username === username);
            if (
              !target ||
              !(await visibleMention(
                { tenant: w.tenant, actor: target.actor },
                {
                  sourceId: source(resourceId, id),
                  author: intent.by,
                  revision: intent.revision,
                  username,
                },
              ))
            )
              return;
            const inbox = await options.inbox(w.tenant, target.actor);
            need(inbox.scope.actor === target.actor);
            return inbox;
          },
          compose: async (_, actor) => {
            const email = await options.email?.(
              { tenant: w.tenant, resourceId },
              actor,
            );
            return {
              inApp: generic,
              ...(email
                ? {
                    email: {
                      approval: email.approval,
                      message: {
                        from: email.message.from,
                        to: email.message.to,
                        subject: "New mention",
                        text: generic,
                      },
                    },
                  }
                : {}),
            };
          },
        });
        await publish({
          tenant: w.tenant,
          id: source(resourceId, id),
          revision: intent.revision,
          author: intent.by,
          body: b.body,
          expires: intent.expires,
        });
      }
      await run(w, async (t, save) => {
        const a = t.rows.find((r) => r.id === id)?.content?.intent;
        if (a?.revision === intent.revision) {
          a.done = true;
          await save(() => guard(w, "drain", id));
        }
      });
    }
    return batch.length;
  }
  const table = "managed_comments";
  type Params = { resourceId: string; query?: string };
  const pack = defineSyncPack({
    name: "@absolutejs/sync-pack-comments/managed",
    version: "0.9.0",
    ownsTables: [table],
    readsTables: options.dependencies ?? [],
    collections: [
      defineCollection<{ id: string }, Params, C>({
        name: table,
        tables: [table, ...(options.dependencies ?? [])],
        key: (r) => r.id,
        hydrate: (p, c) => list(c, p.resourceId, p.query).catch(() => []),
      }),
    ],
    mutations: [
      defineMutation<
        { resourceId: string; command: CommentChange },
        C,
        unknown
      >({
        name: table + ":change",
        authorize: async (a, c) => {
          await guard(await identity(c, a.resourceId), "write", a.command.id);
          return true;
        },
        handler: (a, c) => change(c, a.resourceId, a.command),
      }),
    ],
  });
  return { change, list, adopt, drain, visibleMention, pack };
}
