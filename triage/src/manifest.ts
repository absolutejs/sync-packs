import { defineManifest, toolFactory } from "@absolutejs/manifest";
import type { SyncPack } from "@absolutejs/sync/engine";
import { Type } from "typebox";
import type { TriagePackConfig } from "./index";

const tool = toolFactory<SyncPack>();

/* Everything the live setup needs is a function or an instance of the app's
 * own, so there is no setup to generate and nothing to set in a form. */
export const manifest = defineManifest<TriagePackConfig, SyncPack>()({
  contract: 2,
  identity: {
    accent: "#0ea5e9",
    category: "sync",
    description:
      "Use createManagedTriage for live tenant and workspace scoped state. Legacy factories are offline fixtures.",
    docsUrl: "https://github.com/absolutejs/sync-packs/tree/main/triage",
    name: "@absolutejs/sync-pack-triage",
    tagline: "Give every queue an inbox people can actually clear.",
  },
  integration: {
    description:
      "Set up in code with createManagedTriage. The app supplies the store, the signed-in person, what they may read and write, and how state is protected.",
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
        "What this triage pack adds to the sync engine: the table it owns, its collection, its mutations, and its snooze sweep.",
      handler: (_input, pack) =>
        JSON.stringify({
          collections: (pack.collections ?? []).map(
            (collection) => collection.name,
          ),
          mutations: (pack.mutations ?? []).map((mutation) => mutation.name),
          name: pack.name,
          ownsTables: pack.ownsTables,
          schedules: (pack.schedules ?? []).map((schedule) => schedule.name),
          version: pack.version,
        }),
      input: Type.Object({}),
    }),
  },
  wiring: [],
});
