import { defineManifest, toolFactory } from "@absolutejs/manifest";
import type { SyncPack } from "@absolutejs/sync/engine";
import { Type } from "typebox";
import type { DigestPackConfig } from "./index";

const tool = toolFactory<SyncPack>();

/* Serializable subset of DigestPackConfig: prefix, cron, back-pressure and
 * frequency caps, dryRun. send / buildDigest / listActors / getActorId /
 * retry / store / now / onActorFailure / onActorPreview are function-or-
 * instance-valued → wiring concerns (the pack is transport-agnostic on
 * purpose — delivery goes through the host's sender, e.g.
 * @absolutejs/dispatch). */
export const manifest = defineManifest<DigestPackConfig, SyncPack>()({
  contract: 2,
  identity: {
    accent: "#a855f7",
    category: "sync",
    description:
      "Agency-authorized Queue schedules for actor digests with protected delivery. Use createManagedDigest with Queue, Agency and verified Dispatch preferences. createDigestPack is for dry runs or synthetic fixtures.",
    docsUrl: "https://github.com/absolutejs/sync-packs/tree/main/digest",
    name: "@absolutejs/sync-pack-digest",
    tagline: "Send everyone a personal summary email on a schedule.",
  },
  settings: Type.Object({
    cron: Type.Optional(
      Type.String({
        description:
          "When digests fire (cron syntax). Default Mondays at 08:00.",
        examples: ["0 8 * * 1"],
        title: "Digest schedule",
      }),
    ),
    dryRun: Type.Optional(
      Type.Boolean({
        description:
          "Build digests but don’t send or advance cursors — preview what the next fire would deliver.",
        title: "Preview mode",
      }),
    ),
    maxActorsPerFire: Type.Optional(
      Type.Integer({
        description:
          "How many people are processed per fire; the rest wait for the next one. Default 1000.",
        minimum: 1,
        title: "People per fire",
      }),
    ),
    minHoursBetweenDigests: Type.Optional(
      Type.Number({
        description:
          "Someone whose last digest is fresher than this is skipped. Default 168 (one week).",
        minimum: 0,
        title: "Minimum hours between digests",
      }),
    ),
    prefix: Type.Optional(
      Type.String({
        description:
          "Name prefix for the pack’s cursor table, collection, and schedule.",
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
        "What this digest pack adds to the sync engine: the cursor table it owns, its collection, and the digest schedule with its cron pattern.",
      handler: (_input, pack) =>
        JSON.stringify({
          collections: (pack.collections ?? []).map(
            (collection) => collection.name,
          ),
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
  wiring: [
    {
      description: "Offline fixture only. For production, configure createManagedDigest with verified host bindings.",
      id: "default",
      server: {
        code: [
          "engine.registerPack(createDigestPack({",
          "\t// TODO: what goes in one person’s digest since their last one.",
          "\tbuildDigest: async (actorId, since) => null, // null skips silently",
          "\t// TODO: who receives digests (your data layer is the source of truth).",
          "\tlistActors: () => [],",
          "\t// Offline stub only.",
          "\tsend: async (message) => {},",
          "\t...${settings}, synthetic:true,",
          "}));",
        ].join("\n"),
        imports: [
          {
            from: "@absolutejs/sync-pack-digest",
            names: ["createDigestPack"],
          },
        ],
        placement: "module-scope",
      },
      title: "Offline digest fixture",
    },
  ],
});
