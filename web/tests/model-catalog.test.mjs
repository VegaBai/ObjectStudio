import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

async function importModelCatalog() {
  const source = await readFile(
    new URL("../app/modelCatalog.ts", import.meta.url),
    "utf8",
  );
  const javascript = stripTypeScriptTypes(source, { mode: "strip" });
  const dataUrl = `data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`;
  return import(dataUrl);
}

const modelCatalog = await importModelCatalog();
const {
  ROOMS,
  ROOM_BY_ID,
  ROOM_IDS,
  filterAssets,
  isRoomId,
  parseModelCatalog,
} = modelCatalog;

const householdCatalog = {
  schemaVersion: 1,
  generatedAt: "2026-07-17T00:00:00.000Z",
  models: [
    {
      id: "living-room-sofa",
      name: "Loveseat Sofa",
      description: "A soft rounded two-seat sofa.",
      version: "1.0.0",
      url: "/models/living-room-sofa.glb",
      blueprintUrl: "/models/living-room-sofa-blueprint.svg",
      dimensions: { width: 1.65, depth: 0.82, height: 0.82 },
      metadata: {
        room: "living-room",
        nameZh: "双人沙发",
        category: "seating",
        archetype: "sofa",
        styleVariant: "soft-rounded-pastel",
        complexity: "high",
        priority: 1,
        tags: ["furniture", "upholstered", "cozy", "household-200"],
      },
    },
    {
      id: "kitchen-mug",
      name: "Ceramic Mug",
      description: "A small everyday cup with a handle.",
      revision: "1.2.0",
      url: "/models/kitchen-mug.glb",
      dimensions: { width: 0.13, depth: 0.1, height: 0.11 },
      metadata: {
        room: "kitchen",
        nameZh: "马克杯",
        category: "drinkware",
        complexity: "medium",
        priority: 3,
        tags: ["ceramic", "handle", "household-200"],
      },
    },
  ],
};

test("defines the controlled ten-room catalog", () => {
  const expected = [
    "living-room",
    "study",
    "bedroom",
    "kitchen",
    "dining",
    "bathroom",
    "laundry",
    "entryway",
    "kids-room",
    "decor-storage",
  ];

  assert.equal(ROOMS.length, 10);
  assert.deepEqual(ROOM_IDS, expected);
  assert.equal(new Set(ROOM_IDS).size, 10);
  assert.equal(ROOM_BY_ID["living-room"].nameZh, "客厅");
  assert.equal(ROOM_BY_ID["kids-room"].nameEn, "Kids Room");
  assert.equal(isRoomId("kitchen"), true);
  assert.equal(isRoomId("garage"), false);
});

test("parses the current generated catalog shape", async () => {
  const source = await readFile(
    new URL("../public/models/catalog.json", import.meta.url),
    "utf8",
  );
  const assets = parseModelCatalog(JSON.parse(source));

  assert.ok(assets.length >= 1);
  const pocketLamp = assets.find((asset) => asset.id === "pocket-lamp");
  assert.ok(pocketLamp);
  assert.equal(pocketLamp.url, "/models/pocket-lamp.glb");
  assert.equal(pocketLamp.category, "lighting");
  assert.deepEqual(pocketLamp.dimensions, {
    width: 0.09,
    depth: 0.09,
    height: 0.22,
  });
  assert.ok(pocketLamp.tags.includes("portable"));
});

test("extracts household metadata and revision fallbacks", () => {
  const assets = parseModelCatalog(householdCatalog);

  assert.equal(assets.length, 2);
  assert.deepEqual(
    {
      id: assets[0].id,
      nameZh: assets[0].nameZh,
      room: assets[0].room,
      category: assets[0].category,
      archetype: assets[0].archetype,
      revision: assets[0].revision,
      complexity: assets[0].complexity,
      priority: assets[0].priority,
    },
    {
      id: "living-room-sofa",
      nameZh: "双人沙发",
      room: "living-room",
      category: "seating",
      archetype: "sofa",
      revision: "1.0.0",
      complexity: "high",
      priority: 1,
    },
  );
  assert.equal(assets[1].revision, "1.2.0");
});

test("supports Chinese, English, id, category, tag, and room filtering", () => {
  const assets = parseModelCatalog(householdCatalog);

  assert.deepEqual(filterAssets(assets, "双人沙发").map((asset) => asset.id), [
    "living-room-sofa",
  ]);
  assert.deepEqual(filterAssets(assets, "LOVESEAT").map((asset) => asset.id), [
    "living-room-sofa",
  ]);
  assert.deepEqual(filterAssets(assets, "kitchen-mug").map((asset) => asset.id), [
    "kitchen-mug",
  ]);
  assert.deepEqual(filterAssets(assets, "seating cozy").map((asset) => asset.id), [
    "living-room-sofa",
  ]);
  assert.deepEqual(filterAssets(assets, "sofa").map((asset) => asset.id), [
    "living-room-sofa",
  ]);
  assert.deepEqual(filterAssets(assets, "ceramic", "kitchen").map((asset) => asset.id), [
    "kitchen-mug",
  ]);
  assert.deepEqual(filterAssets(assets, "", "living-room").map((asset) => asset.id), [
    "living-room-sofa",
  ]);
  assert.deepEqual(filterAssets(assets, "客厅").map((asset) => asset.id), [
    "living-room-sofa",
  ]);
  assert.deepEqual(filterAssets(assets, "", "garage"), []);
});

test("accepts legacy shapes while dropping malformed and duplicate entries", () => {
  const valid = householdCatalog.models[0];
  const malformed = { id: "missing-url", name: "Broken" };
  const duplicate = { ...valid, name: "Duplicate Sofa" };

  const fromAssets = parseModelCatalog({ assets: [valid, malformed, duplicate] });
  const fromArray = parseModelCatalog([valid]);

  assert.equal(fromAssets.length, 1);
  assert.equal(fromAssets[0].name, "Loveseat Sofa");
  assert.equal(fromArray.length, 1);
  assert.deepEqual(parseModelCatalog({ models: "not-an-array" }), []);
  assert.deepEqual(parseModelCatalog(null), []);
});

test("does not mutate catalog order or source arrays while filtering", () => {
  const assets = parseModelCatalog(householdCatalog);
  const idsBefore = assets.map((asset) => asset.id);
  const filtered = filterAssets(assets, "household-200");

  assert.deepEqual(filtered.map((asset) => asset.id), idsBefore);
  assert.deepEqual(assets.map((asset) => asset.id), idsBefore);
  assert.notEqual(filtered, assets);
});
