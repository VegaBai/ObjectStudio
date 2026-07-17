/**
 * Metric floor-plan domain model and geometry primitives.
 *
 * This module deliberately starts after plan extraction: it represents and
 * validates measured geometry, but it does not claim to parse PDF drawings.
 * Coordinates use metres on the horizontal X/Z plane; a level supplies the Y
 * elevation used by the Three.js renderer.
 */

export const FLOOR_PLAN_SCHEMA_VERSION = 1 as const;
export const GEOMETRY_EPSILON = 1e-7;

export type MetricPoint = { x: number; z: number };
export type MetricVector = MetricPoint;

export type RoomType =
  | "living-room"
  | "bedroom"
  | "kids-room"
  | "kitchen"
  | "dining"
  | "bathroom"
  | "laundry"
  | "study"
  | "entryway"
  | "storage"
  | "closet"
  | "hallway"
  | "balcony"
  | "utility"
  | "garage"
  | "unknown";

export type FixtureType =
  | "sink"
  | "toilet"
  | "shower"
  | "bathtub"
  | "stove"
  | "oven"
  | "fridge"
  | "washer"
  | "dryer"
  | "closet"
  | "fireplace"
  | "stairs";

export type FloorPlanSourceDocument = {
  id: string;
  label: string;
  pageNumber?: number;
};

export type FloorPlanSource = {
  kind: "demo" | "pdf-derived" | "manual";
  label: string;
  documents: FloorPlanSourceDocument[];
};

export type FloorPlanScale = {
  sourceUnit: "meter" | "millimeter" | "pdf-point" | "pixel" | "drawing-unit";
  metersPerSourceUnit: number;
  calibratedBy: "known-dimension" | "declared-scale" | "manual";
  reference?: {
    sourceLength: number;
    meters: number;
  };
};

export type RoomFixture = {
  id: string;
  type: FixtureType;
  position: MetricPoint;
};

export type FloorPlanRoom = {
  id: string;
  label: string;
  polygon: MetricPoint[];
  wallIds: string[];
  fixtures?: RoomFixture[];
  declaredType?: RoomType;
};

export type WallSegment = {
  id: string;
  start: MetricPoint;
  end: MetricPoint;
  /**
   * Virtual boundaries divide an open floor plate into room-use zones without
   * creating renderable structure. They may cover room polygon edges, but may
   * not carry doors or windows and are ignored for wall-adjacent placement.
   */
  boundaryKind?: "physical" | "virtual";
  thicknessMeters: number;
  heightMeters?: number;
};

export type DoorOpening = {
  id: string;
  wallId: string;
  offsetMeters: number;
  widthMeters: number;
  heightMeters: number;
  hinge: "start" | "end";
  opensIntoRoomId: string;
  connects: [string, string | null];
};

export type WindowOpening = {
  id: string;
  wallId: string;
  offsetMeters: number;
  widthMeters: number;
  heightMeters: number;
  sillHeightMeters: number;
};

export type FloorLevel = {
  id: string;
  name: string;
  elevationMeters: number;
  heightMeters: number;
  sourceDocumentId?: string;
  scale: FloorPlanScale;
  rooms: FloorPlanRoom[];
  walls: WallSegment[];
  doors: DoorOpening[];
  windows: WindowOpening[];
};

export type FloorPlan = {
  schemaVersion: typeof FLOOR_PLAN_SCHEMA_VERSION;
  id: string;
  name: string;
  units: "m";
  source: FloorPlanSource;
  levels: FloorLevel[];
};

export type FloorPlanIssueCode =
  | "invalid_json"
  | "invalid_document"
  | "unsupported_schema_version"
  | "missing_field"
  | "unknown_field"
  | "invalid_type"
  | "invalid_id"
  | "duplicate_id"
  | "invalid_unit"
  | "invalid_scale"
  | "invalid_level"
  | "invalid_polygon"
  | "invalid_topology"
  | "invalid_reference"
  | "invalid_opening"
  | "invalid_door_swing"
  | "invalid_fixture";

export type FloorPlanIssue = {
  code: FloorPlanIssueCode;
  severity: "error" | "warning";
  path: string;
  message: string;
  id?: string;
};

export type ParseFloorPlanResult = {
  ok: boolean;
  plan: FloorPlan | null;
  issues: FloorPlanIssue[];
};

export type Aabb2 = {
  min: MetricPoint;
  max: MetricPoint;
};

export type Obb2 = {
  center: MetricPoint;
  halfSize: MetricPoint;
  /** Rotation around the vertical axis, in radians. */
  rotation: number;
};

export type WallOpeningSpan = {
  id: string;
  kind: "door" | "window";
  startOffsetMeters: number;
  endOffsetMeters: number;
  start: MetricPoint;
  end: MetricPoint;
};

export type WallSolidSegment = {
  wallId: string;
  startOffsetMeters: number;
  endOffsetMeters: number;
  start: MetricPoint;
  end: MetricPoint;
};

export type DoorLeafGeometry = {
  hinge: MetricPoint;
  closedEnd: MetricPoint;
  openEnd: MetricPoint;
  radiusMeters: number;
  signedSwingRadians: number;
};

export type RoomTypeInference = {
  roomId: string;
  type: RoomType;
  confidence: number;
  scores: Readonly<Record<RoomType, number>>;
  reasons: string[];
};

const ROOM_TYPES: readonly RoomType[] = [
  "living-room",
  "bedroom",
  "kids-room",
  "kitchen",
  "dining",
  "bathroom",
  "laundry",
  "study",
  "entryway",
  "storage",
  "closet",
  "hallway",
  "balcony",
  "utility",
  "garage",
  "unknown",
] as const;

const FIXTURE_TYPES: readonly FixtureType[] = [
  "sink",
  "toilet",
  "shower",
  "bathtub",
  "stove",
  "oven",
  "fridge",
  "washer",
  "dryer",
  "closet",
  "fireplace",
  "stairs",
] as const;

const ROOM_TYPE_SET = new Set<string>(ROOM_TYPES);
const FIXTURE_TYPE_SET = new Set<string>(FIXTURE_TYPES);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

const PLAN_KEYS = new Set(["schemaVersion", "id", "name", "units", "source", "levels"]);
const SOURCE_KEYS = new Set(["kind", "label", "documents"]);
const SOURCE_DOCUMENT_KEYS = new Set(["id", "label", "pageNumber"]);
const LEVEL_KEYS = new Set([
  "id",
  "name",
  "elevationMeters",
  "heightMeters",
  "sourceDocumentId",
  "scale",
  "rooms",
  "walls",
  "doors",
  "windows",
]);
const SCALE_KEYS = new Set(["sourceUnit", "metersPerSourceUnit", "calibratedBy", "reference"]);
const SCALE_REFERENCE_KEYS = new Set(["sourceLength", "meters"]);
const ROOM_KEYS = new Set(["id", "label", "polygon", "wallIds", "fixtures", "declaredType"]);
const FIXTURE_KEYS = new Set(["id", "type", "position"]);
const POINT_KEYS = new Set(["x", "z"]);
const WALL_KEYS = new Set(["id", "start", "end", "boundaryKind", "thicknessMeters", "heightMeters"]);
const DOOR_KEYS = new Set([
  "id",
  "wallId",
  "offsetMeters",
  "widthMeters",
  "heightMeters",
  "hinge",
  "opensIntoRoomId",
  "connects",
]);
const WINDOW_KEYS = new Set(["id", "wallId", "offsetMeters", "widthMeters", "heightMeters", "sillHeightMeters"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addIssue(
  issues: FloorPlanIssue[],
  code: FloorPlanIssueCode,
  path: string,
  message: string,
  id?: string,
  severity: "error" | "warning" = "error",
) {
  issues.push({ code, severity, path, message, ...(id ? { id } : {}) });
}

function hasErrors(issues: readonly FloorPlanIssue[]) {
  return issues.some((issue) => issue.severity === "error");
}

function validateKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  required: readonly string[],
  path: string,
  issues: FloorPlanIssue[],
) {
  for (const key of required) {
    if (!Object.hasOwn(value, key)) {
      addIssue(issues, "missing_field", `${path}.${key}`, `Missing required field ${key}.`);
    }
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) addIssue(issues, "unknown_field", `${path}.${key}`, `Unknown field ${key}.`);
  }
}

function validateString(value: unknown, path: string, issues: FloorPlanIssue[]) {
  if (typeof value !== "string" || value.trim().length === 0) {
    addIssue(issues, "invalid_type", path, "Expected a non-empty string.");
    return false;
  }
  return true;
}

function validateId(value: unknown, path: string, issues: FloorPlanIssue[]) {
  if (!validateString(value, path, issues)) return false;
  if (!SAFE_ID.test(value as string)) {
    addIssue(issues, "invalid_id", path, "Expected a stable id without whitespace or path separators.", value as string);
    return false;
  }
  return true;
}

function validateNumber(
  value: unknown,
  path: string,
  issues: FloorPlanIssue[],
  options: { positive?: boolean; nonNegative?: boolean } = {},
) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    addIssue(issues, "invalid_type", path, "Expected a finite number.");
    return false;
  }
  if (options.positive && value <= 0) {
    addIssue(issues, "invalid_type", path, "Expected a number greater than zero.");
    return false;
  }
  if (options.nonNegative && value < 0) {
    addIssue(issues, "invalid_type", path, "Expected a non-negative number.");
    return false;
  }
  return true;
}

function validatePoint(value: unknown, path: string, issues: FloorPlanIssue[]) {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", path, "Expected an { x, z } point in metres.");
    return false;
  }
  validateKeys(value, POINT_KEYS, ["x", "z"], path, issues);
  return validateNumber(value.x, `${path}.x`, issues) && validateNumber(value.z, `${path}.z`, issues);
}

function cloneFloorPlan(value: FloorPlan): FloorPlan {
  return JSON.parse(JSON.stringify(value)) as FloorPlan;
}

export function nearlyEqual(a: number, b: number, epsilon = GEOMETRY_EPSILON) {
  return Math.abs(a - b) <= epsilon;
}

export function distance(a: MetricPoint, b: MetricPoint) {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

export function wallLength(wall: WallSegment) {
  return distance(wall.start, wall.end);
}

export function isPhysicalWall(wall: WallSegment) {
  return wall.boundaryKind !== "virtual";
}

export function sourceLengthToMeters(sourceLength: number, scale: FloorPlanScale) {
  if (!Number.isFinite(sourceLength)) throw new TypeError("sourceLength must be finite.");
  return sourceLength * scale.metersPerSourceUnit;
}

export function sourcePointToMeters(point: MetricPoint, scale: FloorPlanScale): MetricPoint {
  return {
    x: sourceLengthToMeters(point.x, scale),
    z: sourceLengthToMeters(point.z, scale),
  };
}

export function createMetricScale(
  sourceLength: number,
  realLengthMeters: number,
  sourceUnit: FloorPlanScale["sourceUnit"] = "drawing-unit",
  calibratedBy: FloorPlanScale["calibratedBy"] = "known-dimension",
): FloorPlanScale {
  if (!Number.isFinite(sourceLength) || sourceLength <= 0) throw new RangeError("sourceLength must be greater than zero.");
  if (!Number.isFinite(realLengthMeters) || realLengthMeters <= 0) throw new RangeError("realLengthMeters must be greater than zero.");
  return {
    sourceUnit,
    metersPerSourceUnit: realLengthMeters / sourceLength,
    calibratedBy,
    reference: { sourceLength, meters: realLengthMeters },
  };
}

export function pointAlongWall(wall: WallSegment, offsetMeters: number): MetricPoint {
  const length = wallLength(wall);
  if (length <= GEOMETRY_EPSILON) throw new RangeError(`Wall ${wall.id} has zero length.`);
  const t = offsetMeters / length;
  return {
    x: wall.start.x + (wall.end.x - wall.start.x) * t,
    z: wall.start.z + (wall.end.z - wall.start.z) * t,
  };
}

function subtract(a: MetricPoint, b: MetricPoint): MetricVector {
  return { x: a.x - b.x, z: a.z - b.z };
}

function add(a: MetricPoint, b: MetricVector): MetricPoint {
  return { x: a.x + b.x, z: a.z + b.z };
}

function scaleVector(vector: MetricVector, scalar: number): MetricVector {
  return { x: vector.x * scalar, z: vector.z * scalar };
}

function dot(a: MetricVector, b: MetricVector) {
  return a.x * b.x + a.z * b.z;
}

function cross(a: MetricVector, b: MetricVector) {
  return a.x * b.z - a.z * b.x;
}

function normalize(vector: MetricVector): MetricVector {
  const length = Math.hypot(vector.x, vector.z);
  if (length <= GEOMETRY_EPSILON) throw new RangeError("Cannot normalize a zero-length vector.");
  return { x: vector.x / length, z: vector.z / length };
}

function rotate(vector: MetricVector, radians: number): MetricVector {
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  return {
    x: vector.x * cosine - vector.z * sine,
    z: vector.x * sine + vector.z * cosine,
  };
}

function pointOnSegment(point: MetricPoint, start: MetricPoint, end: MetricPoint, epsilon = GEOMETRY_EPSILON) {
  const segment = subtract(end, start);
  const relative = subtract(point, start);
  if (Math.abs(cross(segment, relative)) > epsilon * Math.max(1, Math.hypot(segment.x, segment.z))) return false;
  const projection = dot(relative, segment);
  return projection >= -epsilon && projection <= dot(segment, segment) + epsilon;
}

export function polygonSignedArea(polygon: readonly MetricPoint[]) {
  if (polygon.length < 3) return 0;
  let twiceArea = 0;
  for (let index = 0; index < polygon.length; index += 1) {
    const current = polygon[index];
    const next = polygon[(index + 1) % polygon.length];
    twiceArea += current.x * next.z - next.x * current.z;
  }
  return twiceArea / 2;
}

export function polygonArea(polygon: readonly MetricPoint[]) {
  return Math.abs(polygonSignedArea(polygon));
}

export function polygonCentroid(polygon: readonly MetricPoint[]): MetricPoint {
  const signedArea = polygonSignedArea(polygon);
  if (Math.abs(signedArea) <= GEOMETRY_EPSILON) {
    if (polygon.length === 0) return { x: 0, z: 0 };
    return polygon.reduce((sum, point) => ({ x: sum.x + point.x / polygon.length, z: sum.z + point.z / polygon.length }), { x: 0, z: 0 });
  }
  let x = 0;
  let z = 0;
  for (let index = 0; index < polygon.length; index += 1) {
    const current = polygon[index];
    const next = polygon[(index + 1) % polygon.length];
    const weight = current.x * next.z - next.x * current.z;
    x += (current.x + next.x) * weight;
    z += (current.z + next.z) * weight;
  }
  return { x: x / (6 * signedArea), z: z / (6 * signedArea) };
}

export function pointInPolygon(point: MetricPoint, polygon: readonly MetricPoint[], includeBoundary = true) {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const a = polygon[previous];
    const b = polygon[index];
    if (pointOnSegment(point, a, b)) return includeBoundary;
    const crossesRay = (a.z > point.z) !== (b.z > point.z)
      && point.x < ((b.x - a.x) * (point.z - a.z)) / (b.z - a.z) + a.x;
    if (crossesRay) inside = !inside;
  }
  return inside;
}

function orientation(a: MetricPoint, b: MetricPoint, c: MetricPoint) {
  const value = cross(subtract(b, a), subtract(c, a));
  return nearlyEqual(value, 0) ? 0 : value > 0 ? 1 : -1;
}

function segmentsIntersect(a: MetricPoint, b: MetricPoint, c: MetricPoint, d: MetricPoint, includeTouch = true) {
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  if (!includeTouch) return o1 * o2 < 0 && o3 * o4 < 0;
  if (o1 !== o2 && o3 !== o4) return true;
  return (o1 === 0 && pointOnSegment(c, a, b))
    || (o2 === 0 && pointOnSegment(d, a, b))
    || (o3 === 0 && pointOnSegment(a, c, d))
    || (o4 === 0 && pointOnSegment(b, c, d));
}

function polygonIsSimple(polygon: readonly MetricPoint[]) {
  if (polygon.length < 3 || polygonArea(polygon) <= GEOMETRY_EPSILON) return false;
  for (let index = 0; index < polygon.length; index += 1) {
    const a = polygon[index];
    const b = polygon[(index + 1) % polygon.length];
    if (distance(a, b) <= GEOMETRY_EPSILON) return false;
    for (let other = index + 1; other < polygon.length; other += 1) {
      const nextIndex = (index + 1) % polygon.length;
      const otherNext = (other + 1) % polygon.length;
      if (other === index || other === nextIndex || otherNext === index) continue;
      if (segmentsIntersect(a, b, polygon[other], polygon[otherNext], true)) return false;
    }
  }
  return true;
}

export function polygonBounds(polygon: readonly MetricPoint[]): Aabb2 {
  if (polygon.length === 0) throw new RangeError("Cannot compute bounds of an empty polygon.");
  return polygon.reduce<Aabb2>(
    (bounds, point) => ({
      min: { x: Math.min(bounds.min.x, point.x), z: Math.min(bounds.min.z, point.z) },
      max: { x: Math.max(bounds.max.x, point.x), z: Math.max(bounds.max.z, point.z) },
    }),
    { min: { x: Number.POSITIVE_INFINITY, z: Number.POSITIVE_INFINITY }, max: { x: Number.NEGATIVE_INFINITY, z: Number.NEGATIVE_INFINITY } },
  );
}

export function makeAabb(center: MetricPoint, size: MetricPoint): Aabb2 {
  if (size.x < 0 || size.z < 0) throw new RangeError("AABB size must be non-negative.");
  return {
    min: { x: center.x - size.x / 2, z: center.z - size.z / 2 },
    max: { x: center.x + size.x / 2, z: center.z + size.z / 2 },
  };
}

/** Touching edges are allowed; clearance turns a near miss into a collision. */
export function aabbIntersects(a: Aabb2, b: Aabb2, clearanceMeters = 0) {
  if (clearanceMeters < 0) throw new RangeError("clearanceMeters must be non-negative.");
  return !(
    a.max.x + clearanceMeters <= b.min.x
    || b.max.x + clearanceMeters <= a.min.x
    || a.max.z + clearanceMeters <= b.min.z
    || b.max.z + clearanceMeters <= a.min.z
  );
}

export function obbCorners(obb: Obb2): [MetricPoint, MetricPoint, MetricPoint, MetricPoint] {
  if (obb.halfSize.x < 0 || obb.halfSize.z < 0) throw new RangeError("OBB halfSize must be non-negative.");
  const xAxis = { x: Math.cos(obb.rotation), z: Math.sin(obb.rotation) };
  const zAxis = { x: -Math.sin(obb.rotation), z: Math.cos(obb.rotation) };
  const xOffset = scaleVector(xAxis, obb.halfSize.x);
  const zOffset = scaleVector(zAxis, obb.halfSize.z);
  return [
    add(add(obb.center, xOffset), zOffset),
    add(add(obb.center, scaleVector(xOffset, -1)), zOffset),
    add(add(obb.center, scaleVector(xOffset, -1)), scaleVector(zOffset, -1)),
    add(add(obb.center, xOffset), scaleVector(zOffset, -1)),
  ];
}

function projectPoints(points: readonly MetricPoint[], axis: MetricVector) {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    const projection = dot(point, axis);
    min = Math.min(min, projection);
    max = Math.max(max, projection);
  }
  return { min, max };
}

export function obbIntersects(a: Obb2, b: Obb2, clearanceMeters = 0) {
  if (clearanceMeters < 0) throw new RangeError("clearanceMeters must be non-negative.");
  const aCorners = obbCorners(a);
  const bCorners = obbCorners(b);
  const axes = [
    normalize(subtract(aCorners[1], aCorners[0])),
    normalize(subtract(aCorners[3], aCorners[0])),
    normalize(subtract(bCorners[1], bCorners[0])),
    normalize(subtract(bCorners[3], bCorners[0])),
  ];
  return axes.every((axis) => {
    const aProjection = projectPoints(aCorners, axis);
    const bProjection = projectPoints(bCorners, axis);
    return aProjection.max + clearanceMeters > bProjection.min && bProjection.max + clearanceMeters > aProjection.min;
  });
}

function polygonsIntersect(a: readonly MetricPoint[], b: readonly MetricPoint[]) {
  for (let aIndex = 0; aIndex < a.length; aIndex += 1) {
    const aNext = (aIndex + 1) % a.length;
    for (let bIndex = 0; bIndex < b.length; bIndex += 1) {
      const bNext = (bIndex + 1) % b.length;
      if (segmentsIntersect(a[aIndex], a[aNext], b[bIndex], b[bNext], true)) return true;
    }
  }
  return pointInPolygon(a[0], b, true) || pointInPolygon(b[0], a, true);
}

export function obbInsidePolygon(obb: Obb2, polygon: readonly MetricPoint[]) {
  const corners = obbCorners(obb);
  if (!corners.every((corner) => pointInPolygon(corner, polygon, true))) return false;
  for (let edge = 0; edge < corners.length; edge += 1) {
    const next = (edge + 1) % corners.length;
    for (let boundary = 0; boundary < polygon.length; boundary += 1) {
      const boundaryNext = (boundary + 1) % polygon.length;
      if (segmentsIntersect(corners[edge], corners[next], polygon[boundary], polygon[boundaryNext], false)) return false;
    }
  }
  return true;
}

export function getLevel(plan: FloorPlan, levelId: string) {
  return plan.levels.find((level) => level.id === levelId);
}

export function getRoom(level: FloorLevel, roomId: string) {
  return level.rooms.find((room) => room.id === roomId);
}

export function getWall(level: FloorLevel, wallId: string) {
  return level.walls.find((wall) => wall.id === wallId);
}

export function getDoor(level: FloorLevel, doorId: string) {
  return level.doors.find((door) => door.id === doorId);
}

export function getWindow(level: FloorLevel, windowId: string) {
  return level.windows.find((window) => window.id === windowId);
}

export function roomIdsForWall(level: FloorLevel, wallId: string) {
  return level.rooms.filter((room) => room.wallIds.includes(wallId)).map((room) => room.id);
}

export function roomAdjacency(level: FloorLevel) {
  const adjacency = new Map(level.rooms.map((room) => [room.id, new Set<string>()]));
  for (const door of level.doors) {
    const [first, second] = door.connects;
    if (second) {
      adjacency.get(first)?.add(second);
      adjacency.get(second)?.add(first);
    }
  }
  return adjacency;
}

function requireWall(level: FloorLevel, wallId: string) {
  const wall = getWall(level, wallId);
  if (!wall) throw new RangeError(`Unknown wall ${wallId} on level ${level.id}.`);
  return wall;
}

function findOpening(level: FloorLevel, openingId: string) {
  const door = getDoor(level, openingId);
  if (door) return { kind: "door" as const, opening: door };
  const window = getWindow(level, openingId);
  if (window) return { kind: "window" as const, opening: window };
  throw new RangeError(`Unknown opening ${openingId} on level ${level.id}.`);
}

export function getWallOpeningSpan(level: FloorLevel, openingOrId: string | DoorOpening | WindowOpening): WallOpeningSpan {
  const found = typeof openingOrId === "string"
    ? findOpening(level, openingOrId)
    : "hinge" in openingOrId
      ? { kind: "door" as const, opening: openingOrId }
      : { kind: "window" as const, opening: openingOrId };
  const opening = found.opening;
  const wall = requireWall(level, opening.wallId);
  return {
    id: opening.id,
    kind: found.kind,
    startOffsetMeters: opening.offsetMeters,
    endOffsetMeters: opening.offsetMeters + opening.widthMeters,
    start: pointAlongWall(wall, opening.offsetMeters),
    end: pointAlongWall(wall, opening.offsetMeters + opening.widthMeters),
  };
}

/** Horizontal solid pieces; a renderer can add lintels above openings separately. */
export function splitWallAtOpenings(level: FloorLevel, wallId: string): WallSolidSegment[] {
  const wall = requireWall(level, wallId);
  if (!isPhysicalWall(wall)) return [];
  const length = wallLength(wall);
  const openings = [...level.doors, ...level.windows]
    .filter((opening) => opening.wallId === wallId)
    .map((opening) => ({ start: opening.offsetMeters, end: opening.offsetMeters + opening.widthMeters }))
    .sort((a, b) => a.start - b.start);
  const result: WallSolidSegment[] = [];
  let cursor = 0;
  for (const opening of openings) {
    if (opening.start > cursor + GEOMETRY_EPSILON) {
      result.push({
        wallId,
        startOffsetMeters: cursor,
        endOffsetMeters: opening.start,
        start: pointAlongWall(wall, cursor),
        end: pointAlongWall(wall, opening.start),
      });
    }
    cursor = Math.max(cursor, opening.end);
  }
  if (cursor < length - GEOMETRY_EPSILON) {
    result.push({
      wallId,
      startOffsetMeters: cursor,
      endOffsetMeters: length,
      start: pointAlongWall(wall, cursor),
      end: pointAlongWall(wall, length),
    });
  }
  return result;
}

export function getRoomInteriorNormal(level: FloorLevel, roomId: string, wallId: string): MetricVector {
  const room = getRoom(level, roomId);
  if (!room) throw new RangeError(`Unknown room ${roomId} on level ${level.id}.`);
  if (!room.wallIds.includes(wallId)) throw new RangeError(`Wall ${wallId} is not on room ${roomId}.`);
  const wall = requireWall(level, wallId);
  const direction = normalize(subtract(wall.end, wall.start));
  const left = { x: -direction.z, z: direction.x };
  const midpoint = pointAlongWall(wall, wallLength(wall) / 2);
  const sampleDistance = Math.max(wall.thicknessMeters * 1.5, 0.025);
  const leftInside = pointInPolygon(add(midpoint, scaleVector(left, sampleDistance)), room.polygon, false);
  const rightInside = pointInPolygon(add(midpoint, scaleVector(left, -sampleDistance)), room.polygon, false);
  if (leftInside !== rightInside) return leftInside ? left : scaleVector(left, -1);

  const centerDirection = subtract(polygonCentroid(room.polygon), midpoint);
  return dot(centerDirection, left) >= 0 ? left : scaleVector(left, -1);
}

export function getDoorLeafGeometry(level: FloorLevel, doorId: string): DoorLeafGeometry {
  const door = getDoor(level, doorId);
  if (!door) throw new RangeError(`Unknown door ${doorId} on level ${level.id}.`);
  const span = getWallOpeningSpan(level, door);
  const hinge = door.hinge === "start" ? span.start : span.end;
  const closedEnd = door.hinge === "start" ? span.end : span.start;
  const closedDirection = normalize(subtract(closedEnd, hinge));
  const interiorNormal = getRoomInteriorNormal(level, door.opensIntoRoomId, door.wallId);
  const signedSwingRadians = cross(closedDirection, interiorNormal) >= 0 ? Math.PI / 2 : -Math.PI / 2;
  const openDirection = rotate(closedDirection, signedSwingRadians);
  return {
    hinge,
    closedEnd,
    openEnd: add(hinge, scaleVector(openDirection, door.widthMeters)),
    radiusMeters: door.widthMeters,
    signedSwingRadians,
  };
}

/** Returns a fan polygon covering the complete 90-degree inward swing. */
export function doorSwingPolygon(level: FloorLevel, doorId: string, arcSegments = 12, clearanceMeters = 0): MetricPoint[] {
  if (!Number.isInteger(arcSegments) || arcSegments < 2) throw new RangeError("arcSegments must be an integer of at least 2.");
  if (clearanceMeters < 0) throw new RangeError("clearanceMeters must be non-negative.");
  const geometry = getDoorLeafGeometry(level, doorId);
  const closedDirection = normalize(subtract(geometry.closedEnd, geometry.hinge));
  const radius = geometry.radiusMeters + clearanceMeters;
  const polygon: MetricPoint[] = [geometry.hinge];
  for (let index = 0; index <= arcSegments; index += 1) {
    const radians = geometry.signedSwingRadians * (index / arcSegments);
    polygon.push(add(geometry.hinge, scaleVector(rotate(closedDirection, radians), radius)));
  }
  return polygon;
}

export function doorSwingIntersectsObb(level: FloorLevel, doorId: string, obb: Obb2, clearanceMeters = 0) {
  const expanded: Obb2 = {
    ...obb,
    halfSize: { x: obb.halfSize.x + clearanceMeters, z: obb.halfSize.z + clearanceMeters },
  };
  return polygonsIntersect(doorSwingPolygon(level, doorId), obbCorners(expanded));
}

export function canFitUnderWindow(window: WindowOpening, itemHeightMeters: number, verticalClearanceMeters = 0.05) {
  if (!Number.isFinite(itemHeightMeters) || itemHeightMeters < 0) throw new RangeError("itemHeightMeters must be non-negative.");
  if (!Number.isFinite(verticalClearanceMeters) || verticalClearanceMeters < 0) throw new RangeError("verticalClearanceMeters must be non-negative.");
  return itemHeightMeters + verticalClearanceMeters <= window.sillHeightMeters + GEOMETRY_EPSILON;
}

export function windowKeepClearZone(
  level: FloorLevel,
  windowId: string,
  options: { roomId?: string; depthMeters?: number } = {},
): Obb2 {
  const window = getWindow(level, windowId);
  if (!window) throw new RangeError(`Unknown window ${windowId} on level ${level.id}.`);
  const wall = requireWall(level, window.wallId);
  const rooms = roomIdsForWall(level, window.wallId);
  const roomId = options.roomId ?? rooms[0];
  if (!roomId || !rooms.includes(roomId)) throw new RangeError(`Window ${windowId} is not on room ${roomId ?? "(missing)"}.`);
  const depthMeters = options.depthMeters ?? 0.65;
  if (!Number.isFinite(depthMeters) || depthMeters <= 0) throw new RangeError("depthMeters must be greater than zero.");
  const direction = normalize(subtract(wall.end, wall.start));
  const normal = getRoomInteriorNormal(level, roomId, wall.id);
  const span = getWallOpeningSpan(level, window);
  const midpoint = { x: (span.start.x + span.end.x) / 2, z: (span.start.z + span.end.z) / 2 };
  return {
    center: add(midpoint, scaleVector(normal, depthMeters / 2)),
    halfSize: { x: window.widthMeters / 2, z: depthMeters / 2 },
    rotation: Math.atan2(direction.z, direction.x),
  };
}

export function windowClearanceViolation(
  level: FloorLevel,
  windowId: string,
  furniture: Obb2,
  furnitureHeightMeters: number,
  options: { roomId?: string; depthMeters?: number; verticalClearanceMeters?: number } = {},
) {
  const window = getWindow(level, windowId);
  if (!window) throw new RangeError(`Unknown window ${windowId} on level ${level.id}.`);
  const zone = windowKeepClearZone(level, windowId, options);
  return obbIntersects(zone, furniture) && !canFitUnderWindow(window, furnitureHeightMeters, options.verticalClearanceMeters);
}

type ScoreTable = Record<RoomType, number>;

function createScoreTable(): ScoreTable {
  return Object.fromEntries(ROOM_TYPES.map((type) => [type, 0])) as ScoreTable;
}

const LABEL_RULES: readonly { type: RoomType; pattern: RegExp; weight: number; reason: string }[] = [
  { type: "kids-room", pattern: /\b(?:kid|kids|child|children|nursery)\b|儿童|小孩|婴儿/u, weight: 10, reason: "儿童房标签" },
  { type: "living-room", pattern: /\b(?:living|lounge|family room|great room)\b|客厅|起居/u, weight: 9, reason: "客厅标签" },
  { type: "bedroom", pattern: /\b(?:bed|bedroom|master|primary bedroom|guest room)\b|卧室|主卧|次卧|客房/u, weight: 9, reason: "卧室标签" },
  { type: "kitchen", pattern: /\b(?:kitchen|cook)\b|厨房|厨/u, weight: 10, reason: "厨房标签" },
  { type: "dining", pattern: /\b(?:dining|breakfast room|breakfast nook|nook)\b|餐厅|饭厅/u, weight: 9, reason: "餐厅标签" },
  { type: "bathroom", pattern: /\b(?:bath|bathroom|toilet|wc|powder)\b|卫生间|浴室|洗手间|厕所/u, weight: 10, reason: "卫浴标签" },
  { type: "laundry", pattern: /\b(?:laundry|washer|utility wash)\b|洗衣/u, weight: 10, reason: "洗衣标签" },
  { type: "study", pattern: /\b(?:study|office|library|den)\b|书房|办公室/u, weight: 9, reason: "书房标签" },
  { type: "entryway", pattern: /\b(?:entry|entryway|foyer|vestibule|mudroom)\b|玄关|门厅/u, weight: 9, reason: "入口标签" },
  { type: "closet", pattern: /\b(?:closet|wardrobe|walk-in)\b|衣帽间|衣柜/u, weight: 10, reason: "衣帽间标签" },
  { type: "storage", pattern: /\b(?:storage|store|pantry)\b|储藏|储物|收纳/u, weight: 9, reason: "储藏标签" },
  { type: "hallway", pattern: /\b(?:hall|hallway|corridor|passage)\b|走廊|过道/u, weight: 9, reason: "走廊标签" },
  { type: "balcony", pattern: /\b(?:balcony|terrace|deck|patio)\b|阳台|露台/u, weight: 10, reason: "阳台标签" },
  { type: "utility", pattern: /\b(?:utility|mechanical|plant room)\b|设备间|机房/u, weight: 9, reason: "设备间标签" },
  { type: "garage", pattern: /\b(?:garage|carport)\b|车库/u, weight: 10, reason: "车库标签" },
];

function addScore(scores: ScoreTable, reasons: Map<RoomType, string[]>, type: RoomType, amount: number, reason: string) {
  scores[type] += amount;
  reasons.get(type)?.push(reason);
}

export function inferRoomType(level: FloorLevel, roomId: string): RoomTypeInference {
  const room = getRoom(level, roomId);
  if (!room) throw new RangeError(`Unknown room ${roomId} on level ${level.id}.`);
  const scores = createScoreTable();
  const reasons = new Map(ROOM_TYPES.map((type) => [type, [] as string[]]));
  const label = room.label.normalize("NFKC").toLocaleLowerCase();

  if (room.declaredType && room.declaredType !== "unknown") {
    addScore(scores, reasons, room.declaredType, 14, "图纸明确标注房间类型");
  }
  for (const rule of LABEL_RULES) {
    if (rule.pattern.test(label)) addScore(scores, reasons, rule.type, rule.weight, rule.reason);
  }

  const fixtures = new Set((room.fixtures ?? []).map((fixture) => fixture.type));
  if (fixtures.has("toilet")) addScore(scores, reasons, "bathroom", 8, "包含马桶");
  if (fixtures.has("shower")) addScore(scores, reasons, "bathroom", 7, "包含淋浴");
  if (fixtures.has("bathtub")) addScore(scores, reasons, "bathroom", 7, "包含浴缸");
  if (fixtures.has("stove")) addScore(scores, reasons, "kitchen", 8, "包含灶具");
  if (fixtures.has("oven")) addScore(scores, reasons, "kitchen", 7, "包含烤箱");
  if (fixtures.has("fridge")) addScore(scores, reasons, "kitchen", 6, "包含冰箱");
  if (fixtures.has("washer")) addScore(scores, reasons, "laundry", 7, "包含洗衣机");
  if (fixtures.has("dryer")) addScore(scores, reasons, "laundry", 7, "包含烘干机");
  if (fixtures.has("closet")) {
    addScore(scores, reasons, "closet", 3, "包含固定衣柜");
    addScore(scores, reasons, "bedroom", 2, "包含固定衣柜");
  }
  if (fixtures.has("fireplace")) addScore(scores, reasons, "living-room", 3, "包含壁炉");
  if (fixtures.has("stairs")) addScore(scores, reasons, "hallway", 2, "包含楼梯交通节点");
  if (fixtures.has("sink")) {
    if (fixtures.has("stove") || fixtures.has("oven") || fixtures.has("fridge")) addScore(scores, reasons, "kitchen", 3, "水槽与厨具组合");
    if (fixtures.has("toilet") || fixtures.has("shower") || fixtures.has("bathtub")) addScore(scores, reasons, "bathroom", 3, "水槽与卫浴组合");
  }

  const area = polygonArea(room.polygon);
  const bounds = polygonBounds(room.polygon);
  const width = bounds.max.x - bounds.min.x;
  const depth = bounds.max.z - bounds.min.z;
  const aspect = Math.max(width, depth) / Math.max(GEOMETRY_EPSILON, Math.min(width, depth));
  if (area <= 2.5) {
    addScore(scores, reasons, "closet", 3, "面积适合衣帽或壁橱");
    addScore(scores, reasons, "storage", 2, "小面积适合储藏");
  } else if (area <= 5) {
    addScore(scores, reasons, "bathroom", 1.5, "面积符合常见卫浴空间");
    addScore(scores, reasons, "storage", 1, "面积符合储藏空间");
  }
  if (area >= 8 && area <= 20) addScore(scores, reasons, "bedroom", 1, "面积符合常见卧室");
  if (area >= 15) addScore(scores, reasons, "living-room", 2, "面积适合主要起居空间");
  if (aspect >= 3 && Math.min(width, depth) <= 2.2) addScore(scores, reasons, "hallway", 5, "空间狭长，符合走廊特征");

  const doors = level.doors.filter((door) => door.connects.includes(room.id));
  const externalDoors = doors.filter((door) => door.connects[1] === null);
  if (externalDoors.length > 0) addScore(scores, reasons, "entryway", 5, "直接连接室外入口");
  if (doors.length >= 3) {
    addScore(scores, reasons, "hallway", 3, "连接多个房间");
    addScore(scores, reasons, "living-room", 1, "高连接度的公共空间");
  }

  const ranked = ROOM_TYPES
    .filter((type) => type !== "unknown")
    .map((type, priority) => ({ type, score: scores[type], priority }))
    .sort((a, b) => b.score - a.score || a.priority - b.priority);
  const best = ranked[0];
  const second = ranked[1];
  if (!best || best.score <= 0) {
    return { roomId, type: "unknown", confidence: 0.2, scores, reasons: ["没有足够的标签、设施或拓扑证据"] };
  }
  const margin = best.score - (second?.score ?? 0);
  const confidence = Math.min(0.99, Math.max(0.35, 0.48 + best.score / 35 + margin / 28));
  return {
    roomId,
    type: best.type,
    confidence: Number(confidence.toFixed(3)),
    scores,
    reasons: reasons.get(best.type) ?? [],
  };
}

export function inferAllRoomTypes(level: FloorLevel) {
  return Object.fromEntries(level.rooms.map((room) => [room.id, inferRoomType(level, room.id)]));
}

export type SeededRandom = {
  next(): number;
  nextInt(minInclusive: number, maxExclusive: number): number;
  pick<T>(values: readonly T[]): T;
  shuffle<T>(values: readonly T[]): T[];
  fork(label: string | number): SeededRandom;
};

function hashSeed(seed: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0 || 0x6d2b79f5;
}

export function createSeededRandom(seed: string | number): SeededRandom {
  const seedText = String(seed);
  let state = hashSeed(seedText);
  const next = () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const api: SeededRandom = {
    next,
    nextInt(minInclusive, maxExclusive) {
      if (!Number.isInteger(minInclusive) || !Number.isInteger(maxExclusive) || maxExclusive <= minInclusive) {
        throw new RangeError("nextInt requires an integer range with maxExclusive > minInclusive.");
      }
      return minInclusive + Math.floor(next() * (maxExclusive - minInclusive));
    },
    pick<T>(values: readonly T[]) {
      if (values.length === 0) throw new RangeError("Cannot pick from an empty collection.");
      return values[Math.floor(next() * values.length)];
    },
    shuffle<T>(values: readonly T[]) {
      const result = [...values];
      for (let index = result.length - 1; index > 0; index -= 1) {
        const other = Math.floor(next() * (index + 1));
        [result[index], result[other]] = [result[other], result[index]];
      }
      return result;
    },
    fork(label) {
      return createSeededRandom(`${seedText}:${String(label)}`);
    },
  };
  return api;
}

function validateScale(value: unknown, path: string, issues: FloorPlanIssue[]) {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_scale", path, "Expected a scale calibration object.");
    return;
  }
  validateKeys(value, SCALE_KEYS, ["sourceUnit", "metersPerSourceUnit", "calibratedBy"], path, issues);
  if (!["meter", "millimeter", "pdf-point", "pixel", "drawing-unit"].includes(value.sourceUnit as string)) {
    addIssue(issues, "invalid_scale", `${path}.sourceUnit`, "Unknown source coordinate unit.");
  }
  validateNumber(value.metersPerSourceUnit, `${path}.metersPerSourceUnit`, issues, { positive: true });
  if (!["known-dimension", "declared-scale", "manual"].includes(value.calibratedBy as string)) {
    addIssue(issues, "invalid_scale", `${path}.calibratedBy`, "Unknown scale calibration method.");
  }
  if (Object.hasOwn(value, "reference")) {
    if (!isRecord(value.reference)) {
      addIssue(issues, "invalid_scale", `${path}.reference`, "Expected a scale reference object.");
    } else {
      validateKeys(value.reference, SCALE_REFERENCE_KEYS, ["sourceLength", "meters"], `${path}.reference`, issues);
      const sourceValid = validateNumber(value.reference.sourceLength, `${path}.reference.sourceLength`, issues, { positive: true });
      const metersValid = validateNumber(value.reference.meters, `${path}.reference.meters`, issues, { positive: true });
      if (sourceValid && metersValid && typeof value.metersPerSourceUnit === "number") {
        const derived = (value.reference.meters as number) / (value.reference.sourceLength as number);
        if (!nearlyEqual(derived, value.metersPerSourceUnit as number, Math.max(1e-9, Math.abs(derived) * 1e-6))) {
          addIssue(issues, "invalid_scale", `${path}.metersPerSourceUnit`, "Scale does not match its calibration reference.");
        }
      }
    }
  }
}

function validateSource(value: unknown, issues: FloorPlanIssue[]) {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", "$.source", "Expected a floor-plan source object.");
    return;
  }
  validateKeys(value, SOURCE_KEYS, ["kind", "label", "documents"], "$.source", issues);
  if (!["demo", "pdf-derived", "manual"].includes(value.kind as string)) {
    addIssue(issues, "invalid_type", "$.source.kind", "Source kind must be demo, pdf-derived, or manual.");
  }
  validateString(value.label, "$.source.label", issues);
  if (!Array.isArray(value.documents)) {
    addIssue(issues, "invalid_type", "$.source.documents", "Expected source documents to be an array.");
    return;
  }
  const seen = new Set<string>();
  value.documents.forEach((document, index) => {
    const path = `$.source.documents[${index}]`;
    if (!isRecord(document)) {
      addIssue(issues, "invalid_type", path, "Expected a source document object.");
      return;
    }
    validateKeys(document, SOURCE_DOCUMENT_KEYS, ["id", "label"], path, issues);
    if (validateId(document.id, `${path}.id`, issues)) {
      const id = document.id as string;
      if (seen.has(id)) addIssue(issues, "duplicate_id", `${path}.id`, `Duplicate source document ${id}.`, id);
      seen.add(id);
    }
    validateString(document.label, `${path}.label`, issues);
    if (Object.hasOwn(document, "pageNumber")
      && (!validateNumber(document.pageNumber, `${path}.pageNumber`, issues, { positive: true }) || !Number.isInteger(document.pageNumber))) {
      addIssue(issues, "invalid_type", `${path}.pageNumber`, "pageNumber must be a positive integer.");
    }
  });
}

function validateRoomRecord(value: unknown, path: string, issues: FloorPlanIssue[]) {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", path, "Expected a room object.");
    return;
  }
  validateKeys(value, ROOM_KEYS, ["id", "label", "polygon", "wallIds"], path, issues);
  validateId(value.id, `${path}.id`, issues);
  validateString(value.label, `${path}.label`, issues);
  if (!Array.isArray(value.polygon) || value.polygon.length < 3) {
    addIssue(issues, "invalid_polygon", `${path}.polygon`, "A room polygon needs at least three points.");
  } else {
    value.polygon.forEach((point, pointIndex) => validatePoint(point, `${path}.polygon[${pointIndex}]`, issues));
  }
  if (!Array.isArray(value.wallIds) || value.wallIds.length < 3) {
    addIssue(issues, "invalid_topology", `${path}.wallIds`, "A room needs at least three boundary walls.");
  } else {
    const seen = new Set<string>();
    value.wallIds.forEach((wallId, wallIndex) => {
      const wallPath = `${path}.wallIds[${wallIndex}]`;
      if (validateId(wallId, wallPath, issues)) {
        if (seen.has(wallId as string)) addIssue(issues, "duplicate_id", wallPath, `Duplicate room wall ${String(wallId)}.`, wallId as string);
        seen.add(wallId as string);
      }
    });
  }
  if (Object.hasOwn(value, "declaredType") && !ROOM_TYPE_SET.has(value.declaredType as string)) {
    addIssue(issues, "invalid_type", `${path}.declaredType`, "Unknown declared room type.");
  }
  if (Object.hasOwn(value, "fixtures")) {
    if (!Array.isArray(value.fixtures)) {
      addIssue(issues, "invalid_fixture", `${path}.fixtures`, "Expected fixtures to be an array.");
    } else {
      const seen = new Set<string>();
      value.fixtures.forEach((fixture, fixtureIndex) => {
        const fixturePath = `${path}.fixtures[${fixtureIndex}]`;
        if (!isRecord(fixture)) {
          addIssue(issues, "invalid_fixture", fixturePath, "Expected a fixture object.");
          return;
        }
        validateKeys(fixture, FIXTURE_KEYS, ["id", "type", "position"], fixturePath, issues);
        if (validateId(fixture.id, `${fixturePath}.id`, issues)) {
          if (seen.has(fixture.id as string)) addIssue(issues, "duplicate_id", `${fixturePath}.id`, `Duplicate fixture ${String(fixture.id)}.`, fixture.id as string);
          seen.add(fixture.id as string);
        }
        if (!FIXTURE_TYPE_SET.has(fixture.type as string)) addIssue(issues, "invalid_fixture", `${fixturePath}.type`, "Unknown fixture type.");
        validatePoint(fixture.position, `${fixturePath}.position`, issues);
      });
    }
  }
}

function validateWallRecord(value: unknown, path: string, issues: FloorPlanIssue[]) {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", path, "Expected a wall segment.");
    return;
  }
  validateKeys(value, WALL_KEYS, ["id", "start", "end", "thicknessMeters"], path, issues);
  validateId(value.id, `${path}.id`, issues);
  const startValid = validatePoint(value.start, `${path}.start`, issues);
  const endValid = validatePoint(value.end, `${path}.end`, issues);
  const boundaryKind = Object.hasOwn(value, "boundaryKind") ? value.boundaryKind : "physical";
  if (boundaryKind !== "physical" && boundaryKind !== "virtual") {
    addIssue(issues, "invalid_topology", `${path}.boundaryKind`, "Wall boundaryKind must be physical or virtual.");
  }
  if (boundaryKind === "virtual") {
    if (value.thicknessMeters !== 0) {
      addIssue(issues, "invalid_topology", `${path}.thicknessMeters`, "Virtual boundaries must have zero thickness.");
    }
  } else {
    validateNumber(value.thicknessMeters, `${path}.thicknessMeters`, issues, { positive: true });
  }
  if (Object.hasOwn(value, "heightMeters")) validateNumber(value.heightMeters, `${path}.heightMeters`, issues, { positive: true });
  if (startValid && endValid && distance(value.start as MetricPoint, value.end as MetricPoint) <= GEOMETRY_EPSILON) {
    addIssue(issues, "invalid_topology", path, "Wall start and end must differ.", typeof value.id === "string" ? value.id : undefined);
  }
}

function validateDoorRecord(value: unknown, path: string, issues: FloorPlanIssue[]) {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", path, "Expected a door opening.");
    return;
  }
  validateKeys(value, DOOR_KEYS, ["id", "wallId", "offsetMeters", "widthMeters", "heightMeters", "hinge", "opensIntoRoomId", "connects"], path, issues);
  validateId(value.id, `${path}.id`, issues);
  validateId(value.wallId, `${path}.wallId`, issues);
  validateNumber(value.offsetMeters, `${path}.offsetMeters`, issues, { nonNegative: true });
  validateNumber(value.widthMeters, `${path}.widthMeters`, issues, { positive: true });
  validateNumber(value.heightMeters, `${path}.heightMeters`, issues, { positive: true });
  if (value.hinge !== "start" && value.hinge !== "end") addIssue(issues, "invalid_opening", `${path}.hinge`, "Door hinge must be start or end.");
  validateId(value.opensIntoRoomId, `${path}.opensIntoRoomId`, issues);
  if (!Array.isArray(value.connects) || value.connects.length !== 2) {
    addIssue(issues, "invalid_topology", `${path}.connects`, "Door connects must be [roomId, roomId | null].");
  } else {
    validateId(value.connects[0], `${path}.connects[0]`, issues);
    if (value.connects[1] !== null) validateId(value.connects[1], `${path}.connects[1]`, issues);
    if (value.connects[0] === value.connects[1]) addIssue(issues, "invalid_topology", `${path}.connects`, "A door cannot connect a room to itself.");
  }
}

function validateWindowRecord(value: unknown, path: string, issues: FloorPlanIssue[]) {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", path, "Expected a window opening.");
    return;
  }
  validateKeys(value, WINDOW_KEYS, ["id", "wallId", "offsetMeters", "widthMeters", "heightMeters", "sillHeightMeters"], path, issues);
  validateId(value.id, `${path}.id`, issues);
  validateId(value.wallId, `${path}.wallId`, issues);
  validateNumber(value.offsetMeters, `${path}.offsetMeters`, issues, { nonNegative: true });
  validateNumber(value.widthMeters, `${path}.widthMeters`, issues, { positive: true });
  validateNumber(value.heightMeters, `${path}.heightMeters`, issues, { positive: true });
  validateNumber(value.sillHeightMeters, `${path}.sillHeightMeters`, issues, { nonNegative: true });
}

function validateUniqueRecords(values: unknown[], path: string, issues: FloorPlanIssue[]) {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    if (!isRecord(value) || typeof value.id !== "string") return;
    if (seen.has(value.id)) addIssue(issues, "duplicate_id", `${path}[${index}].id`, `Duplicate id ${value.id}.`, value.id);
    seen.add(value.id);
  });
}

function validateLevelRecord(value: unknown, index: number, issues: FloorPlanIssue[]) {
  const path = `$.levels[${index}]`;
  if (!isRecord(value)) {
    addIssue(issues, "invalid_level", path, "Expected a floor level object.");
    return;
  }
  validateKeys(value, LEVEL_KEYS, ["id", "name", "elevationMeters", "heightMeters", "scale", "rooms", "walls", "doors", "windows"], path, issues);
  validateId(value.id, `${path}.id`, issues);
  validateString(value.name, `${path}.name`, issues);
  validateNumber(value.elevationMeters, `${path}.elevationMeters`, issues);
  validateNumber(value.heightMeters, `${path}.heightMeters`, issues, { positive: true });
  if (Object.hasOwn(value, "sourceDocumentId")) validateId(value.sourceDocumentId, `${path}.sourceDocumentId`, issues);
  validateScale(value.scale, `${path}.scale`, issues);
  for (const key of ["rooms", "walls", "doors", "windows"] as const) {
    if (!Array.isArray(value[key])) addIssue(issues, "invalid_type", `${path}.${key}`, `Expected ${key} to be an array.`);
  }
  if (Array.isArray(value.rooms)) {
    value.rooms.forEach((room, roomIndex) => validateRoomRecord(room, `${path}.rooms[${roomIndex}]`, issues));
    validateUniqueRecords(value.rooms, `${path}.rooms`, issues);
  }
  if (Array.isArray(value.walls)) {
    value.walls.forEach((wall, wallIndex) => validateWallRecord(wall, `${path}.walls[${wallIndex}]`, issues));
    validateUniqueRecords(value.walls, `${path}.walls`, issues);
  }
  if (Array.isArray(value.doors)) {
    value.doors.forEach((door, doorIndex) => validateDoorRecord(door, `${path}.doors[${doorIndex}]`, issues));
    validateUniqueRecords(value.doors, `${path}.doors`, issues);
  }
  if (Array.isArray(value.windows)) {
    value.windows.forEach((window, windowIndex) => validateWindowRecord(window, `${path}.windows[${windowIndex}]`, issues));
    validateUniqueRecords(value.windows, `${path}.windows`, issues);
  }
  if (Array.isArray(value.doors) && Array.isArray(value.windows)) {
    const doorIds = new Set(value.doors.filter(isRecord).map((door) => door.id).filter((id): id is string => typeof id === "string"));
    value.windows.forEach((window, windowIndex) => {
      if (isRecord(window) && typeof window.id === "string" && doorIds.has(window.id)) {
        addIssue(issues, "duplicate_id", `${path}.windows[${windowIndex}].id`, `Opening id ${window.id} is already used by a door.`, window.id);
      }
    });
  }
}

function segmentLiesOnEdge(start: MetricPoint, end: MetricPoint, edgeStart: MetricPoint, edgeEnd: MetricPoint) {
  return pointOnSegment(start, edgeStart, edgeEnd) && pointOnSegment(end, edgeStart, edgeEnd);
}

function edgeCoveredByWalls(edgeStart: MetricPoint, edgeEnd: MetricPoint, walls: readonly WallSegment[]) {
  const edge = subtract(edgeEnd, edgeStart);
  const lengthSquared = dot(edge, edge);
  const intervals = walls
    .filter((wall) => segmentLiesOnEdge(wall.start, wall.end, edgeStart, edgeEnd))
    .map((wall) => {
      const first = dot(subtract(wall.start, edgeStart), edge) / lengthSquared;
      const second = dot(subtract(wall.end, edgeStart), edge) / lengthSquared;
      return { start: Math.min(first, second), end: Math.max(first, second) };
    })
    .sort((a, b) => a.start - b.start);
  if (intervals.length === 0 || intervals[0].start > GEOMETRY_EPSILON) return false;
  let end = intervals[0].end;
  for (const interval of intervals.slice(1)) {
    if (interval.start > end + GEOMETRY_EPSILON) return false;
    end = Math.max(end, interval.end);
  }
  return end >= 1 - GEOMETRY_EPSILON;
}

function properSegmentsIntersect(a: MetricPoint, b: MetricPoint, c: MetricPoint, d: MetricPoint) {
  return orientation(a, b, c) * orientation(a, b, d) < 0 && orientation(c, d, a) * orientation(c, d, b) < 0;
}

function polygonsHaveInteriorOverlap(a: readonly MetricPoint[], b: readonly MetricPoint[]) {
  if (a.some((point) => pointInPolygon(point, b, false)) || b.some((point) => pointInPolygon(point, a, false))) return true;
  for (let first = 0; first < a.length; first += 1) {
    for (let second = 0; second < b.length; second += 1) {
      if (properSegmentsIntersect(a[first], a[(first + 1) % a.length], b[second], b[(second + 1) % b.length])) return true;
    }
  }
  return false;
}

function validateLevelTopology(level: FloorLevel, levelIndex: number, sourceDocumentIds: ReadonlySet<string>, issues: FloorPlanIssue[]) {
  const path = `$.levels[${levelIndex}]`;
  if (level.sourceDocumentId && !sourceDocumentIds.has(level.sourceDocumentId)) {
    addIssue(issues, "invalid_reference", `${path}.sourceDocumentId`, `Unknown source document ${level.sourceDocumentId}.`, level.sourceDocumentId);
  }
  const walls = new Map(level.walls.map((wall) => [wall.id, wall]));
  const rooms = new Map(level.rooms.map((room) => [room.id, room]));
  for (let roomIndex = 0; roomIndex < level.rooms.length; roomIndex += 1) {
    const room = level.rooms[roomIndex];
    const roomPath = `${path}.rooms[${roomIndex}]`;
    if (!polygonIsSimple(room.polygon)) addIssue(issues, "invalid_polygon", `${roomPath}.polygon`, "Room polygon must be simple and have non-zero area.", room.id);
    const roomWalls = room.wallIds.map((wallId) => walls.get(wallId)).filter((wall): wall is WallSegment => Boolean(wall));
    for (let wallIndex = 0; wallIndex < room.wallIds.length; wallIndex += 1) {
      const wallId = room.wallIds[wallIndex];
      const wall = walls.get(wallId);
      if (!wall) {
        addIssue(issues, "invalid_reference", `${roomPath}.wallIds[${wallIndex}]`, `Unknown wall ${wallId}.`, wallId);
      } else if (!room.polygon.some((point, pointIndex) => segmentLiesOnEdge(wall.start, wall.end, point, room.polygon[(pointIndex + 1) % room.polygon.length]))) {
        addIssue(issues, "invalid_topology", `${roomPath}.wallIds[${wallIndex}]`, `Wall ${wallId} is not on the room polygon boundary.`, wallId);
      }
    }
    for (let edgeIndex = 0; edgeIndex < room.polygon.length; edgeIndex += 1) {
      if (!edgeCoveredByWalls(room.polygon[edgeIndex], room.polygon[(edgeIndex + 1) % room.polygon.length], roomWalls)) {
        addIssue(issues, "invalid_topology", `${roomPath}.polygon[${edgeIndex}]`, "Room boundary edge is not fully covered by its walls.", room.id);
      }
    }
    for (let fixtureIndex = 0; fixtureIndex < (room.fixtures ?? []).length; fixtureIndex += 1) {
      const fixture = room.fixtures?.[fixtureIndex];
      if (fixture && !pointInPolygon(fixture.position, room.polygon, true)) {
        addIssue(issues, "invalid_fixture", `${roomPath}.fixtures[${fixtureIndex}].position`, `Fixture ${fixture.id} must lie inside its room.`, fixture.id);
      }
    }
  }
  for (let first = 0; first < level.rooms.length; first += 1) {
    for (let second = first + 1; second < level.rooms.length; second += 1) {
      if (polygonsHaveInteriorOverlap(level.rooms[first].polygon, level.rooms[second].polygon)) {
        addIssue(issues, "invalid_topology", `${path}.rooms[${second}].polygon`, `Rooms ${level.rooms[first].id} and ${level.rooms[second].id} overlap.`, level.rooms[second].id);
      }
    }
  }
  for (let wallIndex = 0; wallIndex < level.walls.length; wallIndex += 1) {
    const wall = level.walls[wallIndex];
    if (roomIdsForWall(level, wall.id).length === 0) addIssue(issues, "invalid_topology", `${path}.walls[${wallIndex}]`, `Wall ${wall.id} is not assigned to any room.`, wall.id);
    if ((wall.heightMeters ?? level.heightMeters) > level.heightMeters + GEOMETRY_EPSILON) {
      addIssue(issues, "invalid_level", `${path}.walls[${wallIndex}].heightMeters`, `Wall ${wall.id} exceeds the level height.`, wall.id);
    }
  }

  const openings = [
    ...level.doors.map((opening, index) => ({ kind: "door" as const, index, opening })),
    ...level.windows.map((opening, index) => ({ kind: "window" as const, index, opening })),
  ];
  const openingSpans = new Map<string, { start: number; end: number; id: string; kind: "door" | "window" }[]>();
  for (const item of openings) {
    const openingPath = `${path}.${item.kind === "door" ? "doors" : "windows"}[${item.index}]`;
    const wall = walls.get(item.opening.wallId);
    if (!wall) {
      addIssue(issues, "invalid_reference", `${openingPath}.wallId`, `Unknown wall ${item.opening.wallId}.`, item.opening.wallId);
      continue;
    }
    if (!isPhysicalWall(wall)) {
      addIssue(issues, "invalid_opening", `${openingPath}.wallId`, `${item.kind} ${item.opening.id} cannot be attached to virtual boundary ${wall.id}.`, item.opening.id);
      continue;
    }
    const endOffset = item.opening.offsetMeters + item.opening.widthMeters;
    if (item.opening.offsetMeters < -GEOMETRY_EPSILON || endOffset > wallLength(wall) + GEOMETRY_EPSILON) {
      addIssue(issues, "invalid_opening", openingPath, `${item.kind} ${item.opening.id} does not fit within wall ${wall.id}.`, item.opening.id);
    }
    const wallHeight = wall.heightMeters ?? level.heightMeters;
    const openingTop = item.kind === "door"
      ? item.opening.heightMeters
      : item.opening.sillHeightMeters + item.opening.heightMeters;
    if (openingTop > wallHeight + GEOMETRY_EPSILON) addIssue(issues, "invalid_opening", openingPath, `${item.kind} ${item.opening.id} exceeds the wall height.`, item.opening.id);
    const spans = openingSpans.get(wall.id) ?? [];
    spans.push({ start: item.opening.offsetMeters, end: endOffset, id: item.opening.id, kind: item.kind });
    openingSpans.set(wall.id, spans);
    if (roomIdsForWall(level, wall.id).length === 0) addIssue(issues, "invalid_topology", openingPath, `${item.kind} ${item.opening.id} is not attached to a room boundary.`, item.opening.id);
  }
  for (const [wallId, spans] of openingSpans) {
    spans.sort((a, b) => a.start - b.start);
    for (let index = 1; index < spans.length; index += 1) {
      if (spans[index].start < spans[index - 1].end - GEOMETRY_EPSILON) {
        addIssue(issues, "invalid_opening", path, `Openings ${spans[index - 1].id} and ${spans[index].id} overlap on wall ${wallId}.`);
      }
    }
  }

  for (let doorIndex = 0; doorIndex < level.doors.length; doorIndex += 1) {
    const door = level.doors[doorIndex];
    const doorPath = `${path}.doors[${doorIndex}]`;
    const connectedIds = door.connects.filter((id): id is string => id !== null);
    const boundaryRoomIds = roomIdsForWall(level, door.wallId);
    for (const roomId of connectedIds) {
      const room = rooms.get(roomId);
      if (!room) addIssue(issues, "invalid_reference", `${doorPath}.connects`, `Door references unknown room ${roomId}.`, roomId);
      else if (!room.wallIds.includes(door.wallId)) addIssue(issues, "invalid_topology", `${doorPath}.wallId`, `Door wall ${door.wallId} is not a boundary of connected room ${roomId}.`, door.id);
    }
    if (boundaryRoomIds.length !== connectedIds.length || boundaryRoomIds.some((roomId) => !connectedIds.includes(roomId))) {
      addIssue(issues, "invalid_topology", `${doorPath}.connects`, `Door ${door.id} connections must match the rooms sharing wall ${door.wallId}.`, door.id);
    }
    if (!connectedIds.includes(door.opensIntoRoomId)) {
      addIssue(issues, "invalid_door_swing", `${doorPath}.opensIntoRoomId`, "Door must open inward into one of the rooms it connects.", door.id);
      continue;
    }
    if (rooms.has(door.opensIntoRoomId) && walls.has(door.wallId)) {
      try {
        const swing = doorSwingPolygon(level, door.id, 8);
        const targetRoom = rooms.get(door.opensIntoRoomId);
        if (!targetRoom || !swing.every((point) => pointInPolygon(point, targetRoom.polygon, true))) {
          addIssue(issues, "invalid_door_swing", doorPath, `Door ${door.id} swing leaves room ${door.opensIntoRoomId}; check hinge and opensIntoRoomId.`, door.id);
        }
      } catch {
        addIssue(issues, "invalid_door_swing", doorPath, `Door ${door.id} swing could not be resolved.`, door.id);
      }
    }
  }
}

function validateGlobalLevelIds(levels: readonly FloorLevel[], issues: FloorPlanIssue[]) {
  const groups: readonly (keyof Pick<FloorLevel, "rooms" | "walls" | "doors" | "windows">)[] = ["rooms", "walls", "doors", "windows"];
  for (const group of groups) {
    const seen = new Set<string>();
    levels.forEach((level, levelIndex) => level[group].forEach((entry, entryIndex) => {
      if (seen.has(entry.id)) addIssue(issues, "duplicate_id", `$.levels[${levelIndex}].${group}[${entryIndex}].id`, `${group} id ${entry.id} must be unique across levels.`, entry.id);
      seen.add(entry.id);
    }));
  }
}

function parseInput(input: unknown, issues: FloorPlanIssue[]) {
  if (typeof input !== "string") return input;
  try {
    return JSON.parse(input) as unknown;
  } catch (error) {
    addIssue(issues, "invalid_json", "$", `Floor plan is not valid JSON: ${error instanceof Error ? error.message : "parse error"}`);
    return null;
  }
}

export function parseFloorPlan(input: unknown): ParseFloorPlanResult {
  const issues: FloorPlanIssue[] = [];
  const value = parseInput(input, issues);
  if (hasErrors(issues)) return { ok: false, plan: null, issues };
  if (!isRecord(value)) {
    addIssue(issues, "invalid_document", "$", "Expected a floor-plan object.");
    return { ok: false, plan: null, issues };
  }
  validateKeys(value, PLAN_KEYS, ["schemaVersion", "id", "name", "units", "source", "levels"], "$", issues);
  if (value.schemaVersion !== FLOOR_PLAN_SCHEMA_VERSION) addIssue(issues, "unsupported_schema_version", "$.schemaVersion", `Expected schemaVersion ${FLOOR_PLAN_SCHEMA_VERSION}.`);
  validateId(value.id, "$.id", issues);
  validateString(value.name, "$.name", issues);
  if (value.units !== "m") addIssue(issues, "invalid_unit", "$.units", "Floor-plan coordinates must use metres (m).");
  validateSource(value.source, issues);
  if (!Array.isArray(value.levels) || value.levels.length === 0) {
    addIssue(issues, "invalid_level", "$.levels", "A floor plan needs at least one level.");
  } else {
    value.levels.forEach((level, index) => validateLevelRecord(level, index, issues));
    validateUniqueRecords(value.levels, "$.levels", issues);
  }
  if (hasErrors(issues)) return { ok: false, plan: null, issues };

  const plan = value as FloorPlan;
  const sourceDocumentIds = new Set(plan.source.documents.map((document) => document.id));
  validateGlobalLevelIds(plan.levels, issues);
  plan.levels.forEach((level, levelIndex) => validateLevelTopology(level, levelIndex, sourceDocumentIds, issues));
  return { ok: !hasErrors(issues), plan: hasErrors(issues) ? null : cloneFloorPlan(plan), issues };
}

export class FloorPlanValidationError extends Error {
  readonly issues: FloorPlanIssue[];

  constructor(issues: FloorPlanIssue[]) {
    super(issues.map((issue) => `${issue.path}: ${issue.message}`).join("\n"));
    this.name = "FloorPlanValidationError";
    this.issues = issues;
  }
}

export function stringifyFloorPlan(plan: FloorPlan, space = 2) {
  const result = parseFloorPlan(plan);
  if (!result.ok || !result.plan) throw new FloorPlanValidationError(result.issues);
  return JSON.stringify(result.plan, null, space);
}

export function levelWorldY(level: FloorLevel, localHeightMeters = 0) {
  if (!Number.isFinite(localHeightMeters)) throw new TypeError("localHeightMeters must be finite.");
  return level.elevationMeters + localHeightMeters;
}

const DEMO_ONE_TO_ONE_SCALE: FloorPlanScale = {
  sourceUnit: "meter",
  metersPerSourceUnit: 1,
  calibratedBy: "known-dimension",
  reference: { sourceLength: 4, meters: 4 },
};

/**
 * DEMO ONLY — NOT THE USER'S HOME.
 *
 * A deliberately small two-level plan used for development and tests until a
 * separate extraction/calibration step supplies measured geometry from the
 * user's floor-plan PDFs.
 */
export const DEMO_FLOOR_PLAN: FloorPlan = {
  schemaVersion: FLOOR_PLAN_SCHEMA_VERSION,
  id: "demo-two-level-home",
  name: "DEMO ONLY — Two-level sample (not the user's home)",
  units: "m",
  source: {
    kind: "demo",
    label: "Synthetic development geometry — not extracted from user PDFs",
    documents: [
      { id: "demo-ground-source", label: "Synthetic ground-floor source", pageNumber: 1 },
      { id: "demo-upper-source", label: "Synthetic upper-floor source", pageNumber: 2 },
    ],
  },
  levels: [
    {
      id: "demo-ground",
      name: "Demo ground floor",
      elevationMeters: 0,
      heightMeters: 2.7,
      sourceDocumentId: "demo-ground-source",
      scale: DEMO_ONE_TO_ONE_SCALE,
      rooms: [
        {
          id: "demo-living",
          label: "Living / Entry",
          declaredType: "living-room",
          polygon: [{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 4 }, { x: 0, z: 4 }],
          wallIds: ["demo-wall-living-south", "demo-wall-shared", "demo-wall-living-north", "demo-wall-living-west"],
          fixtures: [{ id: "demo-fireplace", type: "fireplace", position: { x: 0.3, z: 2.8 } }],
        },
        {
          id: "demo-bedroom",
          label: "Bedroom",
          polygon: [{ x: 4, z: 0 }, { x: 7, z: 0 }, { x: 7, z: 4 }, { x: 4, z: 4 }],
          wallIds: ["demo-wall-bedroom-south", "demo-wall-bedroom-east", "demo-wall-bedroom-north", "demo-wall-shared"],
          fixtures: [{ id: "demo-closet", type: "closet", position: { x: 6.5, z: 3.45 } }],
        },
      ],
      walls: [
        { id: "demo-wall-living-south", start: { x: 0, z: 0 }, end: { x: 4, z: 0 }, thicknessMeters: 0.15 },
        { id: "demo-wall-shared", start: { x: 4, z: 0 }, end: { x: 4, z: 4 }, thicknessMeters: 0.12 },
        { id: "demo-wall-living-north", start: { x: 4, z: 4 }, end: { x: 0, z: 4 }, thicknessMeters: 0.15 },
        { id: "demo-wall-living-west", start: { x: 0, z: 4 }, end: { x: 0, z: 0 }, thicknessMeters: 0.15 },
        { id: "demo-wall-bedroom-south", start: { x: 4, z: 0 }, end: { x: 7, z: 0 }, thicknessMeters: 0.15 },
        { id: "demo-wall-bedroom-east", start: { x: 7, z: 0 }, end: { x: 7, z: 4 }, thicknessMeters: 0.15 },
        { id: "demo-wall-bedroom-north", start: { x: 7, z: 4 }, end: { x: 4, z: 4 }, thicknessMeters: 0.15 },
      ],
      doors: [
        {
          id: "demo-entry-door",
          wallId: "demo-wall-living-south",
          offsetMeters: 0.55,
          widthMeters: 0.9,
          heightMeters: 2.05,
          hinge: "start",
          opensIntoRoomId: "demo-living",
          connects: ["demo-living", null],
        },
        {
          id: "demo-bedroom-door",
          wallId: "demo-wall-shared",
          offsetMeters: 1,
          widthMeters: 0.8,
          heightMeters: 2.05,
          hinge: "start",
          opensIntoRoomId: "demo-bedroom",
          connects: ["demo-living", "demo-bedroom"],
        },
      ],
      windows: [
        {
          id: "demo-living-window",
          wallId: "demo-wall-living-north",
          offsetMeters: 1.2,
          widthMeters: 1.6,
          heightMeters: 1.2,
          sillHeightMeters: 0.85,
        },
        {
          id: "demo-bedroom-window",
          wallId: "demo-wall-bedroom-east",
          offsetMeters: 1.2,
          widthMeters: 1.4,
          heightMeters: 1.15,
          sillHeightMeters: 0.9,
        },
      ],
    },
    {
      id: "demo-upper",
      name: "Demo upper floor",
      elevationMeters: 2.9,
      heightMeters: 2.6,
      sourceDocumentId: "demo-upper-source",
      scale: DEMO_ONE_TO_ONE_SCALE,
      rooms: [
        {
          id: "demo-study",
          label: "Study",
          polygon: [{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 3.5 }, { x: 0, z: 3.5 }],
          wallIds: ["demo-wall-study-south", "demo-wall-study-east", "demo-wall-study-north", "demo-wall-study-west"],
          fixtures: [{ id: "demo-stairs", type: "stairs", position: { x: 0.65, z: 0.7 } }],
        },
      ],
      walls: [
        { id: "demo-wall-study-south", start: { x: 0, z: 0 }, end: { x: 4, z: 0 }, thicknessMeters: 0.15 },
        { id: "demo-wall-study-east", start: { x: 4, z: 0 }, end: { x: 4, z: 3.5 }, thicknessMeters: 0.15 },
        { id: "demo-wall-study-north", start: { x: 4, z: 3.5 }, end: { x: 0, z: 3.5 }, thicknessMeters: 0.15 },
        { id: "demo-wall-study-west", start: { x: 0, z: 3.5 }, end: { x: 0, z: 0 }, thicknessMeters: 0.15 },
      ],
      doors: [],
      windows: [
        {
          id: "demo-study-window",
          wallId: "demo-wall-study-north",
          offsetMeters: 1.1,
          widthMeters: 1.8,
          heightMeters: 1.15,
          sillHeightMeters: 0.9,
        },
      ],
    },
  ],
};
