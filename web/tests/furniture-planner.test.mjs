import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

async function importFurniturePlanner() {
  const floorPlanSource = await readFile(new URL("../app/floorPlan.ts", import.meta.url), "utf8");
  const floorPlanJavascript = stripTypeScriptTypes(floorPlanSource, { mode: "strip" });
  const floorPlanUrl = `data:text/javascript;base64,${Buffer.from(floorPlanJavascript).toString("base64")}`;
  const plannerSource = await readFile(new URL("../app/furniturePlanner.ts", import.meta.url), "utf8");
  const linkedSource = plannerSource.replace('from "./floorPlan"', `from "${floorPlanUrl}"`);
  const javascript = stripTypeScriptTypes(linkedSource, { mode: "strip" });
  const dataUrl = `data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`;
  return {
    planner: await import(dataUrl),
    floorPlan: await import(floorPlanUrl),
  };
}

const modules = await importFurniturePlanner();
const planner = modules.planner;
const {
  FURNITURE_CLEARANCE_METERS,
  generateHouseLayout,
  inferFurniturePlacement,
  inferFurnitureRole,
  rerollEntity,
  rerollHouse,
  rerollRoom,
  validateLayout,
} = planner;

function asset(id, dimensions, metadata = {}) {
  return {
    id,
    name: id,
    description: "test fixture",
    url: `/models/${id}.glb`,
    revision: "1.0.0",
    dimensions,
    tags: metadata.tags ?? ["furniture"],
    room: metadata.room,
    category: metadata.category,
    archetype: metadata.archetype,
    sourceArchetype: metadata.sourceArchetype,
    styleVariant: metadata.styleVariant ?? "warm-natural-wood",
    complexity: metadata.complexity ?? "medium",
    priority: metadata.priority ?? 1,
  };
}

const livingAssets = [
  asset("living-room-sofa", { width: 1.65, depth: 0.82, height: 0.82 }, { room: "living-room", sourceArchetype: "sofa", tags: ["furniture", "sofa"] }),
  asset("living-room-sofa-alt", { width: 1.55, depth: 0.78, height: 0.8 }, { room: "living-room", sourceArchetype: "sofa", tags: ["furniture", "sofa"], styleVariant: "soft-rounded-pastel", priority: 2 }),
  asset("living-room-coffee-table", { width: 0.95, depth: 0.55, height: 0.4 }, { room: "living-room", sourceArchetype: "table", tags: ["furniture", "table"] }),
  asset("living-room-tv-console", { width: 1.42, depth: 0.42, height: 0.55 }, { room: "living-room", sourceArchetype: "cabinet", tags: ["furniture", "cabinet"] }),
  asset("living-room-television", { width: 1.12, depth: 0.08, height: 0.66 }, { room: "living-room", sourceArchetype: "screen", tags: ["electronics", "screen"] }),
  asset("living-room-armchair", { width: 0.78, depth: 0.78, height: 0.84 }, { room: "living-room", sourceArchetype: "chair", tags: ["furniture", "chair"] }),
  asset("living-room-area-rug", { width: 2.2, depth: 1.6, height: 0.02 }, { room: "living-room", sourceArchetype: "rug", tags: ["textile", "floor"] }),
];

function rectangleLevel({
  id = "level-1",
  roomId = "living",
  label = "Living Room",
  declaredType = "living-room",
  elevationMeters = 0,
  withOpenings = true,
  width = 6,
  depth = 5,
} = {}) {
  const wallPrefix = `${id}-${roomId}`;
  return {
    id,
    name: id,
    elevationMeters,
    heightMeters: 2.7,
    scale: {
      sourceUnit: "meter",
      metersPerSourceUnit: 1,
      calibratedBy: "manual",
    },
    rooms: [{
      id: roomId,
      label,
      declaredType,
      polygon: [{ x: 0, z: 0 }, { x: width, z: 0 }, { x: width, z: depth }, { x: 0, z: depth }],
      wallIds: [`${wallPrefix}-south`, `${wallPrefix}-east`, `${wallPrefix}-north`, `${wallPrefix}-west`],
    }],
    walls: [
      { id: `${wallPrefix}-south`, start: { x: 0, z: 0 }, end: { x: width, z: 0 }, thicknessMeters: 0.12 },
      { id: `${wallPrefix}-east`, start: { x: width, z: 0 }, end: { x: width, z: depth }, thicknessMeters: 0.12 },
      { id: `${wallPrefix}-north`, start: { x: width, z: depth }, end: { x: 0, z: depth }, thicknessMeters: 0.12 },
      { id: `${wallPrefix}-west`, start: { x: 0, z: depth }, end: { x: 0, z: 0 }, thicknessMeters: 0.12 },
    ],
    doors: withOpenings ? [{
      id: `${wallPrefix}-door`,
      wallId: `${wallPrefix}-south`,
      offsetMeters: 0.4,
      widthMeters: 0.9,
      heightMeters: 2.05,
      hinge: "start",
      opensIntoRoomId: roomId,
      connects: [roomId, null],
    }] : [],
    windows: withOpenings ? [{
      id: `${wallPrefix}-window`,
      wallId: `${wallPrefix}-north`,
      offsetMeters: 1.8,
      widthMeters: 2,
      heightMeters: 1.2,
      sillHeightMeters: 0.9,
    }] : [],
  };
}

function planWithLevels(levels = [rectangleLevel()]) {
  return {
    schemaVersion: 1,
    id: "test-house",
    name: "Test House",
    units: "m",
    source: { kind: "manual", label: "test", documents: [] },
    levels,
  };
}

function entity(overrides = {}) {
  return {
    id: "entity",
    levelId: "level-1",
    roomId: "living",
    assetId: "living-room-coffee-table",
    semanticRole: "coffee-table",
    placementKind: "floor",
    parentEntityId: null,
    position: [3, 0, 2.5],
    rotationY: 0,
    scale: [1, 1, 1],
    layoutLocked: false,
    manualSize: false,
    ...overrides,
  };
}

test("classifies semantic roles and placement from source archetype and tags", () => {
  assert.equal(inferFurnitureRole(livingAssets[0]), "sofa");
  assert.equal(inferFurniturePlacement(livingAssets[0]), "floor");
  assert.equal(inferFurnitureRole(livingAssets[3]), "tv-console");
  assert.equal(inferFurniturePlacement(livingAssets[6]), "floor-overlay");
  assert.equal(inferFurniturePlacement(livingAssets[4]), "support");
  assert.equal(
    inferFurnitureRole(asset("bathroom-toilet-paper-holder", { width: 0.18, depth: 0.12, height: 0.16 }, {
      sourceArchetype: "fixture",
      tags: ["wall", "bathroom"],
    })),
    "toilet-paper-holder",
  );
  assert.equal(
    inferFurnitureRole(asset("bathroom-toilet", { width: 0.4, depth: 0.68, height: 0.76 }, {
      sourceArchetype: "sanitary",
      tags: ["floor", "bathroom"],
    })),
    "toilet",
  );
  assert.equal(
    inferFurniturePlacement(asset("bedroom-nightstand", { width: 0.48, depth: 0.42, height: 0.55 }, {
      sourceArchetype: "drawer-unit",
      tags: ["furniture", "bedside", "storage"],
    })),
    "floor",
  );
  assert.equal(
    inferFurniturePlacement(asset("living-room-floor-lamp", { width: 0.34, depth: 0.34, height: 1.58 }, {
      sourceArchetype: "lamp",
      tags: ["lighting", "tall", "ambient"],
    })),
    "floor",
  );
});

test("generates the same valid core layout for the same seed", () => {
  const plan = planWithLevels();
  const first = generateHouseLayout(plan, livingAssets, { seed: "stable", optionalDensity: 0 });
  const second = generateHouseLayout(plan, livingAssets, { seed: "stable", optionalDensity: 0 });
  assert.deepEqual(second, first);
  assert.deepEqual(
    new Set(first.map((item) => item.semanticRole)),
    new Set(["sofa", "tv-console", "coffee-table", "television"]),
  );
  const television = first.find((item) => item.semanticRole === "television");
  const console = first.find((item) => item.semanticRole === "tv-console");
  assert.equal(television.placementKind, "support");
  assert.equal(television.parentEntityId, console.id);
  assert.equal(validateLayout(plan, livingAssets, first).valid, true);
});

test("keeps the 5 cm OBB gap and rejects door swing and passage obstructions", () => {
  const plan = planWithLevels();
  const closePair = [
    entity({ id: "a", position: [2, 0, 2], customDimensions: { width: 1, depth: 1, height: 0.5 } }),
    entity({ id: "b", position: [3.04, 0, 2], customDimensions: { width: 1, depth: 1, height: 0.5 } }),
  ];
  const collision = validateLayout(plan, livingAssets, closePair);
  assert.equal(FURNITURE_CLEARANCE_METERS, 0.05);
  assert.ok(collision.issues.some((issue) => issue.code === "furniture_collision"));

  const clearPair = [closePair[0], entity({ ...closePair[1], position: [3.06, 0, 2] })];
  assert.equal(validateLayout(plan, livingAssets, clearPair).issues.some((issue) => issue.code === "furniture_collision"), false);

  const inDoor = entity({ id: "door-blocker", position: [0.85, 0, 0.45] });
  const doorResult = validateLayout(plan, livingAssets, [inDoor]);
  assert.ok(doorResult.issues.some((issue) => issue.code === "door_swing_obstruction"));
  assert.ok(doorResult.issues.some((issue) => issue.code === "door_passage_obstruction"));
});

test("trusts a source-plan fixture anchor while still enforcing the real door swing", () => {
  const level = rectangleLevel({
    id: "fixture-door-level",
    roomId: "fixture-bath",
    label: "Bath",
    declaredType: "bathroom",
    width: 2,
    depth: 2,
  });
  level.rooms[0].fixtures = [{ id: "drawn-toilet", type: "toilet", position: { x: 1.22, z: 0.82 } }];
  const toilet = asset(
    "bathroom-toilet",
    { width: 0.18, depth: 0.18, height: 0.7 },
    { room: "bathroom", sourceArchetype: "sanitary", tags: ["floor", "bathroom"] },
  );
  const fixtureEntity = entity({
    id: "drawn-toilet-model",
    levelId: level.id,
    roomId: level.rooms[0].id,
    assetId: toilet.id,
    semanticRole: "toilet",
    position: [1.22, 0, 0.82],
  });
  const anchored = validateLayout(planWithLevels([level]), [toilet], [fixtureEntity]);
  assert.equal(anchored.issues.some((issue) => issue.code === "door_swing_obstruction"), false);
  assert.equal(anchored.issues.some((issue) => issue.code === "door_passage_obstruction"), false);

  const unanchoredLevel = structuredClone(level);
  unanchoredLevel.rooms[0].fixtures = [];
  const unanchored = validateLayout(planWithLevels([unanchoredLevel]), [toilet], [fixtureEntity]);
  assert.equal(unanchored.issues.some((issue) => issue.code === "door_passage_obstruction"), true);
});

test("allows only furniture below the sill inside a window keep-clear zone", () => {
  const plan = planWithLevels();
  const underWindow = { width: 1, depth: 0.35, height: 0.7 };
  const low = entity({ id: "low", position: [3.2, 0, 4.65], customDimensions: underWindow });
  const tall = entity({ id: "tall", position: [3.2, 0, 4.65], customDimensions: { ...underWindow, height: 0.86 } });
  assert.equal(
    validateLayout(plan, livingAssets, [low]).issues.some((issue) => issue.code === "window_clearance_violation"),
    false,
  );
  assert.equal(
    validateLayout(plan, livingAssets, [tall]).issues.some((issue) => issue.code === "window_clearance_violation"),
    true,
  );
});

test("permits overlap only for an explicit support parent-child pair", () => {
  const plan = planWithLevels();
  const parent = entity({ id: "parent", position: [3, 0, 2.5] });
  const supported = entity({
    id: "supported",
    assetId: "living-room-television",
    semanticRole: "television",
    placementKind: "support",
    parentEntityId: "parent",
    position: [3, 0.4, 2.5],
  });
  const supportedResult = validateLayout(plan, livingAssets, [parent, supported]);
  assert.equal(supportedResult.issues.some((issue) => issue.code === "furniture_collision"), false);
  assert.equal(supportedResult.issues.some((issue) => issue.code === "invalid_parent"), false);

  const fakeChild = entity({ id: "fake", parentEntityId: "parent", position: [3, 0, 2.5] });
  const fakeResult = validateLayout(plan, livingAssets, [parent, fakeChild]);
  assert.ok(fakeResult.issues.some((issue) => issue.code === "invalid_parent"));
  assert.ok(fakeResult.issues.some((issue) => issue.code === "furniture_collision"));
});

test("uses the plan's declared bathroom fixture instead of a higher-priority alternative", () => {
  const level = rectangleLevel({ roomId: "bath", label: "Bathroom", declaredType: "bathroom", withOpenings: false });
  level.rooms[0].fixtures = [
    { id: "fixture-toilet", type: "toilet", position: { x: 1, z: 1 } },
    { id: "fixture-sink", type: "sink", position: { x: 2.5, z: 1 } },
    { id: "fixture-shower", type: "shower", position: { x: 5, z: 4 } },
  ];
  const assets = [
    asset("bathroom-toilet", { width: 0.4, depth: 0.68, height: 0.76 }, { room: "bathroom", sourceArchetype: "sanitary", tags: ["sanitary"] }),
    asset("bathroom-vanity-cabinet", { width: 0.9, depth: 0.5, height: 0.82 }, { room: "bathroom", sourceArchetype: "cabinet", tags: ["furniture"] }),
    asset("bathroom-sink-basin", { width: 0.58, depth: 0.45, height: 0.16 }, { room: "bathroom", sourceArchetype: "sanitary", tags: ["fixture"] }),
    asset("bathroom-bathtub", { width: 1.7, depth: 0.75, height: 0.58 }, { room: "bathroom", sourceArchetype: "sanitary", tags: ["sanitary"], priority: 1 }),
    asset("bathroom-shower-enclosure", { width: 0.92, depth: 0.92, height: 2.05 }, { room: "bathroom", sourceArchetype: "fixture", tags: ["shower", "fixture"], priority: 2 }),
  ];
  const layout = generateHouseLayout(planWithLevels([level]), assets, { seed: "fixture-aware", optionalDensity: 0 });
  assert.ok(layout.some((item) => item.semanticRole === "shower-enclosure"));
  assert.equal(layout.some((item) => item.semanticRole === "bathtub"), false);
});

test("adapts dining chairs to compact nooks while keeping four seats in a full dining room", () => {
  const assets = [
    asset("dining-dining-table", { width: 1.6, depth: 0.88, height: 0.76 }, {
      room: "dining",
      sourceArchetype: "table",
      tags: ["furniture", "table"],
    }),
    asset("dining-dining-chair", { width: 0.48, depth: 0.52, height: 0.88 }, {
      room: "dining",
      sourceArchetype: "chair",
      tags: ["furniture", "chair"],
    }),
  ];
  const nook = rectangleLevel({
    id: "nook-level",
    roomId: "nook",
    label: "Breakfast Nook",
    declaredType: "dining",
    withOpenings: false,
    width: 2.21,
    depth: 2.29,
  });
  const dining = rectangleLevel({
    id: "dining-level",
    roomId: "dining",
    label: "Dining Room",
    declaredType: "dining",
    withOpenings: false,
    width: 4,
    depth: 3.2,
  });

  const nookLayout = generateHouseLayout(planWithLevels([nook]), assets, { seed: "compact-nook", optionalDensity: 0 });
  const diningLayout = generateHouseLayout(planWithLevels([dining]), assets, { seed: "full-dining", optionalDensity: 0 });
  assert.equal(nookLayout.filter((item) => item.semanticRole === "dining-chair").length, 2);
  assert.equal(diningLayout.filter((item) => item.semanticRole === "dining-chair").length, 4);
  assert.equal(
    validateLayout(planWithLevels([nook]), assets, nookLayout).issues.some((issue) => issue.code === "missing_core_role"),
    false,
  );
});

test("treats declared half baths as fixture-complete without inventing a bathing unit", () => {
  const level = rectangleLevel({
    roomId: "bath-3",
    label: "Bath 3",
    declaredType: "bathroom",
    withOpenings: false,
    width: 1.4,
    depth: 2.4,
  });
  level.rooms[0].fixtures = [
    { id: "fixture-sink", type: "sink", position: { x: 0.25, z: 0.6 } },
    { id: "fixture-toilet", type: "toilet", position: { x: 1, z: 1.8 } },
  ];
  const assets = [
    asset("bathroom-toilet", { width: 0.4, depth: 0.68, height: 0.76 }, { sourceArchetype: "sanitary", tags: ["sanitary"] }),
    asset("bathroom-vanity-cabinet", { width: 0.9, depth: 0.5, height: 0.82 }, { sourceArchetype: "cabinet", tags: ["furniture"] }),
    asset("bathroom-sink-basin", { width: 0.58, depth: 0.45, height: 0.16 }, { sourceArchetype: "sanitary", tags: ["fixture"] }),
    asset("bathroom-bathtub", { width: 1.7, depth: 0.75, height: 0.58 }, { sourceArchetype: "sanitary", tags: ["sanitary"] }),
  ];
  const plan = planWithLevels([level]);
  const layout = generateHouseLayout(plan, assets, { seed: "half-bath", optionalDensity: 0 });

  assert.ok(layout.some((item) => item.semanticRole === "vanity-cabinet"));
  assert.ok(layout.some((item) => item.semanticRole === "sink-basin"));
  assert.ok(layout.some((item) => item.semanticRole === "toilet"));
  assert.equal(layout.some((item) => item.semanticRole === "bathtub"), false);
  assert.equal(
    validateLayout(plan, assets, layout).issues.some((issue) => issue.code === "missing_core_role"),
    false,
  );
});

test("places all declared fixtures in a compact full bathroom", () => {
  const level = rectangleLevel({
    roomId: "bath-2",
    label: "Bath 2",
    declaredType: "bathroom",
    withOpenings: false,
    width: 1.8,
    depth: 2.5,
  });
  level.rooms[0].fixtures = [
    { id: "fixture-tub", type: "bathtub", position: { x: 0.9, z: 0.4 } },
    { id: "fixture-sink", type: "sink", position: { x: 0.25, z: 1.35 } },
    { id: "fixture-toilet", type: "toilet", position: { x: 1.25, z: 1.75 } },
  ];
  const assets = [
    asset("bathroom-toilet", { width: 0.4, depth: 0.68, height: 0.76 }, { sourceArchetype: "sanitary", tags: ["sanitary"] }),
    asset("bathroom-vanity-cabinet", { width: 0.9, depth: 0.5, height: 0.82 }, { sourceArchetype: "cabinet", tags: ["furniture"] }),
    asset("bathroom-sink-basin", { width: 0.58, depth: 0.45, height: 0.16 }, { sourceArchetype: "sanitary", tags: ["fixture"] }),
    asset("bathroom-bathtub", { width: 1.7, depth: 0.75, height: 0.58 }, { sourceArchetype: "sanitary", tags: ["sanitary"] }),
  ];
  const plan = planWithLevels([level]);
  const layout = generateHouseLayout(plan, assets, { seed: "compact-full-bath", optionalDensity: 0 });
  const roles = new Set(layout.map((item) => item.semanticRole));

  assert.deepEqual(roles, new Set(["bathtub", "vanity-cabinet", "sink-basin", "toilet"]));
  assert.equal(
    validateLayout(plan, assets, layout).issues.some((issue) => issue.code === "missing_core_role"),
    false,
  );
});

test("uses practical shelving instead of a display cabinet in a narrow pantry", () => {
  const level = rectangleLevel({
    roomId: "pantry",
    label: "Pantry",
    declaredType: "storage",
    withOpenings: false,
    width: 1.25,
    depth: 2.3,
  });
  const assets = [
    asset("decor-storage-display-cabinet", { width: 0.9, depth: 0.42, height: 1.75 }, { sourceArchetype: "cabinet" }),
    asset("laundry-storage-shelf", { width: 0.9, depth: 0.38, height: 1.7 }, { sourceArchetype: "shelf" }),
  ];
  const plan = planWithLevels([level]);
  const layout = generateHouseLayout(plan, assets, { seed: "narrow-pantry", optionalDensity: 0 });

  assert.equal(layout.length, 1);
  assert.equal(layout[0].semanticRole, "laundry-shelf");
  assert.equal(
    validateLayout(plan, assets, layout).issues.some((issue) => issue.code === "missing_core_role"),
    false,
  );
});

test("does not add a freestanding wardrobe when the plan declares a built-in closet", () => {
  const level = rectangleLevel({
    id: "closet-bedroom-level",
    roomId: "closet-bedroom",
    label: "Bedroom",
    declaredType: "bedroom",
    width: 3.2,
    depth: 3.3,
    withOpenings: false,
  });
  level.rooms[0].fixtures = [{ id: "built-in-closet", type: "closet", position: { x: 2.8, z: 2.9 } }];
  const wardrobe = asset(
    "bedroom-wardrobe",
    { width: 1.5, depth: 0.62, height: 2.05 },
    { room: "bedroom", sourceArchetype: "wardrobe", tags: ["furniture", "storage"] },
  );
  const layout = generateHouseLayout(planWithLevels([level]), [wardrobe], {
    seed: "built-in-storage",
    optionalDensity: 0,
  });
  assert.equal(layout.some((entity) => entity.semanticRole === "wardrobe"), false);
  assert.equal(
    validateLayout(planWithLevels([level]), [wardrobe], layout).issues.some(
      (issue) => issue.code === "missing_core_role" && issue.semanticRole === "wardrobe",
    ),
    false,
  );
});

test("reports a required semantic role even when the catalog has zero candidates", () => {
  const result = validateLayout(planWithLevels(), [], []);
  const missingSofa = result.issues.find(
    (issue) => issue.code === "missing_core_role" && issue.semanticRole === "sofa",
  );
  assert.ok(missingSofa);
  assert.deepEqual(missingSofa.candidateRoles, ["sofa"]);
  assert.match(missingSofa.message, /no compatible asset/i);
});

test("rerolls preserve locks exactly and manual dimensions, model, scale and position", () => {
  const plan = planWithLevels();
  const initial = generateHouseLayout(plan, livingAssets, { seed: "initial", optionalDensity: 0 });
  const sofaIndex = initial.findIndex((item) => item.semanticRole === "sofa");
  const tableIndex = initial.findIndex((item) => item.semanticRole === "coffee-table");
  initial[sofaIndex] = {
    ...initial[sofaIndex],
    layoutLocked: true,
    preferences: { styleVariants: ["soft-rounded-pastel"] },
  };
  initial[tableIndex] = {
    ...initial[tableIndex],
    manualSize: true,
    scale: [1.2, 0.9, 1.1],
    customDimensions: { width: 1.11, depth: 0.61, height: 0.38 },
  };
  const lockedBefore = structuredClone(initial[sofaIndex]);
  const manualBefore = structuredClone(initial[tableIndex]);
  const rerolled = rerollHouse(plan, livingAssets, initial, { seed: "another", optionalDensity: 0 });
  const lockedAfter = rerolled.find((item) => item.id === lockedBefore.id);
  const manualAfter = rerolled.find((item) => item.id === manualBefore.id);
  assert.deepEqual(lockedAfter, lockedBefore);
  assert.equal(manualAfter.assetId, manualBefore.assetId);
  assert.deepEqual(manualAfter.scale, manualBefore.scale);
  assert.deepEqual(manualAfter.customDimensions, manualBefore.customDimensions);
  assert.deepEqual(manualAfter.position, manualBefore.position);
  assert.deepEqual(
    { ...manualAfter, rotationY: manualBefore.rotationY },
    manualBefore,
  );
});

test("rerolls an ordinary entity within the same semantic role and a room without touching other rooms", () => {
  const secondLevel = rectangleLevel({ id: "level-2", roomId: "other", elevationMeters: 3, withOpenings: false });
  const plan = planWithLevels([rectangleLevel(), secondLevel]);
  const initial = generateHouseLayout(plan, livingAssets, { seed: "initial", optionalDensity: 0 });
  const target = initial.find((item) => item.levelId === "level-1" && item.semanticRole === "sofa");
  const entityReroll = rerollEntity(plan, livingAssets, initial, target.id, { seed: "different" });
  const changed = entityReroll.find((item) => item.id === target.id);
  assert.equal(changed.semanticRole, "sofa");
  assert.notEqual(changed.assetId, target.assetId);

  const otherBefore = initial.filter((item) => item.levelId === "level-2");
  const roomReroll = rerollRoom(plan, livingAssets, initial, "level-1", "living", { seed: "room-only" });
  assert.deepEqual(roomReroll.filter((item) => item.levelId === "level-2"), otherBefore);
});

test("lays out the real household catalog on the metric two-level demo without geometry errors", async () => {
  const raw = JSON.parse(await readFile(new URL("../public/models/catalog.json", import.meta.url), "utf8"));
  const assets = raw.models.map((model) => ({
    ...model,
    room: model.metadata?.room,
    category: model.metadata?.category,
    archetype: model.metadata?.archetype,
    sourceArchetype: model.metadata?.sourceArchetype,
    tags: model.metadata?.tags ?? [],
    styleVariant: model.metadata?.styleVariant,
    complexity: model.metadata?.complexity,
    priority: model.metadata?.priority,
  }));
  const layout = generateHouseLayout(modules.floorPlan.DEMO_FLOOR_PLAN, assets, {
    seed: "catalog-demo",
    optionalDensity: 0.35,
  });
  assert.ok(layout.length >= 10);
  assert.ok(layout.some((item) => item.roomId === "demo-living" && item.semanticRole === "sofa"));
  assert.ok(layout.some((item) => item.roomId === "demo-bedroom" && item.semanticRole === "adult-bed"));
  assert.ok(layout.some((item) => item.roomId === "demo-study" && item.semanticRole === "study-desk"));
  const validation = validateLayout(modules.floorPlan.DEMO_FLOOR_PLAN, assets, layout);
  assert.equal(validation.valid, true, JSON.stringify(validation.issues, null, 2));
  assert.equal(
    validation.issues.filter((issue) => issue.code === "missing_core_role").length,
    0,
    JSON.stringify(validation.issues, null, 2),
  );
});

test("falls back to a compact same-role model when the preferred catalog asset cannot fit", () => {
  const level = rectangleLevel({
    id: "compact-level",
    roomId: "compact-living",
    width: 1.45,
    depth: 1.45,
    withOpenings: false,
  });
  const standard = asset(
    "living-room-sofa",
    { width: 2, depth: 1, height: 0.82 },
    { room: "living-room", sourceArchetype: "sofa", priority: 1 },
  );
  const compact = asset(
    "replenished-living-room-sofa-01",
    { width: 1, depth: 0.62, height: 0.76 },
    { room: "living-room", sourceArchetype: "sofa", priority: 2 },
  );
  const layout = generateHouseLayout(planWithLevels([level]), [standard, compact], {
    seed: "compact-fallback",
    optionalDensity: 0,
  });
  const sofa = layout.find((entity) => entity.semanticRole === "sofa");
  assert.equal(sofa?.assetId, compact.id);
});
