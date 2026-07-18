import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

async function importBuilder() {
  const floorPlanSource = await readFile(new URL("../app/floorPlan.ts", import.meta.url), "utf8");
  const floorPlanJavascript = stripTypeScriptTypes(floorPlanSource, { mode: "strip" });
  const floorPlanUrl = `data:text/javascript;base64,${Buffer.from(floorPlanJavascript).toString("base64")}`;
  const builderSource = await readFile(new URL("../app/floorPlanBuilder.ts", import.meta.url), "utf8");
  const linkedSource = builderSource.replace('from "./floorPlan"', `from "${floorPlanUrl}"`);
  const builderJavascript = stripTypeScriptTypes(linkedSource, { mode: "strip" });
  const builderUrl = `data:text/javascript;base64,${Buffer.from(builderJavascript).toString("base64")}`;
  return {
    builder: await import(builderUrl),
    floorPlan: await import(floorPlanUrl),
  };
}

const modules = await importBuilder();
const { buildFloorLevelFromZones, findWallForBoundary } = modules.builder;
const { parseFloorPlan } = modules.floorPlan;

const scale = {
  sourceUnit: "meter",
  metersPerSourceUnit: 1,
  calibratedBy: "manual",
};

function planWithLevel(level) {
  return {
    schemaVersion: 1,
    id: "builder-test",
    name: "Builder test",
    units: "m",
    source: { kind: "manual", label: "test", documents: [] },
    levels: [level],
  };
}

test("partitions an open floor plate with a non-renderable virtual boundary", () => {
  const level = buildFloorLevelFromZones({
    id: "open-level",
    name: "Open level",
    elevationMeters: 0,
    heightMeters: 2.6,
    scale,
    zones: [
      { id: "living", label: "Living", declaredType: "living-room", polygon: [
        { x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 4 }, { x: 0, z: 4 },
      ] },
      { id: "dining", label: "Dining", declaredType: "dining", polygon: [
        { x: 4, z: 0 }, { x: 7, z: 0 }, { x: 7, z: 4 }, { x: 4, z: 4 },
      ] },
    ],
  });

  const shared = findWallForBoundary(level, { x: 4, z: 0 }, { x: 4, z: 4 });
  assert.ok(shared);
  assert.equal(shared.boundaryKind, "virtual");
  assert.equal(shared.thicknessMeters, 0);
  assert.ok(level.rooms.every((room) => room.wallIds.includes(shared.id)));
  assert.equal(parseFloorPlan(planWithLevel(level)).ok, true);
});

test("splits long edges at neighboring zone vertices and permits physical shared overrides", () => {
  const level = buildFloorLevelFromZones({
    id: "split-level",
    name: "Split level",
    elevationMeters: 0,
    heightMeters: 2.6,
    scale,
    boundaryOverrides: [{
      start: { x: 4, z: 0 },
      end: { x: 4, z: 4 },
      boundaryKind: "physical",
      thicknessMeters: 0.12,
    }],
    zones: [
      { id: "hall", label: "Hall", polygon: [
        { x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 6 }, { x: 0, z: 6 },
      ] },
      { id: "bath", label: "Bath", declaredType: "bathroom", polygon: [
        { x: 4, z: 0 }, { x: 6, z: 0 }, { x: 6, z: 4 }, { x: 4, z: 4 },
      ] },
      { id: "closet", label: "Closet", declaredType: "closet", polygon: [
        { x: 4, z: 4 }, { x: 6, z: 4 }, { x: 6, z: 6 }, { x: 4, z: 6 },
      ] },
    ],
  });

  const lowerShared = findWallForBoundary(level, { x: 4, z: 0 }, { x: 4, z: 4 });
  const upperShared = findWallForBoundary(level, { x: 4, z: 4 }, { x: 4, z: 6 });
  assert.equal(lowerShared.boundaryKind, undefined);
  assert.equal(lowerShared.thicknessMeters, 0.12);
  assert.equal(upperShared.boundaryKind, "virtual");
  assert.equal(parseFloorPlan(planWithLevel(level)).ok, true);
});
