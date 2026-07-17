export const SCENE_DOCUMENT_SCHEMA_VERSION = 2 as const;

export const ROOM_IDS = [
  "living-room",
  "study",
  "bedroom",
  "kitchen",
  "dining",
  "bathroom",
  "laundry",
  "entryway",
  "kids-room",
  "decor-storage",
] as const;

export type RoomId = (typeof ROOM_IDS)[number];
export type Vec3 = [number, number, number];
export type EnvironmentPreset = "studio" | "warm" | "night";

export type SceneRoom = {
  id: RoomId;
  name: string;
};

export type SceneAssetReference = {
  /** Document-local reference used by entities. */
  id: string;
  /** Stable model id from catalog.json; URLs are deliberately not persisted. */
  catalogId: string;
  revision: string;
};

export type SceneEntityV2 = {
  id: string;
  assetId: string;
  roomId: RoomId;
  name: string;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  visible: boolean;
  locked: boolean;
};

export type SceneEnvironment = {
  preset: EnvironmentPreset;
  exposure: number;
};

export type SceneCamera = {
  projection: "perspective";
  position: Vec3;
  target: Vec3;
  up: Vec3;
  fovDegrees: number;
  near: number;
  far: number;
};

export type SceneDocumentV2 = {
  schemaVersion: typeof SCENE_DOCUMENT_SCHEMA_VERSION;
  name: string;
  rooms: SceneRoom[];
  assets: SceneAssetReference[];
  entities: SceneEntityV2[];
  environment: SceneEnvironment;
  camera: SceneCamera;
  savedAt?: string;
};

export type SceneDocumentIssueCode =
  | "invalid_json"
  | "invalid_document"
  | "unsupported_schema_version"
  | "missing_field"
  | "unknown_field"
  | "invalid_type"
  | "invalid_id"
  | "duplicate_id"
  | "invalid_vector"
  | "invalid_room"
  | "invalid_asset_reference"
  | "missing_catalog_asset"
  | "invalid_environment"
  | "invalid_camera";

export type SceneDocumentIssue = {
  code: SceneDocumentIssueCode;
  severity: "error" | "warning";
  path: string;
  message: string;
  id?: string;
};

export type CatalogAssetLike = {
  id: string;
};

export type CatalogAssetSource =
  | Iterable<string | CatalogAssetLike>
  | {
      models?: Iterable<string | CatalogAssetLike>;
      assets?: Iterable<string | CatalogAssetLike>;
    };

export type ParseSceneDocumentOptions = {
  catalog?: CatalogAssetSource;
  defaultRoomId?: RoomId;
};

export type SceneDocumentParseResult = {
  ok: boolean;
  migrated: boolean;
  sourceSchemaVersion: 1 | 2 | null;
  document: SceneDocumentV2 | null;
  issues: SceneDocumentIssue[];
};

const ROOM_NAMES: Record<RoomId, string> = {
  "living-room": "客厅",
  study: "书房",
  bedroom: "卧室",
  kitchen: "厨房",
  dining: "餐厅",
  bathroom: "卫浴",
  laundry: "洗衣房",
  entryway: "玄关",
  "kids-room": "儿童房",
  "decor-storage": "装饰收纳",
};

const ROOM_ID_SET = new Set<string>(ROOM_IDS);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const V2_DOCUMENT_KEYS = new Set(["schemaVersion", "name", "rooms", "assets", "entities", "environment", "camera", "savedAt"]);
const V1_DOCUMENT_KEYS = new Set(["schemaVersion", "name", "assets", "entities", "environment", "savedAt"]);
const ROOM_KEYS = new Set(["id", "name"]);
const ASSET_KEYS = new Set(["id", "catalogId", "revision"]);
const ENTITY_KEYS = new Set(["id", "assetId", "roomId", "name", "position", "rotation", "scale", "visible", "locked"]);
const ENVIRONMENT_KEYS = new Set(["preset", "exposure"]);
const CAMERA_KEYS = new Set(["projection", "position", "target", "up", "fovDegrees", "near", "far"]);
const V1_ASSET_KEYS = new Set(["id", "name", "description", "url", "revision", "version", "dimensions", "local", "blueprintUrl"]);
const V1_ENTITY_KEYS = new Set(["id", "assetId", "name", "position", "rotation", "scale", "visible", "locked"]);

export const DEFAULT_ROOM_ID: RoomId = "living-room";

export function createDefaultRooms(): SceneRoom[] {
  return ROOM_IDS.map((id) => ({ id, name: ROOM_NAMES[id] }));
}

export function createDefaultEnvironment(): SceneEnvironment {
  return { preset: "studio", exposure: 0.3 };
}

export function createDefaultCamera(): SceneCamera {
  return {
    projection: "perspective",
    position: [0.52, 0.36, 0.55],
    target: [0, 0.1, 0],
    up: [0, 1, 0],
    fovDegrees: 43,
    near: 0.01,
    far: 100,
  };
}

export function isRoomId(value: unknown): value is RoomId {
  return typeof value === "string" && ROOM_ID_SET.has(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addIssue(
  issues: SceneDocumentIssue[],
  code: SceneDocumentIssueCode,
  path: string,
  message: string,
  id?: string,
  severity: "error" | "warning" = "error",
) {
  issues.push({ code, severity, path, message, ...(id ? { id } : {}) });
}

function hasErrors(issues: SceneDocumentIssue[]) {
  return issues.some((issue) => issue.severity === "error");
}

function validateKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  required: readonly string[],
  path: string,
  issues: SceneDocumentIssue[],
) {
  for (const key of required) {
    if (!Object.hasOwn(value, key)) {
      addIssue(issues, "missing_field", `${path}.${key}`, `Missing required field ${key}.`);
    }
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      addIssue(issues, "unknown_field", `${path}.${key}`, `Unknown field ${key}.`);
    }
  }
}

function validateString(value: unknown, path: string, issues: SceneDocumentIssue[]) {
  if (typeof value !== "string" || value.trim().length === 0) {
    addIssue(issues, "invalid_type", path, "Expected a non-empty string.");
    return false;
  }
  return true;
}

function validateId(value: unknown, path: string, issues: SceneDocumentIssue[]) {
  if (!validateString(value, path, issues)) return false;
  if (!SAFE_ID.test(value as string)) {
    addIssue(issues, "invalid_id", path, "Expected a stable id without whitespace or path separators.", value as string);
    return false;
  }
  return true;
}

function validateBoolean(value: unknown, path: string, issues: SceneDocumentIssue[]) {
  if (typeof value !== "boolean") {
    addIssue(issues, "invalid_type", path, "Expected a boolean.");
    return false;
  }
  return true;
}

function validateFiniteNumber(value: unknown, path: string, issues: SceneDocumentIssue[]) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    addIssue(issues, "invalid_type", path, "Expected a finite number.");
    return false;
  }
  return true;
}

function validateVector(
  value: unknown,
  path: string,
  issues: SceneDocumentIssue[],
  options: { positive?: boolean; nonZero?: boolean } = {},
) {
  if (!Array.isArray(value) || value.length !== 3 || value.some((component) => typeof component !== "number" || !Number.isFinite(component))) {
    addIssue(issues, "invalid_vector", path, "Expected exactly three finite numeric components.");
    return false;
  }
  if (options.positive && value.some((component) => component <= 0)) {
    addIssue(issues, "invalid_vector", path, "Scale components must be greater than zero.");
    return false;
  }
  if (options.nonZero && value.every((component) => component === 0)) {
    addIssue(issues, "invalid_vector", path, "Vector must not be zero.");
    return false;
  }
  return true;
}

function validateSavedAt(value: unknown, path: string, issues: SceneDocumentIssue[]) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    addIssue(issues, "invalid_type", path, "Expected an ISO-compatible date string.");
  }
}

function validateRooms(value: unknown, issues: SceneDocumentIssue[]) {
  if (!Array.isArray(value)) {
    addIssue(issues, "invalid_type", "$.rooms", "Expected rooms to be an array.");
    return;
  }
  const seen = new Set<string>();
  value.forEach((room, index) => {
    const path = `$.rooms[${index}]`;
    if (!isRecord(room)) {
      addIssue(issues, "invalid_type", path, "Expected a room object.");
      return;
    }
    validateKeys(room, ROOM_KEYS, ["id", "name"], path, issues);
    if (!isRoomId(room.id)) {
      addIssue(issues, "invalid_room", `${path}.id`, `Room id must be one of: ${ROOM_IDS.join(", ")}.`, typeof room.id === "string" ? room.id : undefined);
    } else if (seen.has(room.id)) {
      addIssue(issues, "duplicate_id", `${path}.id`, `Duplicate room id ${room.id}.`, room.id);
    } else {
      seen.add(room.id);
    }
    validateString(room.name, `${path}.name`, issues);
  });
  for (const roomId of ROOM_IDS) {
    if (!seen.has(roomId)) {
      addIssue(issues, "invalid_room", "$.rooms", `Missing required room ${roomId}.`, roomId);
    }
  }
  if (value.length !== ROOM_IDS.length) {
    addIssue(issues, "invalid_room", "$.rooms", `A V2 document must define exactly ${ROOM_IDS.length} rooms.`);
  }
}

function validateAssets(value: unknown, issues: SceneDocumentIssue[]) {
  if (!Array.isArray(value)) {
    addIssue(issues, "invalid_type", "$.assets", "Expected assets to be an array.");
    return;
  }
  const seen = new Set<string>();
  value.forEach((asset, index) => {
    const path = `$.assets[${index}]`;
    if (!isRecord(asset)) {
      addIssue(issues, "invalid_type", path, "Expected an asset reference object.");
      return;
    }
    validateKeys(asset, ASSET_KEYS, ["id", "catalogId", "revision"], path, issues);
    if (validateId(asset.id, `${path}.id`, issues)) {
      const id = asset.id as string;
      if (seen.has(id)) addIssue(issues, "duplicate_id", `${path}.id`, `Duplicate asset id ${id}.`, id);
      else seen.add(id);
    }
    validateId(asset.catalogId, `${path}.catalogId`, issues);
    validateString(asset.revision, `${path}.revision`, issues);
  });
}

function validateEntities(value: unknown, issues: SceneDocumentIssue[]) {
  if (!Array.isArray(value)) {
    addIssue(issues, "invalid_type", "$.entities", "Expected entities to be an array.");
    return;
  }
  const seen = new Set<string>();
  value.forEach((entity, index) => {
    const path = `$.entities[${index}]`;
    if (!isRecord(entity)) {
      addIssue(issues, "invalid_type", path, "Expected a scene entity object.");
      return;
    }
    validateKeys(entity, ENTITY_KEYS, ["id", "assetId", "roomId", "name", "position", "rotation", "scale", "visible", "locked"], path, issues);
    if (validateId(entity.id, `${path}.id`, issues)) {
      const id = entity.id as string;
      if (seen.has(id)) addIssue(issues, "duplicate_id", `${path}.id`, `Duplicate entity id ${id}.`, id);
      else seen.add(id);
    }
    validateId(entity.assetId, `${path}.assetId`, issues);
    if (!isRoomId(entity.roomId)) {
      addIssue(issues, "invalid_room", `${path}.roomId`, `Entity roomId must be one of: ${ROOM_IDS.join(", ")}.`, typeof entity.roomId === "string" ? entity.roomId : undefined);
    }
    validateString(entity.name, `${path}.name`, issues);
    validateVector(entity.position, `${path}.position`, issues);
    validateVector(entity.rotation, `${path}.rotation`, issues);
    validateVector(entity.scale, `${path}.scale`, issues, { positive: true });
    validateBoolean(entity.visible, `${path}.visible`, issues);
    validateBoolean(entity.locked, `${path}.locked`, issues);
  });
}

function validateEnvironment(value: unknown, issues: SceneDocumentIssue[]) {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_environment", "$.environment", "Expected an environment object.");
    return;
  }
  validateKeys(value, ENVIRONMENT_KEYS, ["preset", "exposure"], "$.environment", issues);
  if (value.preset !== "studio" && value.preset !== "warm" && value.preset !== "night") {
    addIssue(issues, "invalid_environment", "$.environment.preset", "Unknown environment preset.");
  }
  if (validateFiniteNumber(value.exposure, "$.environment.exposure", issues) && ((value.exposure as number) < -10 || (value.exposure as number) > 10)) {
    addIssue(issues, "invalid_environment", "$.environment.exposure", "Exposure must be between -10 and 10.");
  }
}

function validateCamera(value: unknown, issues: SceneDocumentIssue[]) {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_camera", "$.camera", "Expected a camera object.");
    return;
  }
  validateKeys(value, CAMERA_KEYS, ["projection", "position", "target", "up", "fovDegrees", "near", "far"], "$.camera", issues);
  if (value.projection !== "perspective") {
    addIssue(issues, "invalid_camera", "$.camera.projection", "V2 currently supports perspective cameras only.");
  }
  const positionValid = validateVector(value.position, "$.camera.position", issues);
  const targetValid = validateVector(value.target, "$.camera.target", issues);
  validateVector(value.up, "$.camera.up", issues, { nonZero: true });
  if (positionValid && targetValid && (value.position as number[]).every((component, index) => component === (value.target as number[])[index])) {
    addIssue(issues, "invalid_camera", "$.camera", "Camera position and target must differ.");
  }
  if (validateFiniteNumber(value.fovDegrees, "$.camera.fovDegrees", issues) && ((value.fovDegrees as number) <= 0 || (value.fovDegrees as number) >= 180)) {
    addIssue(issues, "invalid_camera", "$.camera.fovDegrees", "Perspective field of view must be between 0 and 180 degrees.");
  }
  const nearValid = validateFiniteNumber(value.near, "$.camera.near", issues);
  const farValid = validateFiniteNumber(value.far, "$.camera.far", issues);
  if (nearValid && (value.near as number) <= 0) addIssue(issues, "invalid_camera", "$.camera.near", "Camera near plane must be greater than zero.");
  if (nearValid && farValid && (value.far as number) <= (value.near as number)) {
    addIssue(issues, "invalid_camera", "$.camera.far", "Camera far plane must be greater than its near plane.");
  }
}

function validateEntityAssetReferences(value: Record<string, unknown>, issues: SceneDocumentIssue[]) {
  if (!Array.isArray(value.assets) || !Array.isArray(value.entities)) return;
  const assetIds = new Set(value.assets.filter(isRecord).map((asset) => asset.id).filter((id): id is string => typeof id === "string"));
  value.entities.forEach((entity, index) => {
    if (isRecord(entity) && typeof entity.assetId === "string" && !assetIds.has(entity.assetId)) {
      addIssue(issues, "invalid_asset_reference", `$.entities[${index}].assetId`, `Entity references unknown document asset ${entity.assetId}.`, entity.assetId);
    }
  });
}

function cloneV2(value: Record<string, unknown>): SceneDocumentV2 {
  const rooms = (value.rooms as Record<string, unknown>[]).map((room) => ({ id: room.id as RoomId, name: room.name as string }));
  const assets = (value.assets as Record<string, unknown>[]).map((asset) => ({
    id: asset.id as string,
    catalogId: asset.catalogId as string,
    revision: asset.revision as string,
  }));
  const entities = (value.entities as Record<string, unknown>[]).map((entity) => ({
    id: entity.id as string,
    assetId: entity.assetId as string,
    roomId: entity.roomId as RoomId,
    name: entity.name as string,
    position: [...(entity.position as Vec3)] as Vec3,
    rotation: [...(entity.rotation as Vec3)] as Vec3,
    scale: [...(entity.scale as Vec3)] as Vec3,
    visible: entity.visible as boolean,
    locked: entity.locked as boolean,
  }));
  const environmentValue = value.environment as Record<string, unknown>;
  const cameraValue = value.camera as Record<string, unknown>;
  return {
    schemaVersion: SCENE_DOCUMENT_SCHEMA_VERSION,
    name: value.name as string,
    rooms,
    assets,
    entities,
    environment: {
      preset: environmentValue.preset as EnvironmentPreset,
      exposure: environmentValue.exposure as number,
    },
    camera: {
      projection: "perspective",
      position: [...(cameraValue.position as Vec3)] as Vec3,
      target: [...(cameraValue.target as Vec3)] as Vec3,
      up: [...(cameraValue.up as Vec3)] as Vec3,
      fovDegrees: cameraValue.fovDegrees as number,
      near: cameraValue.near as number,
      far: cameraValue.far as number,
    },
    ...(typeof value.savedAt === "string" ? { savedAt: value.savedAt } : {}),
  };
}

function validateV2(value: unknown, issues: SceneDocumentIssue[]): SceneDocumentV2 | null {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_document", "$", "Expected the scene document to be an object.");
    return null;
  }
  validateKeys(value, V2_DOCUMENT_KEYS, ["schemaVersion", "name", "rooms", "assets", "entities", "environment", "camera"], "$", issues);
  if (value.schemaVersion !== SCENE_DOCUMENT_SCHEMA_VERSION) {
    addIssue(issues, "unsupported_schema_version", "$.schemaVersion", `Expected schemaVersion ${SCENE_DOCUMENT_SCHEMA_VERSION}.`);
  }
  validateString(value.name, "$.name", issues);
  validateRooms(value.rooms, issues);
  validateAssets(value.assets, issues);
  validateEntities(value.entities, issues);
  validateEnvironment(value.environment, issues);
  validateCamera(value.camera, issues);
  if (Object.hasOwn(value, "savedAt")) validateSavedAt(value.savedAt, "$.savedAt", issues);
  validateEntityAssetReferences(value, issues);
  return hasErrors(issues) ? null : cloneV2(value);
}

function migrateV1(value: Record<string, unknown>, issues: SceneDocumentIssue[], defaultRoomId: RoomId): Record<string, unknown> | null {
  validateKeys(value, V1_DOCUMENT_KEYS, ["schemaVersion", "assets", "entities"], "$", issues);
  if (!Array.isArray(value.assets)) addIssue(issues, "invalid_type", "$.assets", "Expected V1 assets to be an array.");
  if (!Array.isArray(value.entities)) addIssue(issues, "invalid_type", "$.entities", "Expected V1 entities to be an array.");
  if (!Array.isArray(value.assets) || !Array.isArray(value.entities)) return null;

  const assets = value.assets.map((asset, index) => {
    const path = `$.assets[${index}]`;
    if (!isRecord(asset)) {
      addIssue(issues, "invalid_type", path, "Expected a V1 asset object.");
      return { id: null, catalogId: null, revision: null };
    }
    validateKeys(asset, V1_ASSET_KEYS, ["id"], path, issues);
    const revision = typeof asset.revision === "string" ? asset.revision : typeof asset.version === "string" ? asset.version : "unversioned";
    return { id: asset.id, catalogId: asset.id, revision };
  });

  const entities = value.entities.map((entity, index) => {
    const path = `$.entities[${index}]`;
    if (!isRecord(entity)) {
      addIssue(issues, "invalid_type", path, "Expected a V1 entity object.");
      return {};
    }
    validateKeys(entity, V1_ENTITY_KEYS, ["id", "assetId", "name", "position", "rotation", "scale", "visible", "locked"], path, issues);
    return {
      id: entity.id,
      assetId: entity.assetId,
      roomId: defaultRoomId,
      name: entity.name,
      position: entity.position,
      rotation: entity.rotation,
      scale: entity.scale,
      visible: entity.visible,
      locked: entity.locked,
    };
  });

  const preset = value.environment === undefined ? "studio" : value.environment;
  return {
    schemaVersion: SCENE_DOCUMENT_SCHEMA_VERSION,
    name: typeof value.name === "string" && value.name.trim() ? value.name : "Object Studio Scene",
    rooms: createDefaultRooms(),
    assets,
    entities,
    environment: { preset, exposure: 0.3 },
    camera: createDefaultCamera(),
    ...(Object.hasOwn(value, "savedAt") ? { savedAt: value.savedAt } : {}),
  };
}

function catalogIdSet(source: CatalogAssetSource): Set<string> {
  let entries: Iterable<string | CatalogAssetLike>;
  if (isRecord(source) && (Object.hasOwn(source, "models") || Object.hasOwn(source, "assets"))) {
    const candidate = source.models ?? source.assets ?? [];
    entries = candidate as Iterable<string | CatalogAssetLike>;
  } else {
    entries = source as Iterable<string | CatalogAssetLike>;
  }
  const ids = new Set<string>();
  for (const entry of entries) {
    if (typeof entry === "string" && entry) ids.add(entry);
    else if (isRecord(entry) && typeof entry.id === "string" && entry.id) ids.add(entry.id);
  }
  return ids;
}

function reportMissingCatalogAssets(document: SceneDocumentV2, source: CatalogAssetSource, issues: SceneDocumentIssue[]) {
  const catalogIds = catalogIdSet(source);
  document.assets.forEach((asset, index) => {
    if (!catalogIds.has(asset.catalogId)) {
      addIssue(
        issues,
        "missing_catalog_asset",
        `$.assets[${index}].catalogId`,
        `Catalog does not contain asset ${asset.catalogId}.`,
        asset.catalogId,
        "warning",
      );
    }
  });
}

function parseInput(input: unknown, issues: SceneDocumentIssue[]) {
  if (typeof input !== "string") return input;
  try {
    return JSON.parse(input) as unknown;
  } catch (error) {
    addIssue(issues, "invalid_json", "$", `Scene document is not valid JSON: ${error instanceof Error ? error.message : "parse error"}`);
    return null;
  }
}

export function parseSceneDocument(input: unknown, options: ParseSceneDocumentOptions = {}): SceneDocumentParseResult {
  const issues: SceneDocumentIssue[] = [];
  const value = parseInput(input, issues);
  if (hasErrors(issues)) return { ok: false, migrated: false, sourceSchemaVersion: null, document: null, issues };
  if (!isRecord(value)) {
    addIssue(issues, "invalid_document", "$", "Expected the scene document to be an object.");
    return { ok: false, migrated: false, sourceSchemaVersion: null, document: null, issues };
  }

  const sourceSchemaVersion = value.schemaVersion === 1 ? 1 : value.schemaVersion === 2 ? 2 : null;
  if (sourceSchemaVersion === null) {
    addIssue(issues, "unsupported_schema_version", "$.schemaVersion", "Only scene schema versions 1 and 2 are supported.");
    return { ok: false, migrated: false, sourceSchemaVersion: null, document: null, issues };
  }

  const migrated = sourceSchemaVersion === 1;
  const candidate = migrated ? migrateV1(value, issues, options.defaultRoomId ?? DEFAULT_ROOM_ID) : value;
  const document = candidate ? validateV2(candidate, issues) : null;
  if (document && options.catalog) reportMissingCatalogAssets(document, options.catalog, issues);
  return {
    ok: !hasErrors(issues),
    migrated,
    sourceSchemaVersion,
    document: hasErrors(issues) ? null : document,
    issues,
  };
}

export function migrateSceneDocumentV1(input: unknown, options: ParseSceneDocumentOptions = {}): SceneDocumentParseResult {
  const result = parseSceneDocument(input, options);
  if (result.sourceSchemaVersion === 1 || result.sourceSchemaVersion === null) return result;
  const issue: SceneDocumentIssue = {
    code: "unsupported_schema_version",
    severity: "error",
    path: "$.schemaVersion",
    message: "migrateSceneDocumentV1 expects a schemaVersion 1 document.",
  };
  return { ok: false, migrated: false, sourceSchemaVersion: 2, document: null, issues: [...result.issues, issue] };
}

export class SceneDocumentValidationError extends Error {
  readonly issues: SceneDocumentIssue[];

  constructor(issues: SceneDocumentIssue[]) {
    super(issues.map((issue) => `${issue.path}: ${issue.message}`).join("\n"));
    this.name = "SceneDocumentValidationError";
    this.issues = issues;
  }
}

export function stringifySceneDocument(document: SceneDocumentV2, space = 2) {
  const result = parseSceneDocument(document);
  if (!result.ok || !result.document) throw new SceneDocumentValidationError(result.issues);
  return JSON.stringify(result.document, null, space);
}
