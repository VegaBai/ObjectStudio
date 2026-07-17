export const ROOMS = [
  { id: "living-room", nameZh: "客厅", nameEn: "Living Room" },
  { id: "study", nameZh: "书房", nameEn: "Study" },
  { id: "bedroom", nameZh: "卧室", nameEn: "Bedroom" },
  { id: "kitchen", nameZh: "厨房", nameEn: "Kitchen" },
  { id: "dining", nameZh: "餐厅", nameEn: "Dining Room" },
  { id: "bathroom", nameZh: "浴室", nameEn: "Bathroom" },
  { id: "laundry", nameZh: "洗衣房", nameEn: "Laundry" },
  { id: "entryway", nameZh: "玄关", nameEn: "Entryway" },
  { id: "kids-room", nameZh: "儿童房", nameEn: "Kids Room" },
  { id: "decor-storage", nameZh: "装饰与收纳", nameEn: "Decor and Storage" },
] as const;

export type RoomId = (typeof ROOMS)[number]["id"];
export type RoomDefinition = (typeof ROOMS)[number];
export type RoomFilter = RoomId | "all";
export type AssetComplexity = "low" | "medium" | "high";

export type AssetDimensions = {
  width: number;
  depth: number;
  height: number;
};

export type AssetRecord = {
  id: string;
  name: string;
  nameZh?: string;
  description: string;
  url: string;
  revision: string;
  version?: string;
  manifestUrl?: string;
  validationUrl?: string;
  blueprintUrl?: string;
  dimensions?: AssetDimensions;
  room?: RoomId;
  category?: string;
  archetype?: string;
  sourceArchetype?: string;
  tags: string[];
  styleVariant?: string;
  complexity?: AssetComplexity;
  priority?: number;
  collectionId?: string;
  local?: boolean;
};

type UnknownRecord = Record<string, unknown>;

const ROOM_ID_SET: ReadonlySet<string> = new Set(ROOMS.map((room) => room.id));
const COMPLEXITIES: ReadonlySet<string> = new Set(["low", "medium", "high"]);

export const ROOM_IDS: readonly RoomId[] = ROOMS.map((room) => room.id);

export const ROOM_BY_ID = Object.freeze(
  Object.fromEntries(ROOMS.map((room) => [room.id, room])),
) as Readonly<Record<RoomId, RoomDefinition>>;

export function isRoomId(value: unknown): value is RoomId {
  return typeof value === "string" && ROOM_ID_SET.has(value);
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  return normalized || undefined;
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

function readDimensions(value: unknown): AssetDimensions | undefined {
  if (!isRecord(value)) return undefined;
  const width = readPositiveNumber(value.width);
  const depth = readPositiveNumber(value.depth);
  const height = readPositiveNumber(value.height);
  return width !== undefined && depth !== undefined && height !== undefined
    ? { width, depth, height }
    : undefined;
}

function readTags(...values: unknown[]): string[] {
  const tags = values.flatMap((value) =>
    Array.isArray(value) ? value.map(readString).filter((tag): tag is string => Boolean(tag)) : [],
  );
  return [...new Set(tags)];
}

function readCatalogEntries(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return [];
  if (Array.isArray(value.models)) return value.models;
  if (Array.isArray(value.assets)) return value.assets;
  return [];
}

function parseAssetRecord(value: unknown): AssetRecord | undefined {
  if (!isRecord(value)) return undefined;

  const metadata = isRecord(value.metadata) ? value.metadata : {};
  const id = readString(value.id);
  const name = readString(value.name);
  const url = readString(value.url);
  if (!id || !name || !url) return undefined;

  const version = readString(value.version) ?? readString(metadata.version);
  const revision = readString(value.revision) ?? version ?? "1.0.0";
  const rawRoom = readString(value.room) ?? readString(metadata.room);
  const rawComplexity = readString(value.complexity) ?? readString(metadata.complexity);
  const rawPriority = value.priority ?? metadata.priority;
  const priority = readPositiveNumber(rawPriority);

  return {
    id,
    name,
    nameZh: readString(value.nameZh) ?? readString(metadata.nameZh),
    description: readString(value.description) ?? "",
    url,
    revision,
    version,
    manifestUrl: readString(value.manifestUrl),
    validationUrl: readString(value.validationUrl),
    blueprintUrl: readString(value.blueprintUrl),
    dimensions: readDimensions(value.dimensions),
    room: isRoomId(rawRoom) ? rawRoom : undefined,
    category: readString(value.category) ?? readString(metadata.category),
    archetype: readString(value.archetype) ?? readString(metadata.archetype),
    sourceArchetype:
      readString(value.sourceArchetype) ?? readString(metadata.sourceArchetype),
    tags: readTags(value.tags, metadata.tags),
    styleVariant: readString(value.styleVariant) ?? readString(metadata.styleVariant),
    complexity: COMPLEXITIES.has(rawComplexity ?? "")
      ? (rawComplexity as AssetComplexity)
      : undefined,
    priority: priority === undefined ? undefined : Math.trunc(priority),
    collectionId: readString(value.collectionId) ?? readString(metadata.collectionId),
  };
}

/**
 * Parses the generated catalog at runtime. Both the current `{ models: [] }`
 * format and the legacy `{ assets: [] }` or bare-array formats are accepted.
 * Invalid records and duplicate ids are ignored so they cannot destabilize the UI.
 */
export function parseModelCatalog(value: unknown): AssetRecord[] {
  const assets: AssetRecord[] = [];
  const seenIds = new Set<string>();

  for (const entry of readCatalogEntries(value)) {
    const asset = parseAssetRecord(entry);
    if (!asset || seenIds.has(asset.id)) continue;
    seenIds.add(asset.id);
    assets.push(asset);
  }

  return assets;
}

function normalizeSearchText(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase();
}

/**
 * Filters catalog assets without changing their source order. Query tokens may
 * match across Chinese/English names, id, description, category, tags, or room.
 */
export function filterAssets(
  assets: readonly AssetRecord[],
  query = "",
  room: RoomFilter = "all",
): AssetRecord[] {
  if (room !== "all" && !isRoomId(room)) return [];

  const tokens = normalizeSearchText(query).split(/\s+/u).filter(Boolean);

  return assets.filter((asset) => {
    if (room !== "all" && asset.room !== room) return false;
    if (tokens.length === 0) return true;

    const roomDefinition = asset.room ? ROOM_BY_ID[asset.room] : undefined;
    const haystack = normalizeSearchText(
      [
        asset.id,
        asset.name,
        asset.nameZh,
        asset.description,
        asset.category,
        asset.archetype,
        asset.sourceArchetype,
        ...asset.tags,
        asset.room,
        roomDefinition?.nameZh,
        roomDefinition?.nameEn,
      ]
        .filter((value): value is string => Boolean(value))
        .join(" "),
    );

    return tokens.every((token) => haystack.includes(token));
  });
}
