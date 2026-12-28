import { defineManifest, toolFactory } from "@absolutejs/manifest";
import type { SyncPack } from "@absolutejs/sync/engine";
import { Type } from "typebox";
import type { NotificationsPackConfig } from "./index";

const tool = toolFactory<SyncPack>();

/* Everything the live setup needs is a function or an instance of the app's
 * own, so there is no setup to generate and nothing to set in a form. */
export const manifest = defineManifest<NotificationsPackConfig, SyncPack>()({
  contract: 2,
  identity: {
    accent: "#ef4444",
    category: "sync",
    description:
      "Tenant-scoped notification history and protected Dispatch delivery. Use createActorInbox and createManagedNotificationsPack. Legacy factories require synthetic fixtures.",
    docsUrl: "https://github.com/absolutejs/sync-packs/tree/main/notifications",
    name: "@absolutejs/sync-pack-notifications",
    tagline: "Give every member a live in-app notification inbox.",
  },
  integration: {
    description:
      "Set up in code with createManagedNotificationsPack. The app supplies the store, the signed-in person, what they may see, and how delivery is approved.",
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
        "What this notifications pack adds to the sync engine: the inbox table it owns, its collection, mutations (notify / markRead), and any cleanup schedule.",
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
