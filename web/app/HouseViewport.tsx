"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { AutoCutawayController } from "./cameraOcclusion";
import type { AssetRecord } from "./modelCatalog";
import { inferRoomType, isPhysicalWall } from "./floorPlan";
import type {
  DoorOpening,
  FloorLevel,
  FloorPlan,
  FloorPlanRoom,
  MetricPoint,
  WallSegment,
  WindowOpening,
} from "./floorPlan";

export type ViewTransformMode = "translate" | "rotate" | "scale";
export type HouseViewScope = "level" | "stacked";

export type ViewFurnitureEntity = {
  id: string;
  assetId: string;
  roomId: string;
  levelId: string;
  name?: string;
  position: [number, number, number];
  rotationY: number;
  scale: [number, number, number];
  layoutLocked?: boolean;
  editLocked?: boolean;
};

export type FurnitureTransformPatch = {
  position: [number, number, number];
  rotationY: number;
  scale: [number, number, number];
  manualSize: boolean;
};

export type HouseViewportHandle = {
  frameHouse: () => void;
  frameRoom: (roomId: string) => void;
  focusEntity: (entityId: string) => void;
  exportGlb: () => Promise<ArrayBuffer>;
};

type HouseViewportProps = {
  plan: FloorPlan;
  levelId: string;
  entities: readonly ViewFurnitureEntity[];
  assets: readonly AssetRecord[];
  selectedId: string | null;
  activeRoomId: string | null;
  viewScope: HouseViewScope;
  transformMode: ViewTransformMode;
  presentationMode: boolean;
  autoCutaway: boolean;
  onSelect: (entityId: string | null) => void;
  onTransformEnd: (entityId: string, patch: FurnitureTransformPatch) => void;
  onDoorVisit: (roomId: string, levelId?: string) => void;
  onStatus: (message: string) => void;
};

type Runtime = {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  orbit: OrbitControls;
  transform: TransformControls;
  transformHelper: THREE.Object3D;
  structureRoot: THREE.Group;
  furnitureRoot: THREE.Group;
  loader: GLTFLoader;
  templates: Map<string, Promise<THREE.Object3D>>;
  objects: Map<string, THREE.Object3D>;
  roomFloors: Map<string, THREE.Mesh>;
  occluders: THREE.Mesh[];
  cutaway: AutoCutawayController | null;
  selectionBox: THREE.BoxHelper;
  resizeObserver: ResizeObserver;
  frame: number;
  activeLevel: FloorLevel | null;
  dispose: () => void;
};

const ROOM_COLORS: Readonly<Record<string, number>> = {
  "living-room": 0xd9a36f,
  study: 0x91a98c,
  bedroom: 0xd79c98,
  kitchen: 0xd5b66f,
  dining: 0xb59172,
  bathroom: 0x87aeba,
  laundry: 0x9ea9bc,
  entryway: 0xc4926e,
  "kids-room": 0xd79eb8,
  "decor-storage": 0xa79d8d,
  hallway: 0xa89f92,
  closet: 0x9e9386,
  balcony: 0x87a58b,
  stairs: 0x8e897f,
  unknown: 0x9c968b,
};

const WALL_COLOR = 0xf2e5d3;
const WALL_ACCENT = 0xd7b895;
const FLOOR_Y_OFFSET = 0.012;

function roomType(level: FloorLevel, room: FloorPlanRoom): string {
  return room.declaredType ?? inferRoomType(level, room.id).type;
}

function pointInPolygon(point: MetricPoint, polygon: readonly MetricPoint[]): boolean {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const a = polygon[index];
    const b = polygon[previous];
    const intersects =
      a.z > point.z !== b.z > point.z &&
      point.x < ((b.x - a.x) * (point.z - a.z)) / (b.z - a.z || Number.EPSILON) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

function createRoomGeometry(room: FloorPlanRoom): THREE.ShapeGeometry {
  const shape = new THREE.Shape();
  room.polygon.forEach((point, index) => {
    const x = point.x;
    const y = -point.z;
    if (index === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  });
  shape.closePath();
  const geometry = new THREE.ShapeGeometry(shape);
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

function wallMetrics(wall: WallSegment) {
  const dx = wall.end.x - wall.start.x;
  const dz = wall.end.z - wall.start.z;
  const length = Math.hypot(dx, dz);
  return {
    dx,
    dz,
    length,
    ux: length > 0 ? dx / length : 1,
    uz: length > 0 ? dz / length : 0,
    rotationY: -Math.atan2(dz, dx),
  };
}

function pointAlongWall(wall: WallSegment, offsetMeters: number): MetricPoint {
  const metrics = wallMetrics(wall);
  return {
    x: wall.start.x + metrics.ux * offsetMeters,
    z: wall.start.z + metrics.uz * offsetMeters,
  };
}

function createWallPiece(
  wall: WallSegment,
  level: FloorLevel,
  startOffset: number,
  endOffset: number,
  bottom: number,
  top: number,
): THREE.Mesh | null {
  const width = endOffset - startOffset;
  const height = top - bottom;
  if (width <= 0.002 || height <= 0.002) return null;
  const metrics = wallMetrics(wall);
  const center = pointAlongWall(wall, (startOffset + endOffset) / 2);
  const material = new THREE.MeshStandardMaterial({
    color: WALL_COLOR,
    roughness: 0.92,
    metalness: 0,
  });
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(width, height, wall.thicknessMeters),
    material,
  );
  mesh.position.set(center.x, level.elevationMeters + bottom + height / 2, center.z);
  mesh.rotation.y = metrics.rotationY;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = `${wall.id} wall segment`;
  Object.assign(mesh.userData, {
    structureKind: "wall",
    structureId: wall.id,
  });
  return mesh;
}

function openingInteriorNormal(
  level: FloorLevel,
  wall: WallSegment,
  door: DoorOpening,
): MetricPoint {
  const metrics = wallMetrics(wall);
  const midpoint = pointAlongWall(wall, door.offsetMeters + door.widthMeters / 2);
  const left = { x: -metrics.uz, z: metrics.ux };
  const right = { x: metrics.uz, z: -metrics.ux };
  const room = level.rooms.find((candidate) => candidate.id === door.opensIntoRoomId);
  if (!room) return left;
  const sampleDistance = Math.max(wall.thicknessMeters, 0.12);
  const leftSample = {
    x: midpoint.x + left.x * sampleDistance,
    z: midpoint.z + left.z * sampleDistance,
  };
  return pointInPolygon(leftSample, room.polygon) ? left : right;
}

function rotatePoint(vector: MetricPoint, radians: number): MetricPoint {
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  return {
    x: vector.x * cosine - vector.z * sine,
    z: vector.x * sine + vector.z * cosine,
  };
}

function createDoor(
  level: FloorLevel,
  wall: WallSegment,
  door: DoorOpening,
): THREE.Group {
  const group = new THREE.Group();
  group.name = `${door.id} inward opening door`;
  const metrics = wallMetrics(wall);
  const hingeOffset = door.hinge === "start"
    ? door.offsetMeters
    : door.offsetMeters + door.widthMeters;
  const hinge = pointAlongWall(wall, hingeOffset);
  const closedDirection = door.hinge === "start"
    ? { x: metrics.ux, z: metrics.uz }
    : { x: -metrics.ux, z: -metrics.uz };
  const interior = openingInteriorNormal(level, wall, door);
  const first = rotatePoint(closedDirection, Math.PI / 2);
  const second = rotatePoint(closedDirection, -Math.PI / 2);
  const openDirection = first.x * interior.x + first.z * interior.z > second.x * interior.x + second.z * interior.z
    ? first
    : second;

  const panelMaterial = new THREE.MeshStandardMaterial({
    color: 0xa66f50,
    roughness: 0.64,
    metalness: 0.03,
  });
  const panel = new THREE.Mesh(
    new THREE.BoxGeometry(door.widthMeters, door.heightMeters, 0.045),
    panelMaterial,
  );
  panel.position.set(
    hinge.x + openDirection.x * door.widthMeters / 2,
    level.elevationMeters + door.heightMeters / 2,
    hinge.z + openDirection.z * door.widthMeters / 2,
  );
  panel.rotation.y = -Math.atan2(openDirection.z, openDirection.x);
  panel.castShadow = true;
  panel.receiveShadow = true;
  group.add(panel);

  const trimMaterial = new THREE.MeshStandardMaterial({
    color: WALL_ACCENT,
    roughness: 0.58,
  });
  const openingCenter = pointAlongWall(wall, door.offsetMeters + door.widthMeters / 2);
  const topTrim = new THREE.Mesh(
    new THREE.BoxGeometry(door.widthMeters + 0.12, 0.07, wall.thicknessMeters + 0.04),
    trimMaterial,
  );
  topTrim.position.set(openingCenter.x, level.elevationMeters + door.heightMeters + 0.035, openingCenter.z);
  topTrim.rotation.y = metrics.rotationY;
  group.add(topTrim);

  const knob = new THREE.Mesh(
    new THREE.SphereGeometry(0.035, 16, 10),
    new THREE.MeshStandardMaterial({ color: 0xe7bd6d, roughness: 0.25, metalness: 0.72 }),
  );
  knob.position.set(
    hinge.x + openDirection.x * door.widthMeters * 0.82 + interior.x * 0.035,
    level.elevationMeters + door.heightMeters * 0.48,
    hinge.z + openDirection.z * door.widthMeters * 0.82 + interior.z * 0.035,
  );
  group.add(knob);

  const arcPoints: THREE.Vector3[] = [];
  const closedAngle = Math.atan2(closedDirection.z, closedDirection.x);
  const openAngle = Math.atan2(openDirection.z, openDirection.x);
  let delta = openAngle - closedAngle;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  for (let index = 0; index <= 16; index += 1) {
    const angle = closedAngle + delta * (index / 16);
    arcPoints.push(new THREE.Vector3(
      hinge.x + Math.cos(angle) * door.widthMeters,
      level.elevationMeters + FLOOR_Y_OFFSET * 1.5,
      hinge.z + Math.sin(angle) * door.widthMeters,
    ));
  }
  const arc = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(arcPoints),
    new THREE.LineBasicMaterial({ color: 0xb7754d, transparent: true, opacity: 0.42 }),
  );
  group.add(arc);

  const targetRoomId = door.connects.find((roomId) => roomId !== null && roomId !== door.opensIntoRoomId)
    ?? door.opensIntoRoomId;
  group.traverse((object) => Object.assign(object.userData, {
    interactionKind: "door",
    doorId: door.id,
    levelId: level.id,
    targetRoomId,
    connects: door.connects,
    opensIntoRoomId: door.opensIntoRoomId,
  }));
  return group;
}

function createWindow(
  level: FloorLevel,
  wall: WallSegment,
  windowOpening: WindowOpening,
): THREE.Group {
  const group = new THREE.Group();
  group.name = `${windowOpening.id} window`;
  const metrics = wallMetrics(wall);
  const center = pointAlongWall(wall, windowOpening.offsetMeters + windowOpening.widthMeters / 2);
  const glass = new THREE.Mesh(
    new THREE.BoxGeometry(
      Math.max(0.05, windowOpening.widthMeters - 0.08),
      Math.max(0.05, windowOpening.heightMeters - 0.08),
      0.018,
    ),
    new THREE.MeshPhysicalMaterial({
      color: 0xaad4dc,
      transparent: true,
      opacity: 0.34,
      transmission: 0.25,
      roughness: 0.16,
      metalness: 0,
    }),
  );
  glass.position.set(
    center.x,
    level.elevationMeters + windowOpening.sillHeightMeters + windowOpening.heightMeters / 2,
    center.z,
  );
  glass.rotation.y = metrics.rotationY;
  group.add(glass);

  const frameMaterial = new THREE.MeshStandardMaterial({ color: 0xf5e7d0, roughness: 0.62 });
  const horizontalGeometry = new THREE.BoxGeometry(
    windowOpening.widthMeters + 0.08,
    0.055,
    wall.thicknessMeters + 0.035,
  );
  for (const y of [
    windowOpening.sillHeightMeters,
    windowOpening.sillHeightMeters + windowOpening.heightMeters,
  ]) {
    const frame = new THREE.Mesh(horizontalGeometry, frameMaterial);
    frame.position.set(center.x, level.elevationMeters + y, center.z);
    frame.rotation.y = metrics.rotationY;
    group.add(frame);
  }
  const verticalGeometry = new THREE.BoxGeometry(
    0.055,
    windowOpening.heightMeters,
    wall.thicknessMeters + 0.035,
  );
  for (const offset of [windowOpening.offsetMeters, windowOpening.offsetMeters + windowOpening.widthMeters]) {
    const edge = pointAlongWall(wall, offset);
    const frame = new THREE.Mesh(verticalGeometry, frameMaterial);
    frame.position.set(
      edge.x,
      level.elevationMeters + windowOpening.sillHeightMeters + windowOpening.heightMeters / 2,
      edge.z,
    );
    frame.rotation.y = metrics.rotationY;
    group.add(frame);
  }
  return group;
}

function addWallWithOpenings(root: THREE.Group, level: FloorLevel, wall: WallSegment): void {
  const wallLength = wallMetrics(wall).length;
  const wallHeight = wall.heightMeters ?? level.heightMeters;
  const doors = level.doors.filter((door) => door.wallId === wall.id);
  const windows = level.windows.filter((windowOpening) => windowOpening.wallId === wall.id);
  const openings = [
    ...doors.map((opening) => ({ kind: "door" as const, opening })),
    ...windows.map((opening) => ({ kind: "window" as const, opening })),
  ].sort((a, b) => a.opening.offsetMeters - b.opening.offsetMeters);

  let cursor = 0;
  for (const entry of openings) {
    const opening = entry.opening;
    const openingStart = Math.max(0, opening.offsetMeters);
    const openingEnd = Math.min(wallLength, opening.offsetMeters + opening.widthMeters);
    const fullPiece = createWallPiece(wall, level, cursor, openingStart, 0, wallHeight);
    if (fullPiece) root.add(fullPiece);

    if (entry.kind === "door") {
      const topPiece = createWallPiece(
        wall,
        level,
        openingStart,
        openingEnd,
        entry.opening.heightMeters,
        wallHeight,
      );
      if (topPiece) root.add(topPiece);
      root.add(createDoor(level, wall, entry.opening));
    } else {
      const bottomPiece = createWallPiece(
        wall,
        level,
        openingStart,
        openingEnd,
        0,
        entry.opening.sillHeightMeters,
      );
      const topPiece = createWallPiece(
        wall,
        level,
        openingStart,
        openingEnd,
        entry.opening.sillHeightMeters + entry.opening.heightMeters,
        wallHeight,
      );
      if (bottomPiece) root.add(bottomPiece);
      if (topPiece) root.add(topPiece);
      root.add(createWindow(level, wall, entry.opening));
    }
    cursor = Math.max(cursor, openingEnd);
  }
  const finalPiece = createWallPiece(wall, level, cursor, wallLength, 0, wallHeight);
  if (finalPiece) root.add(finalPiece);
}

function createLevelStructure(
  level: FloorLevel,
  highlightedRoomId: string | null,
  includeGrid: boolean,
) {
  const root = new THREE.Group();
  root.name = `${level.name} metric structure`;
  const roomFloors = new Map<string, THREE.Mesh>();
  const occluders: THREE.Mesh[] = [];

  for (const room of level.rooms) {
    const material = new THREE.MeshStandardMaterial({
      color: ROOM_COLORS[roomType(level, room)] ?? ROOM_COLORS.unknown,
      roughness: 0.86,
      metalness: 0,
      emissive: highlightedRoomId === room.id ? 0x3d2517 : 0x000000,
      emissiveIntensity: highlightedRoomId === room.id ? 0.22 : 0,
    });
    const floor = new THREE.Mesh(createRoomGeometry(room), material);
    floor.position.y = level.elevationMeters + FLOOR_Y_OFFSET;
    floor.receiveShadow = true;
    floor.name = `${room.label} floor`;
    Object.assign(floor.userData, { roomId: room.id, structureKind: "floor" });
    root.add(floor);
    roomFloors.set(room.id, floor);

    const roof = new THREE.Mesh(
      createRoomGeometry(room),
      new THREE.MeshStandardMaterial({
        color: 0x6f4e38,
        roughness: 0.78,
        side: THREE.DoubleSide,
      }),
    );
    roof.position.y = level.elevationMeters + level.heightMeters;
    roof.name = `${room.label} roof cutaway`;
    Object.assign(roof.userData, {
      structureKind: "roof",
      structureId: `roof-${room.id}`,
      roomIds: [room.id],
    });
    root.add(roof);
    occluders.push(roof);
  }

  for (const wall of level.walls) {
    if (isPhysicalWall(wall)) addWallWithOpenings(root, level, wall);
  }
  root.traverse((object) => {
    if (object instanceof THREE.Mesh && object.userData.structureKind === "wall") {
      occluders.push(object);
    }
  });

  if (includeGrid) {
    const grid = new THREE.GridHelper(80, 160, 0x826b52, 0x40392f);
    grid.position.y = level.elevationMeters;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.2;
    root.add(grid);
  }

  return { root, roomFloors, occluders };
}

function disposeObject(root: THREE.Object3D, disposeMaterials = true): void {
  root.traverse((object) => {
    if (
      !(object instanceof THREE.Mesh) &&
      !(object instanceof THREE.Line) &&
      !(object instanceof THREE.LineSegments)
    ) return;
    object.geometry.dispose();
    if (!disposeMaterials) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    materials.forEach((material) => material.dispose());
  });
}

function clearGroup(group: THREE.Group, dispose = true): void {
  for (const child of [...group.children]) {
    child.removeFromParent();
    if (dispose) disposeObject(child);
  }
}

function frameBounds(runtime: Runtime, bounds: THREE.Box3): void {
  if (bounds.isEmpty()) return;
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const radius = Math.max(size.x, size.z, size.y * 1.7, 2.4);
  runtime.camera.position.set(
    center.x + radius * 0.86,
    center.y + radius * 0.74,
    center.z + radius * 0.98,
  );
  runtime.orbit.target.set(center.x, center.y + Math.min(size.y * 0.12, 0.45), center.z);
  runtime.camera.near = Math.max(0.01, radius / 400);
  runtime.camera.far = Math.max(100, radius * 12);
  runtime.camera.updateProjectionMatrix();
  runtime.orbit.update();
}

function downloadNameSafe(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/gu, "-").replace(/^-|-$/g, "") || "house";
}

export const HouseViewport = forwardRef<HouseViewportHandle, HouseViewportProps>(
  function HouseViewport(
    {
      plan,
      levelId,
      entities,
      assets,
      selectedId,
      activeRoomId,
      viewScope,
      transformMode,
      presentationMode,
      autoCutaway,
      onSelect,
      onTransformEnd,
      onDoorVisit,
      onStatus,
    },
    ref,
  ) {
    const mountRef = useRef<HTMLDivElement>(null);
    const runtimeRef = useRef<Runtime | null>(null);
    const entitiesRef = useRef(entities);
    const assetsRef = useRef(assets);
    const selectedRef = useRef(selectedId);
    const activeRoomRef = useRef(activeRoomId);
    const presentationRef = useRef(presentationMode);
    const cutawayRef = useRef(autoCutaway);
    const transformModeRef = useRef(transformMode);
    const onSelectRef = useRef(onSelect);
    const onTransformEndRef = useRef(onTransformEnd);
    const onDoorVisitRef = useRef(onDoorVisit);
    const onStatusRef = useRef(onStatus);

    useEffect(() => {
      entitiesRef.current = entities;
      assetsRef.current = assets;
      selectedRef.current = selectedId;
      activeRoomRef.current = activeRoomId;
      presentationRef.current = presentationMode;
      cutawayRef.current = autoCutaway;
      transformModeRef.current = transformMode;
      onSelectRef.current = onSelect;
      onTransformEndRef.current = onTransformEnd;
      onDoorVisitRef.current = onDoorVisit;
      onStatusRef.current = onStatus;
    }, [
      activeRoomId,
      assets,
      autoCutaway,
      entities,
      onDoorVisit,
      onSelect,
      onStatus,
      onTransformEnd,
      presentationMode,
      selectedId,
      transformMode,
    ]);

    useImperativeHandle(ref, () => ({
      frameHouse: () => {
        const runtime = runtimeRef.current;
        if (!runtime) return;
        frameBounds(runtime, new THREE.Box3().setFromObject(runtime.structureRoot));
      },
      frameRoom: (roomId: string) => {
        const runtime = runtimeRef.current;
        const roomLevel = plan.levels.find((level) => level.rooms.some((room) => room.id === roomId));
        const room = roomLevel?.rooms.find((candidate) => candidate.id === roomId);
        if (!runtime || !roomLevel || !room) return;
        const bounds = new THREE.Box3();
        for (const point of room.polygon) {
          bounds.expandByPoint(new THREE.Vector3(point.x, roomLevel.elevationMeters, point.z));
          bounds.expandByPoint(new THREE.Vector3(
            point.x,
            roomLevel.elevationMeters + roomLevel.heightMeters,
            point.z,
          ));
        }
        frameBounds(runtime, bounds);
      },
      focusEntity: (entityId: string) => {
        const runtime = runtimeRef.current;
        const object = runtime?.objects.get(entityId);
        if (!runtime || !object) return;
        const bounds = new THREE.Box3().setFromObject(object);
        if (bounds.isEmpty()) return;
        const center = bounds.getCenter(new THREE.Vector3());
        const size = bounds.getSize(new THREE.Vector3());
        const distance = Math.max(size.length() * 1.35, 1.1);
        const direction = runtime.camera.position.clone().sub(runtime.orbit.target).normalize();
        runtime.camera.position.copy(center).add(direction.multiplyScalar(distance));
        runtime.orbit.target.copy(center);
        runtime.orbit.update();
      },
      exportGlb: async () => {
        const runtime = runtimeRef.current;
        if (!runtime) throw new Error("Three.js runtime is not ready");
        runtime.cutaway?.restore();
        const exportRoot = new THREE.Group();
        exportRoot.name = downloadNameSafe(plan.name);
        const completeStructure = new THREE.Group();
        completeStructure.name = "Complete multi-level house structure";
        for (const level of plan.levels) {
          completeStructure.add(createLevelStructure(level, null, false).root);
        }
        exportRoot.add(completeStructure);

        const completeFurniture = new THREE.Group();
        completeFurniture.name = "Complete multi-level furniture layout";
        const assetById = new Map(assets.map((asset) => [asset.id, asset]));
        await Promise.all(entities.map(async (entity) => {
          const asset = assetById.get(entity.assetId);
          if (!asset) return;
          const cacheKey = `${asset.id}@${asset.revision}:${asset.url}`;
          let templatePromise = runtime.templates.get(cacheKey);
          if (!templatePromise) {
            templatePromise = runtime.loader.loadAsync(asset.url).then((gltf) => gltf.scene);
            runtime.templates.set(cacheKey, templatePromise);
          }
          const object = cloneSkinned(await templatePromise);
          object.name = entity.name ?? asset.name;
          object.position.fromArray(entity.position);
          object.rotation.set(0, entity.rotationY, 0);
          object.scale.fromArray(entity.scale);
          completeFurniture.add(object);
        }));
        exportRoot.add(completeFurniture);
        const exporter = new GLTFExporter();
        let result: ArrayBuffer | Record<string, unknown>;
        try {
          result = await exporter.parseAsync(exportRoot, {
            binary: true,
            onlyVisible: false,
          });
        } finally {
          completeStructure.removeFromParent();
          disposeObject(completeStructure);
          runtime.cutaway?.setEnabled(cutawayRef.current).update();
        }
        if (!(result instanceof ArrayBuffer)) throw new Error("Expected binary GLB output");
        return result;
      },
    }), [assets, entities, plan]);

    useEffect(() => {
      const mount = mountRef.current;
      if (!mount) return;

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x171713);
      scene.fog = new THREE.Fog(0x171713, 24, 68);
      const camera = new THREE.PerspectiveCamera(42, 1, 0.01, 220);
      camera.position.set(9, 8, 11);

      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      mount.replaceChildren(renderer.domElement);

      const orbit = new OrbitControls(camera, renderer.domElement);
      orbit.enableDamping = true;
      orbit.dampingFactor = 0.075;
      orbit.maxPolarAngle = Math.PI * 0.495;
      orbit.minDistance = 0.35;
      orbit.maxDistance = 120;
      orbit.target.set(0, 0.7, 0);
      orbit.update();

      scene.add(new THREE.HemisphereLight(0xffedcf, 0x39342d, 2.25));
      const key = new THREE.DirectionalLight(0xffe5bf, 4.3);
      key.position.set(9, 14, 11);
      key.castShadow = true;
      key.shadow.mapSize.set(2048, 2048);
      key.shadow.camera.left = -35;
      key.shadow.camera.right = 35;
      key.shadow.camera.top = 35;
      key.shadow.camera.bottom = -35;
      key.shadow.camera.far = 90;
      scene.add(key);
      const fill = new THREE.DirectionalLight(0x9bb7d1, 1.45);
      fill.position.set(-9, 7, -8);
      scene.add(fill);

      const structureRoot = new THREE.Group();
      structureRoot.name = "Metric house structure";
      const furnitureRoot = new THREE.Group();
      furnitureRoot.name = "Furniture layout";
      scene.add(structureRoot, furnitureRoot);

      const selectionBox = new THREE.BoxHelper(new THREE.Object3D(), 0xff9b66);
      selectionBox.visible = false;
      selectionBox.name = "Selection outline";
      scene.add(selectionBox);

      const transform = new TransformControls(camera, renderer.domElement);
      transform.setSize(0.72);
      transform.setMode(transformModeRef.current);
      const transformHelper = transform.getHelper();
      scene.add(transformHelper);
      let transforming = false;
      transform.addEventListener("dragging-changed", (event) => {
        transforming = Boolean((event as unknown as { value: boolean }).value);
        orbit.enabled = !transforming;
      });
      transform.addEventListener("mouseUp", () => {
        const object = transform.object;
        const entityId = typeof object?.userData.entityId === "string" ? object.userData.entityId : null;
        if (!object || !entityId) return;
        onTransformEndRef.current(entityId, {
          position: object.position.toArray() as [number, number, number],
          rotationY: object.rotation.y,
          scale: object.scale.toArray() as [number, number, number],
          manualSize: transformModeRef.current === "scale",
        });
      });

      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      const resolveHit = (event: PointerEvent) => {
        const bounds = renderer.domElement.getBoundingClientRect();
        pointer.set(
          ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
          -((event.clientY - bounds.top) / bounds.height) * 2 + 1,
        );
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObjects([furnitureRoot, structureRoot], true);
        for (const hit of hits) {
          let object: THREE.Object3D | null = hit.object;
          while (object && object !== scene) {
            if (typeof object.userData.entityId === "string") {
              return { kind: "entity" as const, id: object.userData.entityId };
            }
            if (object.userData.interactionKind === "door") {
              const connects = Array.isArray(object.userData.connects)
                ? object.userData.connects.filter((roomId): roomId is string => typeof roomId === "string")
                : [];
              const currentRoomId = activeRoomRef.current;
              const targetRoomId = connects.find((roomId) => roomId !== currentRoomId)
                ?? (typeof object.userData.opensIntoRoomId === "string" ? object.userData.opensIntoRoomId : null)
                ?? (typeof object.userData.targetRoomId === "string" ? object.userData.targetRoomId : null);
              const doorLevelId = typeof object.userData.levelId === "string"
                ? object.userData.levelId
                : undefined;
              if (targetRoomId) return { kind: "door" as const, id: targetRoomId, levelId: doorLevelId };
            }
            object = object.parent;
          }
        }
        return null;
      };
      let pointerStart: { id: number; x: number; y: number } | null = null;
      const onPointerDown = (event: PointerEvent) => {
        if (event.button !== 0 || transforming) return;
        pointerStart = { id: event.pointerId, x: event.clientX, y: event.clientY };
      };
      const onPointerUp = (event: PointerEvent) => {
        if (!pointerStart || pointerStart.id !== event.pointerId || transforming) {
          pointerStart = null;
          return;
        }
        const distance = Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y);
        pointerStart = null;
        if (distance > 5) return;
        const hit = resolveHit(event);
        if (hit?.kind === "door" && presentationRef.current) {
          onDoorVisitRef.current(hit.id, hit.levelId);
          return;
        }
        if (hit?.kind === "entity") {
          onSelectRef.current(hit.id);
          if (presentationRef.current) {
            const object = runtimeRef.current?.objects.get(hit.id);
            if (object && runtimeRef.current) {
              const bounds = new THREE.Box3().setFromObject(object);
              const center = bounds.getCenter(new THREE.Vector3());
              const size = bounds.getSize(new THREE.Vector3());
              const direction = camera.position.clone().sub(orbit.target).normalize();
              camera.position.copy(center).add(direction.multiplyScalar(Math.max(1, size.length() * 1.45)));
              orbit.target.copy(center);
              orbit.update();
            }
          }
        } else if (!presentationRef.current) {
          onSelectRef.current(null);
        }
      };
      const onPointerMove = (event: PointerEvent) => {
        if (transforming) return;
        const hit = resolveHit(event);
        renderer.domElement.style.cursor = hit?.kind === "door" && presentationRef.current
          ? "pointer"
          : hit?.kind === "entity"
            ? presentationRef.current ? "zoom-in" : "default"
            : "grab";
      };
      const onPointerCancel = () => {
        pointerStart = null;
      };
      renderer.domElement.addEventListener("pointerdown", onPointerDown);
      renderer.domElement.addEventListener("pointerup", onPointerUp);
      renderer.domElement.addEventListener("pointermove", onPointerMove);
      renderer.domElement.addEventListener("pointerleave", onPointerCancel);
      renderer.domElement.addEventListener("pointercancel", onPointerCancel);

      const resize = () => {
        const width = Math.max(1, mount.clientWidth);
        const height = Math.max(1, mount.clientHeight);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        renderer.setSize(width, height, false);
      };
      const resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(mount);
      resize();

      const runtime: Runtime = {
        scene,
        camera,
        renderer,
        orbit,
        transform,
        transformHelper,
        structureRoot,
        furnitureRoot,
        loader: new GLTFLoader(),
        templates: new Map(),
        objects: new Map(),
        roomFloors: new Map(),
        occluders: [],
        cutaway: null,
        selectionBox,
        resizeObserver,
        frame: 0,
        activeLevel: null,
        dispose: () => undefined,
      };
      runtime.dispose = () => {
        cancelAnimationFrame(runtime.frame);
        resizeObserver.disconnect();
        renderer.domElement.removeEventListener("pointerdown", onPointerDown);
        renderer.domElement.removeEventListener("pointerup", onPointerUp);
        renderer.domElement.removeEventListener("pointermove", onPointerMove);
        renderer.domElement.removeEventListener("pointerleave", onPointerCancel);
        renderer.domElement.removeEventListener("pointercancel", onPointerCancel);
        transform.detach();
        transform.dispose();
        orbit.dispose();
        runtime.cutaway?.dispose();
        clearGroup(structureRoot);
        clearGroup(furnitureRoot, false);
        runtime.templates.clear();
        selectionBox.geometry.dispose();
        (selectionBox.material as THREE.Material).dispose();
        renderer.dispose();
      };
      runtime.cutaway = new AutoCutawayController({
        camera,
        target: () => {
          const activeRoom = activeRoomRef.current;
          return activeRoom ? runtime.roomFloors.get(activeRoom) ?? orbit.target : orbit.target;
        },
        structures: () => runtime.occluders,
        enabled: cutawayRef.current,
        wallOpacity: 0,
        roofOpacity: 0,
        targetIndoors: () => activeRoomRef.current !== null,
      });
      const onOrbitChange = () => runtime.cutaway?.update();
      orbit.addEventListener("change", onOrbitChange);
      const originalDispose = runtime.dispose;
      runtime.dispose = () => {
        orbit.removeEventListener("change", onOrbitChange);
        originalDispose();
      };
      runtimeRef.current = runtime;

      const render = () => {
        orbit.update();
        if (selectionBox.visible) selectionBox.update();
        renderer.render(scene, camera);
        runtime.frame = requestAnimationFrame(render);
      };
      render();

      return () => {
        runtime.dispose();
        runtimeRef.current = null;
      };
    }, []);

    useEffect(() => {
      const runtime = runtimeRef.current;
      const level = plan.levels.find((candidate) => candidate.id === levelId) ?? plan.levels[0];
      if (!runtime || !level) return;
      runtime.cutaway?.restore();
      runtime.transform.detach();
      clearGroup(runtime.structureRoot);
      runtime.roomFloors.clear();
      runtime.occluders = [];
      runtime.activeLevel = level;
      const visibleLevels = viewScope === "stacked" ? plan.levels : [level];
      for (const visibleLevel of visibleLevels) {
        const built = createLevelStructure(
          visibleLevel,
          visibleLevel.id === level.id ? activeRoomRef.current : null,
          visibleLevel.id === level.id,
        );
        runtime.structureRoot.add(...built.root.children);
        built.roomFloors.forEach((floor, roomId) => runtime.roomFloors.set(roomId, floor));
        runtime.occluders.push(...built.occluders);
      }
      frameBounds(runtime, new THREE.Box3().setFromObject(runtime.structureRoot));
      runtime.cutaway?.update();
      const roomCount = visibleLevels.reduce((total, visibleLevel) => total + visibleLevel.rooms.length, 0);
      onStatusRef.current(viewScope === "stacked"
        ? `全屋叠层 · ${visibleLevels.length} 层 · ${roomCount} 个空间`
        : `${level.name} · ${level.rooms.length} 个空间 · 米制模型已重建`);
    }, [levelId, plan, viewScope]);

    useEffect(() => {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      runtime.roomFloors.forEach((floor, roomId) => {
        const material = floor.material as THREE.MeshStandardMaterial;
        material.emissive.setHex(activeRoomId === roomId ? 0x3d2517 : 0x000000);
        material.emissiveIntensity = activeRoomId === roomId ? 0.24 : 0;
      });
      runtime.cutaway?.update();
    }, [activeRoomId]);

    useEffect(() => {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      let cancelled = false;
      const visibleEntities = viewScope === "stacked"
        ? entities
        : entities.filter((entity) => entity.levelId === levelId);
      const liveIds = new Set(visibleEntities.map((entity) => entity.id));
      runtime.objects.forEach((object, id) => {
        if (liveIds.has(id)) return;
        if (runtime.transform.object === object) runtime.transform.detach();
        object.removeFromParent();
        runtime.objects.delete(id);
      });

      for (const entity of visibleEntities) {
        const existing = runtime.objects.get(entity.id);
        if (existing) {
          existing.position.fromArray(entity.position);
          existing.rotation.set(0, entity.rotationY, 0);
          existing.scale.fromArray(entity.scale);
          continue;
        }
        const asset = assets.find((candidate) => candidate.id === entity.assetId);
        if (!asset) continue;
        const cacheKey = `${asset.id}@${asset.revision}:${asset.url}`;
        let templatePromise = runtime.templates.get(cacheKey);
        if (!templatePromise) {
          templatePromise = runtime.loader.loadAsync(asset.url).then((gltf) => gltf.scene);
          runtime.templates.set(cacheKey, templatePromise);
        }
        templatePromise
          .then((template) => {
            if (cancelled || runtime.objects.has(entity.id)) return;
            const object = cloneSkinned(template);
            object.name = entity.name ?? asset.name;
            object.userData.entityId = entity.id;
            object.traverse((child) => {
              child.userData.entityId = entity.id;
              if (child instanceof THREE.Mesh) {
                child.castShadow = true;
                child.receiveShadow = true;
              }
            });
            object.position.fromArray(entity.position);
            object.rotation.set(0, entity.rotationY, 0);
            object.scale.fromArray(entity.scale);
            runtime.furnitureRoot.add(object);
            runtime.objects.set(entity.id, object);
            if (selectedRef.current === entity.id && !presentationRef.current) {
              runtime.selectionBox.setFromObject(object);
              runtime.selectionBox.visible = true;
            }
            onStatusRef.current(`${asset.nameZh ?? asset.name} 已载入`);
          })
          .catch(() => onStatusRef.current(`${asset.nameZh ?? asset.name} 模型载入失败`));
      }
      return () => {
        cancelled = true;
      };
    }, [assets, entities, levelId, viewScope]);

    useEffect(() => {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      runtime.transform.setMode(transformMode);
      runtime.transform.enabled = !presentationMode;
      runtime.transformHelper.visible = !presentationMode;
      const entity = entities.find((candidate) => candidate.id === selectedId);
      const object = selectedId ? runtime.objects.get(selectedId) : undefined;
      const positionLocked = entity?.layoutLocked && transformMode === "translate";
      if (object) {
        runtime.selectionBox.setFromObject(object);
        runtime.selectionBox.visible = true;
      } else {
        runtime.selectionBox.visible = false;
      }
      if (!presentationMode && object && !entity?.editLocked && !positionLocked) {
        runtime.transform.attach(object);
      } else {
        runtime.transform.detach();
      }
    }, [entities, presentationMode, selectedId, transformMode]);

    useEffect(() => {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      runtime.cutaway?.setEnabled(autoCutaway).update();
    }, [autoCutaway]);

    return <div className="house-viewport-canvas" ref={mountRef} aria-label="三维户型与家具预览" />;
  },
);
