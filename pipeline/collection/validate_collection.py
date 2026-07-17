"""Audit the Household 200 collection from inventory through published GLB assets."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import compile_specs


ROOT = Path(__file__).resolve().parents[2]
DEFAULT_INVENTORY = ROOT / "designs" / "household-200" / "inventory.json"
DEFAULT_ASSETS = ROOT / "web" / "public" / "models"
DEFAULT_REPORT = ROOT / "designs" / "household-200" / "audit-report.json"
PHASES = ("inventory", "specs", "assets", "all")


def args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory", type=Path, default=DEFAULT_INVENTORY)
    parser.add_argument("--assets", type=Path, default=DEFAULT_ASSETS)
    parser.add_argument("--phase", choices=PHASES, default="all")
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT)
    return parser.parse_args()


def read_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as stream:
        return json.load(stream)


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def rel(path: Path) -> str:
    try:
        return path.resolve().relative_to(ROOT).as_posix()
    except ValueError:
        return str(path.resolve())


class Audit:
    def __init__(self) -> None:
        self.errors: list[str] = []
        self.warnings: list[str] = []
        self.checked: Counter[str] = Counter()

    def require(self, condition: bool, message: str) -> None:
        if not condition:
            self.errors.append(message)

    def warn(self, condition: bool, message: str) -> None:
        if not condition:
            self.warnings.append(message)


def audit_inventory(audit: Audit, inventory_path: Path) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    inventory = read_json(inventory_path)
    items = compile_specs.validate_inventory(inventory)
    audit.require(inventory.get("targetCount") == 200, "Household collection targetCount must be exactly 200")
    audit.require(len(items) == 200, f"Household collection must contain exactly 200 items, found {len(items)}")
    room_counts = Counter(item["room"] for item in items)
    audit.require(len(room_counts) >= 8, f"Collection must cover at least 8 room groups, found {len(room_counts)}")
    for required_room in ("living-room", "study", "bedroom", "kitchen"):
        audit.require(room_counts[required_room] > 0, f"Collection is missing required room {required_room}")
    audit.checked["inventoryItems"] = len(items)
    audit.checked["roomGroups"] = len(room_counts)
    return inventory, items


def audit_specs(audit: Audit, items: list[dict[str, Any]]) -> None:
    for item in items:
        path = ROOT / item["specPath"]
        if not path.is_file():
            audit.errors.append(f"missing spec: {rel(path)}")
            continue
        try:
            spec = read_json(path)
            audit.require(spec.get("id") == item["id"], f"{item['id']} spec id does not match inventory")
            audit.require(spec.get("metadata", {}).get("room") == item["room"], f"{item['id']} room metadata mismatch")
            audit.require(len(spec.get("materials", {})) <= 6, f"{item['id']} exceeds 6 materials")
            audit.require(len(spec.get("parts", [])) <= 64, f"{item['id']} exceeds 64 mesh parts")
            compile_specs.validate_compiled_bounds(spec)
            audit.checked["specs"] += 1
        except Exception as error:  # noqa: BLE001 - audit must collect every item failure
            audit.errors.append(f"invalid spec {rel(path)}: {error}")


def catalog_models(assets: Path) -> dict[str, dict[str, Any]]:
    path = assets / "catalog.json"
    if not path.is_file():
        return {}
    catalog = read_json(path)
    if isinstance(catalog, list):
        models = catalog
    elif isinstance(catalog, dict):
        models = catalog.get("models", catalog.get("assets", []))
    else:
        models = []
    return {
        str(model["id"]): model
        for model in models
        if isinstance(model, dict) and isinstance(model.get("id"), str) and model["id"]
    }


def audit_assets(audit: Audit, items: list[dict[str, Any]], assets: Path) -> None:
    published = catalog_models(assets)
    inventory_ids = {item["id"] for item in items}
    household_models = {
        item_id: model
        for item_id, model in published.items()
        if "household-200" in model.get("metadata", {}).get("tags", [])
    }
    audit.require(
        set(household_models) == inventory_ids,
        "catalog household-200 ids must exactly match the 200-item inventory",
    )
    room_counts = Counter(
        model.get("metadata", {}).get("room") for model in household_models.values()
    )
    for room in sorted({item["room"] for item in items}):
        audit.require(room_counts[room] == 20, f"catalog room {room} must contain exactly 20 household models")
    audit.checked["catalogHouseholdModels"] = len(household_models)
    audit.checked["catalogRoomGroups"] = len(room_counts)
    for item in items:
        item_id = item["id"]
        glb_path = assets / f"{item_id}.glb"
        manifest_path = assets / f"{item_id}.manifest.json"
        validation_path = assets / f"{item_id}.validation.json"
        for path in (glb_path, manifest_path, validation_path):
            if not path.is_file():
                audit.errors.append(f"missing asset: {rel(path)}")
        if not all(path.is_file() for path in (glb_path, manifest_path, validation_path)):
            continue
        try:
            manifest = read_json(manifest_path)
            validation = read_json(validation_path)
            actual_sha = file_sha256(glb_path)
            audit.require(manifest.get("id") == item_id, f"{item_id} manifest id mismatch")
            audit.require(manifest.get("artifacts", {}).get("sha256") == actual_sha, f"{item_id} GLB checksum mismatch")
            audit.require(manifest.get("blender", {}).get("minimumSupportedVersion") == "5.2.0", f"{item_id} lacks Blender 5.2 minimum")
            audit.require(validation.get("passed") is True, f"{item_id} validation did not pass")
            geometry = validation.get("geometry", {})
            audit.require(int(geometry.get("vertexCount", 0)) <= 20000, f"{item_id} exceeds 20,000 vertices")
            audit.require(int(geometry.get("materialCount", 0)) <= 6, f"{item_id} exceeds 6 imported materials")
            model = published.get(item_id)
            audit.require(model is not None, f"{item_id} is absent from catalog.json")
            if model is not None:
                metadata = model.get("metadata", {})
                audit.require(model.get("revision") == "1.0.0", f"{item_id} catalog revision mismatch")
                audit.require(metadata.get("room") == item["room"], f"{item_id} catalog room mismatch")
                audit.require(metadata.get("nameZh") == item["nameZh"], f"{item_id} catalog Chinese name mismatch")
                audit.require(metadata.get("category") == item["category"], f"{item_id} catalog category mismatch")
                audit.require("household-200" in metadata.get("tags", []), f"{item_id} catalog tags lack household-200")
                audit.require(model.get("url") == f"/models/{item_id}.glb", f"{item_id} catalog GLB URL mismatch")
                blueprint_path = assets / f"{item_id}-blueprint.svg"
                audit.require(blueprint_path.is_file(), f"{item_id} blueprint is missing")
                audit.require(
                    model.get("blueprintUrl") == f"/models/{item_id}-blueprint.svg",
                    f"{item_id} catalog blueprint URL mismatch",
                )
            audit.checked["assets"] += 1
        except Exception as error:  # noqa: BLE001
            audit.errors.append(f"invalid assets for {item_id}: {error}")


def main() -> None:
    options = args()
    inventory_path = options.inventory.expanduser().resolve()
    assets = options.assets.expanduser().resolve()
    report_path = options.report.expanduser().resolve()
    audit = Audit()

    try:
        _, items = audit_inventory(audit, inventory_path)
        if options.phase in {"specs", "assets", "all"}:
            audit_specs(audit, items)
        if options.phase in {"assets", "all"}:
            audit_assets(audit, items, assets)
    except Exception as error:  # noqa: BLE001
        audit.errors.append(str(error))

    report = {
        "schemaVersion": 1,
        "collectionId": "household-200",
        "phase": options.phase,
        "auditedAt": datetime.now(timezone.utc).isoformat(),
        "inventory": rel(inventory_path),
        "assets": rel(assets),
        "passed": not audit.errors,
        "checked": dict(sorted(audit.checked.items())),
        "errors": audit.errors,
        "warnings": audit.warnings,
    }
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"COLLECTION_AUDIT={'PASS' if report['passed'] else 'FAIL'}")
    print(f"COLLECTION_AUDIT_REPORT={report_path}")
    if audit.errors:
        for error in audit.errors[:25]:
            print(f"ERROR={error}")
        raise SystemExit(1)


if __name__ == "__main__":
    main()
