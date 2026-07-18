import * as THREE from "three";

/** A serialisable point used by the pure cutaway helpers. */
export type Point3 = readonly [number, number, number];

/** A serialisable axis-aligned bounding box used by the pure cutaway helpers. */
export type AxisAlignedBounds = Readonly<{
  min: Point3;
  max: Point3;
}>;

export type CutawayStructureKind = "wall" | "roof";

export type CutawayCandidate = Readonly<{
  id: string;
  kind: CutawayStructureKind;
  bounds: AxisAlignedBounds;
}>;

export type SegmentAabbIntersection = Readonly<{
  /** Normalised distance along the segment: 0 is the camera, 1 is the sample. */
  entry: number;
  /** Normalised distance at which the segment leaves the bounds. */
  exit: number;
}>;

export type SelectCutawayCandidatesInput = Readonly<{
  camera: Point3;
  samples: readonly Point3[];
  candidates: readonly CutawayCandidate[];
  targetIndoors: boolean;
  cameraAboveTarget: boolean;
  /** Keeps geometry containing the target itself from being treated as an occluder. */
  targetEpsilon?: number;
}>;

const DEFAULT_TARGET_EPSILON = 1e-4;
const DEFAULT_TARGET_PADDING = 0.12;
const DEFAULT_CAMERA_ABOVE_MARGIN = 0.45;

function isFinitePoint(point: Point3) {
  return point.length === 3 && point.every(Number.isFinite);
}

function normalisedBounds(bounds: AxisAlignedBounds): AxisAlignedBounds | null {
  if (!isFinitePoint(bounds.min) || !isFinitePoint(bounds.max)) return null;
  return {
    min: [
      Math.min(bounds.min[0], bounds.max[0]),
      Math.min(bounds.min[1], bounds.max[1]),
      Math.min(bounds.min[2], bounds.max[2]),
    ],
    max: [
      Math.max(bounds.min[0], bounds.max[0]),
      Math.max(bounds.min[1], bounds.max[1]),
      Math.max(bounds.min[2], bounds.max[2]),
    ],
  };
}

/**
 * Intersects a finite camera-to-target segment with an AABB using the slab
 * method. The function is Three.js-free so layout and camera rules can be
 * verified without a WebGL renderer.
 */
export function intersectSegmentAabb(
  origin: Point3,
  target: Point3,
  inputBounds: AxisAlignedBounds,
  epsilon = 1e-9,
): SegmentAabbIntersection | null {
  if (!isFinitePoint(origin) || !isFinitePoint(target)) return null;
  const bounds = normalisedBounds(inputBounds);
  if (!bounds) return null;

  let entry = 0;
  let exit = 1;
  for (let axis = 0; axis < 3; axis += 1) {
    const start = origin[axis];
    const delta = target[axis] - start;
    const min = bounds.min[axis];
    const max = bounds.max[axis];

    if (Math.abs(delta) <= epsilon) {
      if (start < min - epsilon || start > max + epsilon) return null;
      continue;
    }

    let near = (min - start) / delta;
    let far = (max - start) / delta;
    if (near > far) [near, far] = [far, near];
    entry = Math.max(entry, near);
    exit = Math.min(exit, far);
    if (entry > exit + epsilon) return null;
  }

  if (exit < -epsilon || entry > 1 + epsilon) return null;
  return {
    entry: THREE.MathUtils.clamp(entry, 0, 1),
    exit: THREE.MathUtils.clamp(exit, 0, 1),
  };
}

/**
 * Returns the structure ids crossed before at least one target sample. Walls
 * always participate; roofs participate only for an indoor target or a camera
 * above the target. Input ordering is retained and duplicate ids are removed.
 */
export function selectCutawayCandidateIds({
  camera,
  samples,
  candidates,
  targetIndoors,
  cameraAboveTarget,
  targetEpsilon = DEFAULT_TARGET_EPSILON,
}: SelectCutawayCandidatesInput): string[] {
  if (!isFinitePoint(camera) || samples.length === 0) return [];
  const safeEpsilon = Number.isFinite(targetEpsilon)
    ? THREE.MathUtils.clamp(targetEpsilon, 0, 0.25)
    : DEFAULT_TARGET_EPSILON;
  const selected = new Set<string>();

  for (const candidate of candidates) {
    if (!candidate.id || (candidate.kind !== "wall" && candidate.kind !== "roof")) continue;
    if (candidate.kind === "roof" && !targetIndoors && !cameraAboveTarget) continue;

    const blocksSample = samples.some((sample) => {
      if (!isFinitePoint(sample)) return false;
      const intersection = intersectSegmentAabb(camera, sample, candidate.bounds);
      return Boolean(intersection && intersection.entry < 1 - safeEpsilon);
    });
    if (blocksSample) selected.add(candidate.id);
  }

  return [...selected];
}

/** Creates a centre-and-corners sampling set for a target volume. */
export function createAabbSamplePoints(
  inputBounds: AxisAlignedBounds,
  padding = 0,
): Point3[] {
  const bounds = normalisedBounds(inputBounds);
  if (!bounds) return [];
  const safePadding = Number.isFinite(padding) ? Math.max(0, padding) : 0;
  const min: Point3 = [
    bounds.min[0] - safePadding,
    bounds.min[1] - safePadding,
    bounds.min[2] - safePadding,
  ];
  const max: Point3 = [
    bounds.max[0] + safePadding,
    bounds.max[1] + safePadding,
    bounds.max[2] + safePadding,
  ];
  const centre: Point3 = [
    (min[0] + max[0]) / 2,
    (min[1] + max[1]) / 2,
    (min[2] + max[2]) / 2,
  ];
  const samples: Point3[] = [centre];
  for (const x of [min[0], max[0]]) {
    for (const y of [min[1], max[1]]) {
      for (const z of [min[2], max[2]]) samples.push([x, y, z]);
    }
  }

  const seen = new Set<string>();
  return samples.filter((point) => {
    const key = point.join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export type CutawayTarget = THREE.Vector3 | THREE.Box3 | THREE.Object3D;
export type CutawayTargetProvider = CutawayTarget | null | (() => CutawayTarget | null);
export type CutawayStructureProvider =
  | Iterable<THREE.Mesh>
  | (() => Iterable<THREE.Mesh>);

export type AutoCutawayOptions = Readonly<{
  camera: THREE.Camera;
  target: CutawayTargetProvider;
  structures: CutawayStructureProvider;
  enabled?: boolean;
  /** 0 hides crossed walls. Values in (0, 1] use isolated material clones. */
  wallOpacity?: number;
  /** 0 hides crossed roof pieces. Values in (0, 1] use isolated material clones. */
  roofOpacity?: number;
  targetPadding?: number;
  cameraAboveMargin?: number;
  /** Defaults to true because studio targets normally live inside the house. */
  targetIndoors?: boolean | (() => boolean);
  /** Override when structure metadata uses a different tagging convention. */
  getStructureKind?: (mesh: THREE.Mesh) => CutawayStructureKind | null;
}>;

type AppliedMeshState = {
  mesh: THREE.Mesh;
  visible: boolean;
  castShadow: boolean;
  material: THREE.Material | THREE.Material[];
  clones: THREE.Material[];
};

function pointFromVector(vector: THREE.Vector3): Point3 {
  return [vector.x, vector.y, vector.z];
}

function boundsFromBox(box: THREE.Box3): AxisAlignedBounds {
  return {
    min: pointFromVector(box.min),
    max: pointFromVector(box.max),
  };
}

function isEffectivelyVisible(object: THREE.Object3D) {
  let current: THREE.Object3D | null = object;
  while (current) {
    if (!current.visible) return false;
    current = current.parent;
  }
  return true;
}

function structureKindFromMetadata(mesh: THREE.Mesh): CutawayStructureKind | null {
  const value = mesh.userData.structureKind ?? mesh.userData.kind;
  return value === "wall" || value === "roof" ? value : null;
}

function resolveTargetBounds(target: CutawayTarget, padding: number) {
  let bounds: THREE.Box3;
  if (target instanceof THREE.Box3) {
    bounds = target.clone();
  } else if (target instanceof THREE.Vector3) {
    bounds = new THREE.Box3(target.clone(), target.clone());
  } else {
    target.updateWorldMatrix(true, true);
    bounds = new THREE.Box3().setFromObject(target, true);
  }
  if (bounds.isEmpty()) return null;
  if (padding > 0) bounds.expandByScalar(padding);
  return bounds;
}

function meshWorldBounds(mesh: THREE.Mesh) {
  mesh.updateWorldMatrix(true, false);
  const geometry = mesh.geometry;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  if (!geometry.boundingBox || geometry.boundingBox.isEmpty()) return null;
  return geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
}

function cloneMaterialForOpacity(material: THREE.Material, opacity: number) {
  const clone = material.clone();
  clone.transparent = true;
  clone.opacity = Math.min(material.opacity, opacity);
  clone.depthWrite = false;
  clone.needsUpdate = true;
  return clone;
}

/**
 * Runtime-only dollhouse cutaway controller. It never mutates plan or scene
 * document data. Every update restores the previous mesh state before testing
 * the current camera-to-target rays.
 */
export class AutoCutawayController {
  readonly camera: THREE.Camera;

  private readonly targetProvider: CutawayTargetProvider;
  private readonly structureProvider: CutawayStructureProvider;
  private readonly wallOpacity: number;
  private readonly roofOpacity: number;
  private readonly targetPadding: number;
  private readonly cameraAboveMargin: number;
  private readonly targetIndoorsProvider: boolean | (() => boolean);
  private readonly getStructureKind: (mesh: THREE.Mesh) => CutawayStructureKind | null;
  private readonly applied = new Map<THREE.Mesh, AppliedMeshState>();
  private _enabled: boolean;
  private disposed = false;

  constructor(options: AutoCutawayOptions) {
    this.camera = options.camera;
    this.targetProvider = options.target;
    this.structureProvider = options.structures;
    this._enabled = options.enabled ?? true;
    this.wallOpacity = this.normaliseOpacity(options.wallOpacity ?? 0);
    this.roofOpacity = this.normaliseOpacity(options.roofOpacity ?? 0);
    this.targetPadding = Number.isFinite(options.targetPadding)
      ? Math.max(0, options.targetPadding ?? 0)
      : DEFAULT_TARGET_PADDING;
    this.cameraAboveMargin = Number.isFinite(options.cameraAboveMargin)
      ? Math.max(0, options.cameraAboveMargin ?? 0)
      : DEFAULT_CAMERA_ABOVE_MARGIN;
    this.targetIndoorsProvider = options.targetIndoors ?? true;
    this.getStructureKind = options.getStructureKind ?? structureKindFromMetadata;
  }

  get enabled() {
    return this._enabled;
  }

  set enabled(value: boolean) {
    if (this.disposed || this._enabled === Boolean(value)) return;
    this._enabled = Boolean(value);
    if (!this._enabled) this.restore();
  }

  /** Fluent alternative for integrations that prefer methods over setters. */
  setEnabled(value: boolean) {
    this.enabled = value;
    return this;
  }

  /** True while this controller is currently cutting away the given mesh. */
  isCutaway(mesh: THREE.Mesh) {
    return this.applied.has(mesh);
  }

  /**
   * Re-evaluates cutaway meshes and returns the affected wall/roof meshes.
   * Call from OrbitControls `change`, room/focus changes, and camera tweens.
   */
  update(): THREE.Mesh[] {
    this.restore();
    if (this.disposed || !this._enabled) return [];

    const target = typeof this.targetProvider === "function"
      ? this.targetProvider()
      : this.targetProvider;
    if (!target) return [];

    const targetBounds = resolveTargetBounds(target, this.targetPadding);
    if (!targetBounds) return [];
    const cameraPosition = this.camera.getWorldPosition(new THREE.Vector3());
    const samples = createAabbSamplePoints(boundsFromBox(targetBounds));
    const structures = typeof this.structureProvider === "function"
      ? [...this.structureProvider()]
      : [...this.structureProvider];

    const meshById = new Map<string, THREE.Mesh>();
    const candidates: CutawayCandidate[] = [];
    for (const mesh of structures) {
      if (!(mesh instanceof THREE.Mesh) || !isEffectivelyVisible(mesh)) continue;
      const kind = this.getStructureKind(mesh);
      if (!kind) continue;
      const bounds = meshWorldBounds(mesh);
      if (!bounds) continue;
      meshById.set(mesh.uuid, mesh);
      candidates.push({ id: mesh.uuid, kind, bounds: boundsFromBox(bounds) });
    }

    const targetIndoors = typeof this.targetIndoorsProvider === "function"
      ? Boolean(this.targetIndoorsProvider())
      : this.targetIndoorsProvider;
    const selectedIds = selectCutawayCandidateIds({
      camera: pointFromVector(cameraPosition),
      samples,
      candidates,
      targetIndoors,
      cameraAboveTarget: cameraPosition.y > targetBounds.max.y + this.cameraAboveMargin,
    });

    const affected: THREE.Mesh[] = [];
    for (const id of selectedIds) {
      const mesh = meshById.get(id);
      if (!mesh) continue;
      const kind = this.getStructureKind(mesh);
      if (!kind) continue;
      this.apply(mesh, kind === "wall" ? this.wallOpacity : this.roofOpacity);
      affected.push(mesh);
    }
    return affected;
  }

  /** Restores visibility, shadows, and original material references. */
  restore() {
    for (const state of this.applied.values()) {
      state.mesh.visible = state.visible;
      state.mesh.castShadow = state.castShadow;
      state.mesh.material = state.material;
      state.clones.forEach((material) => material.dispose());
    }
    this.applied.clear();
  }

  /** Restores all meshes and makes later updates inert. */
  dispose() {
    if (this.disposed) return;
    this.restore();
    this.disposed = true;
  }

  private apply(mesh: THREE.Mesh, opacity: number) {
    const originalMaterial = mesh.material;
    const state: AppliedMeshState = {
      mesh,
      visible: mesh.visible,
      castShadow: mesh.castShadow,
      material: originalMaterial,
      clones: [],
    };

    mesh.castShadow = false;
    if (opacity <= 0) {
      mesh.visible = false;
    } else {
      const originals = Array.isArray(originalMaterial) ? originalMaterial : [originalMaterial];
      const clones = originals.map((material) => cloneMaterialForOpacity(material, opacity));
      state.clones = clones;
      mesh.material = Array.isArray(originalMaterial) ? clones : clones[0];
    }
    this.applied.set(mesh, state);
  }

  private normaliseOpacity(value: number) {
    return Number.isFinite(value) ? THREE.MathUtils.clamp(value, 0, 1) : 0;
  }
}

export function createAutoCutawayController(options: AutoCutawayOptions) {
  return new AutoCutawayController(options);
}
