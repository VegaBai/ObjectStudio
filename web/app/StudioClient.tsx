"use client";

import { ChangeEvent, DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import {
  type AssetRecord,
  type RoomFilter,
  type RoomId,
  ROOMS,
  ROOM_BY_ID,
  filterAssets,
  parseModelCatalog,
} from "./modelCatalog";
import {
  SCENE_DOCUMENT_SCHEMA_VERSION,
  createDefaultRooms,
  parseSceneDocument,
  stringifySceneDocument,
} from "./sceneDocument";

type Vec3 = [number, number, number];
type TransformMode = "translate" | "rotate" | "scale";
type EnvironmentMode = "studio" | "warm" | "night";

type SceneEntity = {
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

type Runtime = {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  orbit: OrbitControls;
  transform: TransformControls;
  transformHelper: THREE.Object3D;
  content: THREE.Group;
  rooms: Map<RoomId, THREE.Group>;
  loader: GLTFLoader;
  templates: Map<string, Promise<THREE.Object3D>>;
  objects: Map<string, THREE.Object3D>;
  ambient: THREE.HemisphereLight;
  key: THREE.DirectionalLight;
  rim: THREE.DirectionalLight;
  resizeObserver: ResizeObserver;
  frame: number;
  dispose: () => void;
};

type RoomView = RoomId | "all";

const ROOM_SIZE = 4;
const ROOM_OFFSETS: Record<RoomId, readonly [number, number]> = {
  "living-room": [-10, -3],
  study: [-5, -3],
  bedroom: [0, -3],
  kitchen: [5, -3],
  dining: [10, -3],
  bathroom: [-10, 3],
  laundry: [-5, 3],
  entryway: [0, 3],
  "kids-room": [5, 3],
  "decor-storage": [10, 3],
};

const ROOM_FLOOR_COLORS = [0xe8d7bb, 0xd7d4b2, 0xf0d7ce, 0xe6c998, 0xd8c5aa] as const;

const fallbackAsset: AssetRecord = {
  id: "pocket-lamp",
  name: "Pocket Lamp",
  description: "90 × 90 × 220 mm · Blender 参数化生成",
  url: "/models/pocket-lamp.glb",
  revision: "1.0.0",
  blueprintUrl: "/models/pocket-lamp-blueprint.svg",
  dimensions: { width: 0.09, depth: 0.09, height: 0.22 },
  category: "lighting",
  tags: ["lamp", "portable", "tabletop", "everyday-object"],
};

const environmentLabels: Record<EnvironmentMode, string> = {
  studio: "摄影棚",
  warm: "暖光",
  night: "夜景",
};

const modeLabels: Record<TransformMode, string> = {
  translate: "移动",
  rotate: "旋转",
  scale: "缩放",
};

function uid(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function cloneEntities(entities: SceneEntity[]) {
  return entities.map((entity) => ({
    ...entity,
    position: [...entity.position] as Vec3,
    rotation: [...entity.rotation] as Vec3,
    scale: [...entity.scale] as Vec3,
  }));
}

function downloadBlob(blob: Blob, filename: string) {
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(href), 500);
}

function radiansToDegrees(value: number) {
  return (value * 180) / Math.PI;
}

function degreesToRadians(value: number) {
  return (value * Math.PI) / 180;
}

function formatMetric(value?: number) {
  if (value === undefined) return "—";
  return `${Math.round(value * 1000)} mm`;
}

function roomOffset(roomId: RoomId) {
  const [x, z] = ROOM_OFFSETS[roomId];
  return new THREE.Vector3(x, 0, z);
}

function findOpenPosition(
  asset: AssetRecord,
  roomId: RoomId,
  entities: readonly SceneEntity[],
  assets: readonly AssetRecord[],
): Vec3 {
  const width = asset.dimensions?.width ?? 0.45;
  const depth = asset.dimensions?.depth ?? 0.45;
  const roomEntities = entities.filter((entity) => entity.roomId === roomId);
  const assetsById = new Map(assets.map((record) => [record.id, record]));
  const candidates: Array<[number, number]> = [];
  const step = 0.42;
  for (let zIndex = -4; zIndex <= 4; zIndex += 1) {
    for (let xIndex = -4; xIndex <= 4; xIndex += 1) {
      candidates.push([xIndex * step, zIndex * step]);
    }
  }
  candidates.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));

  for (const [x, z] of candidates) {
    if (Math.abs(x) + width / 2 > ROOM_SIZE / 2 - 0.12) continue;
    if (Math.abs(z) + depth / 2 > ROOM_SIZE / 2 - 0.12) continue;
    const overlaps = roomEntities.some((entity) => {
      const existing = assetsById.get(entity.assetId);
      const existingWidth = (existing?.dimensions?.width ?? 0.45) * Math.abs(entity.scale[0]);
      const existingDepth = (existing?.dimensions?.depth ?? 0.45) * Math.abs(entity.scale[2]);
      return (
        Math.abs(x - entity.position[0]) < (width + existingWidth) / 2 + 0.08 &&
        Math.abs(z - entity.position[2]) < (depth + existingDepth) / 2 + 0.08
      );
    });
    if (!overlaps) return [x, 0, z];
  }

  const overflowIndex = roomEntities.length;
  return [((overflowIndex % 5) - 2) * 0.72, 0, (Math.floor(overflowIndex / 5) - 2) * 0.72];
}

export function StudioClient() {
  const mountRef = useRef<HTMLDivElement>(null);
  const runtimeRef = useRef<Runtime | null>(null);
  const entitiesRef = useRef<SceneEntity[]>([]);
  const selectedRef = useRef<string | null>(null);
  const undoRef = useRef<SceneEntity[][]>([]);
  const redoRef = useRef<SceneEntity[][]>([]);
  const transformStartRef = useRef<SceneEntity[] | null>(null);
  const localUrlsRef = useRef<string[]>([]);
  const importedCameraRef = useRef<{
    position: Vec3;
    target: Vec3;
    up: Vec3;
    fovDegrees: number;
    near: number;
    far: number;
  } | null>(null);

  const [assets, setAssets] = useState<AssetRecord[]>([fallbackAsset]);
  const [assetQuery, setAssetQuery] = useState("");
  const [roomFilter, setRoomFilter] = useState<RoomFilter>("all");
  const [targetRoom, setTargetRoom] = useState<RoomId>("living-room");
  const [roomView, setRoomView] = useState<RoomView>("living-room");
  const [entities, setEntities] = useState<SceneEntity[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<TransformMode>("translate");
  const [environment, setEnvironment] = useState<EnvironmentMode>("studio");
  const [status, setStatus] = useState("模型库就绪");
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 });

  useEffect(() => {
    entitiesRef.current = entities;
    selectedRef.current = selectedId;
  }, [entities, selectedId]);

  const selected = useMemo(
    () => entities.find((entity) => entity.id === selectedId) ?? null,
    [entities, selectedId],
  );
  const selectedAsset = useMemo(
    () => assets.find((asset) => asset.id === selected?.assetId),
    [assets, selected],
  );
  const filteredAssets = useMemo(
    () => filterAssets(assets, assetQuery, roomFilter),
    [assetQuery, assets, roomFilter],
  );
  const entitiesByRoom = useMemo(
    () =>
      new Map(
        ROOMS.map((room) => [
          room.id,
          entities.filter((entity) => entity.roomId === room.id),
        ]),
      ),
    [entities],
  );

  const pushHistory = useCallback((snapshot: SceneEntity[]) => {
    undoRef.current.push(cloneEntities(snapshot));
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    setHistoryCounts({ undo: undoRef.current.length, redo: 0 });
  }, []);

  const changeEntities = useCallback(
    (recipe: (current: SceneEntity[]) => SceneEntity[]) => {
      const current = cloneEntities(entitiesRef.current);
      const next = recipe(cloneEntities(current));
      pushHistory(current);
      setEntities(next);
    },
    [pushHistory],
  );

  const undo = useCallback(() => {
    const previous = undoRef.current.pop();
    if (!previous) return;
    redoRef.current.push(cloneEntities(entitiesRef.current));
    setEntities(cloneEntities(previous));
    setSelectedId(null);
    setHistoryCounts({ undo: undoRef.current.length, redo: redoRef.current.length });
  }, []);

  const redo = useCallback(() => {
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push(cloneEntities(entitiesRef.current));
    setEntities(cloneEntities(next));
    setSelectedId(null);
    setHistoryCounts({ undo: undoRef.current.length, redo: redoRef.current.length });
  }, []);

  const chooseMode = useCallback((nextMode: TransformMode) => {
    setMode(nextMode);
    runtimeRef.current?.transform.setMode(nextMode);
  }, []);

  const addAsset = useCallback(
    (asset: AssetRecord) => {
      const sameAssetCount = entitiesRef.current.filter((entity) => entity.assetId === asset.id).length;
      const next: SceneEntity = {
        id: uid("object"),
        assetId: asset.id,
        roomId: targetRoom,
        name: `${asset.name} ${sameAssetCount + 1}`,
        position: findOpenPosition(asset, targetRoom, entitiesRef.current, assets),
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        visible: true,
        locked: false,
      };
      changeEntities((current) => [...current, next]);
      setSelectedId(next.id);
      setRoomView(targetRoom);
      setStatus(`已加入 ${asset.name}`);
    },
    [assets, changeEntities, targetRoom],
  );

  const deleteSelected = useCallback(() => {
    const id = selectedRef.current;
    if (!id) return;
    changeEntities((current) => current.filter((entity) => entity.id !== id));
    setSelectedId(null);
    setStatus("对象已移除");
  }, [changeEntities]);

  const duplicateSelected = useCallback(() => {
    const entity = entitiesRef.current.find((item) => item.id === selectedRef.current);
    if (!entity) return;
    const copy: SceneEntity = {
      ...cloneEntities([entity])[0],
      id: uid("object"),
      name: `${entity.name} 副本`,
      position: [entity.position[0] + 0.08, entity.position[1], entity.position[2] + 0.04],
    };
    changeEntities((current) => [...current, copy]);
    setSelectedId(copy.id);
    setStatus("已创建副本");
  }, [changeEntities]);

  const resetCamera = useCallback(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    if (roomView === "all") {
      runtime.camera.position.set(0, 17, 23);
      runtime.orbit.target.set(0, 0.35, 0);
    } else {
      const offset = roomOffset(roomView);
      runtime.camera.position.copy(offset).add(new THREE.Vector3(3.4, 2.8, 3.8));
      runtime.orbit.target.copy(offset).add(new THREE.Vector3(0, 0.55, 0));
    }
    runtime.orbit.update();
  }, [roomView]);

  const exportSceneJson = useCallback(() => {
    const runtime = runtimeRef.current;
    const referencedIds = new Set(entitiesRef.current.map((entity) => entity.assetId));
    const sceneDocument = {
      schemaVersion: SCENE_DOCUMENT_SCHEMA_VERSION,
      name: "Object Studio Scene",
      rooms: createDefaultRooms(),
      assets: assets
        .filter((asset) => referencedIds.has(asset.id))
        .map((asset) => ({ id: asset.id, catalogId: asset.id, revision: asset.revision })),
      entities: cloneEntities(entitiesRef.current),
      environment: { preset: environment, exposure: 0.3 },
      camera: {
        projection: "perspective" as const,
        position: (runtime?.camera.position.toArray() ?? [0.52, 0.36, 0.55]) as Vec3,
        target: (runtime?.orbit.target.toArray() ?? [0, 0.1, 0]) as Vec3,
        up: (runtime?.camera.up.toArray() ?? [0, 1, 0]) as Vec3,
        fovDegrees: runtime?.camera.fov ?? 43,
        near: runtime?.camera.near ?? 0.01,
        far: runtime?.camera.far ?? 100,
      },
      savedAt: new Date().toISOString(),
    };
    downloadBlob(new Blob([stringifySceneDocument(sceneDocument)], { type: "application/json" }), "object-studio.scene.json");
    setStatus("场景 JSON 已保存");
  }, [assets, environment]);

  useEffect(() => {
    fetch("/models/catalog.json")
      .then((response) => {
        if (!response.ok) throw new Error("catalog unavailable");
        return response.json() as Promise<unknown>;
      })
      .then((catalog) => {
        const records = parseModelCatalog(catalog);
        if (!records.length) throw new Error("catalog contains no valid models");
        setAssets(records);
      })
      .catch(() => setAssets([fallbackAsset]));
  }, []);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xb9c2a6);
    scene.fog = new THREE.Fog(0xb9c2a6, 5, 13);

    const camera = new THREE.PerspectiveCamera(43, 1, 0.01, 100);
    camera.position.copy(roomOffset("living-room")).add(new THREE.Vector3(3.4, 2.8, 3.8));

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    mount.replaceChildren(renderer.domElement);

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.07;
    orbit.target.copy(roomOffset("living-room")).add(new THREE.Vector3(0, 0.55, 0));
    orbit.maxPolarAngle = Math.PI * 0.49;
    orbit.minDistance = 0.18;
    orbit.maxDistance = 40;
    orbit.update();

    const ambient = new THREE.HemisphereLight(0xd9e8ff, 0x14100c, 1.75);
    scene.add(ambient);
    const key = new THREE.DirectionalLight(0xffffff, 4.2);
    key.position.set(7, 12, 9);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -30;
    key.shadow.camera.right = 30;
    key.shadow.camera.top = 20;
    key.shadow.camera.bottom = -20;
    key.shadow.camera.far = 60;
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x81a7ff, 2.1);
    rim.position.set(-8, 7, -6);
    scene.add(rim);

    const content = new THREE.Group();
    content.name = "Scene content";
    scene.add(content);

    const rooms = new Map<RoomId, THREE.Group>();
    ROOMS.forEach((room, index) => {
      const roomGroup = new THREE.Group();
      roomGroup.name = `${room.nameEn} room`;
      roomGroup.userData.roomId = room.id;
      roomGroup.position.copy(roomOffset(room.id));
      roomGroup.visible = room.id === "living-room";

      const floorMaterial = new THREE.MeshStandardMaterial({
        color: ROOM_FLOOR_COLORS[index % ROOM_FLOOR_COLORS.length],
        roughness: 0.9,
        metalness: 0,
      });
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_SIZE, ROOM_SIZE), floorMaterial);
      floor.rotation.x = -Math.PI / 2;
      floor.receiveShadow = true;
      floor.name = `${room.nameEn} floor`;
      roomGroup.add(floor);

      const wallMaterial = new THREE.MeshStandardMaterial({
        color: index % 2 === 0 ? 0xf3e7d4 : 0xe8d9d2,
        roughness: 0.95,
      });
      const backWall = new THREE.Mesh(new THREE.BoxGeometry(ROOM_SIZE, 1.25, 0.08), wallMaterial);
      backWall.position.set(0, 0.625, ROOM_SIZE / 2);
      backWall.receiveShadow = true;
      roomGroup.add(backWall);
      const sideWall = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.25, ROOM_SIZE), wallMaterial.clone());
      sideWall.position.set(-ROOM_SIZE / 2, 0.625, 0);
      sideWall.receiveShadow = true;
      roomGroup.add(sideWall);

      const grid = new THREE.GridHelper(ROOM_SIZE, 16, 0xb49a7a, 0xd8c8ae);
      grid.position.y = 0.002;
      (grid.material as THREE.Material).transparent = true;
      (grid.material as THREE.Material).opacity = 0.28;
      roomGroup.add(grid);
      content.add(roomGroup);
      rooms.set(room.id, roomGroup);
    });

    const transform = new TransformControls(camera, renderer.domElement);
    transform.setMode("translate");
    transform.setSize(0.7);
    const transformHelper = transform.getHelper();
    scene.add(transformHelper);

    let transforming = false;
    transform.addEventListener("dragging-changed", (event) => {
      transforming = Boolean((event as unknown as { value: boolean }).value);
      orbit.enabled = !transforming;
    });
    transform.addEventListener("mouseDown", () => {
      transformStartRef.current = cloneEntities(entitiesRef.current);
    });
    transform.addEventListener("objectChange", () => {
      const id = selectedRef.current;
      const object = transform.object;
      if (!id || !object) return;
      setEntities((current) =>
        current.map((entity) =>
          entity.id === id
            ? {
                ...entity,
                position: object.position.toArray() as Vec3,
                rotation: [object.rotation.x, object.rotation.y, object.rotation.z],
                scale: object.scale.toArray() as Vec3,
              }
            : entity,
        ),
      );
    });
    transform.addEventListener("mouseUp", () => {
      if (transformStartRef.current) pushHistory(transformStartRef.current);
      transformStartRef.current = null;
    });

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const onPointerDown = (event: PointerEvent) => {
      if (transforming || event.button !== 0) return;
      const bounds = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - bounds.left) / bounds.width) * 2 - 1;
      pointer.y = -((event.clientY - bounds.top) / bounds.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(content.children, true)[0];
      let object: THREE.Object3D | null = hit?.object ?? null;
      while (object && !object.userData.entityId) object = object.parent;
      setSelectedId(object?.userData.entityId ?? null);
    };
    renderer.domElement.addEventListener("pointerdown", onPointerDown);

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

    let frame = 0;
    const render = () => {
      orbit.update();
      renderer.render(scene, camera);
      frame = requestAnimationFrame(render);
    };
    render();

    const runtime: Runtime = {
      scene,
      camera,
      renderer,
      orbit,
      transform,
      transformHelper,
      content,
      rooms,
      loader: new GLTFLoader(),
      templates: new Map(),
      objects: new Map(),
      ambient,
      key,
      rim,
      resizeObserver,
      frame,
      dispose: () => {
        cancelAnimationFrame(frame);
        resizeObserver.disconnect();
        renderer.domElement.removeEventListener("pointerdown", onPointerDown);
        transform.detach();
        transform.dispose();
        orbit.dispose();
        renderer.dispose();
        scene.traverse((object) => {
          if (object instanceof THREE.Mesh) {
            object.geometry.dispose();
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            materials.forEach((material) => material.dispose());
          }
        });
      },
    };
    runtimeRef.current = runtime;
    return () => {
      runtime.dispose();
      runtimeRef.current = null;
    };
  }, [pushHistory]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    runtime.transform.setMode(mode);
  }, [mode]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    runtime.rooms.forEach((group, roomId) => {
      group.visible = roomView === "all" || roomView === roomId;
    });
    const importedCamera = importedCameraRef.current;
    if (importedCamera) {
      runtime.camera.position.fromArray(importedCamera.position);
      runtime.camera.up.fromArray(importedCamera.up);
      runtime.camera.fov = importedCamera.fovDegrees;
      runtime.camera.near = importedCamera.near;
      runtime.camera.far = importedCamera.far;
      runtime.camera.updateProjectionMatrix();
      runtime.orbit.target.fromArray(importedCamera.target);
      runtime.orbit.update();
      importedCameraRef.current = null;
    } else {
      resetCamera();
    }
  }, [resetCamera, roomView]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    const palettes: Record<EnvironmentMode, { background: number; fog: number; hemi: [number, number, number]; key: [number, number]; rim: [number, number] }> = {
      studio: { background: 0xb9c2a6, fog: 0xb9c2a6, hemi: [0xfff4df, 0x8f765e, 1.65], key: [0xffdfb5, 3.6], rim: [0xb7cfa7, 1.55] },
      warm: { background: 0xe3c6aa, fog: 0xe3c6aa, hemi: [0xffead2, 0x8c5c45, 1.75], key: [0xffc995, 4.1], rim: [0xe6947d, 1.45] },
      night: { background: 0x182033, fog: 0x182033, hemi: [0xb9c8ff, 0x171629, 1.05], key: [0x9fb6ff, 2.8], rim: [0xd49fbc, 2.2] },
    };
    const palette = palettes[environment];
    runtime.scene.background = new THREE.Color(palette.background);
    runtime.scene.fog = new THREE.Fog(palette.fog, roomView === "all" ? 14 : 5, roomView === "all" ? 36 : 13);
    runtime.ambient.color.setHex(palette.hemi[0]);
    runtime.ambient.groundColor.setHex(palette.hemi[1]);
    runtime.ambient.intensity = palette.hemi[2];
    runtime.key.color.setHex(palette.key[0]);
    runtime.key.intensity = palette.key[1];
    runtime.rim.color.setHex(palette.rim[0]);
    runtime.rim.intensity = palette.rim[1];
  }, [environment, roomView]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    let cancelled = false;
    const liveIds = new Set(entities.map((entity) => entity.id));
    runtime.objects.forEach((object, id) => {
      if (!liveIds.has(id)) {
        if (runtime.transform.object === object) runtime.transform.detach();
        object.removeFromParent();
        runtime.objects.delete(id);
      }
    });

    for (const entity of entities) {
      const existing = runtime.objects.get(entity.id);
      if (existing) {
        const room = runtime.rooms.get(entity.roomId);
        if (room && existing.parent !== room) room.add(existing);
        existing.position.fromArray(entity.position);
        existing.rotation.set(...entity.rotation);
        existing.scale.fromArray(entity.scale);
        existing.visible = entity.visible;
        if (entity.id === selectedId && !entity.locked) runtime.transform.attach(existing);
        if (entity.id === selectedId && entity.locked && runtime.transform.object === existing) runtime.transform.detach();
        continue;
      }
      const asset = assets.find((record) => record.id === entity.assetId);
      if (!asset) continue;
      const key = `${asset.id}@${asset.revision}:${asset.url}`;
      let templatePromise = runtime.templates.get(key);
      if (!templatePromise) {
        templatePromise = runtime.loader.loadAsync(asset.url).then((gltf) => gltf.scene);
        runtime.templates.set(key, templatePromise);
      }
      templatePromise
        .then((template) => {
          if (cancelled || runtime.objects.has(entity.id)) return;
          const object = cloneSkinned(template);
          object.name = entity.name;
          object.userData.entityId = entity.id;
          object.traverse((child) => {
            child.userData.entityId = entity.id;
            if (child instanceof THREE.Mesh) {
              child.castShadow = true;
              child.receiveShadow = true;
            }
          });
          object.position.fromArray(entity.position);
          object.rotation.set(...entity.rotation);
          object.scale.fromArray(entity.scale);
          object.visible = entity.visible;
          const room = runtime.rooms.get(entity.roomId);
          if (!room) throw new Error(`Unknown room ${entity.roomId}`);
          room.add(object);
          runtime.objects.set(entity.id, object);
          if (entity.id === selectedRef.current && !entity.locked) runtime.transform.attach(object);
          setStatus(`${asset.name} 已载入`);
        })
        .catch((error: unknown) => {
          console.error(error);
          setStatus(`${asset.name} 载入失败`);
        });
    }
    if (!selectedId) runtime.transform.detach();
    return () => {
      cancelled = true;
    };
  }, [assets, entities, selectedId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches("input, textarea, select")) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        exportSceneJson();
        return;
      }
      if (event.key.toLowerCase() === "w") chooseMode("translate");
      if (event.key.toLowerCase() === "e") chooseMode("rotate");
      if (event.key.toLowerCase() === "r") chooseMode("scale");
      if (event.key === "Delete" || event.key === "Backspace") deleteSelected();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [chooseMode, deleteSelected, exportSceneJson, redo, undo]);

  useEffect(() => {
    const localUrls = localUrlsRef.current;
    return () => localUrls.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const importGlb = useCallback(
    (file: File) => {
      if (!file.name.toLowerCase().endsWith(".glb")) {
        setStatus("请选择 .glb 文件");
        return;
      }
      const url = URL.createObjectURL(file);
      localUrlsRef.current.push(url);
      const asset: AssetRecord = {
        id: uid("local"),
        name: file.name.replace(/\.glb$/i, ""),
        description: `${(file.size / 1024).toFixed(0)} KB · 本地模型`,
        url,
        revision: String(file.lastModified),
        tags: ["local", "glb"],
        local: true,
      };
      setAssets((current) => [...current, asset]);
      addAsset(asset);
    },
    [addAsset],
  );

  const onGlbInput = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) importGlb(file);
    event.target.value = "";
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingFile(false);
    const file = event.dataTransfer.files?.[0];
    if (file) importGlb(file);
  };

  const importSceneJson = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const result = parseSceneDocument(await file.text(), { catalog: assets });
      if (!result.ok || !result.document) {
        throw new Error(result.issues.map((issue) => issue.message).join("; "));
      }
      const document = result.document;
      const references = new Map(document.assets.map((asset) => [asset.id, asset.catalogId]));
      const catalogIds = new Set(assets.map((asset) => asset.id));
      const nextEntities = document.entities.flatMap<SceneEntity>((entity) => {
        const catalogId = references.get(entity.assetId);
        if (!catalogId || !catalogIds.has(catalogId)) return [];
        return [{ ...entity, assetId: catalogId }];
      });
      const missingCount = document.entities.length - nextEntities.length;
      pushHistory(entitiesRef.current);
      setEntities(cloneEntities(nextEntities));
      setEnvironment(document.environment.preset);
      setSelectedId(null);
      setRoomView("all");
      const firstRoom = nextEntities[0]?.roomId ?? "living-room";
      setTargetRoom(firstRoom);
      importedCameraRef.current = document.camera;
      const runtime = runtimeRef.current;
      if (runtime) {
        runtime.camera.position.fromArray(document.camera.position);
        runtime.camera.up.fromArray(document.camera.up);
        runtime.camera.fov = document.camera.fovDegrees;
        runtime.camera.near = document.camera.near;
        runtime.camera.far = document.camera.far;
        runtime.camera.updateProjectionMatrix();
        runtime.orbit.target.fromArray(document.camera.target);
        runtime.orbit.update();
      }
      setStatus(
        missingCount
          ? `场景已载入，${missingCount} 个缺失模型未加入`
          : result.migrated
            ? "旧版场景已迁移并载入"
            : "场景已载入",
      );
    } catch (error) {
      console.error(error);
      setStatus("场景文件无效");
    }
  };

  const exportComposedGlb = async () => {
    const runtime = runtimeRef.current;
    const sceneEntities = cloneEntities(entitiesRef.current);
    if (!runtime || sceneEntities.length === 0) {
      setStatus("场景中还没有模型");
      return;
    }
    setStatus("正在打包场景 GLB…");
    try {
      const group = new THREE.Group();
      group.name = "Object Studio Multi-room Scene";
      const exportRooms = new Map<RoomId, THREE.Group>();
      ROOMS.forEach((room) => {
        const roomGroup = new THREE.Group();
        roomGroup.name = room.nameEn;
        roomGroup.position.copy(roomOffset(room.id));
        group.add(roomGroup);
        exportRooms.set(room.id, roomGroup);
      });

      await Promise.all(
        sceneEntities.map(async (entity) => {
          const asset = assets.find((record) => record.id === entity.assetId);
          if (!asset) throw new Error(`Missing asset ${entity.assetId}`);
          const key = `${asset.id}@${asset.revision}:${asset.url}`;
          let templatePromise = runtime.templates.get(key);
          if (!templatePromise) {
            templatePromise = runtime.loader.loadAsync(asset.url).then((gltf) => gltf.scene);
            runtime.templates.set(key, templatePromise);
          }
          const template = await templatePromise;
          const object = cloneSkinned(template);
          object.name = entity.name;
          object.position.fromArray(entity.position);
          object.rotation.set(...entity.rotation);
          object.scale.fromArray(entity.scale);
          object.visible = entity.visible;
          exportRooms.get(entity.roomId)?.add(object);
        }),
      );

      const exporter = new GLTFExporter();
      const result = await exporter.parseAsync(group, { binary: true, onlyVisible: true });
      if (!(result instanceof ArrayBuffer)) throw new Error("Expected binary GLB output");
      downloadBlob(new Blob([result], { type: "model/gltf-binary" }), "object-studio-scene.glb");
      setStatus("组合场景 GLB 已导出");
    } catch (error) {
      console.error(error);
      setStatus("场景 GLB 导出失败");
    }
  };

  const updateSelected = (field: "position" | "rotation" | "scale", axis: number, rawValue: string) => {
    const value = Number(rawValue);
    if (!Number.isFinite(value) || !selectedId) return;
    changeEntities((current) =>
      current.map((entity) => {
        if (entity.id !== selectedId) return entity;
        const vector = [...entity[field]] as Vec3;
        vector[axis] = field === "rotation" ? degreesToRadians(value) : value;
        return { ...entity, [field]: vector };
      }),
    );
  };

  const toggleSelected = (field: "visible" | "locked") => {
    if (!selectedId) return;
    changeEntities((current) => current.map((entity) => (entity.id === selectedId ? { ...entity, [field]: !entity[field] } : entity)));
  };

  const moveSelectedToRoom = (roomId: RoomId) => {
    if (!selectedId) return;
    changeEntities((current) =>
      current.map((entity) =>
        entity.id === selectedId ? { ...entity, roomId, position: [0, 0, 0] } : entity,
      ),
    );
    setTargetRoom(roomId);
    setRoomView(roomId);
    setStatus(`对象已移到${ROOM_BY_ID[roomId].nameZh}`);
  };

  return (
    <main
      className={`studio-shell${isDraggingFile ? " is-dropping" : ""}`}
      onDragEnter={(event) => {
        event.preventDefault();
        setIsDraggingFile(true);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setIsDraggingFile(false);
      }}
      onDrop={onDrop}
    >
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true">O</div>
          <div>
            <div className="brand-name">Object Studio</div>
            <div className="brand-caption">CODEX → BLENDER → THREE.JS</div>
          </div>
        </div>
        <div className="toolbar" aria-label="场景工具栏">
          <button className="tool-button" onClick={undo} disabled={historyCounts.undo === 0} aria-label="撤销">↶</button>
          <button className="tool-button" onClick={redo} disabled={historyCounts.redo === 0} aria-label="重做">↷</button>
          <span className="toolbar-divider" />
          {(["translate", "rotate", "scale"] as TransformMode[]).map((item, index) => (
            <button key={item} className={`mode-button${mode === item ? " active" : ""}`} onClick={() => chooseMode(item)}>
              <span>{index === 0 ? "✣" : index === 1 ? "↻" : "⤢"}</span>{modeLabels[item]} <kbd>{index === 0 ? "W" : index === 1 ? "E" : "R"}</kbd>
            </button>
          ))}
          <span className="toolbar-divider" />
          <button className="text-button" onClick={duplicateSelected} disabled={!selected}>复制</button>
          <button className="text-button danger" onClick={deleteSelected} disabled={!selected}>删除</button>
        </div>
        <div className="topbar-actions">
          <label className="text-button file-button">载入场景<input type="file" accept="application/json,.json" onChange={importSceneJson} /></label>
          <button className="primary-button" onClick={exportSceneJson}>保存场景</button>
        </div>
      </header>

      <div className="workspace">
        <aside className="sidebar library-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">ASSET LIBRARY</span><h1>模型库</h1></div>
            <span className="count-badge" aria-hidden="true">{filteredAssets.length}</span>
          </div>
          <div className="asset-filters">
            <label className="asset-search">
              <span>搜索模型</span>
              <input
                type="search"
                value={assetQuery}
                onChange={(event) => setAssetQuery(event.target.value)}
                placeholder="名称、标签或分类"
                autoComplete="off"
                aria-describedby="asset-result-count"
              />
            </label>
            <div className="asset-filter-summary">
              <span>按房间筛选</span>
              <output id="asset-result-count" aria-live="polite">
                显示 {filteredAssets.length} / {assets.length}
              </output>
            </div>
            <div className="room-filter-list" role="group" aria-label="按房间筛选模型">
              <button
                type="button"
                className={roomFilter === "all" ? "active" : ""}
                aria-pressed={roomFilter === "all"}
                aria-controls="asset-library-results"
                onClick={() => setRoomFilter("all")}
              >
                全部
              </button>
              {ROOMS.map((room) => (
                <button
                  type="button"
                  key={room.id}
                  className={roomFilter === room.id ? "active" : ""}
                  aria-pressed={roomFilter === room.id}
                  aria-controls="asset-library-results"
                  title={room.nameEn}
                  onClick={() => setRoomFilter(room.id)}
                >
                  {room.nameZh}
                </button>
              ))}
            </div>
          </div>
          <label className="import-card">
            <span className="import-icon">＋</span>
            <span><strong>导入 GLB</strong><small>点击选择或拖入文件</small></span>
            <input type="file" accept=".glb,model/gltf-binary" onChange={onGlbInput} />
          </label>
          <div className="asset-list" id="asset-library-results">
            {filteredAssets.length === 0 ? (
              <div className="asset-empty" role="status">
                <strong>没有匹配的模型</strong>
                <span>尝试更换关键词或房间。</span>
                <button
                  type="button"
                  onClick={() => {
                    setAssetQuery("");
                    setRoomFilter("all");
                  }}
                >
                  清除筛选
                </button>
              </div>
            ) : (
              filteredAssets.map((asset) => {
                const displayName = asset.nameZh ?? asset.name;
                const room = asset.room ? ROOM_BY_ID[asset.room] : undefined;

                return (
                  <article className="asset-card" key={asset.id}>
                    <button className="asset-preview" onClick={() => addAsset(asset)} aria-label={`将 ${displayName} 加入场景`}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- Catalog blueprints are lightweight runtime SVG URLs. */}
                      {asset.blueprintUrl ? <img src={asset.blueprintUrl} alt="" loading="lazy" /> : <span className="local-model-glyph">GLB</span>}
                      <span className="asset-add">＋ 加入</span>
                    </button>
                    <div className="asset-copy">
                      <div className="asset-title-row">
                        <div className="asset-name-group">
                          <strong>{displayName}</strong>
                          {asset.nameZh && <span>{asset.name}</span>}
                        </div>
                        <span className={asset.local ? "local-pill" : "verified-pill"}>{asset.local ? "LOCAL" : "VERIFIED"}</span>
                      </div>
                      <div className="asset-room-row">
                        <span className="asset-room-pill">{room?.nameZh ?? (asset.local ? "本地导入" : "未分类")}</span>
                        {room && <span>{room.nameEn}</span>}
                      </div>
                      <p>{asset.description}</p>
                      <div className="asset-meta"><span>v{asset.revision}</span>{asset.blueprintUrl && <a href={asset.blueprintUrl} target="_blank" rel="noreferrer">查看图纸 ↗</a>}</div>
                    </div>
                  </article>
                );
              })
            )}
          </div>
          <div className="pipeline-note"><span className="live-dot" /><div><strong>生成管线已连接</strong><small>catalog.json 自动同步 Blender 输出</small></div></div>
        </aside>

        <section className="viewport-panel" aria-label="三维场景视口">
          <div ref={mountRef} className="three-viewport" />
          <div className="viewport-topline">
            <div className="scene-crumb"><span>SCENE</span><b>/</b><strong>生活小物场景 01</strong></div>
            <div className="room-stage-controls">
              <label>
                <span>布置房间</span>
                <select
                  value={targetRoom}
                  onChange={(event) => {
                    const roomId = event.target.value as RoomId;
                    setTargetRoom(roomId);
                    setRoomView(roomId);
                  }}
                >
                  {ROOMS.map((room) => <option key={room.id} value={room.id}>{room.nameZh}</option>)}
                </select>
              </label>
              <div className="room-view-toggle" role="group" aria-label="房间视图">
                <button className={roomView === targetRoom ? "active" : ""} onClick={() => setRoomView(targetRoom)}>当前房间</button>
                <button className={roomView === "all" ? "active" : ""} onClick={() => setRoomView("all")}>全屋</button>
              </div>
            </div>
            <div className="environment-switcher" aria-label="灯光环境">
              {(Object.keys(environmentLabels) as EnvironmentMode[]).map((item) => (
                <button key={item} className={environment === item ? "active" : ""} onClick={() => setEnvironment(item)}>{environmentLabels[item]}</button>
              ))}
            </div>
          </div>
          <div className="viewport-bottombar">
            <div className="status-copy"><span className="status-indicator" />{status}</div>
            <div className="viewport-actions">
              <button onClick={resetCamera}>重置视角</button>
              <button onClick={exportComposedGlb}>导出场景 GLB</button>
            </div>
          </div>
          <div className="viewport-hint">拖动旋转 · 滚轮缩放 · 点击选择</div>
        </section>

        <aside className="sidebar inspector-panel">
          <section className="inspector-section outliner-section">
            <div className="section-heading"><div><span className="eyebrow">SCENE GRAPH</span><h2>场景对象</h2></div><span className="count-badge">{entities.length}</span></div>
            <div className="outliner-list">
              {entities.length === 0 && <button className="empty-outliner" onClick={() => addAsset(assets[0])}>从模型库加入第一个物件</button>}
              {ROOMS.map((room) => {
                const roomEntities = entitiesByRoom.get(room.id) ?? [];
                if (!roomEntities.length) return null;
                return (
                  <div className="outliner-room" key={room.id}>
                    <button
                      className={`outliner-room-heading${roomView === room.id ? " active" : ""}`}
                      onClick={() => {
                        setTargetRoom(room.id);
                        setRoomView(room.id);
                      }}
                    >
                      <span>{room.nameZh}</span><small>{roomEntities.length}</small>
                    </button>
                    {roomEntities.map((entity, index) => (
                      <button key={entity.id} className={`outliner-row${selectedId === entity.id ? " selected" : ""}`} onClick={() => setSelectedId(entity.id)}>
                        <span className="object-index">{String(index + 1).padStart(2, "0")}</span><span className="object-icon">◆</span><span className="object-name">{entity.name}</span><span className="object-state">{entity.locked ? "锁" : entity.visible ? "●" : "○"}</span>
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="inspector-section properties-section">
            <div className="section-heading"><div><span className="eyebrow">PROPERTIES</span><h2>属性</h2></div></div>
            {!selected ? (
              <div className="empty-properties"><span>◇</span><p>选择一个场景对象以编辑它的位置、旋转与尺寸。</p></div>
            ) : (
              <div className="property-content">
                <div className="selected-object-title"><span>◆</span><div><strong>{selected.name}</strong><small>{selectedAsset?.name ?? selected.assetId}</small></div></div>
                <label className="object-room-field">
                  <span>所在房间</span>
                  <select value={selected.roomId} onChange={(event) => moveSelectedToRoom(event.target.value as RoomId)}>
                    {ROOMS.map((room) => <option key={room.id} value={room.id}>{room.nameZh} · {room.nameEn}</option>)}
                  </select>
                </label>
                {(["position", "rotation", "scale"] as const).map((field) => (
                  <fieldset className="vector-field" key={field}>
                    <legend>{field === "position" ? "位置 / M" : field === "rotation" ? "旋转 / DEG" : "缩放"}</legend>
                    <div className="vector-inputs">
                      {(["X", "Y", "Z"] as const).map((axis, index) => (
                        <label key={axis} data-axis={axis}>
                          <span>{axis}</span>
                          <input
                            type="number"
                            step={field === "rotation" ? 1 : field === "scale" ? 0.05 : 0.01}
                            value={Number(field === "rotation" ? radiansToDegrees(selected[field][index]).toFixed(1) : selected[field][index].toFixed(3))}
                            onChange={(event) => updateSelected(field, index, event.target.value)}
                          />
                        </label>
                      ))}
                    </div>
                  </fieldset>
                ))}
                <div className="toggle-row"><button className={selected.visible ? "active" : ""} onClick={() => toggleSelected("visible")}>可见</button><button className={selected.locked ? "active" : ""} onClick={() => toggleSelected("locked")}>锁定</button></div>
                {selectedAsset?.dimensions && (
                  <div className="dimension-readout"><span>原始尺寸</span><strong>{formatMetric(selectedAsset.dimensions.width)} × {formatMetric(selectedAsset.dimensions.depth)} × {formatMetric(selectedAsset.dimensions.height)}</strong></div>
                )}
              </div>
            )}
          </section>
        </aside>
      </div>

      {isDraggingFile && <div className="drop-overlay"><div><span>↓</span><strong>松开以导入 GLB</strong><small>模型只保存在当前浏览器会话</small></div></div>}
    </main>
  );
}
