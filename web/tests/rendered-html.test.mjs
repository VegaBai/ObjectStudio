import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("server-renders the Object Studio application shell", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<html[^>]+lang="zh-CN"/i);
  assert.match(html, /<title>Object Studio/i);
  assert.match(html, /Object Studio/);
  assert.match(html, /Three\.js/i);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape|react-loading-skeleton/i);
});

test("ships the validated household catalog, replenishment variants, and GLB artifacts", async () => {
  const [catalogSource, inventorySource, replenishmentSource, validationSource, glb, page, layout, packageJson] =
    await Promise.all([
      readFile(new URL("../public/models/catalog.json", import.meta.url), "utf8"),
      readFile(new URL("../../designs/household-200/inventory.json", import.meta.url), "utf8"),
      readFile(new URL("../../designs/household-replenishment/inventory.json", import.meta.url), "utf8"),
      readFile(
        new URL("../public/models/pocket-lamp.validation.json", import.meta.url),
        "utf8",
      ),
      readFile(new URL("../public/models/pocket-lamp.glb", import.meta.url)),
      readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
      readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
      readFile(new URL("../package.json", import.meta.url), "utf8"),
    ]);

  const catalog = JSON.parse(catalogSource);
  const inventory = JSON.parse(inventorySource);
  const replenishmentInventory = JSON.parse(replenishmentSource);
  const validation = JSON.parse(validationSource);

  assert.equal(catalog.schemaVersion, 1);
  assert.equal(catalog.models.length, 201 + replenishmentInventory.targetCount);
  const pocketLamp = catalog.models.find((model) => model.id === "pocket-lamp");
  assert.ok(pocketLamp);
  assert.equal(pocketLamp.url, "/models/pocket-lamp.glb");
  const household = catalog.models.filter((model) => model.metadata?.tags?.includes("household-200"));
  const replenishment = catalog.models.filter(
    (model) => model.metadata?.collectionId === "household-replenishment",
  );
  assert.equal(household.length, 200);
  assert.equal(replenishment.length, replenishmentInventory.targetCount);
  assert.deepEqual(
    replenishment.map((model) => model.id).sort(),
    replenishmentInventory.items.map((item) => item.id).sort(),
  );
  assert.deepEqual(
    household.map((model) => model.id).sort(),
    inventory.items.map((item) => item.id).sort(),
  );
  const roomCounts = Object.groupBy(household, (model) => model.metadata.room);
  for (const room of inventory.rooms) assert.equal(roomCounts[room.id]?.length, 20);
  assert.equal(validation.passed, true);
  assert.equal(glb.subarray(0, 4).toString("ascii"), "glTF");
  assert.ok(glb.byteLength > 100_000);

  assert.match(page, /HousePlannerClient/);
  assert.match(layout, /Object Studio/);
  assert.match(layout, /\/og\.png/);
  assert.match(layout, /x-forwarded-host/);
  assert.match(packageJson, /"three": "0\.180\.0"/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);

  await Promise.all([
    access(new URL("../public/models/pocket-lamp-blueprint.svg", import.meta.url)),
    access(new URL("../public/models/pocket-lamp.manifest.json", import.meta.url)),
    access(new URL("../public/favicon.svg", import.meta.url)),
    access(new URL("../public/objectstudio-social-card.png", import.meta.url)),
    access(new URL("../public/og-interactions.png", import.meta.url)),
    access(new URL("../public/og.png", import.meta.url)),
    ...household.flatMap((model) => [
      access(new URL(`../public${model.url}`, import.meta.url)),
      access(new URL(`../public${model.manifestUrl}`, import.meta.url)),
      access(new URL(`../public${model.validationUrl}`, import.meta.url)),
      access(new URL(`../public${model.blueprintUrl}`, import.meta.url)),
    ]),
    ...replenishment.flatMap((model) => [
      access(new URL(`../public${model.url}`, import.meta.url)),
      access(new URL(`../public${model.manifestUrl}`, import.meta.url)),
      access(new URL(`../public${model.validationUrl}`, import.meta.url)),
      access(new URL(`../public${model.blueprintUrl}`, import.meta.url)),
    ]),
  ]);
});

test("wires the metric house planner, constrained rerolls, and cutaway preview into Three.js", async () => {
  const [planner, viewport, floorPlan, furniturePlanner, cutaway, styles] = await Promise.all([
    readFile(new URL("../app/HousePlannerClient.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/HouseViewport.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/floorPlan.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/furniturePlanner.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/cameraOcclusion.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);

  assert.match(planner, /rerollHouse/);
  assert.match(planner, /rerollRoom/);
  assert.match(planner, /HouseViewScope/);
  assert.match(planner, /viewScope=\{viewScope\}/);
  assert.match(planner, /layoutLocked/);
  assert.match(planner, /manualSize/);
  assert.match(planner, /导出 GLB/);
  assert.match(viewport, /GLTFExporter/);
  assert.match(viewport, /createLevelStructure/);
  assert.match(viewport, /addWallWithOpenings/);
  assert.match(viewport, /AutoCutawayController/);
  assert.match(viewport, /viewScope === "stacked"/);
  assert.match(viewport, /visibleLevels/);
  assert.match(floorPlan, /DEMO_FLOOR_PLAN/);
  assert.match(floorPlan, /doorSwingIntersectsObb/);
  assert.match(furniturePlanner, /obbIntersects/);
  assert.match(furniturePlanner, /windowClearanceViolation/);
  assert.match(cutaway, /selectCutawayCandidateIds/);
  assert.match(styles, /\.house-planner-shell\.presentation/);
  assert.match(styles, /\.house-demo-ribbon/);
});
