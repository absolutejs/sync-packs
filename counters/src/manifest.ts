import { defineManifest, toolFactory } from "@absolutejs/manifest";
import type { SyncPack } from "@absolutejs/sync/engine";
import { Type } from "typebox";
import type { CountersPackConfig } from "./index";

const tool = toolFactory<SyncPack>();

/* Everything the live setup needs is a function or an instance of the app's
 * own, so there is no setup to generate and nothing to set in a form. */
export const manifest = defineManifest<CountersPackConfig, SyncPack>()({
  contract: 2,
  identity: {
    accent: "#06b6d4",
    category: "sync",
    description:
      "Scoped live counts require verified tenant, workspace, actor and permission revision, explicit visibility, authorization and row filtering with Sync 4.6.",
    docsUrl: "https://github.com/absolutejs/sync-packs/tree/main/counters",
    name: "@absolutejs/sync-pack-counters",
    tagline: "Live counts and badges that update themselves.",
  },
  integration: {
    description:
      "Set up in code with createCountersPack. The app supplies who is signed in, which rows they may see, and how each number is counted.",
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
        "List the live counters this pack registers on the sync engine.",
      handler: (_input, pack) =>
        JSON.stringify({
          counters: (pack.reactiveQueries ?? []).map((query) => query.name),
          name: pack.name,
          version: pack.version,
        }),
      input: Type.Object({}),
    }),
  },
  wiring: [],
});
