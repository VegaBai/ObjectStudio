"use client";

import {
  type ChangeEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  DEMO_FLOOR_PLAN,
  inferAllRoomTypes,
  parseFloorPlan,
  polygonArea,
  type FloorLevel,
  type FloorPlan,
  type FloorPlanRoom,
  type RoomType,
} from "./floorPlan";
import {
  generateHouseLayout,
  inferFurniturePlacement,
  inferFurnitureRole,
  rerollEntity,
  rerollHouse,
  rerollRoom,
  validateLayout,
  type FurnitureEntity,
  type LayoutIssue,
} from "./furniturePlanner";
import {
  filterAssets,
  parseModelCatalog,
  type AssetDimensions,
  type AssetRecord,
  type RoomId,
} from "./modelCatalog";
import {
  HouseViewport,
  type FurnitureTransformPatch,
  type HouseViewScope,
  type HouseViewportHandle,
  type ViewTransformMode,
} from "./HouseViewport";
import { createAssetShortageDocument } from "./assetShortage";

const HOUSE_PROJECT_SCHEMA_VERSION = 3 as const;
const DEFAULT_OPTIONAL_DENSITY = 0.68;

type PlannerPanel = "plan" | "library";

type HouseProjectFile = {
  schemaVersion: typeof HOUSE_PROJECT_SCHEMA_VERSION;
  kind: "object-studio-house";
  plan: FloorPlan;
  furniture: FurnitureEntity[];
  layoutSeed: number;
  savedAt: string;
};

const ROOM_TYPE_LABELS: Readonly<Record<RoomType, string>> = {
  "living-room": "客厅",
  bedroom: "卧室",
  "kids-room": "儿童房",
  kitchen: "厨房",
  dining: "餐厅",
  bathroom: "卫浴",
  laundry: "洗衣房",
  study: "书房",
  entryway: "玄关",
  storage: "储藏",
  closet: "衣帽间",
  hallway: "走廊",
  balcony: "阳台 / 露台",
  utility: "设备间",
  garage: "车库",
  unknown: "待确认",
};

const ROOM_TYPE_OPTIONS = Object.keys(ROOM_TYPE_LABELS) as RoomType[];

const ISSUE_LABELS: Readonly<Record<LayoutIssue["code"], string>> = {
  unknown_level: "家具引用了未知楼层",
  unknown_room: "家具引用了未知房间",
  unknown_asset: "家具模型不在目录中",
  missing_dimensions: "模型缺少真实尺寸",
  outside_room: "家具超出房间边界",
  door_swing_obstruction: "家具进入门扇摆动区",
  door_passage_obstruction: "家具阻挡门口通道",
  window_clearance_violation: "高家具占用了窗下空间",
  furniture_collision: "家具边缘发生穿插",
  missing_parent: "台面小物缺少支撑家具",
  invalid_parent: "支撑关系无效",
  missing_core_role: "房间缺少核心家具",
};

function clonePlan(plan: FloorPlan): FloorPlan {
  return structuredClone(plan);
}

function uid(prefix: string): string {
  const randomId = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  return `${prefix}-${randomId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isVec3(value: unknown): value is [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every(
    (component) => typeof component === "number" && Number.isFinite(component),
  );
}

function readProjectFurniture(value: unknown): FurnitureEntity[] | null {
  if (!Array.isArray(value)) return null;
  const entities: FurnitureEntity[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.levelId !== "string" ||
      typeof item.roomId !== "string" ||
      typeof item.assetId !== "string" ||
      typeof item.semanticRole !== "string" ||
      !["floor", "floor-overlay", "wall", "ceiling", "support"].includes(String(item.placementKind)) ||
      !isVec3(item.position) ||
      !isVec3(item.scale) ||
      typeof item.rotationY !== "number" ||
      typeof item.layoutLocked !== "boolean" ||
      typeof item.manualSize !== "boolean"
    ) {
      return null;
    }
    const customDimensions = isRecord(item.customDimensions) &&
      [item.customDimensions.width, item.customDimensions.depth, item.customDimensions.height].every(
        (dimension) => typeof dimension === "number" && Number.isFinite(dimension) && dimension > 0,
      )
      ? {
          width: item.customDimensions.width as number,
          depth: item.customDimensions.depth as number,
          height: item.customDimensions.height as number,
        }
      : undefined;
    const rawPreferences = isRecord(item.preferences) ? item.preferences : null;
    const preferences = rawPreferences ? {
      ...(typeof rawPreferences.preferredAssetId === "string"
        ? { preferredAssetId: rawPreferences.preferredAssetId }
        : {}),
      ...(Array.isArray(rawPreferences.allowedAssetIds) && rawPreferences.allowedAssetIds.every((id) => typeof id === "string")
        ? { allowedAssetIds: rawPreferences.allowedAssetIds as string[] }
        : {}),
      ...(Array.isArray(rawPreferences.styleVariants) && rawPreferences.styleVariants.every((style) => typeof style === "string")
        ? { styleVariants: rawPreferences.styleVariants as string[] }
        : {}),
      ...(isVec3(rawPreferences.preferredPosition)
        ? { preferredPosition: rawPreferences.preferredPosition }
        : {}),
      ...(typeof rawPreferences.preferredRotationY === "number" && Number.isFinite(rawPreferences.preferredRotationY)
        ? { preferredRotationY: rawPreferences.preferredRotationY }
        : {}),
    } : undefined;
    entities.push({
      id: item.id,
      levelId: item.levelId,
      roomId: item.roomId,
      assetId: item.assetId,
      semanticRole: item.semanticRole,
      placementKind: item.placementKind as FurnitureEntity["placementKind"],
      parentEntityId: typeof item.parentEntityId === "string" ? item.parentEntityId : null,
      position: [...item.position],
      rotationY: item.rotationY,
      scale: [...item.scale],
      layoutLocked: item.layoutLocked,
      manualSize: item.manualSize,
      ...(customDimensions ? { customDimensions } : {}),
      ...(preferences ? { preferences } : {}),
    });
  }
  return entities;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function safeFileName(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/gu, "-")
    .replace(/^-|-$/g, "") || "object-studio-house";
}

function catalogRoomForType(type: RoomType): RoomId {
  const direct: Partial<Record<RoomType, RoomId>> = {
    "living-room": "living-room",
    bedroom: "bedroom",
    "kids-room": "kids-room",
    kitchen: "kitchen",
    dining: "dining",
    bathroom: "bathroom",
    laundry: "laundry",
    study: "study",
    entryway: "entryway",
    storage: "decor-storage",
    closet: "decor-storage",
    hallway: "entryway",
    balcony: "decor-storage",
    utility: "laundry",
    garage: "decor-storage",
    unknown: "decor-storage",
  };
  return direct[type] ?? "decor-storage";
}

function worldDimensions(entity: FurnitureEntity, asset?: AssetRecord): AssetDimensions | null {
  if (entity.customDimensions) return entity.customDimensions;
  if (!asset?.dimensions) return null;
  return {
    width: asset.dimensions.width * entity.scale[0],
    depth: asset.dimensions.depth * entity.scale[2],
    height: asset.dimensions.height * entity.scale[1],
  };
}

function formatMeters(value: number): string {
  return `${value.toFixed(value >= 10 ? 1 : 2)} m`;
}

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function roomTypeFor(level: FloorLevel, room: FloorPlanRoom): RoomType {
  return room.declaredType ?? inferAllRoomTypes(level)[room.id]?.type ?? "unknown";
}

function nextSeed(seed: number): number {
  return seed >= 999_999 ? 1 : seed + 1;
}

export function HousePlannerClient() {
  const viewportRef = useRef<HouseViewportHandle>(null);
  const planRef = useRef<FloorPlan>(DEMO_FLOOR_PLAN);
  const initialisedLayoutRef = useRef(false);
  const initialLayoutSeedRef = useRef(2401);
  const [plan, setPlan] = useState<FloorPlan>(() => clonePlan(DEMO_FLOOR_PLAN));
  const [assets, setAssets] = useState<AssetRecord[]>([]);
  const [entities, setEntities] = useState<FurnitureEntity[]>([]);
  const [layoutSeed, setLayoutSeed] = useState(2401);
  const [activeLevelId, setActiveLevelId] = useState(DEMO_FLOOR_PLAN.levels[0].id);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(
    DEMO_FLOOR_PLAN.levels[0].rooms[0]?.id ?? null,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panel, setPanel] = useState<PlannerPanel>("plan");
  const [assetQuery, setAssetQuery] = useState("");
  const [transformMode, setTransformMode] = useState<ViewTransformMode>("translate");
  const [viewScope, setViewScope] = useState<HouseViewScope>("level");
  const [presentationMode, setPresentationMode] = useState(false);
  const [autoCutaway, setAutoCutaway] = useState(true);
  const [status, setStatus] = useState("正在读取 Blender 5.2 家具目录…");

  useEffect(() => {
    planRef.current = plan;
  }, [plan]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const [catalogResponse, privateProjectResponse] = await Promise.all([
          fetch("/models/catalog.json", { signal: controller.signal }),
          fetch("/private-plans/default.objectstudio-house.json", { signal: controller.signal })
            .then((response) => response.ok ? response : null)
            .catch((error: unknown) => {
              if ((error as { name?: string }).name === "AbortError") throw error;
              return null;
            }),
        ]);

        let startupPlan = planRef.current;
        let startupFurniture: FurnitureEntity[] | null = null;
        let startupSeed = initialLayoutSeedRef.current;
        let loadedPrivateProject = false;
        if (privateProjectResponse) {
          const value: unknown = await privateProjectResponse.json();
          const project = isRecord(value) && value.kind === "object-studio-house" ? value : null;
          const parsed = parseFloorPlan(project?.plan ?? value);
          if (parsed.ok && parsed.plan) {
            startupPlan = parsed.plan;
            startupFurniture = project ? readProjectFurniture(project.furniture) : null;
            startupSeed = project && typeof project.layoutSeed === "number"
              ? project.layoutSeed
              : initialLayoutSeedRef.current;
            loadedPrivateProject = true;
            planRef.current = startupPlan;
            initialLayoutSeedRef.current = startupSeed;
            setPlan(startupPlan);
            setLayoutSeed(startupSeed);
            setActiveLevelId(startupPlan.levels[0].id);
            setActiveRoomId(startupPlan.levels[0].rooms[0]?.id ?? null);
            setSelectedId(null);
            setViewScope("stacked");
          }
        }

        if (!catalogResponse.ok) throw new Error("catalog unavailable");
        const records = parseModelCatalog(await catalogResponse.json() as unknown);
        if (records.length === 0) throw new Error("catalog contains no valid assets");
        setAssets(records);
        if (!initialisedLayoutRef.current) {
          initialisedLayoutRef.current = true;
          setEntities(startupFurniture ?? generateHouseLayout(startupPlan, records, {
            seed: startupSeed,
            optionalDensity: DEFAULT_OPTIONAL_DENSITY,
          }));
        }
        setStatus(loadedPrivateProject
          ? `私密默认户型与 ${records.length} 个 Blender 5.2 模型已载入`
          : `${records.length} 个 Blender 5.2 模型已连接，约束布局已生成`);
      } catch (error: unknown) {
        if ((error as { name?: string }).name === "AbortError") return;
        setStatus("模型目录读取失败；户型结构仍可预览");
      }
    })();
    return () => controller.abort();
  }, []);

  const activeLevel = useMemo(
    () => plan.levels.find((level) => level.id === activeLevelId) ?? plan.levels[0],
    [activeLevelId, plan.levels],
  );
  const roomInferences = useMemo(
    () => activeLevel ? inferAllRoomTypes(activeLevel) : {},
    [activeLevel],
  );
  const activeRoom = useMemo(
    () => activeLevel?.rooms.find((room) => room.id === activeRoomId) ?? null,
    [activeLevel, activeRoomId],
  );
  const activeRoomType = activeLevel && activeRoom
    ? roomTypeFor(activeLevel, activeRoom)
    : "unknown";
  const selected = useMemo(
    () => entities.find((entity) => entity.id === selectedId) ?? null,
    [entities, selectedId],
  );
  const selectedAsset = useMemo(
    () => assets.find((asset) => asset.id === selected?.assetId),
    [assets, selected?.assetId],
  );
  const selectedDimensions = selected ? worldDimensions(selected, selectedAsset) : null;
  const validation = useMemo(
    () => validateLayout(plan, assets, entities, { optionalDensity: DEFAULT_OPTIONAL_DENSITY }),
    [assets, entities, plan],
  );
  const shortageDocument = useMemo(
    () => createAssetShortageDocument(validation.issues),
    [validation.issues],
  );
  const activeRoomEntities = useMemo(
    () => entities.filter(
      (entity) => entity.levelId === activeLevelId && entity.roomId === activeRoomId,
    ),
    [activeLevelId, activeRoomId, entities],
  );
  const activeRoomIssues = useMemo(
    () => validation.issues.filter(
      (issue) => !activeRoomId || issue.roomId === activeRoomId ||
        issue.entityIds?.some((id) => activeRoomEntities.some((entity) => entity.id === id)),
    ),
    [activeRoomEntities, activeRoomId, validation.issues],
  );
  const selectedIssues = useMemo(
    () => selected
      ? validation.issues.filter((issue) => issue.entityIds?.includes(selected.id))
      : [],
    [selected, validation.issues],
  );
  const totalArea = useMemo(
    () => plan.levels.reduce(
      (total, level) => total + level.rooms.reduce((sum, room) => sum + polygonArea(room.polygon), 0),
      0,
    ),
    [plan.levels],
  );
  const modelRoom = catalogRoomForType(activeRoomType);
  const filteredAssets = useMemo(
    () => filterAssets(assets, assetQuery, modelRoom)
      .filter((asset) => asset.dimensions && inferFurniturePlacement(asset) !== "support")
      .slice(0, 80),
    [assetQuery, assets, modelRoom],
  );
  const compatibleAssets = useMemo(() => {
    if (!selected) return [];
    return assets.filter(
      (asset) => asset.dimensions && inferFurnitureRole(asset) === selected.semanticRole,
    );
  }, [assets, selected]);
  const compatibleStyles = useMemo(
    () => [...new Set(compatibleAssets.map((asset) => asset.styleVariant).filter(Boolean))] as string[],
    [compatibleAssets],
  );

  const selectRoom = useCallback((roomId: string, requestedLevelId?: string) => {
    const roomLevel = planRef.current.levels.find(
      (level) => level.id === requestedLevelId && level.rooms.some((room) => room.id === roomId),
    ) ?? planRef.current.levels.find((level) => level.rooms.some((room) => room.id === roomId));
    if (roomLevel) setActiveLevelId(roomLevel.id);
    setActiveRoomId(roomId);
    setSelectedId(null);
    viewportRef.current?.frameRoom(roomId);
  }, []);

  const selectViewportEntity = useCallback((entityId: string | null) => {
    setSelectedId(entityId);
    if (!entityId) return;
    const entity = entities.find((candidate) => candidate.id === entityId);
    if (!entity) return;
    setActiveLevelId(entity.levelId);
    setActiveRoomId(entity.roomId);
  }, [entities]);

  const changeViewScope = useCallback((next: HouseViewScope) => {
    setViewScope(next);
    setStatus(next === "stacked"
      ? "全屋叠层视图：所有楼层按真实 elevation 叠放，并继续自动隐藏挡镜墙与屋顶"
      : "当前层视图：保留单层家具编辑与米制约束检查");
  }, []);

  const chooseLevel = useCallback((levelId: string) => {
    const level = planRef.current.levels.find((candidate) => candidate.id === levelId);
    setActiveLevelId(levelId);
    setActiveRoomId(level?.rooms[0]?.id ?? null);
    setSelectedId(null);
  }, []);

  const rerollWholeHouse = useCallback(() => {
    if (assets.length === 0) return;
    const seed = nextSeed(layoutSeed);
    setLayoutSeed(seed);
    setEntities((current) => rerollHouse(plan, assets, current, {
      seed,
      optionalDensity: DEFAULT_OPTIONAL_DENSITY,
    }));
    setStatus("全屋已换一版；锁定家具与手动尺寸均已保留");
  }, [assets, layoutSeed, plan]);

  const rerollActiveRoom = useCallback(() => {
    if (!activeRoomId || assets.length === 0) return;
    const seed = nextSeed(layoutSeed);
    setLayoutSeed(seed);
    setEntities((current) => rerollRoom(plan, assets, current, activeLevelId, activeRoomId, {
      seed,
      optionalDensity: DEFAULT_OPTIONAL_DENSITY,
    }));
    setStatus(`${activeRoom?.label ?? "当前房间"}已换版；其他房间保持不变`);
  }, [activeLevelId, activeRoom?.label, activeRoomId, assets, layoutSeed, plan]);

  const rerollSelected = useCallback(() => {
    if (!selected || assets.length === 0) return;
    if (selected.layoutLocked) {
      setStatus("该家具已锁定位置，先解锁才能重新放置");
      return;
    }
    const seed = nextSeed(layoutSeed);
    setLayoutSeed(seed);
    setEntities((current) => rerollEntity(plan, assets, current, selected.id, { seed }));
    setStatus(selected.manualSize
      ? "已保留手动尺寸、缩放与位置，仅尝试新的朝向"
      : "已为该家具选择新的合理位置 / 款式");
  }, [assets, layoutSeed, plan, selected]);

  const handleTransformEnd = useCallback((entityId: string, patch: FurnitureTransformPatch) => {
    setEntities((current) => current.map((entity) => {
      if (entity.id !== entityId) return entity;
      const asset = assets.find((candidate) => candidate.id === entity.assetId);
      const nextManualSize = entity.manualSize || patch.manualSize;
      const customDimensions = nextManualSize && asset?.dimensions
        ? {
            width: asset.dimensions.width * patch.scale[0],
            depth: asset.dimensions.depth * patch.scale[2],
            height: asset.dimensions.height * patch.scale[1],
          }
        : entity.customDimensions;
      return {
        ...entity,
        position: patch.position,
        rotationY: patch.rotationY,
        scale: patch.scale,
        manualSize: nextManualSize,
        ...(customDimensions ? { customDimensions } : {}),
      };
    }));
    setStatus(patch.manualSize
      ? "自定义尺寸已记录；后续随机换版只会改变朝向"
      : "家具变换已更新，约束检查已重新运行");
  }, [assets]);

  const updateSelected = useCallback((recipe: (entity: FurnitureEntity) => FurnitureEntity) => {
    if (!selectedId) return;
    setEntities((current) => current.map((entity) => entity.id === selectedId ? recipe(entity) : entity));
  }, [selectedId]);

  const updateDimension = useCallback((axis: keyof AssetDimensions, rawValue: string) => {
    if (!selected || !selectedAsset?.dimensions) return;
    const value = Number(rawValue);
    if (!Number.isFinite(value) || value <= 0.02) return;
    const currentDimensions = worldDimensions(selected, selectedAsset) ?? selectedAsset.dimensions;
    const dimensions = { ...currentDimensions, [axis]: value };
    const scale: [number, number, number] = [
      dimensions.width / selectedAsset.dimensions.width,
      dimensions.height / selectedAsset.dimensions.height,
      dimensions.depth / selectedAsset.dimensions.depth,
    ];
    updateSelected((entity) => ({
      ...entity,
      scale,
      customDimensions: dimensions,
      manualSize: true,
    }));
    setStatus("自定义长宽高已锁入换版规则");
  }, [selected, selectedAsset, updateSelected]);

  const updatePosition = useCallback((axis: 0 | 1 | 2, rawValue: string) => {
    const value = Number(rawValue);
    if (!Number.isFinite(value)) return;
    updateSelected((entity) => {
      const position: [number, number, number] = [...entity.position];
      position[axis] = value;
      return { ...entity, position };
    });
  }, [updateSelected]);

  const updateRotation = useCallback((rawValue: string) => {
    const degrees = Number(rawValue);
    if (!Number.isFinite(degrees)) return;
    updateSelected((entity) => ({ ...entity, rotationY: degrees * Math.PI / 180 }));
  }, [updateSelected]);

  const changeSelectedModel = useCallback((assetId: string) => {
    const asset = assets.find((candidate) => candidate.id === assetId);
    if (!selected || !asset?.dimensions) return;
    const dimensions = worldDimensions(selected, selectedAsset);
    const scale: [number, number, number] = selected.manualSize && dimensions
      ? [
          dimensions.width / asset.dimensions.width,
          dimensions.height / asset.dimensions.height,
          dimensions.depth / asset.dimensions.depth,
        ]
      : [1, 1, 1];
    updateSelected((entity) => ({
      ...entity,
      assetId: asset.id,
      semanticRole: inferFurnitureRole(asset),
      placementKind: inferFurniturePlacement(asset),
      scale,
      preferences: { ...entity.preferences, preferredAssetId: asset.id },
    }));
    setStatus(`已指定模型：${asset.nameZh ?? asset.name}`);
  }, [assets, selected, selectedAsset, updateSelected]);

  const changeSelectedStyle = useCallback((styleVariant: string) => {
    if (!selected) return;
    const seed = nextSeed(layoutSeed);
    setLayoutSeed(seed);
    setEntities((current) => {
      const withPreference = current.map((entity) => entity.id === selected.id
        ? {
            ...entity,
            preferences: {
              ...entity.preferences,
              ...(styleVariant ? { styleVariants: [styleVariant] } : { styleVariants: undefined }),
              preferredAssetId: undefined,
            },
          }
        : entity);
      return rerollEntity(plan, assets, withPreference, selected.id, { seed });
    });
    setStatus(styleVariant ? `已按 ${styleVariant} 款式重新推荐` : "已取消款式限制");
  }, [assets, layoutSeed, plan, selected]);

  const addSpecificAsset = useCallback((asset: AssetRecord) => {
    if (!activeLevel || !activeRoom || !asset.dimensions) return;
    const placementKind = inferFurniturePlacement(asset);
    if (placementKind === "support") {
      setStatus("该模型需要桌面 / 柜体支撑，请先选中对应组合中的主体家具");
      return;
    }
    const center = activeRoom.polygon.reduce(
      (sum, point) => ({ x: sum.x + point.x / activeRoom.polygon.length, z: sum.z + point.z / activeRoom.polygon.length }),
      { x: 0, z: 0 },
    );
    const entity: FurnitureEntity = {
      id: uid("furniture"),
      levelId: activeLevel.id,
      roomId: activeRoom.id,
      assetId: asset.id,
      semanticRole: inferFurnitureRole(asset),
      placementKind,
      parentEntityId: null,
      position: [center.x, activeLevel.elevationMeters, center.z],
      rotationY: 0,
      scale: [1, 1, 1],
      layoutLocked: false,
      manualSize: false,
      preferences: { preferredAssetId: asset.id },
    };
    const seed = nextSeed(layoutSeed);
    setLayoutSeed(seed);
    setEntities((current) => rerollEntity(plan, assets, [...current, entity], entity.id, { seed }));
    setSelectedId(entity.id);
    setStatus(`已按门窗与碰撞约束加入 ${asset.nameZh ?? asset.name}`);
  }, [activeLevel, activeRoom, assets, layoutSeed, plan]);

  const deleteSelected = useCallback(() => {
    if (!selectedId) return;
    setEntities((current) => current.filter(
      (entity) => entity.id !== selectedId && entity.parentEntityId !== selectedId,
    ));
    setSelectedId(null);
    setStatus("家具及其支撑小物已移除");
  }, [selectedId]);

  const overrideRoomType = useCallback((type: RoomType) => {
    if (!activeRoomId) return;
    setPlan((current) => ({
      ...current,
      levels: current.levels.map((level) => level.id !== activeLevelId
        ? level
        : {
            ...level,
            rooms: level.rooms.map((room) => room.id === activeRoomId
              ? { ...room, declaredType: type }
              : room),
          }),
    }));
    setStatus(`房间类型已指定为${ROOM_TYPE_LABELS[type]}；下次换版将使用对应模板`);
  }, [activeLevelId, activeRoomId]);

  const saveProject = useCallback(() => {
    const project: HouseProjectFile = {
      schemaVersion: HOUSE_PROJECT_SCHEMA_VERSION,
      kind: "object-studio-house",
      plan,
      furniture: entities,
      layoutSeed,
      savedAt: new Date().toISOString(),
    };
    downloadBlob(
      new Blob([JSON.stringify(project, null, 2)], { type: "application/json" }),
      `${safeFileName(plan.name)}.objectstudio-house.json`,
    );
    setStatus("户型、家具、锁定状态和手动尺寸已保存");
  }, [entities, layoutSeed, plan]);

  const exportAssetShortage = useCallback(() => {
    if (!shortageDocument) return;
    downloadBlob(
      new Blob([JSON.stringify(shortageDocument, null, 2)], { type: "application/json" }),
      "object-studio.asset-shortage.json",
    );
    setStatus("已导出去身份化补货单；可交给 Blender 5.2 补货管线生成同风格 GLB");
  }, [shortageDocument]);

  const importProject = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const value: unknown = JSON.parse(await file.text());
      const project = isRecord(value) && value.kind === "object-studio-house" ? value : null;
      const parsed = parseFloorPlan(project?.plan ?? value);
      if (!parsed.ok || !parsed.plan) {
        const firstIssue = parsed.issues[0]?.message ?? "户型格式无效";
        throw new Error(firstIssue);
      }
      const importedEntities = project ? readProjectFurniture(project.furniture) : null;
      if (project && !importedEntities) throw new Error("项目中的家具数据无效");
      const seed = project && typeof project.layoutSeed === "number" ? project.layoutSeed : 2401;
      const nextEntities = importedEntities ?? (assets.length > 0
        ? generateHouseLayout(parsed.plan, assets, { seed, optionalDensity: DEFAULT_OPTIONAL_DENSITY })
        : []);
      initialisedLayoutRef.current = true;
      setPlan(parsed.plan);
      setEntities(nextEntities);
      setLayoutSeed(seed);
      setActiveLevelId(parsed.plan.levels[0].id);
      setActiveRoomId(parsed.plan.levels[0].rooms[0]?.id ?? null);
      setSelectedId(null);
      setStatus(`已载入 ${parsed.plan.name}；比例、门窗和家具状态已校验`);
    } catch (error: unknown) {
      setStatus(`载入失败：${error instanceof Error ? error.message : "未知错误"}`);
    }
  }, [assets]);

  const exportGlb = useCallback(async () => {
    try {
      setStatus("正在将房屋结构与家具打包为 GLB…");
      const buffer = await viewportRef.current?.exportGlb();
      if (!buffer) throw new Error("三维视口尚未就绪");
      downloadBlob(new Blob([buffer], { type: "model/gltf-binary" }), `${safeFileName(plan.name)}.glb`);
      setStatus("完整房屋 GLB 已导出");
    } catch (error: unknown) {
      setStatus(`GLB 导出失败：${error instanceof Error ? error.message : "未知错误"}`);
    }
  }, [plan.name]);

  const togglePresentation = useCallback((next: boolean) => {
    setPresentationMode(next);
    if (next) {
      setSelectedId(null);
      viewportRef.current?.frameHouse();
      setStatus("预览模式：点击家具聚焦，点击门进入相邻房间");
    } else {
      setStatus("编辑模式：选择家具后可移动、旋转和缩放");
    }
  }, []);

  const selectedStyle = selected?.preferences?.styleVariants?.[0] ?? "";
  const sourceIsDemo = plan.source.kind === "demo";
  const lockedCount = activeRoomEntities.filter((entity) => entity.layoutLocked).length;

  return (
    <main className={`house-planner-shell${presentationMode ? " presentation" : ""}`}>
      <header className="house-planner-topbar">
        <div className="house-brand">
          <div className="house-brand-mark">OS</div>
          <div className="house-brand-copy">
            <strong>Object Studio · 户型家具规划</strong>
            <span>FLOOR PLAN → BLENDER 5.2 → THREE.JS</span>
          </div>
        </div>

        <div className="house-mode-switch" aria-label="工作模式">
          <button className={`house-button${!presentationMode ? " active" : ""}`} onClick={() => togglePresentation(false)}>编辑</button>
          <button className={`house-button${presentationMode ? " active" : ""}`} onClick={() => togglePresentation(true)}>预览剖切</button>
        </div>

        <div className="house-top-actions">
          <label className="house-button house-file-button">
            载入户型 / 项目
            <input type="file" accept="application/json,.json" onChange={importProject} />
          </label>
          <button className="house-button" onClick={saveProject}>保存项目</button>
          {shortageDocument && <button className="house-button" onClick={exportAssetShortage}>导出 Blender 补货单</button>}
          <button className="house-button primary" onClick={exportGlb}>导出 GLB</button>
        </div>
      </header>

      <div className="house-planner-main">
        <aside className="house-panel house-left-panel">
          <div className="house-panel-tabs" role="tablist" aria-label="规划工具">
            <button className={`house-tab${panel === "plan" ? " active" : ""}`} onClick={() => setPanel("plan")}>户型与换版</button>
            <button className={`house-tab${panel === "library" ? " active" : ""}`} onClick={() => setPanel("library")}>指定家具</button>
          </div>

          <div className="house-panel-scroll">
            {panel === "plan" ? (
              <>
                <section className="house-section">
                  <div className="house-source-card">
                    <div className="house-source-line"><span className="house-source-dot" />{plan.source.label}</div>
                    <p>{sourceIsDemo
                      ? "当前是明确标记的两层演示户型，不代表你的房子。三份 PDF 到达后会用校准尺寸、真实墙线与门窗替换它。"
                      : `来源：${plan.source.documents.map((document) => document.label).join("、") || "手动户型"}`}</p>
                    <div className="house-metric-grid">
                      <div className="house-metric"><strong>{formatMeters(totalArea)}</strong><span>总室内面积</span></div>
                      <div className="house-metric"><strong>{plan.levels.length}</strong><span>楼层</span></div>
                      <div className="house-metric"><strong>{entities.length}</strong><span>家具实例</span></div>
                    </div>
                  </div>
                </section>

                <section className="house-section">
                  <div className="house-section-heading"><strong>楼层</strong><span>独立 elevation / 层高</span></div>
                  <label className="house-field">
                    <span>当前楼层</span>
                    <select value={activeLevelId} onChange={(event) => chooseLevel(event.target.value)}>
                      {plan.levels.map((level) => (
                        <option key={level.id} value={level.id}>{level.name} · +{level.elevationMeters.toFixed(2)}m</option>
                      ))}
                    </select>
                  </label>
                </section>

                <section className="house-section">
                  <div className="house-section-heading"><strong>自动识别房间</strong><span>{activeLevel?.rooms.length ?? 0} 个空间</span></div>
                  <div className="house-room-list">
                    {activeLevel?.rooms.map((room, index) => {
                      const inference = roomInferences[room.id];
                      const type = room.declaredType ?? inference?.type ?? "unknown";
                      const count = entities.filter((entity) => entity.levelId === activeLevel.id && entity.roomId === room.id).length;
                      return (
                        <button
                          key={room.id}
                          className={`house-room-button${room.id === activeRoomId ? " active" : ""}`}
                          onClick={() => selectRoom(room.id)}
                        >
                          <span className="house-room-index">{String(index + 1).padStart(2, "0")}</span>
                          <span className="house-room-copy"><strong>{room.label}</strong><span>{ROOM_TYPE_LABELS[type]} · {formatMeters(polygonArea(room.polygon))} · {count} 件</span></span>
                          <span className="house-confidence">{formatPercent(inference?.confidence ?? 1)}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                {activeRoom && (
                  <section className="house-section">
                    <div className="house-section-heading"><strong>{activeRoom.label} 布置规则</strong><span>{lockedCount} 件已锁定</span></div>
                    <label className="house-field">
                      <span>房间类型（可人工覆盖）</span>
                      <select value={activeRoomType} onChange={(event) => overrideRoomType(event.target.value as RoomType)}>
                        {ROOM_TYPE_OPTIONS.map((type) => <option key={type} value={type}>{ROOM_TYPE_LABELS[type]}</option>)}
                      </select>
                    </label>
                    <div className="house-action-stack house-block-gap">
                      <button className="house-button primary" onClick={rerollActiveRoom}>只给这个房间换一版</button>
                      <button className="house-button" onClick={rerollWholeHouse}>全屋换一版</button>
                    </div>
                    <div className="house-chip-row house-block-gap">
                      <span className="house-chip active">门扇禁区</span>
                      <span className="house-chip active">5cm 边缘净空</span>
                      <span className="house-chip active">窗台限高</span>
                      <span className="house-chip active">OBB 防穿插</span>
                    </div>
                  </section>
                )}
              </>
            ) : (
              <>
                <section className="house-section">
                  <div className="house-section-heading"><strong>为{activeRoom?.label ?? "当前房间"}指定模型</strong><span>{filteredAssets.length} 个适配项</span></div>
                  <input
                    className="house-search"
                    type="search"
                    value={assetQuery}
                    onChange={(event) => setAssetQuery(event.target.value)}
                    placeholder="搜索名称、类别、款式或 archetype"
                  />
                  <div className="house-asset-list">
                    {filteredAssets.map((asset) => (
                      <article className="house-asset-card" key={asset.id}>
                        <span className="house-asset-thumb">GLB</span>
                        <span><strong>{asset.nameZh ?? asset.name}</strong><small>{asset.category ?? "家具"} · {asset.styleVariant ?? "cozy"}</small></span>
                        <button className="house-asset-add" onClick={() => addSpecificAsset(asset)} aria-label={`加入 ${asset.nameZh ?? asset.name}`}>＋</button>
                      </article>
                    ))}
                  </div>
                </section>
              </>
            )}
          </div>
        </aside>

        <section className="house-viewport-panel">
          <HouseViewport
            ref={viewportRef}
            plan={plan}
            levelId={activeLevelId}
            entities={entities}
            assets={assets}
            selectedId={selectedId}
            activeRoomId={activeRoomId}
            viewScope={viewScope}
            transformMode={transformMode}
            presentationMode={presentationMode}
            autoCutaway={autoCutaway}
            onSelect={selectViewportEntity}
            onTransformEnd={handleTransformEnd}
            onDoorVisit={selectRoom}
            onStatus={setStatus}
          />

          <div className="house-viewport-toolbar">
            <div className="house-floating-tools">
              <div className="house-segmented" role="group" aria-label="楼层显示范围">
                <button
                  className={`house-button${viewScope === "level" ? " active" : ""}`}
                  onClick={() => changeViewScope("level")}
                  aria-pressed={viewScope === "level"}
                >当前层</button>
                <button
                  className={`house-button${viewScope === "stacked" ? " active" : ""}`}
                  onClick={() => changeViewScope("stacked")}
                  aria-pressed={viewScope === "stacked"}
                >全屋叠层</button>
              </div>
              {!presentationMode && (
                <>
                  <button className={`house-icon-button${transformMode === "translate" ? " active" : ""}`} onClick={() => setTransformMode("translate")} title="移动">M</button>
                  <button className={`house-icon-button${transformMode === "rotate" ? " active" : ""}`} onClick={() => setTransformMode("rotate")} title="旋转">R</button>
                  <button className={`house-icon-button${transformMode === "scale" ? " active" : ""}`} onClick={() => setTransformMode("scale")} title="缩放">S</button>
                </>
              )}
              <button className="house-icon-button" onClick={() => viewportRef.current?.frameHouse()} title="全屋取景">⌂</button>
              <button className={`house-icon-button${autoCutaway ? " active" : ""}`} onClick={() => setAutoCutaway((value) => !value)} title="自动隐藏挡镜墙与屋顶">◩</button>
            </div>
            <div className="house-viewport-title">
              <strong>{activeRoom?.label ?? activeLevel?.name ?? plan.name}</strong>
              <span>{viewScope === "stacked" ? `${plan.levels.length} 层全屋叠层` : ROOM_TYPE_LABELS[activeRoomType]} · {presentationMode ? "自动剖切预览" : "米制编辑"}</span>
            </div>
          </div>

          {sourceIsDemo && <div className="house-demo-ribbon">DEMO ONLY · 当前几何不代表你的真实房屋；未收到 PDF 前不会猜测比例、门位或房间边界。</div>}

          <div className="house-statusbar">
            <strong>{status}</strong>
            <span className={validation.valid ? "house-status-ok" : "house-status-warning"}>
              {validation.valid ? "布局约束通过" : `${validation.issues.length} 项待处理`}
            </span>
          </div>
        </section>

        <aside className="house-panel house-right-panel">
          <div className="house-inspector">
            {selected ? (
              <>
                <div className="house-inspector-heading">
                  <div>
                    <span className="house-inspector-kicker">FURNITURE · {selected.semanticRole}</span>
                    <h2 className="house-inspector-title">{selectedAsset?.nameZh ?? selectedAsset?.name ?? selected.assetId}</h2>
                  </div>
                  <span>{selected.placementKind}</span>
                </div>

                <section className="house-section">
                  <div className="house-section-heading"><strong>指定模型与款式</strong><span>{compatibleAssets.length} 个同类模型</span></div>
                  <label className="house-field">
                    <span>具体模型</span>
                    <select value={selected.assetId} onChange={(event) => changeSelectedModel(event.target.value)}>
                      {compatibleAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.nameZh ?? asset.name}</option>)}
                    </select>
                  </label>
                  <label className="house-field">
                    <span>款式偏好</span>
                    <select value={selectedStyle} onChange={(event) => changeSelectedStyle(event.target.value)} disabled={selected.manualSize}>
                      <option value="">任意兼容款式</option>
                      {compatibleStyles.map((style) => <option key={style} value={style}>{style}</option>)}
                    </select>
                    {selected.manualSize && <small>手动尺寸会在随机换版时保留当前模型，因此不自动换款。</small>}
                  </label>
                </section>

                <section className="house-section">
                  <div className="house-section-heading"><strong>世界尺寸</strong><span>{selected.manualSize ? "换版保留" : "原始比例"}</span></div>
                  <div className="house-dimension-grid">
                    <label className="house-field"><span>宽 W</span><input type="number" min="0.02" step="0.01" value={selectedDimensions?.width.toFixed(2) ?? ""} onChange={(event) => updateDimension("width", event.target.value)} /></label>
                    <label className="house-field"><span>深 D</span><input type="number" min="0.02" step="0.01" value={selectedDimensions?.depth.toFixed(2) ?? ""} onChange={(event) => updateDimension("depth", event.target.value)} /></label>
                    <label className="house-field"><span>高 H</span><input type="number" min="0.02" step="0.01" value={selectedDimensions?.height.toFixed(2) ?? ""} onChange={(event) => updateDimension("height", event.target.value)} /></label>
                  </div>
                </section>

                <section className="house-section">
                  <div className="house-section-heading"><strong>指定位置与朝向</strong><span>全屋米制坐标</span></div>
                  <div className="house-position-grid">
                    {(["X", "Y", "Z"] as const).map((label, axis) => (
                      <label className="house-field" key={label}><span>{label}</span><input type="number" step="0.05" value={selected.position[axis].toFixed(2)} onChange={(event) => updatePosition(axis as 0 | 1 | 2, event.target.value)} disabled={selected.layoutLocked} /></label>
                    ))}
                  </div>
                  <label className="house-field">
                    <span>Y 轴旋转（度）</span>
                    <input type="number" step="5" value={(selected.rotationY * 180 / Math.PI).toFixed(0)} onChange={(event) => updateRotation(event.target.value)} />
                  </label>
                </section>

                <section className="house-section">
                  <label className="house-checkbox-row">
                    <input type="checkbox" checked={selected.layoutLocked} onChange={(event) => updateSelected((entity) => ({ ...entity, layoutLocked: event.target.checked }))} />
                    <span><strong>锁定摆放位置</strong><span>房间 / 全屋换版时，这件家具的位置、旋转和模型都不改变。</span></span>
                  </label>
                  <div className="house-action-stack house-block-gap">
                    <button className="house-button primary" onClick={rerollSelected} disabled={selected.layoutLocked}>重新推荐这一件</button>
                    <button className="house-button" onClick={() => viewportRef.current?.focusEntity(selected.id)}>镜头聚焦</button>
                    <button className="house-button" onClick={deleteSelected}>移除家具</button>
                  </div>
                </section>

                {selectedIssues.length > 0 && (
                  <section className="house-section">
                    <div className="house-section-heading"><strong>约束提醒</strong><span>{selectedIssues.length}</span></div>
                    <div className="house-conflict-list">
                      {selectedIssues.map((issue, index) => <div className="house-conflict-item" key={`${issue.code}-${index}`}>{ISSUE_LABELS[issue.code]}：{issue.message}</div>)}
                    </div>
                  </section>
                )}
              </>
            ) : (
              <>
                <div className="house-inspector-heading">
                  <div>
                    <span className="house-inspector-kicker">ROOM · {activeRoomType}</span>
                    <h2 className="house-inspector-title">{activeRoom?.label ?? "选择一个房间"}</h2>
                  </div>
                  <span>{activeRoomEntities.length} 件</span>
                </div>
                <div className="house-empty-state">
                  <span>↗</span>
                  <strong>选择一件家具进行精调</strong>
                  <small>可直接在三维视口点击，或从下方房间清单选择；尺寸、模型、位置锁和换版规则都在这里设置。</small>
                </div>
                <section className="house-section">
                  <div className="house-section-heading"><strong>当前房间家具</strong><span>{lockedCount} 件锁定</span></div>
                  <div className="house-tree-list">
                    {activeRoomEntities.map((entity) => {
                      const asset = assets.find((candidate) => candidate.id === entity.assetId);
                      return (
                        <button className="house-room-button" key={entity.id} onClick={() => setSelectedId(entity.id)}>
                          <span className="house-room-index">{entity.layoutLocked ? "L" : "·"}</span>
                          <span className="house-room-copy"><strong>{asset?.nameZh ?? asset?.name ?? entity.assetId}</strong><span>{entity.semanticRole} · {entity.manualSize ? "自定义尺寸" : "原始尺寸"}</span></span>
                        </button>
                      );
                    })}
                  </div>
                </section>
                {activeRoomIssues.length > 0 && (
                  <section className="house-section">
                    <div className="house-section-heading"><strong>房间约束提醒</strong><span>{activeRoomIssues.length}</span></div>
                    <div className="house-conflict-list">
                      {activeRoomIssues.slice(0, 8).map((issue, index) => <div className="house-conflict-item" key={`${issue.code}-${index}`}>{ISSUE_LABELS[issue.code]}</div>)}
                    </div>
                  </section>
                )}
              </>
            )}
          </div>
        </aside>
      </div>
    </main>
  );
}
