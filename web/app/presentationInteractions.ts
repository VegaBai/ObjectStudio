/**
 * Framework-agnostic presentation interaction rules for Object Studio.
 *
 * Keep this module free of React, DOM, and Three.js dependencies so the same
 * deterministic state transitions can be used by the UI and by tests.
 */

export const STUDIO_MODES = ["edit", "present"] as const;
export type StudioMode = (typeof STUDIO_MODES)[number];

export type StudioModeCapabilities = Readonly<{
  canEditScene: boolean;
  canSelectForEditing: boolean;
  canTransformObjects: boolean;
  canPreviewInteractions: boolean;
  canFocusObjects: boolean;
  canUsePortals: boolean;
}>;

export const STUDIO_MODE_CAPABILITIES: Readonly<Record<StudioMode, StudioModeCapabilities>> =
  Object.freeze({
    edit: Object.freeze({
      canEditScene: true,
      canSelectForEditing: true,
      canTransformObjects: true,
      canPreviewInteractions: false,
      canFocusObjects: false,
      canUsePortals: false,
    }),
    present: Object.freeze({
      canEditScene: false,
      canSelectForEditing: false,
      canTransformObjects: false,
      canPreviewInteractions: true,
      canFocusObjects: true,
      canUsePortals: true,
    }),
  });

export function isStudioMode(value: unknown): value is StudioMode {
  return value === "edit" || value === "present";
}

/** Returns a valid mode even when restoring malformed persisted UI state. */
export function parseStudioMode(value: unknown, fallback: StudioMode = "edit"): StudioMode {
  if (isStudioMode(value)) return value;
  return isStudioMode(fallback) ? fallback : "edit";
}

export function getStudioModeCapabilities(value: unknown): StudioModeCapabilities {
  return STUDIO_MODE_CAPABILITIES[parseStudioMode(value)];
}

export const PRESENTATION_ROOM_IDS = [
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
] as const;

export type PresentationRoomId = (typeof PRESENTATION_ROOM_IDS)[number];
export type PresentationRoomView = PresentationRoomId | "all";

const ROOM_ID_SET: ReadonlySet<string> = new Set(PRESENTATION_ROOM_IDS);
const SAFE_ENTITY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function isPresentationRoomId(value: unknown): value is PresentationRoomId {
  return typeof value === "string" && ROOM_ID_SET.has(value);
}

export function isPresentationRoomView(value: unknown): value is PresentationRoomView {
  return value === "all" || isPresentationRoomId(value);
}

export type PortalTarget = Readonly<{
  roomId: PresentationRoomId;
  nameZh: string;
  nameEn: string;
  enterLabelZh: string;
  enterLabelEn: string;
}>;

/**
 * The complete allow-list for portal destinations and visible labels.
 * Portal metadata can select a room id, but cannot inject its own UI copy.
 */
export const PORTAL_TARGETS: Readonly<Record<PresentationRoomId, PortalTarget>> =
  Object.freeze({
    "living-room": Object.freeze({
      roomId: "living-room",
      nameZh: "客厅",
      nameEn: "Living Room",
      enterLabelZh: "前往客厅",
      enterLabelEn: "Enter Living Room",
    }),
    study: Object.freeze({
      roomId: "study",
      nameZh: "书房",
      nameEn: "Study",
      enterLabelZh: "前往书房",
      enterLabelEn: "Enter Study",
    }),
    bedroom: Object.freeze({
      roomId: "bedroom",
      nameZh: "卧室",
      nameEn: "Bedroom",
      enterLabelZh: "前往卧室",
      enterLabelEn: "Enter Bedroom",
    }),
    kitchen: Object.freeze({
      roomId: "kitchen",
      nameZh: "厨房",
      nameEn: "Kitchen",
      enterLabelZh: "前往厨房",
      enterLabelEn: "Enter Kitchen",
    }),
    dining: Object.freeze({
      roomId: "dining",
      nameZh: "餐厅",
      nameEn: "Dining Room",
      enterLabelZh: "前往餐厅",
      enterLabelEn: "Enter Dining Room",
    }),
    bathroom: Object.freeze({
      roomId: "bathroom",
      nameZh: "浴室",
      nameEn: "Bathroom",
      enterLabelZh: "前往浴室",
      enterLabelEn: "Enter Bathroom",
    }),
    laundry: Object.freeze({
      roomId: "laundry",
      nameZh: "洗衣房",
      nameEn: "Laundry",
      enterLabelZh: "前往洗衣房",
      enterLabelEn: "Enter Laundry",
    }),
    entryway: Object.freeze({
      roomId: "entryway",
      nameZh: "玄关",
      nameEn: "Entryway",
      enterLabelZh: "前往玄关",
      enterLabelEn: "Enter Entryway",
    }),
    "kids-room": Object.freeze({
      roomId: "kids-room",
      nameZh: "儿童房",
      nameEn: "Kids Room",
      enterLabelZh: "前往儿童房",
      enterLabelEn: "Enter Kids Room",
    }),
    "decor-storage": Object.freeze({
      roomId: "decor-storage",
      nameZh: "装饰与收纳",
      nameEn: "Decor and Storage",
      enterLabelZh: "前往装饰与收纳",
      enterLabelEn: "Enter Decor and Storage",
    }),
  });

export function getPortalTarget(value: unknown): PortalTarget | null {
  return isPresentationRoomId(value) ? PORTAL_TARGETS[value] : null;
}

export type PresentationFocusState =
  | Readonly<{
      kind: "overview";
      roomId: PresentationRoomView;
    }>
  | Readonly<{
      kind: "focused";
      roomId: PresentationRoomId;
      entityId: string;
      returnRoomId: PresentationRoomView;
    }>;

export type PresentationFocusAction =
  | Readonly<{ type: "focus"; entityId: string; roomId: PresentationRoomId }>
  | Readonly<{ type: "exit-focus" }>
  | Readonly<{ type: "teleport"; targetRoomId: PresentationRoomId }>
  | Readonly<{ type: "show-room"; roomId: PresentationRoomId }>
  | Readonly<{ type: "show-all" }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readEntityId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return SAFE_ENTITY_ID.test(normalized) ? normalized : null;
}

export function createPresentationOverview(
  roomId: PresentationRoomView = "all",
): PresentationFocusState {
  return {
    kind: "overview",
    roomId: isPresentationRoomView(roomId) ? roomId : "all",
  };
}

/**
 * Safely restores presentation focus state. Invalid input falls back to a
 * distant overview and never leaks partially validated data.
 */
export function parsePresentationFocusState(
  value: unknown,
  fallbackRoomId: PresentationRoomView = "all",
): PresentationFocusState {
  const fallback = createPresentationOverview(fallbackRoomId);
  if (!isRecord(value)) return fallback;

  if (value.kind === "overview" && isPresentationRoomView(value.roomId)) {
    return { kind: "overview", roomId: value.roomId };
  }

  const entityId = readEntityId(value.entityId);
  if (
    value.kind === "focused" &&
    entityId &&
    isPresentationRoomId(value.roomId) &&
    isPresentationRoomView(value.returnRoomId)
  ) {
    return {
      kind: "focused",
      roomId: value.roomId,
      entityId,
      returnRoomId: value.returnRoomId,
    };
  }

  return fallback;
}

/** Pure reducer used by camera/UI integration; malformed runtime actions are ignored. */
export function reducePresentationFocus(
  state: PresentationFocusState,
  action: PresentationFocusAction,
): PresentationFocusState {
  const current = parsePresentationFocusState(state);
  if (!isRecord(action) || typeof action.type !== "string") return current;

  if (action.type === "focus") {
    const entityId = readEntityId(action.entityId);
    if (!entityId || !isPresentationRoomId(action.roomId)) return current;
    return {
      kind: "focused",
      roomId: action.roomId,
      entityId,
      returnRoomId: current.kind === "focused" ? current.returnRoomId : current.roomId,
    };
  }

  if (action.type === "exit-focus") {
    return current.kind === "focused"
      ? { kind: "overview", roomId: current.returnRoomId }
      : current;
  }

  if (action.type === "teleport" && isPresentationRoomId(action.targetRoomId)) {
    return { kind: "overview", roomId: action.targetRoomId };
  }

  if (action.type === "show-room" && isPresentationRoomId(action.roomId)) {
    return { kind: "overview", roomId: action.roomId };
  }

  if (action.type === "show-all") return { kind: "overview", roomId: "all" };
  return current;
}

export type InteractionSpec =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "focusable" }>
  | Readonly<{ kind: "portal"; targetRoomId: PresentationRoomId }>;

/** Parses explicit scene metadata without throwing or accepting unknown rooms. */
export function parseInteractionSpec(value: unknown): InteractionSpec | null {
  if (value === "none") return { kind: "none" };
  if (value === "focusable") return { kind: "focusable" };
  if (!isRecord(value)) return null;

  if (value.kind === "none") return { kind: "none" };
  if (value.kind === "focusable") return { kind: "focusable" };
  if (value.kind === "portal" && isPresentationRoomId(value.targetRoomId)) {
    return { kind: "portal", targetRoomId: value.targetRoomId };
  }
  return null;
}

export type PresentationInteraction =
  | Readonly<{
      kind: "none";
      entityId: null;
      highlightOnHover: false;
    }>
  | Readonly<{
      kind: "focusable";
      entityId: string;
      roomId: PresentationRoomId;
      highlightOnHover: false;
    }>
  | Readonly<{
      kind: "portal";
      entityId: string;
      roomId: PresentationRoomId;
      target: PortalTarget;
      highlightOnHover: true;
    }>;

const NO_INTERACTION: PresentationInteraction = Object.freeze({
  kind: "none",
  entityId: null,
  highlightOnHover: false,
});

function readTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((tag): tag is string => typeof tag === "string")
    .map((tag) => tag.trim().toLocaleLowerCase())
    .filter(Boolean);
}

function portalTargetFromTags(...sources: unknown[]): PresentationRoomId | null {
  for (const source of sources) {
    for (const tag of readTags(source)) {
      const match = /^(?:portal|teleport):([a-z0-9-]+)$/.exec(tag);
      if (match && isPresentationRoomId(match[1])) return match[1];
    }
  }
  return null;
}

function interactionSpecFromSource(value: Record<string, unknown>): InteractionSpec | null {
  if (value.interactive === false) return { kind: "none" };

  const explicit = parseInteractionSpec(value.interaction);
  if (explicit) return explicit;

  if (isPresentationRoomId(value.portalTargetRoomId)) {
    return { kind: "portal", targetRoomId: value.portalTargetRoomId };
  }
  return null;
}

/**
 * Resolves one scene entity into its presentation behavior. Every valid,
 * visible entity is focusable by default. A portal must have an allow-listed
 * destination in explicit metadata or a `portal:<room-id>` / `teleport:<room-id>`
 * tag. Explicit entity metadata wins over asset metadata and inferred tags.
 */
export function resolvePresentationInteraction(
  entityValue: unknown,
  assetValue?: unknown,
): PresentationInteraction {
  if (!isRecord(entityValue)) return NO_INTERACTION;

  const entityId = readEntityId(entityValue.id);
  const roomId = entityValue.roomId;
  if (!entityId || !isPresentationRoomId(roomId) || entityValue.visible === false) {
    return NO_INTERACTION;
  }

  const asset = isRecord(assetValue) ? assetValue : {};
  const entitySpec = interactionSpecFromSource(entityValue);
  const assetSpec = interactionSpecFromSource(asset);
  const spec =
    entitySpec ??
    assetSpec ??
    (() => {
      const targetRoomId = portalTargetFromTags(entityValue.tags, asset.tags);
      return targetRoomId ? ({ kind: "portal", targetRoomId } as const) : null;
    })();

  if (spec?.kind === "none") return NO_INTERACTION;
  if (spec?.kind === "portal" && spec.targetRoomId !== roomId) {
    return {
      kind: "portal",
      entityId,
      roomId,
      target: PORTAL_TARGETS[spec.targetRoomId],
      highlightOnHover: true,
    };
  }

  return { kind: "focusable", entityId, roomId, highlightOnHover: false };
}

export function isPortalInteraction(
  interaction: PresentationInteraction,
): interaction is Extract<PresentationInteraction, { kind: "portal" }> {
  return interaction.kind === "portal";
}

export function isFocusableInteraction(
  interaction: PresentationInteraction,
): interaction is Extract<PresentationInteraction, { kind: "focusable" }> {
  return interaction.kind === "focusable";
}

/** Applies the click behavior resolved above to presentation focus state. */
export function applyPresentationInteraction(
  state: PresentationFocusState,
  interaction: PresentationInteraction,
): PresentationFocusState {
  if (interaction.kind === "portal") {
    return reducePresentationFocus(state, {
      type: "teleport",
      targetRoomId: interaction.target.roomId,
    });
  }
  if (interaction.kind === "focusable") {
    return reducePresentationFocus(state, {
      type: "focus",
      entityId: interaction.entityId,
      roomId: interaction.roomId,
    });
  }
  return parsePresentationFocusState(state);
}
