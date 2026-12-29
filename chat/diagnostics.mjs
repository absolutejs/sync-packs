// Static checks only. Never evaluate caller expressions or report option values.
const targets = [
  {
    name: "createChatPack",
    from: "@absolutejs/sync-pack-chat",
    fields: { resolveAccount: "function", synthetic: "boolean" },
  },
  {
    name: "createManagedChat",
    from: "@absolutejs/sync-pack-chat",
    fields: {
      authorize: "function",
      verifyAdapter: "function",
      verifyReview: "function",
    },
  },
];
function inspectSyncPackChat(review, { absent, unknown }) {
  const { call, errors, pending } = review;
  const target = targets.find(
    (entry) => entry.name === call.name && entry.from === call.from,
  );
  for (const [key, kind] of Object.entries(target.fields)) {
    const field = call.argumentField?.(0, key);
    if (!field || field.literal === absent) {
      if (["resolveAccount"].includes(key))
        errors.add("Provide the " + key + " callback");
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
  }

  if (
    review.prod &&
    target.fields.synthetic &&
    call.literal("synthetic") === true
  )
    review.warnings.add("Review synthetic sync-pack-chat wiring in production");
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "sync-pack-chat diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectSyncPackChat);
  },
};
