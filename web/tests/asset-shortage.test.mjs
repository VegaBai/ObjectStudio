import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

const source = await readFile(new URL("../app/assetShortage.ts", import.meta.url), "utf8");
const linked = source.replace('import type { LayoutIssue } from "./furniturePlanner";\n', "");
const javascript = stripTypeScriptTypes(linked, { mode: "strip" });
const moduleUrl = `data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`;
const { createAssetShortageDocument } = await import(moduleUrl);

test("creates a deterministic address-free Blender shortage request", () => {
  const document = createAssetShortageDocument([
    {
      code: "missing_core_role",
      severity: "warning",
      message: "Private address and room label must not leave the planner",
      levelId: "private-level",
      roomId: "private-room",
      semanticRole: "vanity-cabinet",
      candidateRoles: ["vanity-cabinet"],
    },
    {
      code: "missing_core_role",
      severity: "warning",
      message: "second room",
      roomId: "private-room-2",
      semanticRole: "vanity-cabinet",
    },
    {
      code: "missing_core_role",
      severity: "warning",
      message: "chair",
      semanticRole: "dining-chair",
    },
    { code: "outside_room", severity: "error", message: "not a shortage" },
  ]);

  assert.deepEqual(document, {
    schemaVersion: 1,
    collectionId: "planner-shortage",
    stylePreset: "household-200-cute-cozy",
    requests: [
      { semanticRole: "dining-chair", count: 1 },
      { semanticRole: "vanity-cabinet", count: 1 },
    ],
  });
  const serialized = JSON.stringify(document);
  assert.equal(serialized.includes("Private"), false);
  assert.equal(serialized.includes("private-room"), false);
});

test("returns null when no supported missing role exists", () => {
  assert.equal(createAssetShortageDocument([]), null);
  assert.equal(
    createAssetShortageDocument([
      { code: "missing_core_role", severity: "warning", message: "unknown", semanticRole: "spaceship" },
    ]),
    null,
  );
});
