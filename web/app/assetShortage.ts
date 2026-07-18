import type { LayoutIssue } from "./furniturePlanner";

export const ASSET_SHORTAGE_SCHEMA_VERSION = 1 as const;
export const HOUSEHOLD_STYLE_PRESET = "household-200-cute-cozy" as const;

/** Roles supported by pipeline/collection/compile_replenishment.py. */
export const REPLENISHABLE_SEMANTIC_ROLES = new Set([
  "adult-bed",
  "area-rug",
  "armchair",
  "bath-mat",
  "bathroom-mirror",
  "bathtub",
  "bedroom-bench",
  "bedside-lamp",
  "bookcase",
  "bunk-bed",
  "child-bed",
  "coffee-table",
  "console-table",
  "desk-lamp",
  "dining-chair",
  "dining-table",
  "display-cabinet",
  "doormat",
  "dresser",
  "dryer",
  "entry-bench",
  "entry-mirror",
  "filing-cabinet",
  "kids-chair",
  "kids-desk",
  "kids-wardrobe",
  "kitchen-island",
  "laptop",
  "laundry-basket",
  "laundry-shelf",
  "mattress",
  "monitor",
  "nightstand",
  "office-chair",
  "oven-range",
  "pendant-light",
  "play-rug",
  "range-hood",
  "refrigerator",
  "runner-rug",
  "shoe-cabinet",
  "shower-enclosure",
  "side-table",
  "sideboard",
  "sink-basin",
  "sink-cabinet",
  "sofa",
  "storage-shelf",
  "storage-trunk",
  "study-desk",
  "television",
  "toilet",
  "toy-chest",
  "tv-console",
  "utility-sink",
  "vanity-cabinet",
  "wall-cabinet",
  "wardrobe",
  "washer",
]);

export type AssetShortageRequest = {
  semanticRole: string;
  count: number;
};

export type AssetShortageDocument = {
  schemaVersion: typeof ASSET_SHORTAGE_SCHEMA_VERSION;
  collectionId: "planner-shortage";
  stylePreset: typeof HOUSEHOLD_STYLE_PRESET;
  requests: AssetShortageRequest[];
};

/**
 * Converts planner warnings to the offline Blender replenishment contract.
 * Room ids, labels, plan names, issue messages and source documents are never
 * copied, so a request can safely be reviewed independently of a private plan.
 */
export function createAssetShortageDocument(
  issues: readonly LayoutIssue[],
): AssetShortageDocument | null {
  const roles = new Set<string>();
  for (const issue of issues) {
    if (issue.code !== "missing_core_role") continue;
    const candidates = [issue.semanticRole, ...(issue.candidateRoles ?? [])];
    const role = candidates.find(
      (candidate): candidate is string =>
        typeof candidate === "string" && REPLENISHABLE_SEMANTIC_ROLES.has(candidate),
    );
    if (role) roles.add(role);
  }
  if (roles.size === 0) return null;
  return {
    schemaVersion: ASSET_SHORTAGE_SCHEMA_VERSION,
    collectionId: "planner-shortage",
    stylePreset: HOUSEHOLD_STYLE_PRESET,
    requests: [...roles]
      .sort((left, right) => left.localeCompare(right))
      .map((semanticRole) => ({ semanticRole, count: 1 })),
  };
}
