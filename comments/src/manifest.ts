import { defineManifest, toolFactory } from "@absolutejs/manifest";
import type { SyncPack } from "@absolutejs/sync/engine";
import { Type } from "typebox";
import type { CommentsPackConfig } from "./index";

const tool = toolFactory<SyncPack>();

/* Everything the live setup needs is a function or an instance of the app's
 * own, so there is no setup to generate and nothing to set in a form. */
export const manifest = defineManifest<CommentsPackConfig, SyncPack>()({
  contract: 2,
  identity: {
    accent: "#f59e0b",
    category: "sync",
    description:
      "Live, revision-checked comment threads with protected storage, reactions, mentions and optional simultaneous editing. Use createManagedComments. createCommentsPack is for offline tests.",
    docsUrl: "https://github.com/absolutejs/sync-packs/tree/main/comments",
    name: "@absolutejs/sync-pack-comments",
    tagline: "Let people comment on anything — threads, live.",
  },
  integration: {
    description:
      "Set up in code with createManagedComments. The app supplies the store, the signed-in person, who may read, write and moderate each thing, and how text is protected.",
    mode: "code-first",
  },
  settings: Type.Object({}),
  tools: {
    pack_surface: tool.runtime({
      annotations: { readOnlyHint: true },
      authorization: {
        approval: "never",
        audience: "owner",
        effects: ["read"],
        requiredScopes: ["sync:packs:read"],
      },
      description:
        "What this comments pack adds to the sync engine: owned tables, read tables (author join), collections (including search/join), and mutations.",
      handler: (_input, pack) =>
        JSON.stringify({
          collections: [
            ...(pack.collections ?? []).map((collection) => collection.name),
            ...(pack.joinCollections ?? []).map(
              (collection) => collection.name,
            ),
            ...(pack.searchCollections ?? []).map(
              (collection) => collection.name,
            ),
          ],
          mutations: (pack.mutations ?? []).map((mutation) => mutation.name),
          name: pack.name,
          ownsTables: pack.ownsTables,
          readsTables: pack.readsTables ?? [],
          version: pack.version,
        }),
      input: Type.Object({}),
    }),
  },
  wiring: [],
});
