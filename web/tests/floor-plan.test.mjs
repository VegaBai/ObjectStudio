import assert from "node:assert/strict";
import test from "node:test";

import {
  DEMO_FLOOR_PLAN,
  aabbIntersects,
  canFitUnderWindow,
  createMetricScale,
  createSeededRandom,
  doorSwingIntersectsObb,
  getDoorLeafGeometry,
  getRoom,
  getWindow,
  inferRoomType,
  isPhysicalWall,
  levelWorldY,
  makeAabb,
  obbInsidePolygon,
  obbIntersects,
  parseFloorPlan,
  pointInPolygon,
  polygonArea,
  sourcePointToMeters,
  splitWallAtOpenings,
  windowClearanceViolation,
  windowKeepClearZone,
} from "../app/floorPlan.ts";

function cloneDemo() {
  return structuredClone(DEMO_FLOOR_PLAN);
}

test("keeps calibrated source proportions in metric coordinates across two levels", () => {
  const scale = createMetricScale(250, 5, "pdf-point", "known-dimension");
  assert.equal(scale.metersPerSourceUnit, 0.02);
  assert.deepEqual(sourcePointToMeters({ x: 125, z: 50 }, scale), { x: 2.5, z: 1 });

  const result = parseFloorPlan(DEMO_FLOOR_PLAN);
  assert.equal(result.ok, true);
  assert.deepEqual(result.issues, []);
  assert.equal(result.plan.units, "m");
  assert.equal(result.plan.source.kind, "demo");
  assert.match(result.plan.name, /DEMO ONLY/);
  assert.equal(result.plan.levels.length, 2);
  assert.equal(result.plan.levels[0].elevationMeters, 0);
  assert.equal(result.plan.levels[1].elevationMeters, 2.9);
  assert.equal(result.plan.levels[1].heightMeters, 2.6);
  assert.equal(levelWorldY(result.plan.levels[1], 1.1), 4);
  assert.equal(polygonArea(getRoom(result.plan.levels[0], "demo-living").polygon), 16);
});

test("models every demo door as a 90-degree inward swing into a connected room", () => {
  for (const level of DEMO_FLOOR_PLAN.levels) {
    for (const door of level.doors) {
      const leaf = getDoorLeafGeometry(level, door.id);
      const room = getRoom(level, door.opensIntoRoomId);
      assert.ok(room);
      assert.ok(door.connects.includes(door.opensIntoRoomId));
      assert.equal(Math.abs(leaf.signedSwingRadians), Math.PI / 2);
      assert.equal(pointInPolygon(leaf.openEnd, room.polygon, false), true, `${door.id} must end inside ${room.id}`);
    }
  }
});

test("strict parsing rejects unknown data, non-metric units, bad calibration, and broken topology", () => {
  const unknownField = cloneDemo();
  unknownField.debug = true;
  let result = parseFloorPlan(unknownField);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((issue) => issue.code === "unknown_field" && issue.path === "$.debug"));

  const wrongUnit = cloneDemo();
  wrongUnit.units = "cm";
  result = parseFloorPlan(wrongUnit);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((issue) => issue.code === "invalid_unit"));

  const badScale = cloneDemo();
  badScale.levels[0].scale.metersPerSourceUnit = 2;
  result = parseFloorPlan(badScale);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((issue) => issue.code === "invalid_scale"));

  const badDoor = cloneDemo();
  badDoor.levels[0].doors[0].opensIntoRoomId = "demo-bedroom";
  result = parseFloorPlan(badDoor);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((issue) => issue.code === "invalid_door_swing"));

  const missingWall = cloneDemo();
  missingWall.levels[1].rooms[0].wallIds[0] = "does-not-exist";
  result = parseFloorPlan(missingWall);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((issue) => issue.code === "invalid_reference" || issue.code === "invalid_topology"));
});

test("rejects self-intersecting room polygons and overlapping wall openings", () => {
  const bowTie = cloneDemo();
  bowTie.levels[1].rooms[0].polygon = [
    { x: 0, z: 0 },
    { x: 4, z: 3.5 },
    { x: 4, z: 0 },
    { x: 0, z: 3.5 },
  ];
  let result = parseFloorPlan(bowTie);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((issue) => issue.code === "invalid_polygon"));

  const overlapping = cloneDemo();
  overlapping.levels[0].windows.push({
    id: "demo-overlapping-opening",
    wallId: "demo-wall-living-south",
    offsetMeters: 1,
    widthMeters: 1,
    heightMeters: 1,
    sillHeightMeters: 0.8,
  });
  result = parseFloorPlan(overlapping);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((issue) => issue.code === "invalid_opening" && /overlap/.test(issue.message)));
});

test("supports point, AABB, OBB, and polygon placement geometry", () => {
  const square = [{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 4 }, { x: 0, z: 4 }];
  assert.equal(pointInPolygon({ x: 2, z: 2 }, square), true);
  assert.equal(pointInPolygon({ x: 0, z: 2 }, square, true), true);
  assert.equal(pointInPolygon({ x: 0, z: 2 }, square, false), false);
  assert.equal(pointInPolygon({ x: 5, z: 2 }, square), false);

  const first = makeAabb({ x: 0, z: 0 }, { x: 2, z: 2 });
  const touching = makeAabb({ x: 2, z: 0 }, { x: 2, z: 2 });
  assert.equal(aabbIntersects(first, touching), false);
  assert.equal(aabbIntersects(first, touching, 0.01), true);

  const base = { center: { x: 1, z: 1 }, halfSize: { x: 0.8, z: 0.4 }, rotation: 0 };
  const rotatedOverlap = { center: { x: 2, z: 1 }, halfSize: { x: 0.8, z: 0.4 }, rotation: Math.PI / 4 };
  const far = { center: { x: 3.5, z: 3.5 }, halfSize: { x: 0.2, z: 0.2 }, rotation: 0 };
  assert.equal(obbIntersects(base, rotatedOverlap), true);
  assert.equal(obbIntersects(base, far), false);
  assert.equal(obbInsidePolygon(base, square), true);
  assert.equal(obbInsidePolygon({ ...base, center: { x: 3.9, z: 3.9 } }, square), false);
});

test("exposes solid wall pieces around openings", () => {
  const level = DEMO_FLOOR_PLAN.levels[0];
  const pieces = splitWallAtOpenings(level, "demo-wall-living-north");
  assert.deepEqual(
    pieces.map((piece) => [piece.startOffsetMeters, piece.endOffsetMeters]),
    [[0, 1.2], [2.8, 4]],
  );
});

test("supports zero-thickness virtual boundaries for open-plan room zones", () => {
  const openPlan = cloneDemo();
  const level = openPlan.levels[0];
  const shared = level.walls.find((wall) => wall.id === "demo-wall-shared");
  shared.boundaryKind = "virtual";
  shared.thicknessMeters = 0;
  level.doors = level.doors.filter((door) => door.wallId !== shared.id);

  let result = parseFloorPlan(openPlan);
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  assert.equal(isPhysicalWall(shared), false);
  assert.deepEqual(splitWallAtOpenings(level, shared.id), []);

  level.doors.push({
    id: "invalid-virtual-door",
    wallId: shared.id,
    offsetMeters: 0.4,
    widthMeters: 0.8,
    heightMeters: 2.05,
    hinge: "start",
    opensIntoRoomId: "demo-living",
    connects: ["demo-living", "demo-bedroom"],
  });
  result = parseFloorPlan(openPlan);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((issue) => issue.code === "invalid_opening" && /virtual boundary/.test(issue.message)));
});

test("door and window clearance helpers enforce circulation and low-only window placement", () => {
  const level = DEMO_FLOOR_PLAN.levels[0];
  const inSwing = { center: { x: 4.35, z: 1.35 }, halfSize: { x: 0.12, z: 0.12 }, rotation: 0 };
  const farAway = { center: { x: 6.3, z: 3.2 }, halfSize: { x: 0.2, z: 0.2 }, rotation: 0 };
  assert.equal(doorSwingIntersectsObb(level, "demo-bedroom-door", inSwing), true);
  assert.equal(doorSwingIntersectsObb(level, "demo-bedroom-door", farAway), false);

  const window = getWindow(level, "demo-living-window");
  assert.equal(canFitUnderWindow(window, 0.75, 0.05), true);
  assert.equal(canFitUnderWindow(window, 0.82, 0.05), false);
  const zone = windowKeepClearZone(level, window.id, { roomId: "demo-living", depthMeters: 0.65 });
  const underWindow = { center: zone.center, halfSize: { x: 0.3, z: 0.2 }, rotation: zone.rotation };
  assert.equal(windowClearanceViolation(level, window.id, underWindow, 0.75), false);
  assert.equal(windowClearanceViolation(level, window.id, underWindow, 1.1), true);
  assert.equal(windowClearanceViolation(level, window.id, farAway, 1.1), false);
});

test("infers room types from labels, fixtures, area, and connectivity", () => {
  const ground = DEMO_FLOOR_PLAN.levels[0];
  assert.equal(inferRoomType(ground, "demo-living").type, "living-room");
  assert.equal(inferRoomType(ground, "demo-bedroom").type, "bedroom");
  assert.equal(inferRoomType(DEMO_FLOOR_PLAN.levels[1], "demo-study").type, "study");

  const fixtureRoom = structuredClone(DEMO_FLOOR_PLAN.levels[1]);
  fixtureRoom.rooms[0].label = "Room 3";
  fixtureRoom.rooms[0].declaredType = undefined;
  fixtureRoom.rooms[0].fixtures = [
    { id: "fixture-toilet", type: "toilet", position: { x: 1, z: 1 } },
    { id: "fixture-shower", type: "shower", position: { x: 2, z: 1 } },
    { id: "fixture-sink", type: "sink", position: { x: 3, z: 1 } },
  ];
  assert.equal(inferRoomType(fixtureRoom, "demo-study").type, "bathroom");

  fixtureRoom.rooms[0].fixtures = [];
  fixtureRoom.rooms[0].label = "Breakfast Nook";
  assert.equal(inferRoomType(fixtureRoom, "demo-study").type, "dining");
  fixtureRoom.rooms[0].label = "Garage";
  assert.equal(inferRoomType(fixtureRoom, "demo-study").type, "garage");
});

test("seeded random sequences, shuffles, and forks are deterministic", () => {
  const first = createSeededRandom("floor-plan-v1");
  const second = createSeededRandom("floor-plan-v1");
  assert.deepEqual(
    Array.from({ length: 6 }, () => first.next()),
    Array.from({ length: 6 }, () => second.next()),
  );
  assert.deepEqual(createSeededRandom(42).shuffle([1, 2, 3, 4, 5]), createSeededRandom(42).shuffle([1, 2, 3, 4, 5]));
  assert.equal(createSeededRandom("home").fork("bedroom").next(), createSeededRandom("home").fork("bedroom").next());
  assert.notEqual(createSeededRandom("home").fork("bedroom").next(), createSeededRandom("home").fork("living").next());
});
