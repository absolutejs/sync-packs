// Static checks only. Never evaluate caller expressions or report option values.
const targets = [
  {
    name: "createManagedPresence",
    from: "@absolutejs/sync-pack-presence",
    fields: {
      identify: "function",
      authorize: "function",
      maxLifetimeMs: "number",
      maxRows: "number",
      ttlMs: "number",
      typingMs: "number",
      now: "function",
    },
  },
  {
    name: "createPresencePack",
    from: "@absolutejs/sync-pack-presence",
    fields: {
      prefix: "string",
      getActorId: "function",
      scope: "function",
      canAccessChannel: "function",
      heartbeatTtlSec: "number",
      cleanupCron: "string",
      typingTtlSec: "number",
      now: "function",
      synthetic: "boolean",
    },
  },
];
function inspectSyncPackPresence(review, { absent, unknown }) {
  const { call, errors, pending } = review;
  const target = targets.find(
    (entry) => entry.name === call.name && entry.from === call.from,
  );
  for (const [key, kind] of Object.entries(target.fields)) {
    const field = call.argumentField?.(0, key);
    if (!field || field.literal === absent) {
      continue;
    }
    const { literal: value, callback } = field;
    if (value === unknown && callback === unknown) {
      pending.add(key);
      continue;
    }
    const valid = Array.isArray(kind)
      ? kind.includes(value)
      : kind === "function"
        ? callback === true
        : typeof value === kind;
    if (!valid) {
      errors.add(
        "Set " +
          key +
          " to " +
          (Array.isArray(kind) ? "one of " + kind.join(", ") : "a " + kind),
      );
      continue;
    }
    if (
      ["maxRows", "ttlMs", "heartbeatTtlSec", "typingTtlSec"].includes(key) &&
      !(Number.isSafeInteger(value) && value > 0)
    )
      errors.add("Use a positive integer for " + key);
  }

  if (
    review.prod &&
    target.fields.synthetic &&
    call.literal("synthetic") === true
  )
    review.warnings.add(
      "Review synthetic sync-pack-presence wiring in production",
    );
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "sync-pack-presence diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectSyncPackPresence);
  },
};
