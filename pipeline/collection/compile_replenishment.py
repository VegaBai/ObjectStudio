"""Compile deterministic, style-matched furniture variants from a shortage request.

The browser planner can identify a missing semantic furniture role, but Blender
is intentionally kept outside the browser.  This compiler bridges that gap:
it turns a small, address-free shortage request into ordinary model-spec v1
files.  ``scripts/replenish-assets.ps1`` then sends those specs through the
same Blender 5.2, blueprint, GLB and validation pipeline as the base catalog.

The generated geometry reuses the controlled household-200 construction
templates and palette.  Requests may make an asset smaller, but they cannot
inject arbitrary geometry, materials, paths, or source-plan metadata.
"""

from __future__ import annotations

import argparse
import json
import math
import re
from collections import Counter
from pathlib import Path
from typing import Any

import compile_specs


REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SOURCE_INVENTORY = REPOSITORY_ROOT / "designs" / "household-200" / "inventory.json"
DEFAULT_PALETTE = REPOSITORY_ROOT / "designs" / "household-200" / "style-palette.json"
DEFAULT_OUTPUT_DIRECTORY = REPOSITORY_ROOT / "designs" / "household-replenishment" / "specs"
DEFAULT_INVENTORY_OUTPUT = REPOSITORY_ROOT / "designs" / "household-replenishment" / "inventory.json"
DEFAULT_REPORT = REPOSITORY_ROOT / "designs" / "household-replenishment" / "compile-report.json"
ID_PATTERN = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


# The donor id is deliberately retained inside every generated id.  The web
# planner's semantic-role inference therefore treats a compact variant exactly
# like its established base asset, without adding a second taxonomy.
ROLE_DONORS: dict[str, str] = {
    "adult-bed": "bedroom-bed-frame",
    "area-rug": "living-room-area-rug",
    "armchair": "living-room-armchair",
    "bath-mat": "bathroom-bath-mat",
    "bathroom-mirror": "bathroom-wall-mirror",
    "bathtub": "bathroom-bathtub",
    "bedroom-bench": "bedroom-bedroom-bench",
    "bedside-lamp": "bedroom-bedside-lamp",
    "bookcase": "study-bookcase",
    "bunk-bed": "kids-room-bunk-bed",
    "child-bed": "kids-room-child-bed",
    "coffee-table": "living-room-coffee-table",
    "console-table": "entryway-console-table",
    "desk-lamp": "study-desk-lamp",
    "dining-chair": "dining-dining-chair",
    "dining-table": "dining-dining-table",
    "display-cabinet": "decor-storage-display-cabinet",
    "doormat": "entryway-doormat",
    "dresser": "bedroom-dresser",
    "dryer": "laundry-dryer",
    "entry-bench": "entryway-entry-bench",
    "entry-mirror": "entryway-wall-mirror",
    "filing-cabinet": "study-filing-cabinet",
    "kids-chair": "kids-room-kids-chair",
    "kids-desk": "kids-room-kids-desk",
    "kids-wardrobe": "kids-room-kids-wardrobe",
    "kitchen-island": "kitchen-island-cart",
    "laptop": "study-laptop",
    "laundry-basket": "laundry-laundry-basket",
    "laundry-shelf": "laundry-storage-shelf",
    "mattress": "bedroom-mattress",
    "monitor": "study-monitor",
    "nightstand": "bedroom-nightstand",
    "office-chair": "study-office-chair",
    "oven-range": "kitchen-oven-range",
    "pendant-light": "dining-pendant-light",
    "play-rug": "kids-room-play-rug",
    "range-hood": "kitchen-range-hood",
    "refrigerator": "kitchen-refrigerator",
    "runner-rug": "entryway-runner-rug",
    "shoe-cabinet": "entryway-shoe-cabinet",
    "shower-enclosure": "bathroom-shower-enclosure",
    "side-table": "living-room-side-table",
    "sideboard": "dining-sideboard",
    "sink-basin": "bathroom-sink-basin",
    "sink-cabinet": "kitchen-sink-cabinet",
    "sofa": "living-room-sofa",
    "storage-shelf": "decor-storage-floating-shelf",
    "storage-trunk": "decor-storage-storage-trunk",
    "study-desk": "study-desk",
    "television": "living-room-television",
    "toilet": "bathroom-toilet",
    "toy-chest": "kids-room-toy-chest",
    "tv-console": "living-room-tv-console",
    "utility-sink": "laundry-utility-sink",
    "vanity-cabinet": "bathroom-vanity-cabinet",
    "wall-cabinet": "kitchen-wall-cabinet",
    "wardrobe": "bedroom-wardrobe",
    "washer": "laundry-washer",
}

VARIANT_FACTORS = (0.92, 1.0, 1.06, 0.86)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--requests", type=Path, required=True)
    parser.add_argument("--source-inventory", type=Path, default=DEFAULT_SOURCE_INVENTORY)
    parser.add_argument("--palette", type=Path, default=DEFAULT_PALETTE)
    parser.add_argument("--output-directory", type=Path, default=DEFAULT_OUTPUT_DIRECTORY)
    parser.add_argument("--inventory-output", type=Path, default=DEFAULT_INVENTORY_OUTPUT)
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT)
    return parser.parse_args()


def load_object(path: Path) -> dict[str, Any]:
    with path.expanduser().resolve().open("r", encoding="utf-8") as stream:
        value = json.load(stream)
    if not isinstance(value, dict):
        raise ValueError(f"{path} must contain a JSON object")
    return value


def positive_number(value: Any, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{label} must be a number")
    result = float(value)
    if not math.isfinite(result) or result <= 0:
        raise ValueError(f"{label} must be finite and greater than zero")
    return result


def read_dimensions(value: Any, label: str) -> dict[str, float] | None:
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) != {"width", "depth", "height"}:
        raise ValueError(f"{label} must contain only width, depth and height")
    return {key: positive_number(value[key], f"{label}.{key}") for key in ("width", "depth", "height")}


def validate_requests(document: dict[str, Any]) -> list[dict[str, Any]]:
    allowed_document_keys = {"schemaVersion", "collectionId", "stylePreset", "requests"}
    unknown_document_keys = sorted(set(document) - allowed_document_keys)
    if unknown_document_keys:
        raise ValueError(f"request document has unknown keys: {', '.join(unknown_document_keys)}")
    if document.get("schemaVersion") != 1:
        raise ValueError("request document schemaVersion must be 1")
    if document.get("stylePreset", "household-200-cute-cozy") != "household-200-cute-cozy":
        raise ValueError("only stylePreset household-200-cute-cozy is supported")
    requests = document.get("requests")
    if not isinstance(requests, list) or not requests:
        raise ValueError("request document requests must be a non-empty array")

    normalized: list[dict[str, Any]] = []
    allowed_request_keys = {"semanticRole", "count", "dimensions", "maxDimensions"}
    for index, request in enumerate(requests):
        label = f"requests[{index}]"
        if not isinstance(request, dict):
            raise ValueError(f"{label} must be an object")
        unknown = sorted(set(request) - allowed_request_keys)
        if unknown:
            raise ValueError(f"{label} has unknown keys: {', '.join(unknown)}")
        role = request.get("semanticRole")
        if not isinstance(role, str) or role not in ROLE_DONORS:
            supported = ", ".join(sorted(ROLE_DONORS))
            raise ValueError(f"{label}.semanticRole is unsupported; choose one of: {supported}")
        count = request.get("count", 1)
        if isinstance(count, bool) or not isinstance(count, int) or not 1 <= count <= 12:
            raise ValueError(f"{label}.count must be an integer from 1 to 12")
        dimensions = read_dimensions(request.get("dimensions"), f"{label}.dimensions")
        maximum = read_dimensions(request.get("maxDimensions"), f"{label}.maxDimensions")
        if dimensions and maximum:
            for axis in dimensions:
                if dimensions[axis] > maximum[axis] + 1e-9:
                    raise ValueError(f"{label}.dimensions.{axis} exceeds maxDimensions.{axis}")
        normalized.append(
            {
                "semanticRole": role,
                "count": count,
                **({"dimensions": dimensions} if dimensions else {}),
                **({"maxDimensions": maximum} if maximum else {}),
            }
        )
    return normalized


def fit_dimensions(
    base: dict[str, Any],
    request: dict[str, Any],
    variant_index: int,
) -> dict[str, float]:
    explicit = request.get("dimensions")
    if explicit:
        return dict(explicit)

    dimensions = {key: positive_number(base[key], f"donor dimensions.{key}") for key in ("width", "depth", "height")}
    factor = VARIANT_FACTORS[variant_index % len(VARIANT_FACTORS)]
    dimensions = {key: value * factor for key, value in dimensions.items()}
    maximum = request.get("maxDimensions")
    if maximum:
        uniform_fit = min(maximum[key] / dimensions[key] for key in dimensions)
        dimensions = {key: value * min(1.0, uniform_fit) for key, value in dimensions.items()}

    if min(dimensions.values()) < 0.012:
        raise ValueError("requested maximum dimensions make the generated model too small for the Blender style contract")
    return {key: round(value, 6) for key, value in dimensions.items()}


def repository_relative(path: Path) -> str:
    resolved = path.expanduser().resolve()
    try:
        return resolved.relative_to(REPOSITORY_ROOT).as_posix()
    except ValueError:
        return resolved.as_posix()


def build_items(
    requests: list[dict[str, Any]],
    source_inventory: dict[str, Any],
    output_directory: Path,
) -> list[dict[str, Any]]:
    source_items = source_inventory.get("items")
    if not isinstance(source_items, list):
        raise ValueError("source inventory items must be an array")
    donors = {item.get("id"): item for item in source_items if isinstance(item, dict)}
    missing = sorted({donor for donor in ROLE_DONORS.values() if donor not in donors})
    if missing:
        raise ValueError(f"source inventory is missing role donors: {', '.join(missing)}")

    items: list[dict[str, Any]] = []
    role_sequences: Counter[str] = Counter()
    for request in requests:
        role = request["semanticRole"]
        donor_id = ROLE_DONORS[role]
        donor = donors[donor_id]
        for variant_index in range(request["count"]):
            role_sequences[role] += 1
            sequence = role_sequences[role]
            item_id = f"replenished-{donor_id}-{sequence:02d}"
            if not ID_PATTERN.fullmatch(item_id):
                raise ValueError(f"generated id is invalid: {item_id}")
            item = {
                **donor,
                "id": item_id,
                "nameZh": f"{donor['nameZh']} 补充款 {sequence:02d}",
                "nameEn": f"{donor['nameEn']} Replenishment {sequence:02d}",
                "dimensions": fit_dimensions(donor["dimensions"], request, variant_index),
                "styleVariant": f"{donor['styleVariant']}-variant-{sequence:02d}",
                "specPath": f"{repository_relative(output_directory)}/{item_id}.json",
                "tags": list(dict.fromkeys([*donor["tags"], role, "replenishment", "blender-5.2"])),
            }
            items.append(item)
    return items


def compile_items(
    items: list[dict[str, Any]],
    palette: dict[str, Any],
) -> list[tuple[dict[str, Any], dict[str, Any], str]]:
    materials = compile_specs.palette_materials(palette)
    compiled: list[tuple[dict[str, Any], dict[str, Any], str]] = []
    for item in items:
        spec, normalized_archetype = compile_specs.compile_item(item, materials)
        tags = [tag for tag in spec["metadata"]["tags"] if tag != "household-200"]
        spec["metadata"].update(
            {
                "collectionId": "household-replenishment",
                "tags": list(dict.fromkeys([*tags, "household-replenishment", "cute-cozy"])),
                "designer": "Codex Object Studio replenishment pipeline",
                "design_notes": (
                    "Style-matched deterministic variant generated from the household-200 palette "
                    "and controlled Blender 5.2 construction templates."
                ),
            }
        )
        spec["description"] = f"{item['nameEn']} in the Object Studio cute and cozy dollhouse style."
        compile_specs.validate_compiled_bounds(spec)
        compiled.append((item, spec, normalized_archetype))
    return compiled


def write_outputs(
    compiled: list[tuple[dict[str, Any], dict[str, Any], str]],
    output_directory: Path,
    inventory_output: Path,
    report_path: Path,
    request_path: Path,
) -> None:
    output_directory.mkdir(parents=True, exist_ok=True)
    inventory_output.parent.mkdir(parents=True, exist_ok=True)
    report_path.parent.mkdir(parents=True, exist_ok=True)

    rooms: Counter[str] = Counter()
    archetypes: Counter[str] = Counter()
    outputs: list[str] = []
    inventory_items: list[dict[str, Any]] = []
    for item, spec, archetype in compiled:
        destination = output_directory / f"{item['id']}.json"
        destination.write_text(json.dumps(spec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        inventory_items.append(item)
        rooms[item["room"]] += 1
        archetypes[archetype] += 1
        outputs.append(repository_relative(destination))

    room_records = [
        {"id": room, "targetCount": count, "itemCount": count}
        for room, count in sorted(rooms.items())
    ]
    inventory = {
        "schemaVersion": 1,
        "id": "household-replenishment",
        "name": "Object Studio style-matched furniture replenishment",
        "targetCount": len(inventory_items),
        "rooms": room_records,
        "items": inventory_items,
    }
    inventory_output.write_text(json.dumps(inventory, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Do not copy request contents into a report: the source may have lived next
    # to a private floor plan.  Only the relative request filename is retained.
    report = {
        "schemaVersion": 1,
        "collectionId": "household-replenishment",
        "requestFile": request_path.name,
        "count": len(compiled),
        "rooms": dict(sorted(rooms.items())),
        "compiledArchetypes": dict(sorted(archetypes.items())),
        "outputs": outputs,
    }
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    args = parse_args()
    request_path = args.requests.expanduser().resolve()
    source_inventory_path = args.source_inventory.expanduser().resolve()
    palette_path = args.palette.expanduser().resolve()
    output_directory = args.output_directory.expanduser().resolve()
    inventory_output = args.inventory_output.expanduser().resolve()
    report_path = args.report.expanduser().resolve()

    requests = validate_requests(load_object(request_path))
    source_inventory = load_object(source_inventory_path)
    items = build_items(requests, source_inventory, output_directory)
    compiled = compile_items(items, load_object(palette_path))
    write_outputs(compiled, output_directory, inventory_output, report_path, request_path)

    print(f"REPLENISHMENT_COUNT={len(compiled)}")
    print(f"REPLENISHMENT_INVENTORY={inventory_output}")
    print(f"REPLENISHMENT_REPORT={report_path}")


if __name__ == "__main__":
    main()
