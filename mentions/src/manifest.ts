import { defineManifest, toolFactory } from "@absolutejs/manifest";
import type { SyncPack } from "@absolutejs/sync/engine";
import { Type } from "typebox";
import type { MentionsPackConfig } from "./index";

const tool = toolFactory<SyncPack>();

/* Everything the live setup needs is a function or an instance of the app's
 * own, so there is no setup to generate and nothing to set in a form. */
export const manifest = defineManifest<MentionsPackConfig, SyncPack>()({
  contract: 2,
  identity: {
    accent: "#3b82f6",
    category: "sync",
    description:
      "Verified source mentions with transactional notification intents. Use createManagedMentions with an actor inbox. Legacy callbacks require synthetic fixtures.",
    docsUrl: "https://github.com/absolutejs/sync-packs/tree/main/mentions",
    name: "@absolutejs/sync-pack-mentions",
    tagline: "Turn @mentions into rows, alerts, and inbox items.",
  },
  integration: {
    description:
      "Set up in code with createManagedMentions. The app supplies the store, the author and source checks, and whom a name refers to.",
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
        "What this mentions pack adds to the sync engine: the table it owns, its collection, and its mutations.",
      handler: (_input, pack) =>
        JSON.stringify({
          collections: (pack.collections ?? []).map(
            (collection) => collection.name,
          ),
          mutations: (pack.mutations ?? []).map((mutation) => mutation.name),
          name: pack.name,
          ownsTables: pack.ownsTables,
          version: pack.version,
        }),
      input: Type.Object({}),
    }),
  },
  wiring: [],
});
