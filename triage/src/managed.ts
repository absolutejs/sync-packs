import {
  resourcePack,
  resourceState,
  scopedId,
  type PackIdentity,
  type Resource,
  type StateOptions,
  type StateRow,
} from "@absolutejs/sync-pack-utils";
import {
  createManagedScheduler,
  type ManagedSchedulerOptions,
} from "@absolutejs/queue";
import { isUnread, triageVisibility, type TriageStatus } from "./index";
export type TriageState = {
  status: TriageStatus;
  lastSeenAt: number | null;
  mutedAt: number | null;
  snoozedAt: number | null;
  snoozedUntil: number | null;
  dismissedAt: number | null;
  updatedAt: number;
};
export type DesiredTriage = {
  seen?: boolean;
  muted?: boolean;
  status?: TriageStatus;
  snoozedUntil?: number | null;
};
export type ManagedTriageOptions<C> = StateOptions<C, TriageState> & {
  activity: (owner: PackIdentity, target: Resource) => Promise<number | null>;
};
function need(v: unknown): asserts v {
  if (!v) throw Error("Invalid triage state");
}
function validate(v: TriageState, t: number) {
  const {
    status,
    lastSeenAt,
    mutedAt,
    snoozedAt,
    snoozedUntil,
    dismissedAt,
    updatedAt,
  } = v;
  need(
    ["active", "dismissed", "snoozed"].includes(status) &&
      Number.isSafeInteger(updatedAt) &&
      updatedAt >= 0 &&
      updatedAt <= t,
  );
  for (const n of [lastSeenAt, mutedAt, snoozedAt, dismissedAt])
    need(n === null || (Number.isSafeInteger(n) && n >= 0 && n <= updatedAt));
  need(
    (status === "dismissed") === (dismissedAt !== null) &&
      (status === "snoozed") === (snoozedAt !== null),
  );
  need(
    snoozedUntil === null ||
      (snoozedAt !== null &&
        Number.isSafeInteger(snoozedUntil) &&
        snoozedUntil > snoozedAt),
  );
  return {
    status,
    lastSeenAt,
    mutedAt,
    snoozedAt,
    snoozedUntil,
    dismissedAt,
    updatedAt,
  };
}
export function createManagedTriage<C>(options: ManagedTriageOptions<C>) {
  const api = resourceState<
    C,
    TriageState,
    DesiredTriage,
    StateRow<TriageState> & { effective: TriageStatus; unread: boolean }
  >("triage", options, {
    validate,
    apply(previous, d, t) {
      const keys = Object.keys(d);
      need(
        keys.length &&
          keys.every(
            (k) =>
              ["seen", "muted", "status", "snoozedUntil"].includes(k) &&
              d[k as keyof DesiredTriage] !== undefined,
          ),
      );
      const v: TriageState = previous ?? {
        status: "active",
        lastSeenAt: null,
        mutedAt: null,
        snoozedAt: null,
        snoozedUntil: null,
        dismissedAt: null,
        updatedAt: t,
      };
      need(t >= v.updatedAt);
      v.updatedAt = t;
      if (d.seen !== undefined) {
        need(typeof d.seen === "boolean");
        v.lastSeenAt = d.seen ? t : null;
      }
      if (d.muted !== undefined) {
        need(typeof d.muted === "boolean");
        v.mutedAt = d.muted ? (v.mutedAt ?? t) : null;
      }
      need(d.snoozedUntil === undefined || d.status === "snoozed");
      if (d.status !== undefined) {
        v.status = d.status;
        v.dismissedAt = d.status === "dismissed" ? t : null;
        v.snoozedAt = d.status === "snoozed" ? t : null;
        v.snoozedUntil = d.snoozedUntil ?? null;
      }
      return v;
    },
    async project(owner, row, t) {
      const lastActivityAt = await options.activity(owner, {
        resourceId: row.resourceId,
        resourceKind: row.resourceKind,
      });
      need(
        lastActivityAt === null ||
          (Number.isSafeInteger(lastActivityAt) &&
            lastActivityAt >= 0 &&
            lastActivityAt <= t),
      );
      return {
        ...row,
        effective: triageVisibility(row.value, { now: t, lastActivityAt }),
        unread: isUnread(row.value, lastActivityAt),
      };
    },
  });
  return {
    ...api,
    pack: resourcePack("triage", "0.7.0", options.dependencies ?? [], api),
  };
}
type Wake = Omit<ManagedSchedulerOptions, "task" | "synthetic" | "enqueue"> & {
  workspace: string;
  invalidate: (
    tenant: string,
    workspace: string,
    operation: string,
    signal: AbortSignal,
  ) => Promise<void>;
  confirmed: (
    tenant: string,
    workspace: string,
    operation: string,
  ) => Promise<boolean>;
};
export function createTriageWake({
  workspace,
  invalidate,
  confirmed,
  ...schedule
}: Wake) {
  const { tenant, id, configuration } = schedule;
  const input = scopedId("triage-wake", tenant, workspace, id, configuration);
  need(schedule.agency && schedule.store.durable === true);
  return createManagedScheduler({
    ...schedule,
    synthetic: undefined,
    enqueue: undefined,
    task: {
      prepare: async () => input,
      execute: async (job) => {
        need(job.input === input);
        await job.authorize();
        job.signal.throwIfAborted();
        await invalidate(
          tenant,
          workspace,
          scopedId(input, job.key),
          job.signal,
        );
      },
      lookup: async (o) =>
        o.input === input &&
        (await confirmed(tenant, workspace, scopedId(input, o.key))) === true
          ? "complete"
          : "unknown",
    },
  });
}
