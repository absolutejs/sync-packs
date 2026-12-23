import {
  resourcePack,
  resourceState,
  type PackIdentity,
  type Resource,
  type StateOptions,
  type StateRow,
} from "@absolutejs/sync-pack-utils";
export type FavoriteState = {
  saved: boolean;
  pinned: boolean;
  createdAt: number | null;
  pinnedAt: number | null;
};
type Desired = Pick<FavoriteState, "saved" | "pinned">;
type Projection = { resourceKind: string; resourceId: string; label: string };
export type ManagedFavoritesOptions<C> = StateOptions<C, FavoriteState> & {
  joinResource?: (owner: PackIdentity, target: Resource) => Promise<Projection>;
};
function need(v: unknown): asserts v {
  if (!v) throw Error("Invalid favorite state");
}
function flags(d: Desired) {
  need(
    typeof d.saved === "boolean" &&
      typeof d.pinned === "boolean" &&
      (d.saved || !d.pinned),
  );
  return { saved: d.saved, pinned: d.pinned };
}
export function createManagedFavorites<C>(options: ManagedFavoritesOptions<C>) {
  const api = resourceState<
    C,
    FavoriteState,
    Desired,
    StateRow<FavoriteState> & { resource?: Projection }
  >("favorites", options, {
    validate(v, t) {
      const { createdAt, pinnedAt } = v;
      const time = (n: number | null) =>
        n !== null && Number.isSafeInteger(n) && n >= 0 && n <= t;
      need(v.saved ? time(createdAt) : createdAt === null);
      need(
        v.pinned
          ? time(pinnedAt) && Number(pinnedAt) >= Number(createdAt)
          : pinnedAt === null,
      );
      return { ...flags(v), createdAt, pinnedAt };
    },
    apply(old, d, t) {
      need(Object.keys(d).length === 2);
      return {
        ...flags(d),
        createdAt: d.saved ? (old?.createdAt ?? t) : null,
        pinnedAt: d.pinned ? (old?.pinnedAt ?? t) : null,
      };
    },
    async project(owner, row) {
      if (!options.joinResource || !row.value.saved) return row;
      const { resourceId, resourceKind } = row;
      const resource = await options.joinResource(owner, {
        resourceId,
        resourceKind,
      });
      need(
        resource.resourceId === resourceId &&
          resource.resourceKind === resourceKind &&
          typeof resource.label === "string" &&
          resource.label.length <= 512,
      );
      return {
        ...row,
        resource: { resourceId, resourceKind, label: resource.label },
      };
    },
  });
  return {
    ...api,
    pack: resourcePack("favorites", "0.6.0", options.dependencies ?? [], api),
  };
}
