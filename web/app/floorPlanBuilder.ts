import {
  GEOMETRY_EPSILON,
  type FloorLevel,
  type FloorPlanRoom,
  type MetricPoint,
  type RoomFixture,
  type RoomType,
  type WallSegment,
} from "./floorPlan";

export type FloorPlanZoneDraft = {
  id: string;
  label: string;
  polygon: MetricPoint[];
  fixtures?: RoomFixture[];
  declaredType?: RoomType;
};

export type BoundaryOverride = {
  start: MetricPoint;
  end: MetricPoint;
  boundaryKind: "physical" | "virtual";
  thicknessMeters?: number;
  heightMeters?: number;
};

export type FloorLevelDraft = {
  id: string;
  name: string;
  elevationMeters: number;
  heightMeters: number;
  sourceDocumentId?: string;
  scale: FloorLevel["scale"];
  zones: FloorPlanZoneDraft[];
  boundaryOverrides?: BoundaryOverride[];
  defaultWallThicknessMeters?: number;
};

type AtomicBoundary = {
  start: MetricPoint;
  end: MetricPoint;
  roomIds: Set<string>;
  wall?: WallSegment;
};

function copyPoint(point: MetricPoint): MetricPoint {
  return { x: point.x, z: point.z };
}

function comparePoints(first: MetricPoint, second: MetricPoint) {
  return first.x - second.x || first.z - second.z;
}

function canonicalSegment(start: MetricPoint, end: MetricPoint) {
  return comparePoints(start, end) <= 0
    ? { start: copyPoint(start), end: copyPoint(end) }
    : { start: copyPoint(end), end: copyPoint(start) };
}

function quantize(value: number) {
  const rounded = Math.round(value / GEOMETRY_EPSILON) * GEOMETRY_EPSILON;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function pointKey(point: MetricPoint) {
  return `${quantize(point.x)},${quantize(point.z)}`;
}

export function boundaryKey(start: MetricPoint, end: MetricPoint) {
  const canonical = canonicalSegment(start, end);
  return `${pointKey(canonical.start)}|${pointKey(canonical.end)}`;
}

function segmentParameter(point: MetricPoint, start: MetricPoint, end: MetricPoint) {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const lengthSquared = dx * dx + dz * dz;
  if (lengthSquared <= GEOMETRY_EPSILON * GEOMETRY_EPSILON) return 0;
  return ((point.x - start.x) * dx + (point.z - start.z) * dz) / lengthSquared;
}

function pointOnSegment(point: MetricPoint, start: MetricPoint, end: MetricPoint) {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const cross = dx * (point.z - start.z) - dz * (point.x - start.x);
  const length = Math.hypot(dx, dz);
  if (length <= GEOMETRY_EPSILON || Math.abs(cross) > GEOMETRY_EPSILON * Math.max(1, length)) return false;
  const parameter = segmentParameter(point, start, end);
  return parameter >= -GEOMETRY_EPSILON && parameter <= 1 + GEOMETRY_EPSILON;
}

function polygonEdges(polygon: readonly MetricPoint[]) {
  return polygon.map((start, index) => ({ start, end: polygon[(index + 1) % polygon.length] }));
}

function splitSegment(start: MetricPoint, end: MetricPoint, endpoints: readonly MetricPoint[]) {
  const points = endpoints
    .filter((point) => pointOnSegment(point, start, end))
    .map((point) => ({ point, parameter: segmentParameter(point, start, end) }))
    .sort((first, second) => first.parameter - second.parameter)
    .filter((candidate, index, values) => index === 0 || Math.abs(candidate.parameter - values[index - 1].parameter) > GEOMETRY_EPSILON)
    .map(({ point }) => point);
  const segments: { start: MetricPoint; end: MetricPoint }[] = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    if (Math.hypot(points[index + 1].x - points[index].x, points[index + 1].z - points[index].z) > GEOMETRY_EPSILON) {
      segments.push(canonicalSegment(points[index], points[index + 1]));
    }
  }
  return segments;
}

function overrideForBoundary(boundary: AtomicBoundary, overrides: readonly BoundaryOverride[]) {
  return overrides.find((override) =>
    pointOnSegment(boundary.start, override.start, override.end) &&
    pointOnSegment(boundary.end, override.start, override.end),
  );
}

/**
 * Converts non-overlapping room-use zones into the strict wall graph consumed
 * by Object Studio. Exterior boundaries default to physical walls; shared
 * boundaries default to virtual so open-plan zones do not create fake walls.
 * Use boundaryOverrides to mark enclosed shared boundaries such as bathrooms.
 */
export function buildFloorLevelFromZones(draft: FloorLevelDraft): FloorLevel {
  if (draft.zones.length === 0) throw new RangeError("A level draft needs at least one zone.");
  const endpoints = draft.zones.flatMap((zone) => zone.polygon.flatMap(copyPoint));
  const boundaries = new Map<string, AtomicBoundary>();
  const keysByRoom = new Map<string, string[]>();

  for (const zone of draft.zones) {
    if (zone.polygon.length < 3) throw new RangeError(`Zone ${zone.id} needs at least three polygon points.`);
    const roomKeys: string[] = [];
    for (const edge of polygonEdges(zone.polygon)) {
      for (const segment of splitSegment(edge.start, edge.end, endpoints)) {
        const key = boundaryKey(segment.start, segment.end);
        const boundary = boundaries.get(key) ?? {
          start: segment.start,
          end: segment.end,
          roomIds: new Set<string>(),
        };
        boundary.roomIds.add(zone.id);
        boundaries.set(key, boundary);
        if (!roomKeys.includes(key)) roomKeys.push(key);
      }
    }
    keysByRoom.set(zone.id, roomKeys);
  }

  const defaultThickness = draft.defaultWallThicknessMeters ?? 0.14;
  if (!(defaultThickness > 0)) throw new RangeError("defaultWallThicknessMeters must be positive.");
  const orderedBoundaries = [...boundaries.entries()].sort(([first], [second]) => first.localeCompare(second));
  const idByKey = new Map<string, string>();
  const walls = orderedBoundaries.map(([key, boundary], index): WallSegment => {
    const override = overrideForBoundary(boundary, draft.boundaryOverrides ?? []);
    const boundaryKind = override?.boundaryKind ?? (boundary.roomIds.size > 1 ? "virtual" : "physical");
    const wall: WallSegment = {
      id: `${draft.id}-wall-${String(index + 1).padStart(3, "0")}`,
      start: boundary.start,
      end: boundary.end,
      ...(boundaryKind === "virtual" ? { boundaryKind } : {}),
      thicknessMeters: boundaryKind === "virtual" ? 0 : (override?.thicknessMeters ?? defaultThickness),
      ...(override?.heightMeters ? { heightMeters: override.heightMeters } : {}),
    };
    boundary.wall = wall;
    idByKey.set(key, wall.id);
    return wall;
  });

  const rooms: FloorPlanRoom[] = draft.zones.map((zone) => ({
    id: zone.id,
    label: zone.label,
    polygon: zone.polygon.map(copyPoint),
    wallIds: (keysByRoom.get(zone.id) ?? []).map((key) => idByKey.get(key)).filter((id): id is string => Boolean(id)),
    ...(zone.fixtures ? { fixtures: structuredClone(zone.fixtures) } : {}),
    ...(zone.declaredType ? { declaredType: zone.declaredType } : {}),
  }));

  return {
    id: draft.id,
    name: draft.name,
    elevationMeters: draft.elevationMeters,
    heightMeters: draft.heightMeters,
    ...(draft.sourceDocumentId ? { sourceDocumentId: draft.sourceDocumentId } : {}),
    scale: structuredClone(draft.scale),
    rooms,
    walls,
    doors: [],
    windows: [],
  };
}

export function findWallForBoundary(level: FloorLevel, start: MetricPoint, end: MetricPoint) {
  const key = boundaryKey(start, end);
  return level.walls.find((wall) => boundaryKey(wall.start, wall.end) === key);
}
