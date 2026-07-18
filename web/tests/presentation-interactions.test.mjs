import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

async function importPresentationInteractions() {
  const source = await readFile(
    new URL("../app/presentationInteractions.ts", import.meta.url),
    "utf8",
  );
  const javascript = stripTypeScriptTypes(source, { mode: "strip" });
  const dataUrl = `data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`;
  return import(dataUrl);
}

const interactions = await importPresentationInteractions();
const {
  PORTAL_TARGETS,
  PRESENTATION_ROOM_IDS,
  STUDIO_MODE_CAPABILITIES,
  applyPresentationInteraction,
  createPresentationOverview,
  getPortalTarget,
  getStudioModeCapabilities,
  isFocusableInteraction,
  isPortalInteraction,
  parseInteractionSpec,
  parsePresentationFocusState,
  parseStudioMode,
  reducePresentationFocus,
  resolvePresentationInteraction,
} = interactions;

test("defines fixed, bilingual targets for exactly the controlled ten rooms", () => {
  assert.deepEqual(PRESENTATION_ROOM_IDS, [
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
  ]);
  assert.equal(new Set(PRESENTATION_ROOM_IDS).size, 10);
  assert.deepEqual(Object.keys(PORTAL_TARGETS), PRESENTATION_ROOM_IDS);

  for (const roomId of PRESENTATION_ROOM_IDS) {
    const target = getPortalTarget(roomId);
    assert.equal(target.roomId, roomId);
    assert.ok(target.nameZh.length > 0);
    assert.ok(target.nameEn.length > 0);
    assert.ok(target.enterLabelZh.startsWith("前往"));
    assert.ok(target.enterLabelEn.startsWith("Enter "));
    assert.equal(Object.isFrozen(target), true);
  }

  assert.equal(getPortalTarget("garage"), null);
  assert.equal(getPortalTarget({ roomId: "kitchen" }), null);
});

test("separates edit and presentation capabilities with safe mode parsing", () => {
  assert.equal(parseStudioMode("edit"), "edit");
  assert.equal(parseStudioMode("present"), "present");
  assert.equal(parseStudioMode("broken"), "edit");
  assert.equal(parseStudioMode(null, "present"), "present");

  assert.equal(STUDIO_MODE_CAPABILITIES.edit.canTransformObjects, true);
  assert.equal(STUDIO_MODE_CAPABILITIES.edit.canFocusObjects, false);
  assert.equal(STUDIO_MODE_CAPABILITIES.present.canTransformObjects, false);
  assert.equal(STUDIO_MODE_CAPABILITIES.present.canFocusObjects, true);
  assert.equal(STUDIO_MODE_CAPABILITIES.present.canUsePortals, true);
  assert.equal(getStudioModeCapabilities("not-a-mode"), STUDIO_MODE_CAPABILITIES.edit);
});

test("focuses, refocuses, exits to the original distance, and teleports deterministically", () => {
  const overview = createPresentationOverview("all");
  const focused = reducePresentationFocus(overview, {
    type: "focus",
    entityId: "sofa-01",
    roomId: "living-room",
  });
  assert.deepEqual(focused, {
    kind: "focused",
    entityId: "sofa-01",
    roomId: "living-room",
    returnRoomId: "all",
  });

  const refocused = reducePresentationFocus(focused, {
    type: "focus",
    entityId: "mug-02",
    roomId: "kitchen",
  });
  assert.equal(refocused.returnRoomId, "all");
  assert.equal(refocused.entityId, "mug-02");
  assert.deepEqual(reducePresentationFocus(refocused, { type: "exit-focus" }), {
    kind: "overview",
    roomId: "all",
  });
  assert.deepEqual(
    reducePresentationFocus(refocused, {
      type: "teleport",
      targetRoomId: "bedroom",
    }),
    { kind: "overview", roomId: "bedroom" },
  );

  assert.deepEqual(reducePresentationFocus(overview, { type: "show-room", roomId: "study" }), {
    kind: "overview",
    roomId: "study",
  });
  assert.deepEqual(reducePresentationFocus(focused, { type: "show-all" }), {
    kind: "overview",
    roomId: "all",
  });
  assert.deepEqual(
    reducePresentationFocus(overview, { type: "teleport", targetRoomId: "garage" }),
    overview,
  );
});

test("restores focus state defensively and rejects unsafe entity ids", () => {
  const valid = {
    kind: "focused",
    entityId: "lamp:one",
    roomId: "study",
    returnRoomId: "living-room",
  };
  assert.deepEqual(parsePresentationFocusState(valid), valid);
  assert.deepEqual(parsePresentationFocusState({ kind: "overview", roomId: "kitchen" }), {
    kind: "overview",
    roomId: "kitchen",
  });
  assert.deepEqual(
    parsePresentationFocusState(
      { ...valid, entityId: "../../unsafe" },
      "entryway",
    ),
    { kind: "overview", roomId: "entryway" },
  );
  assert.deepEqual(parsePresentationFocusState({ ...valid, roomId: "garage" }), {
    kind: "overview",
    roomId: "all",
  });
  assert.deepEqual(parsePresentationFocusState(null, "not-a-room"), {
    kind: "overview",
    roomId: "all",
  });
});

test("safely parses only explicit focus, none, and allow-listed portal specs", () => {
  assert.deepEqual(parseInteractionSpec("focusable"), { kind: "focusable" });
  assert.deepEqual(parseInteractionSpec({ kind: "none" }), { kind: "none" });
  assert.deepEqual(
    parseInteractionSpec({ kind: "portal", targetRoomId: "kids-room" }),
    { kind: "portal", targetRoomId: "kids-room" },
  );
  assert.equal(parseInteractionSpec({ kind: "portal", targetRoomId: "garage" }), null);
  assert.equal(parseInteractionSpec({ kind: "script", code: "alert(1)" }), null);
  assert.equal(parseInteractionSpec(null), null);
});

test("classifies every visible entity as focusable unless safely configured otherwise", () => {
  const focusable = resolvePresentationInteraction({
    id: "chair-01",
    roomId: "study",
    visible: true,
  });
  assert.deepEqual(focusable, {
    kind: "focusable",
    entityId: "chair-01",
    roomId: "study",
    highlightOnHover: false,
  });
  assert.equal(isFocusableInteraction(focusable), true);
  assert.equal(isPortalInteraction(focusable), false);

  assert.equal(
    resolvePresentationInteraction({ id: "hidden", roomId: "study", visible: false }).kind,
    "none",
  );
  assert.equal(resolvePresentationInteraction({ id: "bad/id", roomId: "study" }).kind, "none");
  assert.equal(resolvePresentationInteraction({ id: "okay", roomId: "garage" }).kind, "none");
  assert.equal(
    resolvePresentationInteraction({
      id: "disabled",
      roomId: "study",
      interactive: false,
    }).kind,
    "none",
  );
});

test("resolves explicit and tagged portals with controlled labels and hover highlighting", () => {
  const explicitPortal = resolvePresentationInteraction({
    id: "door-01",
    roomId: "living-room",
    interaction: { kind: "portal", targetRoomId: "kitchen" },
  });
  assert.equal(isPortalInteraction(explicitPortal), true);
  assert.equal(explicitPortal.highlightOnHover, true);
  assert.equal(explicitPortal.target.roomId, "kitchen");
  assert.equal(explicitPortal.target.enterLabelZh, "前往厨房");

  const taggedPortal = resolvePresentationInteraction(
    { id: "door-02", roomId: "entryway" },
    { tags: ["furniture", "teleport:living-room"] },
  );
  assert.equal(taggedPortal.kind, "portal");
  assert.equal(taggedPortal.target.nameEn, "Living Room");

  const sameRoom = resolvePresentationInteraction({
    id: "door-03",
    roomId: "kitchen",
    portalTargetRoomId: "kitchen",
  });
  assert.equal(sameRoom.kind, "focusable");

  const explicitFocusWins = resolvePresentationInteraction(
    {
      id: "not-a-door",
      roomId: "study",
      interaction: "focusable",
    },
    { tags: ["portal:bedroom"] },
  );
  assert.equal(explicitFocusWins.kind, "focusable");
});

test("maps resolved clicks to focus or teleport state without mutating inputs", () => {
  const state = createPresentationOverview("all");
  const entity = { id: "book-01", roomId: "study", visible: true };
  const focusable = resolvePresentationInteraction(entity);
  const focused = applyPresentationInteraction(state, focusable);
  assert.deepEqual(focused, {
    kind: "focused",
    entityId: "book-01",
    roomId: "study",
    returnRoomId: "all",
  });

  const portalEntity = {
    id: "portal-01",
    roomId: "study",
    interaction: { kind: "portal", targetRoomId: "bedroom" },
  };
  const portal = resolvePresentationInteraction(portalEntity);
  assert.deepEqual(applyPresentationInteraction(focused, portal), {
    kind: "overview",
    roomId: "bedroom",
  });

  assert.deepEqual(state, { kind: "overview", roomId: "all" });
  assert.deepEqual(entity, { id: "book-01", roomId: "study", visible: true });
  assert.deepEqual(portalEntity, {
    id: "portal-01",
    roomId: "study",
    interaction: { kind: "portal", targetRoomId: "bedroom" },
  });
  assert.deepEqual(resolvePresentationInteraction(portalEntity), portal);
});
