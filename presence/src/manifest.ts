import { defineManifest, toolFactory } from "@absolutejs/manifest";
import type { SyncPack } from "@absolutejs/sync/engine";
import { Type } from "typebox";
import type { PresencePackConfig } from "./index";

const tool = toolFactory<SyncPack>();

/* Everything the live setup needs is a function or an instance of the app's
 * own, so there is no setup to generate and nothing to set in a form. */
export const manifest = defineManifest<PresencePackConfig, SyncPack>()({
  contract: 2,
  identity: {
    accent: "#22c55e",
    category: "sync",
    description:
      "Use createManagedPresence for live tenant and workspace scoped state. Legacy factories are offline fixtures.",
    docsUrl: "https://github.com/absolutejs/sync-packs/tree/main/presence",
    name: "@absolutejs/sync-pack-presence",
    tagline: "Show who’s online and typing, live, in any room.",
  },
  integration: {
    description:
      "Set up in code with createManagedPresence. The app supplies the signed-in person's session and connection, and which channels they may join.",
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
        "What this presence pack adds to the sync engine: the tables it owns, its collections, mutations, and cleanup schedule.",
      handler: (_input, pack) =>
        JSON.stringify({
          collections: (pack.collections ?? []).map(
            (collection) => collection.name,
          ),
          mutations: (pack.mutations ?? []).map((mutation) => mutation.name),
          name: pack.name,
          ownsTables: pack.ownsTables,
          schedules: (pack.schedules ?? []).map((schedule) => ({
            name: schedule.name,
            pattern: schedule.pattern,
          })),
          version: pack.version,
        }),
      input: Type.Object({}),
    }),
  },
  wiring: [],
});
