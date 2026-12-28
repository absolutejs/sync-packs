import { defineManifest, toolFactory } from "@absolutejs/manifest";
import type { SyncPack } from "@absolutejs/sync/engine";
import { Type } from "typebox";
import type { FavoritesPackConfig } from "./index";

const tool = toolFactory<SyncPack>();

/* Everything the live setup needs is a function or an instance of the app's
 * own, so there is no setup to generate and nothing to set in a form. */
export const manifest = defineManifest<FavoritesPackConfig, SyncPack>()({
  contract: 2,
  identity: {
    accent: "#eab308",
    category: "sync",
    description:
      "Use createManagedFavorites for live tenant and workspace scoped state. Legacy factories are offline fixtures.",
    docsUrl: "https://github.com/absolutejs/sync-packs/tree/main/favorites",
    name: "@absolutejs/sync-pack-favorites",
    tagline: "Let members save and pin their favorite things.",
  },
  integration: {
    description:
      "Set up in code with createManagedFavorites. The app supplies the store, the signed-in person, what they may read and write, and how state is protected.",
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
        "What this favorites pack adds to the sync engine: the table it owns, its collections (including any resource join), and its mutations.",
      handler: (_input, pack) =>
        JSON.stringify({
          collections: [
            ...(pack.collections ?? []).map((collection) => collection.name),
            ...(pack.joinCollections ?? []).map(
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
