"use client";

import { ChangeEvent, DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";

type Vec3 = [number, number, number];
type TransformMode = "translate" | "rotate" | "scale";
type EnvironmentMode = "studio" | "warm" | "night";

type AssetRecord = {
  id: string;
  name: string;
  description: string;
  url: string;
  revision: string;
  blueprintUrl?: string;
  dimensions?: { width: number; depth: number; height: number };
  local?: boolean;
};

type SceneEntity = {
  id: string;
  assetId: string;
  name: string;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  visible: boolean;
  locked: boolean;
};

type CatalogResponse = {
  models?: Array<{
    id: string;
    name: string;
    description: string;
    url: string;
    revision?: string;
    version?: string;
    blueprintUrl?: string;
    dimensions?: AssetRecord["dimensions"];
  }>;
};

type Runtime = {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  orbit: OrbitControls;
  transform: TransformControls;
  transformHelper: THREE.Object3D;
  content: THREE.Group;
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

const fallbackAsset: AssetRecord = {
  id: "pocket-lamp",
  name: "Pocket Lamp",
  description: "90 × 90 × 220 mm · Blender 参数化生成",
  url: "/models/pocket-lamp.glb",
  revision: "1.0.0",
  blueprintUrl: "/models/pocket-lamp-blueprint.svg",
  dimensions: { width: 0.09, depth: 0.09, height: 0.22 },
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

export function StudioClient() {
  const mountRef = useRef<HTMLDivElement>(null);
  const runtimeRef = useRef<Runtime | null>(null);
  const entitiesRef = useRef<SceneEntity[]>([]);
  const selectedRef = useRef<string | null>(null);
  const undoRef = useRef<SceneEntity[][]>([]);
  const redoRef = useRef<SceneEntity[][]>([]);
  const transformStartRef = useRef<SceneEntity[] | null>(null);
  const localUrlsRef = useRef<string[]>([]);

  const [assets, setAssets] = useState<AssetRecord[]>([fallbackAsset]);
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
      const index = entitiesRef.current.length;
      const next: SceneEntity = {
        id: uid("object"),
        assetId: asset.id,
        name: `${asset.name} ${sameAssetCount + 1}`,
        position: [((index % 3) - 1) * 0.14, 0, Math.floor(index / 3) * 0.14],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        visible: true,
        locked: false,
      };
      changeEntities((current) => [...current, next]);
      setSelectedId(next.id);
      setStatus(`已加入 ${asset.name}`);
    },
    [changeEntities],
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
    runtime.camera.position.set(0.52, 0.36, 0.55);
    runtime.orbit.target.set(0, 0.1, 0);
    runtime.orbit.update();
  }, []);

  const exportSceneJson = useCallback(() => {
    const sceneDocument = {
      schemaVersion: 1,
      name: "Object Studio Scene",
      environment,
      assets: assets.map(({ id, name, url, revision, dimensions, local }) => ({ id, name, url: local ? null : url, revision, dimensions })),
      entities: entitiesRef.current,
      savedAt: new Date().toISOString(),
    };
    downloadBlob(new Blob([JSON.stringify(sceneDocument, null, 2)], { type: "application/json" }), "object-studio.scene.json");
    setStatus("场景 JSON 已保存");
  }, [assets, environment]);

  useEffect(() => {
    fetch("/models/catalog.json")
      .then((response) => {
        if (!response.ok) throw new Error("catalog unavailable");
        return response.json() as Promise<CatalogResponse>;
      })
      .then((catalog) => {
        const records = (catalog.models ?? []).map<AssetRecord>((model) => ({
          id: model.id,
          name: model.name,
          description: model.description,
          url: model.url,
          revision: model.revision ?? model.version ?? "1.0.0",
          blueprintUrl: model.blueprintUrl,
          dimensions: model.dimensions,
        }));
        if (records.length) setAssets(records);
      })
      .catch(() => setAssets([fallbackAsset]));
  }, []);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0d12);
    scene.fog = new THREE.Fog(0x0b0d12, 1.4, 3.8);

    const camera = new THREE.PerspectiveCamera(43, 1, 0.01, 100);
    camera.position.set(0.52, 0.36, 0.55);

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
    orbit.target.set(0, 0.1, 0);
    orbit.maxPolarAngle = Math.PI * 0.49;
    orbit.minDistance = 0.18;
    orbit.maxDistance = 3.2;
    orbit.update();

    const ambient = new THREE.HemisphereLight(0xd9e8ff, 0x14100c, 1.75);
    scene.add(ambient);
    const key = new THREE.DirectionalLight(0xffffff, 4.2);
    key.position.set(0.45, 0.8, 0.35);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x81a7ff, 2.1);
    rim.position.set(-0.5, 0.35, -0.45);
    scene.add(rim);

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(4, 4),
      new THREE.MeshStandardMaterial({ color: 0x141820, roughness: 0.88, metalness: 0.05 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    floor.name = "Studio floor";
    scene.add(floor);

    const grid = new THREE.GridHelper(2, 40, 0x3b4353, 0x232a36);
    grid.position.y = 0.0004;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.55;
    scene.add(grid);

    const content = new THREE.Group();
    content.name = "Scene content";
    scene.add(content);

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
    const palettes: Record<EnvironmentMode, { background: number; fog: number; hemi: [number, number, number]; key: [number, number]; rim: [number, number] }> = {
      studio: { background: 0x0b0d12, fog: 0x0b0d12, hemi: [0xd9e8ff, 0x14100c, 1.75], key: [0xffffff, 4.2], rim: [0x81a7ff, 2.1] },
      warm: { background: 0x17100d, fog: 0x17100d, hemi: [0xffe4cb, 0x24130b, 1.8], key: [0xffc995, 4.6], rim: [0xff714c, 1.7] },
      night: { background: 0x050812, fog: 0x050812, hemi: [0x9dbaff, 0x03040a, 0.85], key: [0x8aa8ff, 2.8], rim: [0x5b43ff, 3.1] },
    };
    const palette = palettes[environment];
    runtime.scene.background = new THREE.Color(palette.background);
    runtime.scene.fog = new THREE.Fog(palette.fog, 1.4, 3.8);
    runtime.ambient.color.setHex(palette.hemi[0]);
    runtime.ambient.groundColor.setHex(palette.hemi[1]);
    runtime.ambient.intensity = palette.hemi[2];
    runtime.key.color.setHex(palette.key[0]);
    runtime.key.intensity = palette.key[1];
    runtime.rim.color.setHex(palette.rim[0]);
    runtime.rim.intensity = palette.rim[1];
  }, [environment]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    let cancelled = false;
    const liveIds = new Set(entities.map((entity) => entity.id));
    runtime.objects.forEach((object, id) => {
      if (!liveIds.has(id)) {
        if (runtime.transform.object === object) runtime.transform.detach();
        runtime.content.remove(object);
        runtime.objects.delete(id);
      }
    });

    for (const entity of entities) {
      const existing = runtime.objects.get(entity.id);
      if (existing) {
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
          runtime.content.add(object);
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
      const document = JSON.parse(await file.text()) as { schemaVersion?: number; entities?: SceneEntity[]; environment?: EnvironmentMode };
      if (document.schemaVersion !== 1 || !Array.isArray(document.entities)) throw new Error("unsupported scene file");
      pushHistory(entitiesRef.current);
      setEntities(cloneEntities(document.entities));
      setEnvironment(document.environment ?? "studio");
      setSelectedId(null);
      setStatus("场景已载入");
    } catch {
      setStatus("场景文件无效");
    }
  };

  const exportComposedGlb = async () => {
    const runtime = runtimeRef.current;
    if (!runtime || runtime.objects.size === 0) {
      setStatus("场景中还没有模型");
      return;
    }
    setStatus("正在打包场景 GLB…");
    const group = new THREE.Group();
    group.name = "Object Studio Scene";
    runtime.objects.forEach((object) => group.add(object.clone(true)));
    try {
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
            <span className="count-badge">{assets.length}</span>
          </div>
          <label className="import-card">
            <span className="import-icon">＋</span>
            <span><strong>导入 GLB</strong><small>点击选择或拖入文件</small></span>
            <input type="file" accept=".glb,model/gltf-binary" onChange={onGlbInput} />
          </label>
          <div className="asset-list">
            {assets.map((asset) => (
              <article className="asset-card" key={asset.id}>
                <button className="asset-preview" onClick={() => addAsset(asset)} aria-label={`将 ${asset.name} 加入场景`}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- Catalog blueprints are lightweight runtime SVG URLs. */}
                  {asset.blueprintUrl ? <img src={asset.blueprintUrl} alt="" /> : <span className="local-model-glyph">GLB</span>}
                  <span className="asset-add">＋ 加入</span>
                </button>
                <div className="asset-copy">
                  <div className="asset-title-row"><strong>{asset.name}</strong><span className={asset.local ? "local-pill" : "verified-pill"}>{asset.local ? "LOCAL" : "VERIFIED"}</span></div>
                  <p>{asset.description}</p>
                  <div className="asset-meta"><span>v{asset.revision}</span>{asset.blueprintUrl && <a href={asset.blueprintUrl} target="_blank" rel="noreferrer">查看图纸 ↗</a>}</div>
                </div>
              </article>
            ))}
          </div>
          <div className="pipeline-note"><span className="live-dot" /><div><strong>生成管线已连接</strong><small>catalog.json 自动同步 Blender 输出</small></div></div>
        </aside>

        <section className="viewport-panel" aria-label="三维场景视口">
          <div ref={mountRef} className="three-viewport" />
          <div className="viewport-topline">
            <div className="scene-crumb"><span>SCENE</span><b>/</b><strong>生活小物场景 01</strong></div>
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
              {entities.map((entity, index) => (
                <button key={entity.id} className={`outliner-row${selectedId === entity.id ? " selected" : ""}`} onClick={() => setSelectedId(entity.id)}>
                  <span className="object-index">{String(index + 1).padStart(2, "0")}</span><span className="object-icon">◆</span><span className="object-name">{entity.name}</span><span className="object-state">{entity.locked ? "锁" : entity.visible ? "●" : "○"}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="inspector-section properties-section">
            <div className="section-heading"><div><span className="eyebrow">PROPERTIES</span><h2>属性</h2></div></div>
            {!selected ? (
              <div className="empty-properties"><span>◇</span><p>选择一个场景对象以编辑它的位置、旋转与尺寸。</p></div>
            ) : (
              <div className="property-content">
                <div className="selected-object-title"><span>◆</span><div><strong>{selected.name}</strong><small>{selectedAsset?.name ?? selected.assetId}</small></div></div>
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
