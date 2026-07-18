import assert from "node:assert/strict";
import test from "node:test";

import {
  ROOM_IDS,
  SCENE_DOCUMENT_SCHEMA_VERSION,
  createDefaultCamera,
  createDefaultRooms,
  parseSceneDocument,
  stringifySceneDocument,
} from "../app/sceneDocument.ts";

function makeDocument() {
  return {
    schemaVersion: SCENE_DOCUMENT_SCHEMA_VERSION,
    name: "Cozy apartment",
    rooms: createDefaultRooms(),
    assets: [
      {
        id: "lamp-ref",
        catalogId: "pocket-lamp",
        revision: "1.0.0",
      },
    ],
    entities: [
      {
        id: "lamp-01",
        assetId: "lamp-ref",
        roomId: "living-room",
        name: "Reading lamp",
        position: [0.25, 0, -0.1],
        rotation: [0, Math.PI / 4, 0],
        scale: [1, 1, 1],
        visible: true,
        locked: false,
      },
    ],
    environment: {
      preset: "warm",
      exposure: 0.45,
    },
    camera: createDefaultCamera(),
    savedAt: "2026-07-17T07:00:00.000Z",
  };
}

test("round-trips a strict schema V2 scene document", () => {
  const source = makeDocument();
  const json = stringifySceneDocument(source);
  const result = parseSceneDocument(json, {
    catalog: { models: [{ id: "pocket-lamp" }] },
  });

  assert.equal(result.ok, true);
  assert.equal(result.migrated, false);
  assert.equal(result.sourceSchemaVersion, 2);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.document, source);
  assert.equal(result.document.rooms.length, 10);
  assert.deepEqual(
    result.document.rooms.map((room) => room.id),
    [...ROOM_IDS],
  );
});

test("migrates a V1 document into stable V2 references and a default room", () => {
  const legacy = {
    schemaVersion: 1,
    name: "Legacy scene",
    environment: "night",
    assets: [
      {
        id: "pocket-lamp",
        name: "Pocket Lamp",
        url: "/models/pocket-lamp.glb",
        revision: "1.0.0",
        dimensions: { width: 0.09, depth: 0.09, height: 0.22 },
      },
    ],
    entities: [
      {
        id: "legacy-lamp",
        assetId: "pocket-lamp",
        name: "Pocket Lamp 1",
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        visible: true,
        locked: false,
      },
    ],
    savedAt: "2026-07-16T23:00:00.000Z",
  };

  const result = parseSceneDocument(legacy, {
    catalog: ["pocket-lamp"],
  });

  assert.equal(result.ok, true);
  assert.equal(result.migrated, true);
  assert.equal(result.sourceSchemaVersion, 1);
  assert.equal(result.document.schemaVersion, 2);
  assert.deepEqual(result.document.assets, [
    { id: "pocket-lamp", catalogId: "pocket-lamp", revision: "1.0.0" },
  ]);
  assert.equal(result.document.entities[0].roomId, "living-room");
  assert.deepEqual(result.document.environment, { preset: "night", exposure: 0.3 });
  assert.deepEqual(result.document.camera, createDefaultCamera());
  assert.equal(result.document.rooms.length, 10);
});

test("reports duplicate ids, invalid vectors, invalid rooms, and broken references", () => {
  const invalid = makeDocument();
  invalid.assets.push({ ...invalid.assets[0] });
  invalid.entities.push({
    ...invalid.entities[0],
    assetId: "not-in-document",
    roomId: "garage",
    position: [0, Number.NaN, 0],
    scale: [1, 0, 1],
  });

  const result = parseSceneDocument(invalid);
  const codes = result.issues.map((issue) => issue.code);

  assert.equal(result.ok, false);
  assert.equal(result.document, null);
  assert.ok(codes.filter((code) => code === "duplicate_id").length >= 2);
  assert.ok(codes.includes("invalid_vector"));
  assert.ok(codes.includes("invalid_room"));
  assert.ok(codes.includes("invalid_asset_reference"));
});

test("rejects unknown fields and malformed JSON", () => {
  const withUnknownField = { ...makeDocument(), debug: true };
  const strictResult = parseSceneDocument(withUnknownField);
  const jsonResult = parseSceneDocument("{ definitely-not-json }");

  assert.equal(strictResult.ok, false);
  assert.ok(strictResult.issues.some((issue) => issue.code === "unknown_field" && issue.path === "$.debug"));
  assert.equal(jsonResult.ok, false);
  assert.equal(jsonResult.issues[0].code, "invalid_json");
});

test("keeps a valid document loadable while reporting missing catalog assets", () => {
  const result = parseSceneDocument(makeDocument(), {
    catalog: { models: [{ id: "another-model" }] },
  });

  assert.equal(result.ok, true);
  assert.ok(result.document);
  assert.deepEqual(result.issues, [
    {
      code: "missing_catalog_asset",
      severity: "warning",
      path: "$.assets[0].catalogId",
      message: "Catalog does not contain asset pocket-lamp.",
      id: "pocket-lamp",
    },
  ]);
});
