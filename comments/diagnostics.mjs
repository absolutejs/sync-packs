// Static checks only. Never evaluate caller expressions or report option values.
const targets = [
  {
    name: "createCommentsPack",
    from: "@absolutejs/sync-pack-comments",
    fields: {
      prefix: "string",
      getActorId: "function",
      canReadResource: "function",
      canModerate: "function",
      maxDepth: "number",
      now: "function",
      newId: "function",
      synthetic: "boolean",
    },
  },
  {
    name: "createManagedComments",
    from: "@absolutejs/sync-pack-comments",
    fields: {
      identify: "function",
      authorize: "function",
      verifyAdoption: "function",
      resolveMention: "function",
      inbox: "function",
      email: "function",
      joinAuthor: "function",
      crdt: "boolean",
      topK: "number",
    },
  },
  {
    name: "createPersistentCommentsPack",
    from: "@absolutejs/sync-pack-comments",
    fields: {
      table: "string",
      getActorId: "function",
      canReadResource: "function",
      canWriteResource: "function",
      canMention: "function",
      synthetic: "boolean",
    },
  },
];
function inspectSyncPackComments(review, { absent, unknown }) {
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
    if (["table"].includes(key) && !(value.trim().length > 0))
      errors.add("Use nonblank text for " + key);
    if (["topK"].includes(key) && !(Number.isSafeInteger(value) && value > 0))
      errors.add("Use a positive integer for " + key);
    if (
      ["maxDepth"].includes(key) &&
      !(Number.isSafeInteger(value) && value >= 0)
    )
      errors.add("Use a nonnegative integer for " + key);
  }

  if (
    review.prod &&
    target.fields.synthetic &&
    call.literal("synthetic") === true
  )
    review.warnings.add(
      "Review synthetic sync-pack-comments wiring in production",
    );
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "sync-pack-comments diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectSyncPackComments);
  },
};
