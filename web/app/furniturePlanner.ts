import {
  createSeededRandom,
  doorSwingIntersectsObb,
  getRoomInteriorNormal,
  getWall,
  getWallOpeningSpan,
  inferRoomType,
  isPhysicalWall,
  obbInsidePolygon,
  obbIntersects,
  pointInPolygon,
  polygonArea,
  polygonCentroid,
  windowClearanceViolation,
  type DoorOpening,
  type FloorLevel,
  type FloorPlan,
  type FloorPlanRoom,
  type MetricPoint,
  type Obb2,
  type RoomType,
  type SeededRandom,
} from "./floorPlan";
import type { AssetComplexity, AssetDimensions, AssetRecord } from "./modelCatalog";

export const FURNITURE_CLEARANCE_METERS = 0.05;
export const DEFAULT_DOOR_PASSAGE_DEPTH_METERS = 0.9;
export const DEFAULT_WINDOW_DEPTH_METERS = 0.65;

export type FurniturePlacementKind =
  | "floor"
  | "floor-overlay"
  | "wall"
  | "ceiling"
  | "support";

export type FurniturePreferences = {
  /** A hard model choice when the requested asset exists and has the right role. */
  preferredAssetId?: string;
  allowedAssetIds?: readonly string[];
  styleVariants?: readonly string[];
  complexities?: readonly AssetComplexity[];
  /** Base-centre position in world metres. */
  preferredPosition?: readonly [number, number, number];
  preferredRotationY?: number;
};

export type FurniturePreferenceRule = FurniturePreferences & {
  levelId?: string;
  roomId?: string;
  semanticRole: string;
};

export type FurnitureEntity = {
  id: string;
  levelId: string;
  roomId: string;
  assetId: string;
  semanticRole: string;
  placementKind: FurniturePlacementKind;
  /** Null for a root item; populated only for an explicit support relationship. */
  parentEntityId: string | null;
  /** The model base-centre in world X/Y/Z metres. */
  position: [number, number, number];
  rotationY: number;
  scale: [number, number, number];
  layoutLocked: boolean;
  /** A manually sized entity keeps its model, dimensions, scale and position on reroll. */
  manualSize: boolean;
  customDimensions?: AssetDimensions;
  preferences?: FurniturePreferences;
};

export type FurniturePlannerOptions = {
  seed?: string | number;
  clearanceMeters?: number;
  doorPassageDepthMeters?: number;
  windowDepthMeters?: number;
  windowVerticalClearanceMeters?: number;
  /** 0 creates only required slots; 1 attempts every optional slot. */
  optionalDensity?: number;
  preferences?: readonly FurniturePreferenceRule[];
};

export type LayoutIssueCode =
  | "unknown_level"
  | "unknown_room"
  | "unknown_asset"
  | "missing_dimensions"
  | "outside_room"
  | "door_swing_obstruction"
  | "door_passage_obstruction"
  | "window_clearance_violation"
  | "furniture_collision"
  | "missing_parent"
  | "invalid_parent"
  | "missing_core_role";

export type LayoutIssue = {
  code: LayoutIssueCode;
  severity: "error" | "warning";
  message: string;
  levelId?: string;
  roomId?: string;
  entityIds?: string[];
  /** First role is the preferred asset-generation target; remaining roles are compatible fallbacks. */
  candidateRoles?: string[];
  semanticRole?: string;
};

export type LayoutValidationResult = {
  valid: boolean;
  issues: LayoutIssue[];
};

type TemplateSlot = {
  key: string;
  candidateRoles: readonly string[];
  required: boolean;
  count?: number;
  chance?: number;
  placementKind?: FurniturePlacementKind;
  parentRoles?: readonly string[];
};

type ResolvedOptions = {
  seed: string | number;
  clearanceMeters: number;
  doorPassageDepthMeters: number;
  windowDepthMeters: number;
  windowVerticalClearanceMeters: number;
  optionalDensity: number;
  preferences: readonly FurniturePreferenceRule[];
};

type PlacementContext = {
  level: FloorLevel;
  room: FloorPlanRoom;
  assetsById: ReadonlyMap<string, AssetRecord>;
  entities: readonly FurnitureEntity[];
  options: ResolvedOptions;
};

const CARDINAL_ROTATIONS = [0, Math.PI / 2, Math.PI, -Math.PI / 2] as const;
const COMPACT_DINING_AREA_SQUARE_METERS = 6.5;

/** Core-first templates. Optional slots are deliberately sparse so small real rooms remain usable. */
export const ROOM_FURNITURE_TEMPLATES: Readonly<Partial<Record<RoomType, readonly TemplateSlot[]>>> = {
  "living-room": [
    { key: "sofa", candidateRoles: ["sofa"], required: true },
    { key: "tv-console", candidateRoles: ["tv-console"], required: true },
    { key: "coffee-table", candidateRoles: ["coffee-table"], required: true },
    {
      key: "television",
      candidateRoles: ["television"],
      required: true,
      placementKind: "support",
      parentRoles: ["tv-console"],
    },
    { key: "armchair", candidateRoles: ["armchair"], required: false, chance: 0.65 },
    { key: "living-rug", candidateRoles: ["area-rug"], required: false, chance: 0.72 },
    { key: "side-table", candidateRoles: ["side-table"], required: false, chance: 0.5 },
  ],
  study: [
    { key: "study-desk", candidateRoles: ["study-desk", "desk"], required: true },
    {
      key: "office-chair",
      candidateRoles: ["office-chair"],
      required: true,
      parentRoles: ["study-desk", "desk"],
    },
    { key: "bookcase", candidateRoles: ["bookcase"], required: true },
    {
      key: "study-computer",
      candidateRoles: ["laptop", "monitor"],
      required: false,
      chance: 0.8,
      placementKind: "support",
      parentRoles: ["study-desk", "desk"],
    },
    {
      key: "desk-lamp",
      candidateRoles: ["desk-lamp"],
      required: false,
      chance: 0.64,
      placementKind: "support",
      parentRoles: ["study-desk", "desk"],
    },
    { key: "filing-cabinet", candidateRoles: ["filing-cabinet"], required: false, chance: 0.55 },
  ],
  bedroom: [
    { key: "adult-bed", candidateRoles: ["adult-bed", "bed"], required: true },
    {
      key: "mattress",
      candidateRoles: ["mattress"],
      required: true,
      placementKind: "support",
      parentRoles: ["adult-bed", "bed"],
    },
    {
      key: "nightstand",
      candidateRoles: ["nightstand"],
      required: true,
      parentRoles: ["adult-bed", "bed"],
    },
    { key: "wardrobe", candidateRoles: ["wardrobe"], required: true },
    {
      key: "bedside-lamp",
      candidateRoles: ["bedside-lamp"],
      required: false,
      chance: 0.7,
      placementKind: "support",
      parentRoles: ["nightstand"],
    },
    { key: "dresser", candidateRoles: ["dresser"], required: false, chance: 0.48 },
    {
      key: "bedroom-bench",
      candidateRoles: ["bedroom-bench"],
      required: false,
      chance: 0.38,
      parentRoles: ["adult-bed", "bed"],
    },
  ],
  kitchen: [
    { key: "refrigerator", candidateRoles: ["refrigerator"], required: true },
    { key: "oven-range", candidateRoles: ["oven-range"], required: true },
    { key: "sink-cabinet", candidateRoles: ["sink-cabinet"], required: true },
    { key: "wall-cabinet", candidateRoles: ["wall-cabinet"], required: true, placementKind: "wall" },
    {
      key: "range-hood",
      candidateRoles: ["range-hood"],
      required: false,
      chance: 0.85,
      placementKind: "wall",
      parentRoles: ["oven-range"],
    },
    { key: "kitchen-island", candidateRoles: ["kitchen-island"], required: false, chance: 0.42 },
  ],
  dining: [
    { key: "dining-table", candidateRoles: ["dining-table"], required: true },
    {
      key: "dining-chair",
      candidateRoles: ["dining-chair"],
      required: true,
      count: 4,
      parentRoles: ["dining-table"],
    },
    { key: "sideboard", candidateRoles: ["sideboard"], required: false, chance: 0.55 },
    {
      key: "pendant-light",
      candidateRoles: ["pendant-light"],
      required: false,
      chance: 0.7,
      placementKind: "ceiling",
      parentRoles: ["dining-table"],
    },
  ],
  bathroom: [
    // Place the largest fixed fixture first. Tight real bathrooms are much
    // easier to solve when the tub/shower claims its wall before small items.
    { key: "bathing", candidateRoles: ["bathtub", "shower-enclosure"], required: true },
    { key: "vanity", candidateRoles: ["vanity-cabinet"], required: true },
    {
      key: "sink-basin",
      candidateRoles: ["sink-basin"],
      required: true,
      placementKind: "support",
      parentRoles: ["vanity-cabinet"],
    },
    {
      key: "wall-mirror",
      candidateRoles: ["bathroom-mirror", "wall-mirror"],
      required: false,
      chance: 0.9,
      placementKind: "wall",
      parentRoles: ["vanity-cabinet"],
    },
    { key: "toilet", candidateRoles: ["toilet"], required: true },
    { key: "bath-mat", candidateRoles: ["bath-mat"], required: false, chance: 0.72, placementKind: "floor-overlay" },
  ],
  laundry: [
    { key: "washer", candidateRoles: ["washer"], required: true },
    { key: "dryer", candidateRoles: ["dryer"], required: true },
    { key: "laundry-shelf", candidateRoles: ["laundry-shelf"], required: false, chance: 0.72 },
    { key: "utility-sink", candidateRoles: ["utility-sink"], required: false, chance: 0.55 },
    { key: "laundry-basket", candidateRoles: ["laundry-basket"], required: false, chance: 0.68 },
  ],
  entryway: [
    { key: "doormat", candidateRoles: ["doormat"], required: true, placementKind: "floor-overlay" },
    { key: "shoe-cabinet", candidateRoles: ["shoe-cabinet"], required: true },
    { key: "entry-bench", candidateRoles: ["entry-bench"], required: false, chance: 0.62 },
    { key: "console-table", candidateRoles: ["console-table"], required: false, chance: 0.52 },
    { key: "entry-mirror", candidateRoles: ["entry-mirror", "wall-mirror"], required: false, chance: 0.58, placementKind: "wall" },
  ],
  "kids-room": [
    { key: "kids-bed", candidateRoles: ["child-bed", "bunk-bed"], required: true },
    { key: "kids-desk", candidateRoles: ["kids-desk"], required: true },
    { key: "kids-chair", candidateRoles: ["kids-chair"], required: true, parentRoles: ["kids-desk"] },
    { key: "kids-wardrobe", candidateRoles: ["kids-wardrobe", "wardrobe"], required: true },
    { key: "toy-chest", candidateRoles: ["toy-chest"], required: false, chance: 0.78 },
    { key: "play-rug", candidateRoles: ["play-rug"], required: false, chance: 0.68, placementKind: "floor-overlay" },
  ],
  storage: [
    { key: "display-cabinet", candidateRoles: ["display-cabinet", "wardrobe"], required: true },
    { key: "storage-trunk", candidateRoles: ["storage-trunk"], required: false, chance: 0.65 },
    { key: "storage-shelf", candidateRoles: ["storage-shelf", "bookcase"], required: false, chance: 0.6 },
  ],
  closet: [
    { key: "closet-wardrobe", candidateRoles: ["wardrobe", "kids-wardrobe"], required: true },
    { key: "closet-shelf", candidateRoles: ["storage-shelf", "laundry-shelf"], required: false, chance: 0.6 },
  ],
  utility: [
    { key: "utility-shelf", candidateRoles: ["laundry-shelf", "storage-shelf"], required: false, chance: 0.72 },
  ],
  garage: [
    { key: "garage-shelf", candidateRoles: ["storage-shelf", "laundry-shelf"], required: true },
    { key: "garage-trunk", candidateRoles: ["storage-trunk"], required: false, chance: 0.72 },
    { key: "garage-cabinet", candidateRoles: ["display-cabinet", "filing-cabinet"], required: false, chance: 0.58 },
  ],
  hallway: [],
  balcony: [],
  unknown: [],
};

const FLOOR_ROLES = new Set([
  "adult-bed",
  "armchair",
  "bed",
  "bedroom-bench",
  "bookcase",
  "bunk-bed",
  "child-bed",
  "coffee-table",
  "console-table",
  "dining-chair",
  "dining-table",
  "display-cabinet",
  "dresser",
  "dryer",
  "entry-bench",
  "filing-cabinet",
  "kids-chair",
  "kids-desk",
  "kids-wardrobe",
  "kitchen-island",
  "laundry-basket",
  "laundry-shelf",
  "nightstand",
  "office-chair",
  "oven-range",
  "refrigerator",
  "shoe-cabinet",
  "side-table",
  "sideboard",
  "sink-cabinet",
  "sofa",
  "storage-shelf",
  "storage-trunk",
  "study-desk",
  "toilet",
  "toy-chest",
  "tv-console",
  "utility-sink",
  "vanity-cabinet",
  "wardrobe",
  "washer",
  "bathtub",
  "shower-enclosure",
]);

const FLOOR_OVERLAY_ROLES = new Set(["area-rug", "bath-mat", "doormat", "play-rug", "runner-rug"]);
const WALL_ROLES = new Set(["bathroom-mirror", "entry-mirror", "range-hood", "wall-cabinet", "wall-mirror"]);
const CEILING_ROLES = new Set(["pendant-light"]);
const SUPPORT_ROLES = new Set([
  "bedside-lamp",
  "desk-lamp",
  "laptop",
  "mattress",
  "monitor",
  "sink-basin",
  "television",
]);

const WALL_AFFINITY_ROLES = new Set([
  "adult-bed",
  "bed",
  "bookcase",
  "bunk-bed",
  "child-bed",
  "console-table",
  "display-cabinet",
  "dresser",
  "dryer",
  "filing-cabinet",
  "kids-desk",
  "kids-wardrobe",
  "laundry-shelf",
  "nightstand",
  "oven-range",
  "refrigerator",
  "shoe-cabinet",
  "sideboard",
  "sink-cabinet",
  "sofa",
  "storage-shelf",
  "storage-trunk",
  "study-desk",
  "toilet",
  "tv-console",
  "utility-sink",
  "vanity-cabinet",
  "wardrobe",
  "washer",
  "bathtub",
  "shower-enclosure",
]);

function normalizeText(value: unknown) {
  return typeof value === "string" ? value.normalize("NFKC").trim().toLocaleLowerCase() : "";
}

function assetText(asset: AssetRecord) {
  return [
    asset.id,
    asset.name,
    asset.nameZh,
    asset.category,
    asset.archetype,
    asset.sourceArchetype,
    ...asset.tags,
  ]
    .map(normalizeText)
    .join(" ");
}

function containsAny(text: string, values: readonly string[]) {
  return values.some((value) => text.includes(value));
}

/** A deterministic semantic role used for template and same-kind model rerolls. */
export function inferFurnitureRole(asset: AssetRecord): string {
  const text = assetText(asset);
  const id = normalizeText(asset.id);
  const source = normalizeText(asset.sourceArchetype ?? asset.archetype);

  const idRules: readonly [string, string][] = [
    ["kids-room-bunk-bed", "bunk-bed"],
    ["kids-room-child-bed", "child-bed"],
    ["bedroom-bed-frame", "adult-bed"],
    ["bedroom-mattress", "mattress"],
    ["bedroom-nightstand", "nightstand"],
    ["kids-room-kids-wardrobe", "kids-wardrobe"],
    ["bedroom-wardrobe", "wardrobe"],
    ["bedroom-dresser", "dresser"],
    ["bedroom-bedroom-bench", "bedroom-bench"],
    ["bedroom-bedside-lamp", "bedside-lamp"],
    ["living-room-sofa", "sofa"],
    ["living-room-armchair", "armchair"],
    ["living-room-coffee-table", "coffee-table"],
    ["living-room-tv-console", "tv-console"],
    ["living-room-television", "television"],
    ["living-room-area-rug", "area-rug"],
    ["living-room-side-table", "side-table"],
    ["study-office-chair", "office-chair"],
    ["study-bookcase", "bookcase"],
    ["study-filing-cabinet", "filing-cabinet"],
    ["study-desk-lamp", "desk-lamp"],
    ["study-desk", "study-desk"],
    ["study-laptop", "laptop"],
    ["study-monitor", "monitor"],
    ["kitchen-refrigerator", "refrigerator"],
    ["kitchen-oven-range", "oven-range"],
    ["kitchen-sink-cabinet", "sink-cabinet"],
    ["kitchen-wall-cabinet", "wall-cabinet"],
    ["kitchen-range-hood", "range-hood"],
    ["kitchen-island-cart", "kitchen-island"],
    ["dining-dining-table", "dining-table"],
    ["dining-dining-chair", "dining-chair"],
    ["dining-sideboard", "sideboard"],
    ["dining-pendant-light", "pendant-light"],
    ["bathroom-toilet-paper-holder", "toilet-paper-holder"],
    ["bathroom-toilet-brush", "toilet-brush"],
    ["bathroom-toilet", "toilet"],
    ["bathroom-vanity-cabinet", "vanity-cabinet"],
    ["bathroom-sink-basin", "sink-basin"],
    ["bathroom-wall-mirror", "bathroom-mirror"],
    ["bathroom-bathtub", "bathtub"],
    ["bathroom-shower-enclosure", "shower-enclosure"],
    ["bathroom-bath-mat", "bath-mat"],
    ["laundry-washer", "washer"],
    ["laundry-dryer", "dryer"],
    ["laundry-storage-shelf", "laundry-shelf"],
    ["laundry-utility-sink", "utility-sink"],
    ["laundry-laundry-basket", "laundry-basket"],
    ["entryway-doormat", "doormat"],
    ["entryway-runner-rug", "runner-rug"],
    ["entryway-shoe-cabinet", "shoe-cabinet"],
    ["entryway-entry-bench", "entry-bench"],
    ["entryway-console-table", "console-table"],
    ["entryway-wall-mirror", "entry-mirror"],
    ["kids-room-kids-desk", "kids-desk"],
    ["kids-room-kids-chair", "kids-chair"],
    ["kids-room-toy-chest", "toy-chest"],
    ["kids-room-play-rug", "play-rug"],
    ["decor-storage-display-cabinet", "display-cabinet"],
    ["decor-storage-storage-trunk", "storage-trunk"],
    ["decor-storage-floating-shelf", "storage-shelf"],
  ];
  for (const [needle, role] of idRules) if (id.includes(needle)) return role;

  if (containsAny(text, ["bunk-bed", "bunk bed"])) return "bunk-bed";
  if (containsAny(text, ["sofa", "loveseat"]) || source === "sofa") return "sofa";
  if (source === "bed") return "bed";
  if (source === "wardrobe") return "wardrobe";
  if (source === "desk") return "desk";
  if (source === "chair") return "chair";
  if (source === "cabinet") return "cabinet";
  if (source === "shelf") return "storage-shelf";
  if (source === "rug") return "area-rug";
  if (source === "mirror") return text.includes("wall") ? "wall-mirror" : "floor-mirror";
  if (source === "lamp") return "lamp";
  if (source === "table") return "table";
  if (source === "drawer-unit") return "drawer-unit";
  if (source === "appliance-box") return "appliance";
  if (source === "sanitary") return "sanitary";
  return source || normalizeText(asset.category) || "decor";
}

/** Tags override archetype defaults; unresolved small props become support children. */
export function inferFurniturePlacement(asset: AssetRecord, semanticRole = inferFurnitureRole(asset)): FurniturePlacementKind {
  const tags = new Set(asset.tags.map(normalizeText));
  if (CEILING_ROLES.has(semanticRole) || tags.has("ceiling")) return "ceiling";
  if (FLOOR_OVERLAY_ROLES.has(semanticRole) || (tags.has("floor") && tags.has("textile"))) return "floor-overlay";
  if (WALL_ROLES.has(semanticRole) || tags.has("wall") || tags.has("window") || tags.has("hanging")) return "wall";
  if (SUPPORT_ROLES.has(semanticRole)) return "support";
  // A nightstand is tagged "bedside" and a dining table can be associated with
  // table-setting props; explicit floor semantics must win over contextual tags.
  if (FLOOR_ROLES.has(semanticRole) || tags.has("furniture") || tags.has("floor")) return "floor";
  if (
    tags.has("countertop") ||
    tags.has("tabletop") ||
    tags.has("stovetop") ||
    tags.has("table-setting") ||
    tags.has("bedside") ||
    tags.has("small-prop")
  ) {
    return "support";
  }

  const source = normalizeText(asset.sourceArchetype ?? asset.archetype);
  const text = assetText(asset);
  if (source === "lamp" && containsAny(text, ["floor-lamp", "floor lamp", "tall"])) return "floor";
  if (source === "frame" && containsAny(text, ["easel", "standing"])) return "floor";
  if (source === "cushion" && tags.has("seating")) return "floor";
  if (source === "hanger" && containsAny(text, ["coat-rack", "coat rack", "drying-rack", "drying rack", "standing"])) {
    return "floor";
  }
  if (source === "appliance-box" && (asset.dimensions?.height ?? 0) >= 0.55) return "floor";
  if (source === "plant" && (tags.has("floor") || (asset.dimensions?.height ?? 0) >= 0.45)) return "floor";
  if (["bag", "footwear", "toy"].includes(source)) return "floor";
  if (
    ["basket", "box", "container"].includes(source) &&
    Boolean(asset.dimensions && asset.dimensions.width * asset.dimensions.depth >= 0.08 && asset.dimensions.height >= 0.2)
  ) {
    return "floor";
  }
  if (["bed", "bench", "cabinet", "chair", "desk", "drawer-unit", "sofa", "stool", "table", "wardrobe"].includes(source)) {
    return "floor";
  }
  return "support";
}

function resolveOptions(plan: FloorPlan, options: FurniturePlannerOptions = {}): ResolvedOptions {
  const finiteNonNegative = (value: number | undefined, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
  return {
    seed: options.seed ?? `${plan.id}:furniture-layout-v1`,
    clearanceMeters: finiteNonNegative(options.clearanceMeters, FURNITURE_CLEARANCE_METERS),
    doorPassageDepthMeters: finiteNonNegative(
      options.doorPassageDepthMeters,
      DEFAULT_DOOR_PASSAGE_DEPTH_METERS,
    ),
    windowDepthMeters: finiteNonNegative(options.windowDepthMeters, DEFAULT_WINDOW_DEPTH_METERS),
    windowVerticalClearanceMeters: finiteNonNegative(
      options.windowVerticalClearanceMeters,
      FURNITURE_CLEARANCE_METERS,
    ),
    optionalDensity: Math.max(0, Math.min(1, options.optionalDensity ?? 0.68)),
    preferences: options.preferences ?? [],
  };
}

function clonePreferences(preferences: FurniturePreferences | undefined): FurniturePreferences | undefined {
  if (!preferences) return undefined;
  return {
    ...preferences,
    ...(preferences.allowedAssetIds ? { allowedAssetIds: [...preferences.allowedAssetIds] } : {}),
    ...(preferences.styleVariants ? { styleVariants: [...preferences.styleVariants] } : {}),
    ...(preferences.complexities ? { complexities: [...preferences.complexities] } : {}),
    ...(preferences.preferredPosition
      ? { preferredPosition: [...preferences.preferredPosition] as [number, number, number] }
      : {}),
  };
}

function cloneEntity(entity: FurnitureEntity): FurnitureEntity {
  return {
    ...entity,
    position: [...entity.position],
    scale: [...entity.scale],
    ...(entity.customDimensions ? { customDimensions: { ...entity.customDimensions } } : {}),
    ...(entity.preferences ? { preferences: clonePreferences(entity.preferences) } : {}),
  };
}

function effectiveDimensions(entity: FurnitureEntity, asset: AssetRecord): AssetDimensions | undefined {
  if (entity.customDimensions) return { ...entity.customDimensions };
  if (!asset.dimensions) return undefined;
  return {
    width: asset.dimensions.width * Math.abs(entity.scale[0]),
    height: asset.dimensions.height * Math.abs(entity.scale[1]),
    depth: asset.dimensions.depth * Math.abs(entity.scale[2]),
  };
}

function entityObb(entity: FurnitureEntity, asset: AssetRecord): Obb2 | undefined {
  const dimensions = effectiveDimensions(entity, asset);
  if (!dimensions) return undefined;
  return {
    center: { x: entity.position[0], z: entity.position[2] },
    halfSize: { x: dimensions.width / 2, z: dimensions.depth / 2 },
    rotation: entity.rotationY,
  };
}

function expandObb(obb: Obb2, amount: number): Obb2 {
  return {
    ...obb,
    halfSize: { x: obb.halfSize.x + amount, z: obb.halfSize.z + amount },
  };
}

function relatedDoors(level: FloorLevel, roomId: string) {
  return level.doors.filter(
    (door) => door.opensIntoRoomId === roomId || door.connects[0] === roomId || door.connects[1] === roomId,
  );
}

function relatedWindows(level: FloorLevel, room: FloorPlanRoom) {
  return level.windows.filter((window) => room.wallIds.includes(window.wallId));
}

function doorPassageObb(
  level: FloorLevel,
  room: FloorPlanRoom,
  door: DoorOpening,
  depthMeters: number,
  clearanceMeters: number,
): Obb2 | undefined {
  if (!room.wallIds.includes(door.wallId)) return undefined;
  const wall = getWall(level, door.wallId);
  if (!wall) return undefined;
  const span = getWallOpeningSpan(level, door);
  const midpoint = {
    x: (span.start.x + span.end.x) / 2,
    z: (span.start.z + span.end.z) / 2,
  };
  const normal = getRoomInteriorNormal(level, room.id, wall.id);
  const direction = { x: wall.end.x - wall.start.x, z: wall.end.z - wall.start.z };
  return {
    center: {
      x: midpoint.x + normal.x * depthMeters / 2,
      z: midpoint.z + normal.z * depthMeters / 2,
    },
    halfSize: {
      x: door.widthMeters / 2 + clearanceMeters,
      z: depthMeters / 2,
    },
    rotation: Math.atan2(direction.z, direction.x),
  };
}

function isDirectSupportPair(a: FurnitureEntity, b: FurnitureEntity) {
  return (
    (a.placementKind === "support" && a.parentEntityId === b.id) ||
    (b.placementKind === "support" && b.parentEntityId === a.id)
  );
}

function collidesInPlan(entity: FurnitureEntity) {
  return entity.placementKind === "floor" || entity.placementKind === "support";
}

function obstructsOpenings(entity: FurnitureEntity) {
  return entity.placementKind !== "floor-overlay" && entity.placementKind !== "ceiling" && entity.placementKind !== "support";
}

function followsDeclaredFixture(entity: FurnitureEntity, room: FloorPlanRoom) {
  const declared = fixturePosition(room, entity.semanticRole);
  return Boolean(
    declared && Math.hypot(entity.position[0] - declared.x, entity.position[2] - declared.z) <= 0.075,
  );
}

function placementIssues(entity: FurnitureEntity, context: PlacementContext): LayoutIssue[] {
  const issues: LayoutIssue[] = [];
  const asset = context.assetsById.get(entity.assetId);
  if (!asset) return [{ code: "unknown_asset", severity: "error", message: `Unknown asset ${entity.assetId}.`, entityIds: [entity.id] }];
  const dimensions = effectiveDimensions(entity, asset);
  const obb = entityObb(entity, asset);
  if (!dimensions || !obb) {
    return [{ code: "missing_dimensions", severity: "error", message: `Asset ${entity.assetId} has no usable dimensions.`, entityIds: [entity.id] }];
  }

  const wallMargin = entity.placementKind === "wall" || entity.placementKind === "ceiling"
    ? 0
    : context.options.clearanceMeters;
  if (!obbInsidePolygon(expandObb(obb, wallMargin), context.room.polygon)) {
    issues.push({
      code: "outside_room",
      severity: "error",
      message: `${entity.id} extends outside room ${context.room.id}.`,
      levelId: entity.levelId,
      roomId: entity.roomId,
      entityIds: [entity.id],
    });
  }

  if (obstructsOpenings(entity)) {
    // A fixture printed on the source plan is part of the measured building,
    // not loose furniture. Preserve its exact anchor when it clears the real
    // door leaf; the generic 0.9 m rectangular approach zone is intentionally
    // not allowed to override compact, architect-drawn bathroom arrangements.
    const anchoredFixture = followsDeclaredFixture(entity, context.room);
    for (const door of relatedDoors(context.level, context.room.id)) {
      if (doorSwingIntersectsObb(context.level, door.id, obb, context.options.clearanceMeters)) {
        issues.push({
          code: "door_swing_obstruction",
          severity: "error",
          message: `${entity.id} obstructs the inward swing of door ${door.id}.`,
          levelId: entity.levelId,
          roomId: entity.roomId,
          entityIds: [entity.id],
        });
      }
      const passage = doorPassageObb(
        context.level,
        context.room,
        door,
        context.options.doorPassageDepthMeters,
        context.options.clearanceMeters,
      );
      if (!anchoredFixture && passage && obbIntersects(passage, obb, context.options.clearanceMeters)) {
        issues.push({
          code: "door_passage_obstruction",
          severity: "error",
          message: `${entity.id} obstructs the passage at door ${door.id}.`,
          levelId: entity.levelId,
          roomId: entity.roomId,
          entityIds: [entity.id],
        });
      }
    }

    for (const window of relatedWindows(context.level, context.room)) {
      if (
        windowClearanceViolation(context.level, window.id, obb, dimensions.height, {
          roomId: context.room.id,
          depthMeters: context.options.windowDepthMeters,
          verticalClearanceMeters: context.options.windowVerticalClearanceMeters,
        })
      ) {
        issues.push({
          code: "window_clearance_violation",
          severity: "error",
          message: `${entity.id} is too tall for the sill of window ${window.id}.`,
          levelId: entity.levelId,
          roomId: entity.roomId,
          entityIds: [entity.id],
        });
      }
    }
  }

  for (const other of context.entities) {
    if (other.id === entity.id || other.levelId !== entity.levelId || other.roomId !== entity.roomId) continue;
    if (!collidesInPlan(entity) || !collidesInPlan(other) || isDirectSupportPair(entity, other)) continue;
    const otherAsset = context.assetsById.get(other.assetId);
    if (!otherAsset) continue;
    const otherObb = entityObb(other, otherAsset);
    if (otherObb && obbIntersects(obb, otherObb, context.options.clearanceMeters)) {
      issues.push({
        code: "furniture_collision",
        severity: "error",
        message: `${entity.id} collides with ${other.id}.`,
        levelId: entity.levelId,
        roomId: entity.roomId,
        entityIds: [entity.id, other.id],
      });
    }
  }
  return issues;
}

function canPlace(entity: FurnitureEntity, context: PlacementContext) {
  return placementIssues(entity, context).length === 0;
}

function roomBounds(room: FloorPlanRoom) {
  return room.polygon.reduce(
    (bounds, point) => ({
      minX: Math.min(bounds.minX, point.x),
      maxX: Math.max(bounds.maxX, point.x),
      minZ: Math.min(bounds.minZ, point.z),
      maxZ: Math.max(bounds.maxZ, point.z),
    }),
    { minX: Number.POSITIVE_INFINITY, maxX: Number.NEGATIVE_INFINITY, minZ: Number.POSITIVE_INFINITY, maxZ: Number.NEGATIVE_INFINITY },
  );
}

type PlacementCandidate = { point: MetricPoint; rotation: number; kind: "preferred" | "wall" | "interior" };

function placementCandidates(
  level: FloorLevel,
  room: FloorPlanRoom,
  dimensions: AssetDimensions,
  role: string,
  placementKind: FurniturePlacementKind,
  preferences: FurniturePreferences | undefined,
  random: SeededRandom,
  clearanceMeters: number,
): PlacementCandidate[] {
  const preferred: PlacementCandidate[] = [];
  if (preferences?.preferredPosition) {
    const preferredRotations = preferences.preferredRotationY === undefined
      ? CARDINAL_ROTATIONS
      : [preferences.preferredRotationY];
    for (const rotation of preferredRotations) {
      preferred.push({
        point: { x: preferences.preferredPosition[0], z: preferences.preferredPosition[2] },
        rotation,
        kind: "preferred",
      });
    }
  }

  const wallCandidates: PlacementCandidate[] = [];
  for (const wallId of room.wallIds) {
    const wall = getWall(level, wallId);
    if (!wall || !isPhysicalWall(wall)) continue;
    const dx = wall.end.x - wall.start.x;
    const dz = wall.end.z - wall.start.z;
    const length = Math.hypot(dx, dz);
    if (length <= dimensions.width + clearanceMeters * 2) continue;
    const direction = { x: dx / length, z: dz / length };
    const normal = getRoomInteriorNormal(level, room.id, wall.id);
    const depthOffset = dimensions.depth / 2 + wall.thicknessMeters / 2 + clearanceMeters;
    for (const fraction of [0.16, 0.3, 0.44, 0.58, 0.72, 0.86]) {
      const along = length * fraction;
      const point = {
        x: wall.start.x + direction.x * along + normal.x * depthOffset,
        z: wall.start.z + direction.z * along + normal.z * depthOffset,
      };
      wallCandidates.push({ point, rotation: Math.atan2(dz, dx), kind: "wall" });
    }
  }

  const bounds = roomBounds(room);
  const centroid = polygonCentroid(room.polygon);
  const interiorCandidates: PlacementCandidate[] = CARDINAL_ROTATIONS.map((rotation) => ({
    point: centroid,
    rotation,
    kind: "interior" as const,
  }));
  for (let xIndex = 1; xIndex <= 8; xIndex += 1) {
    for (let zIndex = 1; zIndex <= 8; zIndex += 1) {
      const point = {
        x: bounds.minX + (bounds.maxX - bounds.minX) * xIndex / 9,
        z: bounds.minZ + (bounds.maxZ - bounds.minZ) * zIndex / 9,
      };
      if (!pointInPolygon(point, room.polygon, true)) continue;
      for (const rotation of random.shuffle(CARDINAL_ROTATIONS)) {
        interiorCandidates.push({ point, rotation, kind: "interior" });
      }
    }
  }

  const orderedWall = random.shuffle(wallCandidates);
  const orderedInterior = random.shuffle(interiorCandidates);
  if (placementKind === "wall" || WALL_AFFINITY_ROLES.has(role)) {
    return [...preferred, ...orderedWall, ...orderedInterior];
  }
  return [...preferred, ...orderedInterior, ...orderedWall];
}

function preferenceFor(
  options: ResolvedOptions,
  levelId: string,
  roomId: string,
  semanticRole: string,
  entityPreferences?: FurniturePreferences,
) {
  const rule = options.preferences.find(
    (candidate) =>
      candidate.semanticRole === semanticRole &&
      (!candidate.levelId || candidate.levelId === levelId) &&
      (!candidate.roomId || candidate.roomId === roomId),
  );
  return clonePreferences(entityPreferences ?? rule);
}

function assetMatchesPreferences(asset: AssetRecord, preferences: FurniturePreferences | undefined) {
  if (!preferences) return true;
  if (preferences.allowedAssetIds?.length && !preferences.allowedAssetIds.includes(asset.id)) return false;
  if (preferences.styleVariants?.length && !preferences.styleVariants.includes(asset.styleVariant ?? "")) return false;
  if (preferences.complexities?.length && !preferences.complexities.includes(asset.complexity ?? "medium")) return false;
  return true;
}

function candidateAssets(
  assets: readonly AssetRecord[],
  roles: readonly string[],
  preferences: FurniturePreferences | undefined,
  random: SeededRandom,
  avoidAssetId?: string,
) {
  let candidates = assets.filter(
    (asset) => asset.dimensions && roles.includes(inferFurnitureRole(asset)) && assetMatchesPreferences(asset, preferences),
  );
  if (preferences?.preferredAssetId) {
    const preferred = candidates.find((asset) => asset.id === preferences.preferredAssetId);
    if (preferred) return [preferred];
  }
  candidates = random.shuffle(candidates).sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
  if (avoidAssetId && candidates.length > 1) {
    candidates = [
      ...candidates.filter((candidate) => candidate.id !== avoidAssetId),
      ...candidates.filter((candidate) => candidate.id === avoidAssetId),
    ];
  }
  return candidates;
}

function hashId(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function generatedEntityId(levelId: string, roomId: string, key: string, index: number, seed: string | number) {
  return `furn-${hashId(`${seed}:${levelId}:${roomId}:${key}:${index}`)}`;
}

function fixturePosition(room: FloorPlanRoom, semanticRole: string): MetricPoint | undefined {
  const fixtureTypes: Partial<Record<string, string>> = {
    bathtub: "bathtub",
    "shower-enclosure": "shower",
    toilet: "toilet",
    "sink-cabinet": "sink",
    "vanity-cabinet": "sink",
    "oven-range": "oven",
    refrigerator: "fridge",
    washer: "washer",
    dryer: "dryer",
  };
  const type = fixtureTypes[semanticRole];
  return type ? room.fixtures?.find((fixture) => fixture.type === type)?.position : undefined;
}

function createBaseEntity(
  id: string,
  level: FloorLevel,
  room: FloorPlanRoom,
  asset: AssetRecord,
  semanticRole: string,
  placementKind: FurniturePlacementKind,
  preferences: FurniturePreferences | undefined,
  parentEntityId?: string | null,
): FurnitureEntity {
  return {
    id,
    levelId: level.id,
    roomId: room.id,
    assetId: asset.id,
    semanticRole,
    placementKind,
    parentEntityId: parentEntityId ?? null,
    position: [0, level.elevationMeters, 0],
    rotationY: preferences?.preferredRotationY ?? 0,
    scale: [1, 1, 1],
    layoutLocked: false,
    manualSize: false,
    ...(preferences ? { preferences: clonePreferences(preferences) } : {}),
  };
}

function placeSupportEntity(
  entity: FurnitureEntity,
  asset: AssetRecord,
  parent: FurnitureEntity,
  parentAsset: AssetRecord,
  context: PlacementContext,
  random: SeededRandom,
) {
  const dimensions = effectiveDimensions(entity, asset);
  const parentDimensions = effectiveDimensions(parent, parentAsset);
  if (!dimensions || !parentDimensions) return undefined;
  const existingChildren = context.entities.filter((candidate) => candidate.parentEntityId === parent.id).length;
  const smallChild = dimensions.width <= parentDimensions.width * 0.55 && dimensions.depth <= parentDimensions.depth * 0.55;
  const localOffset = smallChild
    ? Math.min(parentDimensions.width * 0.24, Math.max(0.08, dimensions.width * 0.65)) * (existingChildren % 2 === 0 ? -1 : 1)
    : 0;
  const cos = Math.cos(parent.rotationY);
  const sin = Math.sin(parent.rotationY);
  const placed: FurnitureEntity = {
    ...entity,
    parentEntityId: parent.id,
    position: [
      parent.position[0] + localOffset * cos,
      parent.position[1] + parentDimensions.height,
      parent.position[2] + localOffset * sin,
    ],
    rotationY: parent.rotationY + (smallChild ? random.pick([0, 0, Math.PI / 2]) : 0),
  };
  return canPlace(placed, context) ? placed : undefined;
}

function placeWallOrCeilingEntity(
  entity: FurnitureEntity,
  asset: AssetRecord,
  context: PlacementContext,
  random: SeededRandom,
  companion?: FurnitureEntity,
) {
  const dimensions = effectiveDimensions(entity, asset);
  if (!dimensions) return undefined;
  if (companion) {
    const companionAsset = context.assetsById.get(companion.assetId);
    const companionDimensions = companionAsset ? effectiveDimensions(companion, companionAsset) : undefined;
    const y = entity.placementKind === "ceiling"
      ? context.level.elevationMeters + context.level.heightMeters - dimensions.height
      : companion.position[1] + (companionDimensions?.height ?? 0) + 0.08;
    const aligned: FurnitureEntity = {
      ...entity,
      position: [companion.position[0], y, companion.position[2]],
      rotationY: companion.rotationY,
    };
    if (canPlace(aligned, context)) return aligned;
  }
  const candidates = placementCandidates(
    context.level,
    context.room,
    dimensions,
    entity.semanticRole,
    entity.placementKind,
    entity.preferences,
    random,
    context.options.clearanceMeters,
  );
  for (const candidate of candidates) {
    const y = entity.placementKind === "ceiling"
      ? context.level.elevationMeters + context.level.heightMeters - dimensions.height
      : context.level.elevationMeters + Math.max(0.9, Math.min(1.45, 1.15 - dimensions.height / 2));
    const placed: FurnitureEntity = {
      ...entity,
      position: [candidate.point.x, y, candidate.point.z],
      rotationY: candidate.rotation,
    };
    if (canPlace(placed, context)) return placed;
  }
  return undefined;
}

function placeFloorEntity(
  entity: FurnitureEntity,
  asset: AssetRecord,
  context: PlacementContext,
  random: SeededRandom,
  companion?: FurnitureEntity,
) {
  const dimensions = effectiveDimensions(entity, asset);
  if (!dimensions) return undefined;
  if (companion) {
    const companionAsset = context.assetsById.get(companion.assetId);
    const companionDimensions = companionAsset ? effectiveDimensions(companion, companionAsset) : undefined;
    if (companionDimensions) {
      // A tiny deterministic epsilon keeps exact 5 cm tangencies from flipping
      // under floating-point projection in the SAT collision test.
      const companionGap = context.options.clearanceMeters + 0.005;
      const lateral = companionDimensions.width / 2 + dimensions.width / 2 + companionGap;
      const longitudinal = companionDimensions.depth / 2 + dimensions.depth / 2 + companionGap;
      const localOffsets: readonly [number, number][] = [
        [-lateral, 0],
        [lateral, 0],
        [0, longitudinal],
        [0, -longitudinal],
      ];
      for (const [localX, localZ] of random.shuffle(localOffsets)) {
        const cos = Math.cos(companion.rotationY);
        const sin = Math.sin(companion.rotationY);
        const placed: FurnitureEntity = {
          ...entity,
          position: [
            companion.position[0] + localX * cos - localZ * sin,
            context.level.elevationMeters,
            companion.position[2] + localX * sin + localZ * cos,
          ],
          rotationY: companion.rotationY,
        };
        if (canPlace(placed, context)) return placed;
      }
    }
  }
  const fixture = fixturePosition(context.room, entity.semanticRole);
  const fixturePreference = fixture
    ? {
        ...entity.preferences,
        preferredPosition: [fixture.x, context.level.elevationMeters, fixture.z] as const,
      }
    : entity.preferences;
  const candidates = placementCandidates(
    context.level,
    context.room,
    dimensions,
    entity.semanticRole,
    entity.placementKind,
    fixturePreference,
    random,
    context.options.clearanceMeters,
  );
  for (const candidate of candidates) {
    const placed: FurnitureEntity = {
      ...entity,
      position: [candidate.point.x, context.level.elevationMeters, candidate.point.z],
      rotationY: candidate.rotation,
    };
    if (canPlace(placed, context)) return placed;
  }
  return undefined;
}

function findParent(entities: readonly FurnitureEntity[], roles: readonly string[] | undefined) {
  if (!roles?.length) return undefined;
  return [...entities].reverse().find((entity) => roles.includes(entity.semanticRole));
}

function candidateRolesForRoom(slot: TemplateSlot, room: FloorPlanRoom) {
  if (slot.candidateRoles.includes("bathtub") && slot.candidateRoles.includes("shower-enclosure")) {
    const fixtures = new Set((room.fixtures ?? []).map((fixture) => fixture.type));
    if (fixtures.has("shower") && !fixtures.has("bathtub")) return ["shower-enclosure"];
    if (fixtures.has("bathtub") && !fixtures.has("shower")) return ["bathtub"];
  }
  return slot.candidateRoles;
}

function placeNewEntity(
  entity: FurnitureEntity,
  asset: AssetRecord,
  assetsById: ReadonlyMap<string, AssetRecord>,
  level: FloorLevel,
  room: FloorPlanRoom,
  placed: readonly FurnitureEntity[],
  options: ResolvedOptions,
  random: SeededRandom,
  parentRoles?: readonly string[],
) {
  const parent = entity.parentEntityId
    ? placed.find((candidate) => candidate.id === entity.parentEntityId)
    : findParent(placed, parentRoles);
  const context: PlacementContext = { level, room, assetsById, entities: placed, options };
  if (entity.placementKind === "support") {
    if (!parent) return undefined;
    const parentAsset = assetsById.get(parent.assetId);
    return parentAsset ? placeSupportEntity({ ...entity, parentEntityId: parent.id }, asset, parent, parentAsset, context, random) : undefined;
  }
  if (entity.placementKind === "wall" || entity.placementKind === "ceiling") {
    return placeWallOrCeilingEntity(entity, asset, context, random, parent);
  }
  return placeFloorEntity(entity, asset, context, random, parent);
}

function templateFor(level: FloorLevel, room: FloorPlanRoom) {
  const roomType = inferRoomType(level, room.id).type;
  const baseSlots = ROOM_FURNITURE_TEMPLATES[roomType] ?? [];

  if (roomType === "dining") {
    const chairCount = polygonArea(room.polygon) <= COMPACT_DINING_AREA_SQUARE_METERS ? 2 : 4;
    return {
      roomType,
      slots: baseSlots.map((slot) => slot.key === "dining-chair" ? { ...slot, count: chairCount } : slot),
    };
  }

  if (roomType === "bathroom") {
    const fixtures = new Set((room.fixtures ?? []).map((fixture) => fixture.type));
    const hasDeclaredFixtures = fixtures.size > 0;
    const hasDeclaredBathing = fixtures.has("bathtub") || fixtures.has("shower");
    const label = normalizeText(room.label);
    const labelledHalfBath = containsAny(label, ["half bath", "half-bath", "powder", "wc", "盥洗", "半卫"]);
    return {
      roomType,
      slots: baseSlots.filter(
        (slot) => slot.key !== "bathing" || hasDeclaredBathing || (!hasDeclaredFixtures && !labelledHalfBath),
      ),
    };
  }

  if ((roomType === "bedroom" || roomType === "kids-room") && room.fixtures?.some((fixture) => fixture.type === "closet")) {
    return {
      roomType,
      slots: baseSlots.filter((slot) => slot.key !== "wardrobe" && slot.key !== "kids-wardrobe"),
    };
  }

  if (roomType === "storage" && containsAny(normalizeText(room.label), ["pantry", "larder", "食品储藏", "食品儲藏"])) {
    return {
      roomType,
      slots: [{
        key: "pantry-shelf",
        candidateRoles: ["storage-shelf", "laundry-shelf"],
        required: true,
      }],
    };
  }

  return { roomType, slots: baseSlots };
}

function instantiateTemplateSlot(
  slot: TemplateSlot,
  slotIndex: number,
  level: FloorLevel,
  room: FloorPlanRoom,
  assets: readonly AssetRecord[],
  assetsById: ReadonlyMap<string, AssetRecord>,
  placed: FurnitureEntity[],
  options: ResolvedOptions,
  random: SeededRandom,
  existing?: FurnitureEntity,
) {
  const preferredRole = existing?.semanticRole ?? slot.candidateRoles[0];
  const preferences = preferenceFor(options, level.id, room.id, preferredRole, existing?.preferences);
  const roomRoles = candidateRolesForRoom(slot, room);
  const candidates = candidateAssets(
    assets,
    existing ? [existing.semanticRole] : roomRoles,
    preferences,
    random,
    existing?.assetId,
  );
  for (const asset of candidates) {
    const semanticRole = inferFurnitureRole(asset);
    const placementKind = existing?.placementKind ?? slot.placementKind ?? inferFurniturePlacement(asset, semanticRole);
    const entity = createBaseEntity(
      existing?.id ?? generatedEntityId(level.id, room.id, slot.key, slotIndex, options.seed),
      level,
      room,
      asset,
      semanticRole,
      placementKind,
      preferences,
      existing?.parentEntityId,
    );
    if (existing) {
      entity.layoutLocked = false;
      entity.manualSize = false;
      entity.scale = [...existing.scale];
      entity.customDimensions = existing.customDimensions ? { ...existing.customDimensions } : undefined;
    }
    const result = placeNewEntity(
      entity,
      asset,
      assetsById,
      level,
      room,
      placed,
      options,
      random.fork(asset.id),
      slot.parentRoles,
    );
    if (result) return result;
  }
  return undefined;
}

function generateRoomLayout(
  level: FloorLevel,
  room: FloorPlanRoom,
  assets: readonly AssetRecord[],
  assetsById: ReadonlyMap<string, AssetRecord>,
  options: ResolvedOptions,
  random: SeededRandom,
) {
  const placed: FurnitureEntity[] = [];
  const { slots } = templateFor(level, room);
  for (const slot of slots) {
    if (!slot.required && random.next() > (slot.chance ?? 0.5) * options.optionalDensity) continue;
    for (let index = 0; index < (slot.count ?? 1); index += 1) {
      const entity = instantiateTemplateSlot(slot, index, level, room, assets, assetsById, placed, options, random.fork(`${slot.key}:${index}`));
      if (entity) placed.push(entity);
    }
  }
  return placed;
}

/** Generates deterministic, metric furniture layouts for all classified rooms in a plan. */
export function generateHouseLayout(
  plan: FloorPlan,
  assets: readonly AssetRecord[],
  options: FurniturePlannerOptions = {},
): FurnitureEntity[] {
  const resolved = resolveOptions(plan, options);
  const random = createSeededRandom(resolved.seed);
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
  return plan.levels.flatMap((level) =>
    level.rooms.flatMap((room) =>
      generateRoomLayout(level, room, assets, assetsById, resolved, random.fork(`${level.id}:${room.id}`)),
    ),
  );
}

function rotateManualEntity(
  entity: FurnitureEntity,
  level: FloorLevel,
  room: FloorPlanRoom,
  assetsById: ReadonlyMap<string, AssetRecord>,
  surrounding: readonly FurnitureEntity[],
  options: ResolvedOptions,
  random: SeededRandom,
) {
  const alternatives = random
    .shuffle(CARDINAL_ROTATIONS)
    .filter((rotation) => Math.abs(rotation - entity.rotationY) > 1e-7);
  for (const rotationY of [...alternatives, entity.rotationY]) {
    const rotated = { ...cloneEntity(entity), rotationY };
    if (canPlace(rotated, { level, room, assetsById, entities: surrounding, options })) return rotated;
  }
  return cloneEntity(entity);
}

function regenerateRoom(
  level: FloorLevel,
  room: FloorPlanRoom,
  assets: readonly AssetRecord[],
  assetsById: ReadonlyMap<string, AssetRecord>,
  current: readonly FurnitureEntity[],
  options: ResolvedOptions,
  random: SeededRandom,
) {
  const locked = current.filter((entity) => entity.layoutLocked).map(cloneEntity);
  const manual = current.filter((entity) => !entity.layoutLocked && entity.manualSize);
  const normal = current.filter((entity) => !entity.layoutLocked && !entity.manualSize);
  const placed: FurnitureEntity[] = [...locked];
  for (const entity of manual) {
    placed.push(rotateManualEntity(entity, level, room, assetsById, placed, options, random.fork(`manual:${entity.id}`)));
  }

  const { slots: templateSlots } = templateFor(level, room);
  const work: { slot: TemplateSlot; existing?: FurnitureEntity }[] = normal.map((entity) => ({
    slot: {
      key: `existing-${entity.id}`,
      candidateRoles: [entity.semanticRole],
      required: true,
      placementKind: entity.placementKind,
      parentRoles: entity.parentEntityId
        ? current.filter((candidate) => candidate.id === entity.parentEntityId).map((candidate) => candidate.semanticRole)
        : undefined,
    },
    existing: entity,
  }));

  for (const slot of templateSlots.filter((candidate) => candidate.required)) {
    const desiredCount = slot.count ?? 1;
    const presentCount = [...placed, ...normal].filter((entity) => slot.candidateRoles.includes(entity.semanticRole)).length;
    for (let index = presentCount; index < desiredCount; index += 1) work.push({ slot });
  }

  work.sort((a, b) => {
    const aKind = a.existing?.placementKind ?? a.slot.placementKind ?? "floor";
    const bKind = b.existing?.placementKind ?? b.slot.placementKind ?? "floor";
    return Number(aKind === "support") - Number(bKind === "support");
  });

  for (let index = 0; index < work.length; index += 1) {
    const item = work[index];
    const entity = instantiateTemplateSlot(
      item.slot,
      index,
      level,
      room,
      assets,
      assetsById,
      placed,
      options,
      random.fork(`reroll:${item.existing?.id ?? item.slot.key}:${index}`),
      item.existing,
    );
    if (entity) placed.push(entity);
    else if (item.existing) placed.push(cloneEntity(item.existing));
  }
  return placed;
}

/** Rerolls every room while keeping locked entities exact and manual-size entities fixed except rotation. */
export function rerollHouse(
  plan: FloorPlan,
  assets: readonly AssetRecord[],
  current: readonly FurnitureEntity[],
  options: FurniturePlannerOptions = {},
): FurnitureEntity[] {
  const resolved = resolveOptions(plan, options);
  const random = createSeededRandom(resolved.seed);
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
  const knownKeys = new Set<string>();
  const result: FurnitureEntity[] = [];
  for (const level of plan.levels) {
    for (const room of level.rooms) {
      const key = `${level.id}:${room.id}`;
      knownKeys.add(key);
      const scoped = current.filter((entity) => entity.levelId === level.id && entity.roomId === room.id);
      result.push(
        ...regenerateRoom(level, room, assets, assetsById, scoped, resolved, random.fork(key)),
      );
    }
  }
  result.push(...current.filter((entity) => !knownKeys.has(`${entity.levelId}:${entity.roomId}`)).map(cloneEntity));
  return result;
}

export function rerollRoom(
  plan: FloorPlan,
  assets: readonly AssetRecord[],
  current: readonly FurnitureEntity[],
  roomId: string,
  options?: FurniturePlannerOptions,
): FurnitureEntity[];
export function rerollRoom(
  plan: FloorPlan,
  assets: readonly AssetRecord[],
  current: readonly FurnitureEntity[],
  levelId: string,
  roomId: string,
  options?: FurniturePlannerOptions,
): FurnitureEntity[];
export function rerollRoom(
  plan: FloorPlan,
  assets: readonly AssetRecord[],
  current: readonly FurnitureEntity[],
  levelOrRoomId: string,
  roomOrOptions: string | FurniturePlannerOptions = {},
  maybeOptions: FurniturePlannerOptions = {},
): FurnitureEntity[] {
  const hasLevel = typeof roomOrOptions === "string";
  const levelId = hasLevel ? levelOrRoomId : undefined;
  const roomId = hasLevel ? roomOrOptions : levelOrRoomId;
  const resolved = resolveOptions(plan, hasLevel ? maybeOptions : roomOrOptions);
  const random = createSeededRandom(resolved.seed);
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
  const result: FurnitureEntity[] = [];
  for (const level of plan.levels) {
    for (const room of level.rooms) {
      const scoped = current.filter((entity) => entity.levelId === level.id && entity.roomId === room.id);
      if (room.id === roomId && (!levelId || level.id === levelId)) {
        result.push(
          ...regenerateRoom(
            level,
            room,
            assets,
            assetsById,
            scoped,
            resolved,
            random.fork(`${level.id}:${room.id}`),
          ),
        );
      } else {
        result.push(...scoped.map(cloneEntity));
      }
    }
  }
  const known = new Set(plan.levels.flatMap((level) => level.rooms.map((room) => `${level.id}:${room.id}`)));
  result.push(...current.filter((entity) => !known.has(`${entity.levelId}:${entity.roomId}`)).map(cloneEntity));
  return result;
}

/** Rerolls one ordinary entity. Locked entities stay exact; manual-size entities only rotate in place. */
export function rerollEntity(
  plan: FloorPlan,
  assets: readonly AssetRecord[],
  current: readonly FurnitureEntity[],
  entityId: string,
  options: FurniturePlannerOptions = {},
): FurnitureEntity[] {
  const target = current.find((entity) => entity.id === entityId);
  if (!target || target.layoutLocked) return current.map(cloneEntity);
  const level = plan.levels.find((candidate) => candidate.id === target.levelId);
  const room = level?.rooms.find((candidate) => candidate.id === target.roomId);
  if (!level || !room) return current.map(cloneEntity);
  const resolved = resolveOptions(plan, options);
  const random = createSeededRandom(resolved.seed).fork(entityId);
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
  const surrounding = current.filter((entity) => entity.id !== entityId).map(cloneEntity);
  let replacement: FurnitureEntity | undefined;
  if (target.manualSize) {
    replacement = rotateManualEntity(target, level, room, assetsById, surrounding, resolved, random);
  } else {
    const slot: TemplateSlot = {
      key: `entity-${target.id}`,
      candidateRoles: [target.semanticRole],
      required: true,
      placementKind: target.placementKind,
      parentRoles: target.parentEntityId
        ? current.filter((candidate) => candidate.id === target.parentEntityId).map((candidate) => candidate.semanticRole)
        : undefined,
    };
    replacement = instantiateTemplateSlot(
      slot,
      0,
      level,
      room,
      assets,
      assetsById,
      surrounding,
      resolved,
      random,
      target,
    );
  }
  return current.map((entity) => (entity.id === entityId ? cloneEntity(replacement ?? target) : cloneEntity(entity)));
}

/** Validates geometry and relationships; only explicit support parent/child pairs may overlap. */
export function validateLayout(
  plan: FloorPlan,
  assets: readonly AssetRecord[],
  entities: readonly FurnitureEntity[],
  options: FurniturePlannerOptions = {},
): LayoutValidationResult {
  const resolved = resolveOptions(plan, options);
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
  const issues: LayoutIssue[] = [];
  const seenCollisionPairs = new Set<string>();

  for (const entity of entities) {
    const level = plan.levels.find((candidate) => candidate.id === entity.levelId);
    if (!level) {
      issues.push({ code: "unknown_level", severity: "error", message: `Unknown level ${entity.levelId}.`, entityIds: [entity.id] });
      continue;
    }
    const room = level.rooms.find((candidate) => candidate.id === entity.roomId);
    if (!room) {
      issues.push({ code: "unknown_room", severity: "error", message: `Unknown room ${entity.roomId}.`, levelId: level.id, entityIds: [entity.id] });
      continue;
    }
    if (entity.parentEntityId) {
      const parent = entities.find((candidate) => candidate.id === entity.parentEntityId);
      if (!parent) {
        issues.push({
          code: "missing_parent",
          severity: "error",
          message: `${entity.id} references missing parent ${entity.parentEntityId}.`,
          levelId: entity.levelId,
          roomId: entity.roomId,
          entityIds: [entity.id],
        });
      } else if (
        entity.placementKind !== "support" ||
        parent.levelId !== entity.levelId ||
        parent.roomId !== entity.roomId
      ) {
        issues.push({
          code: "invalid_parent",
          severity: "error",
          message: `${entity.id} does not form a valid same-room support relationship with ${parent.id}.`,
          levelId: entity.levelId,
          roomId: entity.roomId,
          entityIds: [entity.id, parent.id],
        });
      }
    } else if (entity.placementKind === "support") {
      issues.push({
        code: "missing_parent",
        severity: "error",
        message: `Support entity ${entity.id} has no parent.`,
        levelId: entity.levelId,
        roomId: entity.roomId,
        entityIds: [entity.id],
      });
    }

    for (const issue of placementIssues(entity, {
      level,
      room,
      assetsById,
      entities: entities.filter((candidate) => candidate.id !== entity.id),
      options: resolved,
    })) {
      if (issue.code !== "furniture_collision") {
        issues.push(issue);
        continue;
      }
      const pair = [...(issue.entityIds ?? [])].sort().join(":");
      if (!seenCollisionPairs.has(pair)) {
        seenCollisionPairs.add(pair);
        issues.push(issue);
      }
    }
  }

  for (const level of plan.levels) {
    for (const room of level.rooms) {
      const roomEntities = entities.filter((entity) => entity.levelId === level.id && entity.roomId === room.id);
      const { slots } = templateFor(level, room);
      for (const slot of slots.filter((candidate) => candidate.required)) {
        const requiredRoles = candidateRolesForRoom(slot, room);
        const available = assets.some(
          (asset) => asset.dimensions && requiredRoles.includes(inferFurnitureRole(asset)),
        );
        const actual = roomEntities.filter((entity) => requiredRoles.includes(entity.semanticRole)).length;
        const needed = slot.count ?? 1;
        if (!available) {
          issues.push({
            code: "missing_core_role",
            severity: "warning",
            message: `Room ${room.id} has no compatible asset for required ${slot.key}.`,
            levelId: level.id,
            roomId: room.id,
            candidateRoles: [...requiredRoles],
            semanticRole: requiredRoles[0] ?? slot.key,
          });
          continue;
        }
        if (actual < needed) {
          issues.push({
            code: "missing_core_role",
            severity: "warning",
            message: `Room ${room.id} is missing ${needed - actual} required ${slot.key} item(s).`,
            levelId: level.id,
            roomId: room.id,
            candidateRoles: [...requiredRoles],
            semanticRole: requiredRoles[0] ?? slot.key,
          });
        }
      }
    }
  }
  return { valid: !issues.some((issue) => issue.severity === "error"), issues };
}
