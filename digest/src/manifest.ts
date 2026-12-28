import { defineManifest, toolFactory } from "@absolutejs/manifest";
import type { SyncPack } from "@absolutejs/sync/engine";
import { Type } from "typebox";
import type { DigestPackConfig } from "./index";

const tool = toolFactory<SyncPack>();

/* Everything the live setup needs is a function or an instance of the app's
 * own, so there is no setup to generate and nothing to set in a form. */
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
  integration: {
    description:
      "Set up in code with createManagedDigest. The app supplies the store, the schedule and its approval, who receives a digest and how it is sent.",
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
  wiring: [],
});
