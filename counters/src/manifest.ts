import { defineManifest, toolFactory } from "@absolutejs/manifest";
import type { SyncPack } from "@absolutejs/sync/engine";
import { Type } from "typebox";
import type { CountersPackConfig } from "./index";

const tool = toolFactory<SyncPack>();

/* Serializable subset of CountersPackConfig: prefix only. `counters` (the
 * compute functions) and verified scope and row callbacks are function-valued → wiring concerns. */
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
  settings: Type.Object({
    prefix: Type.Optional(
      Type.String({
        description: "Name prefix for the pack’s counter queries.",
        title: "Name prefix",
      }),
    ),
  }),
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
  wiring: [
    {
      description:
        "Rides @absolutejs/sync’s engine recipe: `engine` is its module-scope binding. Each counter becomes the reactive query counter:<name>.",
      id: "default",
      server: {
        code: [
          "engine.registerPack(createCountersPack({",
          "    identify: verifyCounterScope,",
          "    allowRow: mayReadCounterRow,",
          "\tcounters: {",
          "\t\t// openTasks: { visibility: 'private', authorize: mayCount, compute: countOpenTasks },",
          "\t},",
          "\t...${settings}",
          "}));",
        ].join("\n"),
        imports: [
          {
            from: "@absolutejs/sync-pack-counters",
            names: ["createCountersPack"],
          },
        ],
        placement: "module-scope",
      },
      title: "Register live counters on the sync engine",
    },
  ],
});
