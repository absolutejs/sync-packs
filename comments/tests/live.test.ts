import { test, expect } from "bun:test";
import {
  createActorInbox,
  type ActorInbox,
} from "@absolutejs/sync-pack-notifications";
import { createSyncEngine } from "@absolutejs/sync/engine";
import { fixture } from "../../notifications/tests/fixture";
import {
  createManagedComments,
  createCommentsPack,
  COMMENT_MENTION,
} from "../src";
test("legacy pack needs explicit fixture", () =>
  expect(() => createCommentsPack({} as never)).toThrow());
test.skipIf(!process.env.DISPATCH_TEST_DATABASE_URL)(
  "atomic mentions, concurrent editing, adoption, deletion and access changes",
  async () => {
    const { tenant, options, store, email, c, db } = await fixture();
    try {
      let allowed = true,
        visible = true,
        inbox: ActorInbox,
        fail = false;
      const thread = createManagedComments<string>({
        store,
        codec: options.codec,
        identify: async (actor) => ({ tenant, actor }),
        authorize: async (w, action) =>
          allowed &&
          (w.actor !== "alice" || visible) &&
          (action !== "moderate" || w.actor === "mod"),
        resolveMention: async (_, name) =>
          name === "alice" ? name : undefined,
        verifyAdoption: async (_, __, e) => e === "review",
        crdt: true,
        joinAuthor: async (_, id) => ({ id, label: "User" }),
        inbox: async () => {
          if (fail) throw Error("unavailable");
          return inbox;
        },
        email: async () => ({
          ...email,
          approval: { ...email.approval, purpose: COMMENT_MENTION },
        }),
      });
      inbox = createActorInbox({
        ...options,
        now: Date.now,
        visibleMention: thread.visibleMention,
      });
      await inbox.setChoice(
        COMMENT_MENTION,
        { email: true, inApp: true },
        null,
      );
      const old = [
        {
          id: "old",
          author: "bob",
          created: 100,
          parent: null,
          body: "old @alice",
        },
      ];
      await expect(thread.adopt("bob", "r", old, "bad")).rejects.toThrow();
      await thread.adopt("bob", "r", old, "review");
      await expect(thread.adopt("bob", "r", old, "review")).rejects.toThrow();
      expect(await thread.drain("bob", "r")).toBe(0);
      const engine = createSyncEngine();
      engine.registerPack(thread.pack);
      const cmd = {
        action: "create" as const,
        id: "x",
        expected: 0,
        request: "first",
        body: "private @alice",
      };
      await engine.runMutation(
        "managed_comments:change",
        { resourceId: "r", command: cmd },
        "bob",
      );
      expect((await thread.change("bob", "r", cmd)).replayed).toBe(true);
      await expect(
        thread.change("bob", "r", { ...cmd, body: "other" }),
      ).rejects.toThrow();
      const sub = await engine.subscribe({
        collection: "managed_comments",
        ctx: "bob",
        params: { resourceId: "r", query: "private" },
        onDiff: () => {},
      });
      expect(sub.initial).toHaveLength(1);
      sub.unsubscribe();
      expect((await thread.list("bob", "r", "private"))[0]?.label).toBe("User");
      fail = true;
      await expect(thread.drain("bob", "r")).rejects.toThrow();
      fail = false;
      await Promise.all([thread.drain("bob", "r"), thread.drain("bob", "r")]);
      const alerts = await inbox.history();
      expect(alerts.rows).toHaveLength(1);
      expect(JSON.stringify(alerts)).not.toContain("private");
      const id = alerts.rows[0]!.id;
      visible = false;
      expect((await inbox.history()).rows).toHaveLength(0);
      visible = true;
      const edit = {
        action: "edit" as const,
        expected: 1,
        id: "x",
        body: "new",
        request: "denied",
      };
      await expect(thread.change("other", "r", edit)).rejects.toThrow();
      allowed = false;
      await expect(thread.change("bob", "r", edit)).rejects.toThrow();
      await expect(thread.list("bob", "r")).rejects.toThrow();
      allowed = true;
      const results = await Promise.allSettled(
        ["a", "b"].map((request) =>
          thread.change("bob", "r", { ...edit, request }),
        ),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect((await inbox.history()).rows).toHaveLength(0);
      expect(await inbox.deliver(id, async () => {})).toBe("suppressed");
      expect(c.calls).toBe(0);
      const splice = {
        action: "splice" as const,
        id: "x",
        expected: 2,
        at: 0,
        count: 0,
        text: "A",
        request: "p",
      };
      await expect(
        thread.change("bob", "r", { ...splice, expected: 1 }),
      ).rejects.toThrow();
      await Promise.all([
        thread.change("bob", "r", splice),
        thread.change("bob", "r", { ...splice, text: "B", request: "q" }),
      ]);
      expect((await thread.list("bob", "r", "new"))[0]?.body).toMatch(
        /^(AB|BA)new$/,
      );
      await thread.change("bob", "r", {
        ...cmd,
        id: "reply",
        request: "reply",
        parent: "x",
        body: "reply",
      });
      await thread.change("bob", "r", {
        action: "react",
        request: "react",
        id: "x",
        expected: 4,
        emoji: "👍",
        enabled: true,
      });
      await thread.change("mod", "r", {
        action: "delete",
        request: "delete",
        id: "x",
        expected: 5,
      });
      const rows = await thread.list("bob", "r");
      expect(rows[1]?.deleted).toBe(true);
      expect(rows[1]?.body).toBeUndefined();
      expect(rows[1]?.reactions).toBeUndefined();
      expect(rows[2]?.parent).toBe("x");
      await expect(
        thread.change("bob", "r", { ...splice, request: "later" }),
      ).rejects.toThrow();
    } finally {
      await db.close();
    }
  },
);
