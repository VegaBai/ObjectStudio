"""Compile the household inventory into Blender model specification files.

The compiler deliberately uses a controlled family of reusable construction
templates.  This keeps a large collection visually coherent while ensuring
every generated model remains an ordinary schema-v1 model spec that can be
built and validated by the existing Blender 5.2 pipeline.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
from collections import Counter
from pathlib import Path
from typing import Any, Callable


REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_INVENTORY = REPOSITORY_ROOT / "designs" / "household-200" / "inventory.json"
DEFAULT_PALETTE = REPOSITORY_ROOT / "designs" / "household-200" / "style-palette.json"
DEFAULT_OUTPUT = REPOSITORY_ROOT / "designs" / "household-200" / "specs"
ID_PATTERN = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
MATERIAL_FIELDS = {"base_color", "metallic", "roughness", "emission_color", "emission_strength"}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory", type=Path, default=DEFAULT_INVENTORY)
    parser.add_argument("--palette", type=Path, default=DEFAULT_PALETTE)
    parser.add_argument("--output-directory", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument(
        "--report",
        type=Path,
        default=REPOSITORY_ROOT / "designs" / "household-200" / "compile-report.json",
    )
    return parser.parse_args()


def load_json(path: Path) -> dict[str, Any]:
    with path.expanduser().resolve().open("r", encoding="utf-8") as stream:
        value = json.load(stream)
    if not isinstance(value, dict):
        raise ValueError(f"{path} must contain a JSON object")
    return value


def positive_number(value: Any, label: str) -> float:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        raise ValueError(f"{label} must be a number")
    result = float(value)
    if not math.isfinite(result) or result <= 0:
        raise ValueError(f"{label} must be finite and greater than zero")
    return result


def validate_inventory(inventory: dict[str, Any]) -> list[dict[str, Any]]:
    target = inventory.get("targetCount")
    items = inventory.get("items")
    if not isinstance(target, int) or target <= 0:
        raise ValueError("inventory.targetCount must be a positive integer")
    if not isinstance(items, list):
        raise ValueError("inventory.items must be an array")
    if len(items) != target:
        raise ValueError(f"inventory declares {target} items but contains {len(items)}")

    seen: set[str] = set()
    for index, item in enumerate(items):
        label = f"items[{index}]"
        if not isinstance(item, dict):
            raise ValueError(f"{label} must be an object")
        item_id = item.get("id")
        if not isinstance(item_id, str) or not ID_PATTERN.fullmatch(item_id):
            raise ValueError(f"{label}.id must be lowercase kebab-case")
        if item_id in seen:
            raise ValueError(f"duplicate inventory id: {item_id}")
        seen.add(item_id)
        for key in ("nameZh", "nameEn", "room", "category", "archetype", "styleVariant", "specPath"):
            if not isinstance(item.get(key), str) or not item[key].strip():
                raise ValueError(f"{label}.{key} must be a non-empty string")
        expected_spec = f"designs/household-200/specs/{item_id}.json"
        if item["specPath"].replace("\\", "/") != expected_spec:
            raise ValueError(f"{label}.specPath must be {expected_spec}")
        dimensions = item.get("dimensions")
        if not isinstance(dimensions, dict):
            raise ValueError(f"{label}.dimensions must be an object")
        for key in ("width", "depth", "height"):
            positive_number(dimensions.get(key), f"{label}.dimensions.{key}")
        tags = item.get("tags")
        if not isinstance(tags, list) or not tags or not all(isinstance(tag, str) and tag for tag in tags):
            raise ValueError(f"{label}.tags must be a non-empty string array")
    return items


def normalize_material(name: str, definition: Any) -> dict[str, Any]:
    if not isinstance(definition, dict):
        raise ValueError(f"palette material {name} must be an object")
    material = {key: definition[key] for key in MATERIAL_FIELDS if key in definition}
    required = ("base_color", "metallic", "roughness")
    missing = [key for key in required if key not in material]
    if missing:
        raise ValueError(f"palette material {name} is missing: {', '.join(missing)}")
    color = material["base_color"]
    if not isinstance(color, list) or len(color) not in (3, 4):
        raise ValueError(f"palette material {name}.base_color must be RGB or RGBA")
    if len(color) == 3:
        material["base_color"] = [*color, 1.0]
    return material


def palette_materials(palette: dict[str, Any]) -> dict[str, dict[str, Any]]:
    definitions = palette.get("materials")
    if not isinstance(definitions, dict) or not definitions:
        raise ValueError("style palette must contain a non-empty materials object")
    return {name: normalize_material(name, value) for name, value in definitions.items()}


def choose(available: dict[str, Any], *preferred: str) -> str:
    for name in preferred:
        if name in available:
            return name
    return next(iter(available))


def material_roles(available: dict[str, Any], item_id: str) -> dict[str, str]:
    accents = [name for name in ("blush_fabric", "sage_paint", "butter_yellow", "terracotta") if name in available]
    accent = accents[int(hashlib.sha256(item_id.encode("utf-8")).hexdigest()[:8], 16) % len(accents)] if accents else choose(available, "warm_wood")
    return {
        "wood": choose(available, "warm_wood", "light_wood", "terracotta"),
        "wood_light": choose(available, "light_wood", "warm_wood", "soft_white"),
        "fabric": choose(available, "blush_fabric", "cream_fabric", accent),
        "cream": choose(available, "cream_fabric", "soft_white", "butter_yellow"),
        "accent": accent,
        "green": choose(available, "sage_paint", "terracotta", accent),
        "yellow": choose(available, "butter_yellow", "cream_fabric", accent),
        "dark": choose(available, "charcoal", "warm_wood", accent),
        "white": choose(available, "soft_white", "cream_fabric", "light_wood"),
        "glass": choose(available, "glass", "soft_white", "cream_fabric"),
        "light": choose(available, "warm_light", "butter_yellow", "cream_fabric"),
    }


def rounded_box(name: str, size: tuple[float, float, float], location: tuple[float, float, float], material: str) -> dict[str, Any]:
    minimum = min(size)
    return {
        "name": name,
        "primitive": "box",
        "dimensions": {"size": [round(value, 6) for value in size]},
        "location": [round(value, 6) for value in location],
        "material": material,
        "bevel": round(max(0.0004, min(minimum * 0.12, 0.04)), 6),
        "bevel_segments": 3,
        "smooth": False,
    }


def cylinder(name: str, radius: float, depth: float, location: tuple[float, float, float], material: str, segments: int = 32) -> dict[str, Any]:
    return {
        "name": name,
        "primitive": "cylinder",
        "dimensions": {"radius": round(radius, 6), "depth": round(depth, 6)},
        "location": [round(value, 6) for value in location],
        "material": material,
        "segments": segments,
        "bevel": round(max(0.0003, min(min(radius, depth) * 0.08, 0.02)), 6),
        "bevel_segments": 3,
        "smooth": True,
    }


def cone(
    name: str,
    radius1: float,
    radius2: float,
    depth: float,
    location: tuple[float, float, float],
    material: str,
    segments: int = 32,
) -> dict[str, Any]:
    return {
        "name": name,
        "primitive": "cone",
        "dimensions": {"radius1": round(radius1, 6), "radius2": round(radius2, 6), "depth": round(depth, 6)},
        "location": [round(value, 6) for value in location],
        "material": material,
        "segments": segments,
        "bevel": round(max(0.0003, min(min(max(radius1, radius2), depth) * 0.06, 0.012)), 6),
        "bevel_segments": 3,
        "smooth": True,
    }


def torus(
    name: str,
    major_radius: float,
    minor_radius: float,
    location: tuple[float, float, float],
    material: str,
    segments: int = 40,
) -> dict[str, Any]:
    return {
        "name": name,
        "primitive": "torus",
        "dimensions": {"major_radius": round(major_radius, 6), "minor_radius": round(minor_radius, 6)},
        "location": [round(value, 6) for value in location],
        "material": material,
        "segments": segments,
        "minor_segments": 12,
        "smooth": True,
    }


def sphere(name: str, radius: float, location: tuple[float, float, float], material: str) -> dict[str, Any]:
    return {
        "name": name,
        "primitive": "sphere",
        "dimensions": {"radius": round(radius, 6)},
        "location": [round(value, 6) for value in location],
        "material": material,
        "segments": 24,
        "ring_count": 12,
        "smooth": True,
    }


def ellipsoid(name: str, size: tuple[float, float, float], location: tuple[float, float, float], material: str) -> dict[str, Any]:
    return {
        "name": name,
        "primitive": "ellipsoid",
        "dimensions": {"size": [round(value, 6) for value in size]},
        "location": [round(value, 6) for value in location],
        "material": material,
        "segments": 24,
        "ring_count": 12,
        "smooth": True,
    }


def template_sofa(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    leg_h, base_h = h * 0.08, h * 0.22
    back_h, back_t = h - leg_h - base_h, d * 0.18
    parts = [
        rounded_box("base", (w, d, base_h), (0, 0, leg_h + base_h / 2), m["fabric"]),
        rounded_box("back", (w, back_t, back_h), (0, (d - back_t) / 2, leg_h + base_h + back_h / 2), m["fabric"]),
    ]
    leg_w = min(w, d) * 0.08
    for ix, x in enumerate((-w * 0.4, w * 0.4)):
        for iy, y in enumerate((-d * 0.35, d * 0.35)):
            parts.append(rounded_box(f"leg_{ix}_{iy}", (leg_w, leg_w, leg_h), (x, y, leg_h / 2), m["wood"]))
    arm_w, arm_h = w * 0.12, h * 0.36
    for index, x in enumerate((-(w - arm_w) / 2, (w - arm_w) / 2)):
        parts.append(rounded_box(f"arm_{index}", (arm_w, d * 0.82, arm_h), (x, -d * 0.04, leg_h + base_h + arm_h / 2), m["fabric"]))
    cushion_h = h * 0.13
    parts.append(ellipsoid("seat_cushion", (w * 0.68, d * 0.64, cushion_h), (0, -d * 0.1, leg_h + base_h + cushion_h / 2), m["cream"]))
    return parts


def template_chair(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    seat_z, seat_t = h * 0.45, h * 0.12
    leg_t = min(w, d) * 0.09
    parts: list[dict[str, Any]] = [rounded_box("seat", (w, d, seat_t), (0, 0, seat_z), m["fabric"])]
    leg_h = seat_z - seat_t / 2
    for ix, x in enumerate((-w * 0.38, w * 0.38)):
        for iy, y in enumerate((-d * 0.36, d * 0.36)):
            parts.append(rounded_box(f"leg_{ix}_{iy}", (leg_t, leg_t, leg_h), (x, y, leg_h / 2), m["wood"]))
    back_bottom = seat_z + seat_t / 2
    back_t = d * 0.16
    parts.append(rounded_box("back", (w * 0.9, back_t, h - back_bottom), (0, (d - back_t) / 2, (h + back_bottom) / 2), m["fabric"]))
    return parts


def template_stool(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    top_t = h * 0.18
    parts = [rounded_box("top", (w, d, top_t), (0, 0, h - top_t / 2), m["fabric"])]
    leg_t = min(w, d) * 0.11
    leg_h = h - top_t
    for ix, x in enumerate((-w * 0.36, w * 0.36)):
        for iy, y in enumerate((-d * 0.34, d * 0.34)):
            parts.append(rounded_box(f"leg_{ix}_{iy}", (leg_t, leg_t, leg_h), (x, y, leg_h / 2), m["wood"]))
    return parts


def template_table(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    top_t = max(h * 0.1, 0.025)
    parts = [rounded_box("top", (w, d, top_t), (0, 0, h - top_t / 2), m["wood_light"])]
    leg_t = min(w, d) * 0.08
    leg_h = h - top_t
    for ix, x in enumerate((-w * 0.41, w * 0.41)):
        for iy, y in enumerate((-d * 0.39, d * 0.39)):
            parts.append(rounded_box(f"leg_{ix}_{iy}", (leg_t, leg_t, leg_h), (x, y, leg_h / 2), m["wood"]))
    apron_h = h * 0.1
    parts.append(rounded_box("apron", (w * 0.82, d * 0.12, apron_h), (0, d * 0.35, h - top_t - apron_h / 2), m["accent"]))
    return parts


def template_shelf(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    t = min(w, d, h) * 0.07
    parts = [
        rounded_box("left_side", (t, d, h), (-(w - t) / 2, 0, h / 2), m["green"]),
        rounded_box("right_side", (t, d, h), ((w - t) / 2, 0, h / 2), m["green"]),
        rounded_box("back", (w - 2 * t, d * 0.08, h), (0, (d - d * 0.08) / 2, h / 2), m["wood_light"]),
    ]
    for index, z in enumerate((t / 2, h * 0.34, h * 0.66, h - t / 2)):
        parts.append(rounded_box(f"shelf_{index}", (w - 2 * t, d, t), (0, 0, z), m["wood"]))
    return parts


def template_cabinet(w: float, d: float, h: float, m: dict[str, str], drawers: bool = False) -> list[dict[str, Any]]:
    parts = [rounded_box("body", (w, d, h), (0, 0, h / 2), m["wood_light"])]
    front_t = min(d * 0.035, 0.015)
    if drawers:
        rows = 3
        row_h = h * 0.23
        for index in range(rows):
            z = h * (0.22 + index * 0.27)
            parts.append(rounded_box(f"drawer_{index}", (w * 0.86, front_t, row_h), (0, -(d - front_t) / 2, z), m["accent"] if index == 1 else m["cream"]))
            knob_radius = min(w, h) * 0.025
            parts.append(sphere(f"knob_{index}", knob_radius, (0, -d / 2 + knob_radius, z), m["wood"]))
    else:
        door_w = w * 0.42
        for index, x in enumerate((-w * 0.23, w * 0.23)):
            parts.append(rounded_box(f"door_{index}", (door_w, front_t, h * 0.82), (x, -(d - front_t) / 2, h * 0.52), m["cream"] if index == 0 else m["green"]))
            knob_radius = min(w, h) * 0.025
            parts.append(sphere(f"knob_{index}", knob_radius, (x * 0.35, -d / 2 + knob_radius, h * 0.52), m["wood"]))
    return parts


def template_bed(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    base_h = h * 0.22
    mattress_h = h * 0.23
    head_t = d * 0.1
    return [
        rounded_box("base", (w, d, base_h), (0, 0, base_h / 2), m["wood"]),
        rounded_box("mattress", (w * 0.96, d * 0.88, mattress_h), (0, -d * 0.04, base_h + mattress_h / 2), m["cream"]),
        rounded_box("headboard", (w, head_t, h), (0, (d - head_t) / 2, h / 2), m["green"]),
        rounded_box("blanket", (w * 0.86, d * 0.45, h * 0.08), (0, -d * 0.18, base_h + mattress_h + h * 0.04), m["fabric"]),
        ellipsoid("pillow", (w * 0.48, d * 0.2, h * 0.11), (0, d * 0.25, base_h + mattress_h + h * 0.055), m["white"]),
    ]


def template_lamp(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    base_h = h * 0.08
    shade_h = h * 0.34
    stem_h = h - base_h - shade_h
    return [
        rounded_box("base", (w, d, base_h), (0, 0, base_h / 2), m["wood"]),
        cylinder("stem", min(w, d) * 0.08, stem_h, (0, 0, base_h + stem_h / 2), m["green"], 24),
        rounded_box("shade", (w, d, shade_h), (0, 0, h - shade_h / 2), m["light"]),
        sphere("switch", min(w, d) * 0.04, (0, -d * 0.18, base_h * 0.65), m["accent"]),
    ]


def template_plant(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    pot_h = h * 0.34
    parts = [
        rounded_box("pot", (w * 0.48, d * 0.48, pot_h), (0, 0, pot_h / 2), m["accent"]),
        cylinder("stem", min(w, d) * 0.06, h * 0.42, (0, 0, pot_h + h * 0.15), m["green"], 20),
        ellipsoid("top_leaf", (w * 0.34, d * 0.34, h * 0.58), (0, 0, h * 0.71), m["green"]),
        ellipsoid("left_leaf", (w * 0.32, d * 0.42, h * 0.42), (-w * 0.34, 0, h * 0.64), m["green"]),
        ellipsoid("right_leaf", (w * 0.32, d * 0.42, h * 0.42), (w * 0.34, 0, h * 0.64), m["green"]),
        ellipsoid("front_leaf", (w * 0.42, d * 0.32, h * 0.38), (0, -d * 0.34, h * 0.56), m["yellow"]),
        ellipsoid("back_leaf", (w * 0.42, d * 0.32, h * 0.38), (0, d * 0.34, h * 0.59), m["green"]),
    ]
    return parts


def template_frame(w: float, d: float, h: float, m: dict[str, str], mirror: bool = False) -> list[dict[str, Any]]:
    frame = rounded_box("frame", (w, d, h), (0, 0, h / 2), m["wood"])
    inset_d = max(d * 0.12, 0.002)
    inset = rounded_box("inset", (w * 0.78, inset_d, h * 0.78), (0, -(d - inset_d) / 2, h / 2), m["glass"] if mirror else m["fabric"])
    return [frame, inset]


def template_container(w: float, d: float, h: float, m: dict[str, str], material: str | None = None) -> list[dict[str, Any]]:
    body_material = material or m["wood_light"]
    rim_h = h * 0.12
    label_d = max(d * 0.025, 0.002)
    return [
        rounded_box("body", (w, d, h), (0, 0, h / 2), body_material),
        rounded_box("rim", (w * 0.94, d * 0.94, rim_h), (0, 0, h - rim_h / 2), m["accent"]),
        rounded_box("label", (w * 0.46, label_d, h * 0.22), (0, -(d - label_d) / 2, h * 0.48), m["cream"]),
    ]


def template_appliance(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    control_d = max(d * 0.025, 0.003)
    parts = [
        rounded_box("body", (w, d, h), (0, 0, h / 2), m["cream"]),
        rounded_box("control_panel", (w * 0.72, control_d, h * 0.16), (0, -(d - control_d) / 2, h * 0.72), m["green"]),
        rounded_box("door", (w * 0.8, control_d, h * 0.42), (0, -(d - control_d) / 2, h * 0.36), m["glass"]),
    ]
    knob_r = min(w, h) * 0.045
    parts.extend(
        [
            sphere("knob_left", knob_r, (-w * 0.22, -d / 2 + knob_r, h * 0.72), m["accent"]),
            sphere("knob_right", knob_r, (w * 0.22, -d / 2 + knob_r, h * 0.72), m["yellow"]),
        ]
    )
    return parts


def template_refrigerator(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    front_d = max(d * 0.025, 0.004)
    handle_w = max(w * 0.035, 0.012)
    return [
        rounded_box("body", (w, d, h), (0, 0, h / 2), m["cream"]),
        rounded_box("upper_door", (w * 0.91, front_d, h * 0.58), (0, -d / 2 + front_d / 2, h * 0.68), m["green"]),
        rounded_box("lower_door", (w * 0.91, front_d, h * 0.27), (0, -d / 2 + front_d / 2, h * 0.19), m["accent"]),
        rounded_box("upper_handle", (handle_w, front_d * 1.4, h * 0.32), (w * 0.38, -d / 2 + front_d * 0.7, h * 0.66), m["wood"]),
        rounded_box("lower_handle", (handle_w, front_d * 1.4, h * 0.15), (w * 0.38, -d / 2 + front_d * 0.7, h * 0.2), m["wood"]),
    ]


def template_front_loader(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    front_d = max(d * 0.026, 0.004)
    door_d = max(d * 0.045, 0.006)
    return [
        rounded_box("body", (w, d, h), (0, 0, h / 2), m["cream"]),
        rounded_box("control_panel", (w * 0.86, front_d, h * 0.16), (0, -d / 2 + front_d / 2, h * 0.82), m["green"]),
        ellipsoid("door_rim", (w * 0.62, door_d, h * 0.48), (0, -d / 2 + door_d / 2, h * 0.46), m["dark"]),
        ellipsoid("door_glass", (w * 0.48, door_d * 1.08, h * 0.36), (0, -d / 2 + door_d * 0.54, h * 0.46), m["glass"]),
        sphere("dial", min(w, h) * 0.045, (w * 0.23, -d / 2 + min(w, h) * 0.045, h * 0.82), m["accent"]),
    ]


def template_oven_range(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    front_d = max(d * 0.026, 0.004)
    burner_h = max(h * 0.018, 0.006)
    parts = [
        rounded_box("body", (w, d, h), (0, 0, h / 2), m["cream"]),
        rounded_box("oven_window", (w * 0.78, front_d, h * 0.42), (0, -d / 2 + front_d / 2, h * 0.38), m["glass"]),
        rounded_box("control_panel", (w * 0.9, front_d, h * 0.17), (0, -d / 2 + front_d / 2, h * 0.78), m["green"]),
        rounded_box("cooktop", (w * 0.94, d * 0.9, burner_h), (0, 0, h - burner_h / 2), m["dark"]),
    ]
    radius = min(w, d) * 0.115
    for index, (x, y) in enumerate(((-w * 0.23, -d * 0.22), (w * 0.23, -d * 0.22), (-w * 0.23, d * 0.22), (w * 0.23, d * 0.22))):
        parts.append(cylinder(f"burner_{index}", radius, burner_h * 1.08, (x, y, h - burner_h * 0.54), m["wood"], 28))
    return parts


def template_microwave(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    front_d = max(d * 0.03, 0.004)
    return [
        rounded_box("body", (w, d, h), (0, 0, h / 2), m["cream"]),
        rounded_box("window", (w * 0.62, front_d, h * 0.68), (-w * 0.1, -d / 2 + front_d / 2, h * 0.5), m["glass"]),
        rounded_box("controls", (w * 0.18, front_d, h * 0.68), (w * 0.36, -d / 2 + front_d / 2, h * 0.5), m["green"]),
        sphere("dial", min(w, h) * 0.055, (w * 0.36, -d / 2 + min(w, h) * 0.055, h * 0.28), m["accent"]),
    ]


def template_toaster(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    slot_h = max(h * 0.025, 0.003)
    return [
        rounded_box("body", (w, d, h), (0, 0, h / 2), m["accent"]),
        rounded_box("slot_left", (w * 0.34, d * 0.56, slot_h), (-w * 0.21, 0, h - slot_h / 2), m["dark"]),
        rounded_box("slot_right", (w * 0.34, d * 0.56, slot_h), (w * 0.21, 0, h - slot_h / 2), m["dark"]),
        sphere("dial", min(d, h) * 0.09, (w * 0.32, -d / 2 + min(d, h) * 0.09, h * 0.42), m["yellow"]),
    ]


def template_kettle(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    base_h = h * 0.08
    lid_h = h * 0.12
    return [
        rounded_box("base", (w, d, base_h), (0, 0, base_h / 2), m["dark"]),
        ellipsoid("body", (w * 0.78, d * 0.88, h * 0.7), (0, 0, h * 0.43), m["cream"]),
        cylinder("lid", min(w, d) * 0.28, lid_h, (0, 0, h - lid_h / 2), m["green"], 28),
        rounded_box("spout", (w * 0.28, d * 0.25, h * 0.2), (-w * 0.34, 0, h * 0.57), m["cream"]),
        rounded_box("handle_left", (w * 0.08, d * 0.16, h * 0.46), (w * 0.37, 0, h * 0.54), m["wood"]),
        rounded_box("handle_top", (w * 0.28, d * 0.16, h * 0.08), (w * 0.27, 0, h * 0.75), m["wood"]),
    ]


def template_counter_blender(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [
        rounded_box("base", (w, d, h * 0.24), (0, 0, h * 0.12), m["accent"]),
        rounded_box("jar", (w * 0.7, d * 0.7, h * 0.58), (0, 0, h * 0.53), m["glass"]),
        rounded_box("lid", (w * 0.76, d * 0.76, h * 0.12), (0, 0, h * 0.94), m["green"]),
        sphere("button", min(w, d) * 0.055, (0, -d / 2 + min(w, d) * 0.055, h * 0.12), m["yellow"]),
    ]


def template_coffee_maker(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [
        rounded_box("base", (w, d, h * 0.12), (0, 0, h * 0.06), m["dark"]),
        rounded_box("tower", (w, d * 0.84, h * 0.72), (0, d * 0.08, h * 0.64), m["cream"]),
        ellipsoid("carafe", (w * 0.64, d * 0.62, h * 0.42), (0, -d * 0.14, h * 0.29), m["glass"]),
        rounded_box("carafe_handle", (w * 0.12, d * 0.14, h * 0.28), (w * 0.38, -d * 0.12, h * 0.31), m["wood"]),
        sphere("button", min(w, d) * 0.045, (w * 0.24, -d / 2 + min(w, d) * 0.045, h * 0.68), m["accent"]),
    ]


def template_printer(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    tray_h = max(h * 0.05, 0.004)
    return [
        rounded_box("body", (w, d, h), (0, 0, h / 2), m["cream"]),
        rounded_box("top_lid", (w * 0.82, d * 0.7, tray_h), (0, d * 0.04, h - tray_h / 2), m["green"]),
        rounded_box("output_slot", (w * 0.62, max(d * 0.035, 0.004), h * 0.17), (0, -d / 2 + max(d * 0.035, 0.004) / 2, h * 0.36), m["dark"]),
        rounded_box("paper", (w * 0.52, d * 0.28, tray_h), (0, -d * 0.32, h * 0.25), m["white"]),
    ]


def template_iron(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [
        rounded_box("sole", (w, d, h * 0.18), (0, 0, h * 0.09), m["dark"]),
        ellipsoid("body", (w * 0.82, d * 0.78, h * 0.54), (-w * 0.03, 0, h * 0.38), m["accent"]),
        rounded_box("handle_left", (w * 0.1, d * 0.22, h * 0.5), (-w * 0.24, 0, h * 0.67), m["cream"]),
        rounded_box("handle_right", (w * 0.1, d * 0.22, h * 0.5), (w * 0.24, 0, h * 0.67), m["cream"]),
        rounded_box("handle_top", (w * 0.58, d * 0.22, h * 0.12), (0, 0, h * 0.94), m["cream"]),
    ]


def template_vacuum(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    head_h = h * 0.12
    pole_r = min(w, d) * 0.055
    return [
        rounded_box("floor_head", (w, d, head_h), (0, 0, head_h / 2), m["dark"]),
        ellipsoid("motor_body", (w * 0.72, d * 0.66, h * 0.34), (0, 0, h * 0.29), m["accent"]),
        cylinder("handle_pole", pole_r, h * 0.62, (0, d * 0.05, h * 0.62), m["wood"], 20),
        rounded_box("grip", (w * 0.48, d * 0.18, h * 0.12), (w * 0.17, d * 0.05, h * 0.94), m["green"]),
        sphere("wheel_left", min(w, d) * 0.09, (-w * 0.36, d * 0.25, h * 0.18), m["yellow"]),
        sphere("wheel_right", min(w, d) * 0.09, (w * 0.36, d * 0.25, h * 0.18), m["yellow"]),
    ]


def template_garment_steamer(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    base_h = h * 0.1
    return [
        rounded_box("base", (w, d, base_h), (0, 0, base_h / 2), m["accent"]),
        rounded_box("water_tank", (w * 0.62, d * 0.62, h * 0.24), (0, 0, h * 0.2), m["glass"]),
        cylinder("pole", min(w, d) * 0.045, h * 0.74, (0, 0, h * 0.56), m["wood"], 20),
        rounded_box("hanger", (w * 0.76, d * 0.2, h * 0.12), (0, 0, h * 0.94), m["green"]),
        rounded_box("steam_head", (w * 0.28, d * 0.34, h * 0.14), (w * 0.32, 0, h * 0.78), m["cream"]),
    ]


def template_screen(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    base_h = h * 0.08
    panel_h = h * 0.78
    panel_d = d * 0.34
    return [
        rounded_box("base", (w * 0.54, d, base_h), (0, 0, base_h / 2), m["wood"]),
        rounded_box("stand", (w * 0.1, d * 0.18, h - panel_h), (0, 0, (h - panel_h) / 2), m["dark"]),
        rounded_box("screen", (w, panel_d, panel_h), (0, 0, h - panel_h / 2), m["dark"]),
        rounded_box("display", (w * 0.9, max(panel_d * 0.08, 0.002), panel_h * 0.82), (0, -(panel_d - max(panel_d * 0.08, 0.002)) / 2, h - panel_h / 2), m["glass"]),
    ]


def template_radial(w: float, d: float, h: float, m: dict[str, str], kind: str) -> list[dict[str, Any]]:
    is_round = abs(w - d) / max(w, d) <= 0.005
    if kind == "plate" and not is_round:
        rim_h = h * 0.34
        rim_t = min(w, d) * 0.07
        return [
            rounded_box("tray_base", (w, d, h * 0.45), (0, 0, h * 0.225), m["white"]),
            rounded_box("rim_left", (rim_t, d, rim_h), (-(w - rim_t) / 2, 0, h - rim_h / 2), m["accent"]),
            rounded_box("rim_right", (rim_t, d, rim_h), ((w - rim_t) / 2, 0, h - rim_h / 2), m["accent"]),
            rounded_box("rim_front", (w * 0.86, rim_t, rim_h), (0, -(d - rim_t) / 2, h - rim_h / 2), m["accent"]),
            rounded_box("rim_back", (w * 0.86, rim_t, rim_h), (0, (d - rim_t) / 2, h - rim_h / 2), m["accent"]),
        ]
    if not is_round:
        base_h = h * 0.08
        cap_h = h * 0.12
        return [
            rounded_box("base", (w, d, base_h), (0, 0, base_h / 2), m["white"]),
            ellipsoid("body", (w, d, h * 0.68), (0, 0, h * 0.42), m["accent"]),
            cylinder("neck", min(w, d) * 0.19, h * 0.22, (0, 0, h * 0.79), m["white"], 30),
            cylinder("cap", min(w, d) * 0.25, cap_h, (0, 0, h - cap_h / 2), m["green"], 30),
        ]

    radius = w / 2
    if kind == "plate":
        minor = min(radius * 0.1, h * 0.18)
        return [
            cylinder("plate_base", radius, h * 0.42, (0, 0, h * 0.21), m["white"], 48),
            torus("raised_rim", radius - minor, minor, (0, 0, h - minor), m["accent"], 48),
            cylinder("inner_glaze", radius * 0.72, h * 0.06, (0, 0, h * 0.58), m["cream"], 48),
        ]
    if kind == "bowl":
        minor = min(radius * 0.1, h * 0.12)
        return [
            cone("bowl_body", radius * 0.36, radius * 0.88, h * 0.76, (0, 0, h * 0.38), m["white"], 48),
            torus("bowl_rim", radius - minor, minor, (0, 0, h - minor), m["accent"], 48),
            cylinder("bowl_inside", radius * 0.72, h * 0.05, (0, 0, h * 0.83), m["cream"], 48),
        ]
    if kind in {"bottle", "vase"}:
        base_h = h * 0.08
        lip_minor = min(radius * 0.09, h * 0.035)
        return [
            cylinder("base", radius, base_h, (0, 0, base_h / 2), m["accent"], 40),
            ellipsoid("body", (w * 0.92, d * 0.92, h * 0.68), (0, 0, h * 0.4), m["accent"]),
            cylinder("neck", radius * 0.34, h * 0.26, (0, 0, h * 0.79), m["white"], 36),
            torus("lip", radius * 0.38 - lip_minor, lip_minor, (0, 0, h - lip_minor), m["green"], 36),
        ]

    minor = min(radius * 0.09, h * 0.035)
    return [
        cone("cup_body", radius * 0.78, radius * 0.95, h * 0.88, (0, 0, h * 0.44), m["white"], 40),
        torus("cup_rim", radius - minor, minor, (0, 0, h - minor), m["accent"], 40),
        cylinder("cup_inside", radius * 0.72, h * 0.045, (0, 0, h * 0.91), m["cream"], 40),
    ]


def template_mug(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    body_radius = d / 2
    body_x = -w / 2 + body_radius
    minor = min(body_radius * 0.09, h * 0.035)
    handle_t = min((w - d) * 0.32, h * 0.12)
    handle_t = max(handle_t, min(w, d, h) * 0.07)
    handle_x = w / 2 - handle_t / 2
    bridge_w = max(w / 2 - handle_t / 2 - (body_x + body_radius * 0.72), handle_t)
    bridge_x = handle_x - bridge_w / 2
    return [
        cone("mug_body", body_radius * 0.82, body_radius * 0.95, h * 0.88, (body_x, 0, h * 0.44), m["white"], 40),
        torus("mug_rim", body_radius - minor, minor, (body_x, 0, h - minor), m["accent"], 40),
        cylinder("mug_inside", body_radius * 0.72, h * 0.045, (body_x, 0, h * 0.91), m["cream"], 40),
        rounded_box("handle_outer", (handle_t, d * 0.28, h * 0.52), (handle_x, 0, h * 0.5), m["accent"]),
        rounded_box("handle_top", (bridge_w, d * 0.28, handle_t), (bridge_x, 0, h * 0.73), m["accent"]),
        rounded_box("handle_bottom", (bridge_w, d * 0.28, handle_t), (bridge_x, 0, h * 0.27), m["accent"]),
    ]


def template_wine_glass(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    radius = min(w, d) / 2
    base_h = h * 0.06
    minor = min(radius * 0.08, h * 0.018)
    return [
        cylinder("foot", radius, base_h, (0, 0, base_h / 2), m["glass"], 40),
        cylinder("stem", radius * 0.09, h * 0.46, (0, 0, h * 0.29), m["glass"], 24),
        cone("bowl", radius * 0.22, radius * 0.88, h * 0.4, (0, 0, h * 0.72), m["glass"], 40),
        torus("rim", radius - minor, minor, (0, 0, h - minor), m["white"], 40),
    ]


def template_salt_pepper(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    radius = d / 2
    offset = w / 2 - radius
    parts: list[dict[str, Any]] = []
    for name, x, body_material in (("salt", -offset, m["white"]), ("pepper", offset, m["accent"])):
        parts.extend(
            [
                cylinder(f"{name}_body", radius, h * 0.82, (x, 0, h * 0.41), body_material, 32),
                cylinder(f"{name}_cap", radius * 0.82, h * 0.18, (x, 0, h * 0.91), m["dark"], 32),
            ]
        )
    return parts


def template_cookware(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    radius = d / 2
    pan_x = -w / 2 + radius
    handle_length = max(w - d, w * 0.18)
    minor = min(radius * 0.08, h * 0.08)
    return [
        cylinder("pan_body", radius, h * 0.64, (pan_x, 0, h * 0.32), m["dark"], 44),
        torus("pan_rim", radius - minor, minor, (pan_x, 0, h - minor), m["cream"], 44),
        cylinder("cooking_surface", radius * 0.74, h * 0.05, (pan_x, 0, h * 0.72), m["accent"], 44),
        rounded_box("handle", (handle_length, d * 0.24, h * 0.28), (d / 2, 0, h * 0.55), m["wood"]),
    ]


def template_sanitary(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    accent_r = min(w, d) * 0.045
    return [
        rounded_box("body", (w, d, h), (0, 0, h / 2), m["white"]),
        rounded_box("basin", (w * 0.76, d * 0.68, h * 0.12), (0, -d * 0.06, h * 0.76), m["glass"]),
        cylinder("fixture", min(w, d) * 0.07, h * 0.22, (0, d * 0.18, h * 0.89), m["dark"], 24),
        sphere("accent", accent_r, (w * 0.22, -d / 2 + accent_r, h * 0.54), m["accent"]),
    ]


def template_bathtub(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    base_h = h * 0.12
    wall_t = d * 0.09
    tall_h = h - base_h
    front_h = h * 0.43
    faucet_r = min(w, d) * 0.025
    return [
        rounded_box("base", (w, d, base_h), (0, 0, base_h / 2), m["white"]),
        rounded_box("back_wall", (w, wall_t, tall_h), (0, (d - wall_t) / 2, base_h + tall_h / 2), m["white"]),
        rounded_box("front_wall", (w, wall_t, front_h), (0, -(d - wall_t) / 2, base_h + front_h / 2), m["cream"]),
        rounded_box("left_wall", (wall_t, d * 0.82, tall_h), (-(w - wall_t) / 2, 0, base_h + tall_h / 2), m["white"]),
        rounded_box("right_wall", (wall_t, d * 0.82, tall_h), ((w - wall_t) / 2, 0, base_h + tall_h / 2), m["white"]),
        rounded_box("inner_floor", (w * 0.82, d * 0.63, h * 0.07), (0, 0, base_h + h * 0.055), m["glass"]),
        cylinder("faucet", faucet_r, h * 0.3, (w * 0.33, d * 0.29, h * 0.79), m["dark"], 24),
        sphere("drain", faucet_r * 1.15, (0, 0, base_h + h * 0.095), m["dark"]),
    ]


def template_wash_basin(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    base_h = h * 0.16
    rim_t = min(w, d) * 0.09
    rim_h = h - base_h
    return [
        rounded_box("base", (w, d, base_h), (0, 0, base_h / 2), m["white"]),
        rounded_box("left_rim", (rim_t, d, rim_h), (-(w - rim_t) / 2, 0, base_h + rim_h / 2), m["white"]),
        rounded_box("right_rim", (rim_t, d, rim_h), ((w - rim_t) / 2, 0, base_h + rim_h / 2), m["white"]),
        rounded_box("front_rim", (w * 0.82, rim_t, rim_h * 0.62), (0, -(d - rim_t) / 2, base_h + rim_h * 0.31), m["cream"]),
        rounded_box("back_rim", (w * 0.82, rim_t, rim_h), (0, (d - rim_t) / 2, base_h + rim_h / 2), m["white"]),
        rounded_box("basin_floor", (w * 0.68, d * 0.58, h * 0.08), (0, -d * 0.03, base_h + h * 0.07), m["glass"]),
        sphere("drain", min(w, d) * 0.035, (0, -d * 0.04, base_h + h * 0.11), m["dark"]),
    ]


def template_toilet(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    seat_h = h * 0.18
    seat_y = -d * 0.16
    front_d = max(d * 0.03, 0.004)
    return [
        rounded_box("pedestal", (w * 0.56, d * 0.5, h * 0.34), (0, -d * 0.05, h * 0.17), m["white"]),
        ellipsoid("bowl", (w, d * 0.68, h * 0.32), (0, seat_y, h * 0.42), m["white"]),
        ellipsoid("seat", (w * 0.92, d * 0.62, seat_h), (0, seat_y, h * 0.55), m["cream"]),
        ellipsoid("seat_opening", (w * 0.58, d * 0.38, h * 0.06), (0, seat_y - d * 0.02, h * 0.63), m["glass"]),
        rounded_box("tank", (w * 0.86, d * 0.32, h * 0.64), (0, d * 0.34, h * 0.68), m["white"]),
        rounded_box("flush", (w * 0.18, front_d, h * 0.08), (0, d * 0.5 - front_d / 2, h * 0.91), m["accent"]),
    ]


def template_utility_sink(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    cabinet_h = h * 0.68
    rim_t = min(w, d) * 0.08
    basin_h = h * 0.22
    faucet_r = min(w, d) * 0.035
    return [
        rounded_box("cabinet", (w, d, cabinet_h), (0, 0, cabinet_h / 2), m["green"]),
        rounded_box("left_rim", (rim_t, d, basin_h), (-(w - rim_t) / 2, 0, cabinet_h + basin_h / 2), m["white"]),
        rounded_box("right_rim", (rim_t, d, basin_h), ((w - rim_t) / 2, 0, cabinet_h + basin_h / 2), m["white"]),
        rounded_box("front_rim", (w * 0.84, rim_t, basin_h * 0.62), (0, -(d - rim_t) / 2, cabinet_h + basin_h * 0.31), m["cream"]),
        rounded_box("back_rim", (w * 0.84, rim_t, basin_h), (0, (d - rim_t) / 2, cabinet_h + basin_h / 2), m["white"]),
        rounded_box("basin_floor", (w * 0.7, d * 0.6, h * 0.06), (0, 0, cabinet_h + h * 0.04), m["glass"]),
        cylinder("faucet", faucet_r, h * 0.28, (w * 0.23, d * 0.32, h * 0.86), m["dark"], 24),
    ]


def template_toy(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    face_r = min(w, d, h) * 0.055
    return [
        ellipsoid("body", (w, d, h), (0, 0, h / 2), m["accent"]),
        sphere("eye_left", face_r, (-w * 0.18, -d / 2 + face_r, h * 0.62), m["dark"]),
        sphere("eye_right", face_r, (w * 0.18, -d / 2 + face_r, h * 0.62), m["dark"]),
        rounded_box("belly", (w * 0.5, max(d * 0.04, 0.003), h * 0.3), (0, -(d - max(d * 0.04, 0.003)) / 2, h * 0.32), m["cream"]),
    ]


def template_teddy_bear(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    """Build a readable seated teddy silhouette while preserving exact bounds."""
    head_h = h * 0.43
    ear_w = w * 0.24
    eye_r = min(w, d, h) * 0.038
    muzzle_d = max(d * 0.07, 0.004)
    parts = [
        ellipsoid("torso", (w * 0.7, d * 0.78, h * 0.5), (0, 0, h * 0.39), m["accent"]),
        ellipsoid("head", (w * 0.78, d, head_h), (0, 0, h - head_h / 2), m["accent"]),
        ellipsoid("ear_left", (ear_w, d * 0.48, h * 0.2), (-(w - ear_w) / 2, d * 0.08, h * 0.86), m["accent"]),
        ellipsoid("ear_right", (ear_w, d * 0.48, h * 0.2), ((w - ear_w) / 2, d * 0.08, h * 0.86), m["accent"]),
        ellipsoid("leg_left", (w * 0.34, d * 0.68, h * 0.24), (-w * 0.22, -d * 0.05, h * 0.12), m["accent"]),
        ellipsoid("leg_right", (w * 0.34, d * 0.68, h * 0.24), (w * 0.22, -d * 0.05, h * 0.12), m["accent"]),
        ellipsoid("arm_left", (w * 0.22, d * 0.48, h * 0.34), (-w * 0.36, -d * 0.03, h * 0.39), m["accent"]),
        ellipsoid("arm_right", (w * 0.22, d * 0.48, h * 0.34), (w * 0.36, -d * 0.03, h * 0.39), m["accent"]),
        ellipsoid("muzzle", (w * 0.34, muzzle_d, h * 0.17), (0, -d / 2 + muzzle_d / 2, h * 0.68), m["cream"]),
        sphere("eye_left", eye_r, (-w * 0.14, -d / 2 + eye_r, h * 0.79), m["dark"]),
        sphere("eye_right", eye_r, (w * 0.14, -d / 2 + eye_r, h * 0.79), m["dark"]),
        sphere("nose", eye_r * 1.12, (0, -d / 2 + eye_r * 1.12, h * 0.7), m["dark"]),
    ]
    return parts


def template_doll(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    head_h = h * 0.3
    eye_r = min(w, d, h) * 0.035
    return [
        ellipsoid("head", (w * 0.58, d, head_h), (0, 0, h - head_h / 2), m["cream"]),
        ellipsoid("hair", (w * 0.62, d * 0.62, h * 0.22), (0, d * 0.16, h * 0.88), m["wood"]),
        rounded_box("dress", (w * 0.6, d * 0.68, h * 0.43), (0, 0, h * 0.48), m["fabric"]),
        ellipsoid("arm_left", (w * 0.2, d * 0.46, h * 0.4), (-(w * 0.4), 0, h * 0.52), m["cream"]),
        ellipsoid("arm_right", (w * 0.2, d * 0.46, h * 0.4), (w * 0.4, 0, h * 0.52), m["cream"]),
        rounded_box("leg_left", (w * 0.16, d * 0.34, h * 0.3), (-w * 0.18, 0, h * 0.15), m["cream"]),
        rounded_box("leg_right", (w * 0.16, d * 0.34, h * 0.3), (w * 0.18, 0, h * 0.15), m["cream"]),
        ellipsoid("eye_left", (eye_r * 2, eye_r, eye_r * 2), (-w * 0.1, -d / 2 + eye_r / 2, h * 0.87), m["dark"]),
        ellipsoid("eye_right", (eye_r * 2, eye_r, eye_r * 2), (w * 0.1, -d / 2 + eye_r / 2, h * 0.87), m["dark"]),
    ]


def template_toy_car(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    wheel_r = min(d, h) * 0.17
    return [
        rounded_box("chassis", (w, d * 0.72, h * 0.48), (0, 0, h * 0.42), m["accent"]),
        rounded_box("cabin", (w * 0.5, d * 0.66, h * 0.38), (-w * 0.06, 0, h * 0.81), m["cream"]),
        rounded_box("windshield", (w * 0.24, max(d * 0.04, 0.003), h * 0.2), (w * 0.14, -d * 0.34, h * 0.8), m["glass"]),
        sphere("wheel_front_left", wheel_r, (-w * 0.3, -d / 2 + wheel_r, wheel_r), m["dark"]),
        sphere("wheel_front_right", wheel_r, (w * 0.3, -d / 2 + wheel_r, wheel_r), m["dark"]),
        sphere("wheel_back_left", wheel_r, (-w * 0.3, d / 2 - wheel_r, wheel_r), m["dark"]),
        sphere("wheel_back_right", wheel_r, (w * 0.3, d / 2 - wheel_r, wheel_r), m["dark"]),
    ]


def template_building_blocks(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [
        rounded_box("tray", (w, d, h * 0.14), (0, 0, h * 0.07), m["wood"]),
        rounded_box("tall_block", (w * 0.22, d * 0.26, h * 0.86), (-w * 0.25, d * 0.16, h * 0.57), m["green"]),
        rounded_box("medium_block", (w * 0.3, d * 0.24, h * 0.58), (w * 0.17, d * 0.18, h * 0.43), m["accent"]),
        rounded_box("wide_block", (w * 0.42, d * 0.28, h * 0.36), (-w * 0.11, -d * 0.18, h * 0.32), m["yellow"]),
        rounded_box("small_block", (w * 0.2, d * 0.22, h * 0.25), (w * 0.33, -d * 0.2, h * 0.265), m["cream"]),
    ]


def template_rocking_horse(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    rail_d = d * 0.16
    return [
        rounded_box("rail_left", (w, rail_d, h * 0.1), (0, -(d - rail_d) / 2, h * 0.05), m["wood"]),
        rounded_box("rail_right", (w, rail_d, h * 0.1), (0, (d - rail_d) / 2, h * 0.05), m["wood"]),
        rounded_box("leg_front", (w * 0.12, d * 0.44, h * 0.4), (w * 0.2, 0, h * 0.28), m["wood"]),
        rounded_box("leg_back", (w * 0.12, d * 0.44, h * 0.4), (-w * 0.2, 0, h * 0.28), m["wood"]),
        ellipsoid("body", (w * 0.58, d * 0.68, h * 0.34), (-w * 0.05, 0, h * 0.55), m["accent"]),
        rounded_box("neck", (w * 0.16, d * 0.44, h * 0.46), (w * 0.22, 0, h * 0.7), m["accent"]),
        ellipsoid("head", (w * 0.34, d, h * 0.24), (w * 0.32, 0, h * 0.84), m["accent"]),
        ellipsoid("ear", (w * 0.09, d * 0.22, h * 0.12), (w * 0.36, d * 0.12, h * 0.94), m["cream"]),
        sphere("eye", min(w, d, h) * 0.025, (w * 0.39, -d / 2 + min(w, d, h) * 0.025, h * 0.88), m["dark"]),
    ]


def template_wall_mobile(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    string_w = max(w * 0.012, 0.003)
    return [
        rounded_box("top_bar", (w, d * 0.34, h * 0.1), (0, 0, h * 0.95), m["wood"]),
        rounded_box("string_left", (string_w, d * 0.1, h * 0.52), (-w * 0.28, 0, h * 0.64), m["wood"]),
        rounded_box("string_center", (string_w, d * 0.1, h * 0.7), (0, 0, h * 0.55), m["wood"]),
        rounded_box("string_right", (string_w, d * 0.1, h * 0.42), (w * 0.28, 0, h * 0.69), m["wood"]),
        ellipsoid("moon", (w * 0.2, d, h * 0.2), (-w * 0.28, 0, h * 0.32), m["yellow"]),
        ellipsoid("cloud", (w * 0.28, d, h * 0.2), (w * 0.28, 0, h * 0.42), m["cream"]),
        ellipsoid("star", (w * 0.18, d, h * 0.2), (0, 0, h * 0.1), m["accent"]),
    ]


def template_play_ball(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [ellipsoid("ball", (w, d, h), (0, 0, h / 2), m["accent"])]


def template_clock(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    face_d = max(d * 0.06, 0.002)
    hand_d = face_d * 0.7
    return [
        rounded_box("case", (w, d, h), (0, 0, h / 2), m["wood"]),
        rounded_box("face", (w * 0.82, face_d, h * 0.72), (0, -(d - face_d) / 2, h * 0.55), m["cream"]),
        rounded_box("hour_hand", (w * 0.06, hand_d, h * 0.22), (0, -(d - hand_d) / 2, h * 0.58), m["dark"]),
        rounded_box("minute_hand", (w * 0.28, hand_d, h * 0.045), (w * 0.1, -(d - hand_d) / 2, h * 0.58), m["dark"]),
    ]


def template_cleaning_tool(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    head_h = h * 0.16
    handle_r = min(w, d) * 0.05
    return [
        rounded_box("head", (w, d, head_h), (0, 0, head_h / 2), m["accent"]),
        cylinder("handle", handle_r, h - head_h, (0, 0, head_h + (h - head_h) / 2), m["wood"], 20),
        rounded_box("grip", (w * 0.24, d * 0.2, h * 0.12), (0, 0, h - h * 0.06), m["green"]),
    ]


def template_hanger(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    stem_w = max(w * 0.08, 0.012)
    return [
        rounded_box("base", (w * 0.56, d, h * 0.12), (0, 0, h * 0.06), m["wood"]),
        rounded_box("stem", (stem_w, d * 0.12, h), (0, 0, h / 2), m["wood"]),
        rounded_box("crossbar", (w, d * 0.2, h * 0.09), (0, 0, h * 0.68), m["green"]),
        sphere("hook_left", min(w, d) * 0.06, (-w * 0.38, 0, h * 0.72), m["accent"]),
        sphere("hook_right", min(w, d) * 0.06, (w * 0.38, 0, h * 0.72), m["yellow"]),
    ]


def template_footwear(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    shoe_w = w * 0.46
    offset = (w - shoe_w) / 2
    return [
        ellipsoid("left_shoe", (shoe_w, d, h), (-offset, 0, h / 2), m["accent"]),
        ellipsoid("right_shoe", (shoe_w, d, h), (offset, 0, h / 2), m["green"]),
    ]


def template_bag(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    body_h = h * 0.74
    strap_t = min(w, d) * 0.08
    return [
        rounded_box("body", (w, d, body_h), (0, 0, body_h / 2), m["fabric"]),
        rounded_box("strap_left", (strap_t, d * 0.18, h - body_h), (-w * 0.28, 0, body_h + (h - body_h) / 2), m["wood"]),
        rounded_box("strap_right", (strap_t, d * 0.18, h - body_h), (w * 0.28, 0, body_h + (h - body_h) / 2), m["wood"]),
        rounded_box("strap_top", (w * 0.62, d * 0.18, h * 0.08), (0, 0, h - h * 0.04), m["wood"]),
        rounded_box("pocket", (w * 0.56, max(d * 0.04, 0.003), body_h * 0.38), (0, -(d - max(d * 0.04, 0.003)) / 2, body_h * 0.42), m["cream"]),
    ]


def template_electronics(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    panel_d = max(d * 0.035, 0.003)
    detail_r = min(w, h) * 0.045
    return [
        rounded_box("body", (w, d, h), (0, 0, h / 2), m["dark"]),
        rounded_box("panel", (w * 0.76, panel_d, h * 0.52), (0, -(d - panel_d) / 2, h * 0.54), m["glass"]),
        sphere("control", detail_r, (w * 0.32, -d / 2 + detail_r, h * 0.2), m["accent"]),
    ]


def template_remote(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    button_r = min(w, d) * 0.075
    parts = [rounded_box("body", (w, d, h), (0, 0, h / 2), m["dark"])]
    for index, y in enumerate((-d * 0.28, -d * 0.08, d * 0.12, d * 0.3)):
        parts.append(sphere(f"button_{index}", button_r, (0, y, h - button_r), m["accent"] if index == 0 else m["cream"]))
    return parts


def template_speaker(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    front_d = max(d * 0.035, 0.003)
    return [
        rounded_box("body", (w, d, h), (0, 0, h / 2), m["green"]),
        rounded_box("speaker_mesh", (w * 0.76, front_d, h * 0.66), (0, -d / 2 + front_d / 2, h * 0.46), m["dark"]),
        sphere("dial", min(w, h) * 0.065, (w * 0.26, -d / 2 + min(w, h) * 0.065, h * 0.83), m["yellow"]),
    ]


def template_keyboard(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    key_h = h * 0.28
    parts = [rounded_box("base", (w, d, h), (0, 0, h / 2), m["dark"])]
    for row, y in enumerate((-d * 0.25, 0.0, d * 0.25)):
        for column, x in enumerate((-w * 0.36, -w * 0.18, 0.0, w * 0.18, w * 0.36)):
            parts.append(rounded_box(f"key_{row}_{column}", (w * 0.13, d * 0.18, key_h), (x, y, h - key_h / 2), m["cream"] if (row + column) % 3 else m["accent"]))
    return parts


def template_mouse(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    seam_h = max(h * 0.04, 0.001)
    return [
        ellipsoid("body", (w, d, h), (0, 0, h / 2), m["cream"]),
        rounded_box("center_seam", (w * 0.04, d * 0.48, seam_h), (0, -d * 0.18, h - seam_h / 2), m["dark"]),
        cylinder("wheel", w * 0.07, seam_h * 1.4, (0, -d * 0.17, h - seam_h * 0.7), m["accent"], 20),
    ]


def template_headphones(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    band_t = min(w, h) * 0.11
    cup_w = w * 0.24
    return [
        rounded_box("headband_top", (w, d * 0.42, band_t), (0, 0, h - band_t / 2), m["accent"]),
        rounded_box("headband_left", (band_t, d * 0.42, h * 0.68), (-(w - band_t) / 2, 0, h * 0.61), m["accent"]),
        rounded_box("headband_right", (band_t, d * 0.42, h * 0.68), ((w - band_t) / 2, 0, h * 0.61), m["accent"]),
        ellipsoid("earcup_left", (cup_w, d, h * 0.38), (-(w - cup_w) / 2, 0, h * 0.19), m["dark"]),
        ellipsoid("earcup_right", (cup_w, d, h * 0.38), ((w - cup_w) / 2, 0, h * 0.19), m["dark"]),
    ]


def template_router(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    antenna_w = max(w * 0.025, 0.003)
    return [
        rounded_box("body", (w, d, h), (0, 0, h / 2), m["cream"]),
        rounded_box("antenna_left", (antenna_w, d * 0.14, h * 0.78), (-w * 0.36, d * 0.36, h * 0.61), m["dark"]),
        rounded_box("antenna_right", (antenna_w, d * 0.14, h * 0.78), (w * 0.36, d * 0.36, h * 0.61), m["dark"]),
        sphere("status_left", min(w, h) * 0.055, (-w * 0.18, -d / 2 + min(w, h) * 0.055, h * 0.54), m["green"]),
        sphere("status_right", min(w, h) * 0.055, (w * 0.02, -d / 2 + min(w, h) * 0.055, h * 0.54), m["yellow"]),
    ]


def template_hair_dryer(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [
        ellipsoid("motor", (w * 0.68, d, h * 0.48), (-w * 0.16, 0, h * 0.76), m["accent"]),
        rounded_box("nozzle", (w * 0.38, d * 0.72, h * 0.24), (w * 0.31, 0, h * 0.72), m["dark"]),
        rounded_box("handle", (w * 0.24, d * 0.56, h * 0.62), (-w * 0.12, 0, h * 0.31), m["cream"]),
        sphere("switch", min(w, d) * 0.045, (-w * 0.12, -d / 2 + min(w, d) * 0.045, h * 0.3), m["yellow"]),
    ]


def template_bathroom_scale(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    panel_h = max(h * 0.08, 0.001)
    return [
        rounded_box("platform", (w, d, h), (0, 0, h / 2), m["glass"]),
        rounded_box("display", (w * 0.3, d * 0.16, panel_h), (0, -d * 0.26, h - panel_h / 2), m["dark"]),
        sphere("foot_left", min(w, d) * 0.035, (-w * 0.34, d * 0.33, min(w, d) * 0.035), m["accent"]),
        sphere("foot_right", min(w, d) * 0.035, (w * 0.34, d * 0.33, min(w, d) * 0.035), m["accent"]),
    ]


def template_tool(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    grip_h = h * 0.34
    return [
        rounded_box("tool_body", (w, d, h), (0, 0, h / 2), m["wood"]),
        rounded_box("grip", (w * 0.62, d * 0.74, grip_h), (0, 0, grip_h / 2), m["accent"]),
        rounded_box("mark", (w * 0.46, max(d * 0.03, 0.002), h * 0.16), (0, -(d - max(d * 0.03, 0.002)) / 2, h * 0.68), m["cream"]),
    ]


def template_cutting_board(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    detail_h = max(h * 0.08, 0.0006)
    return [
        rounded_box("board", (w, d, h), (0, 0, h / 2), m["wood_light"]),
        ellipsoid("handle_hole", (w * 0.14, d * 0.1, detail_h), (w * 0.34, d * 0.34, h - detail_h / 2), m["dark"]),
    ]


def template_knife(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [
        rounded_box("blade", (w, d * 0.62, h), (0, -d * 0.19, h / 2), m["glass"]),
        rounded_box("handle", (w * 0.72, d * 0.42, h * 0.86), (0, d * 0.29, h * 0.43), m["wood"]),
        sphere("rivet", min(w, h) * 0.13, (0, d * 0.29, h * 0.72), m["yellow"]),
    ]


def template_fork(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    parts = [
        rounded_box("handle", (w * 0.3, d * 0.65, h * 0.72), (0, d * 0.175, h * 0.36), m["dark"]),
        rounded_box("head", (w, d * 0.16, h), (0, -d * 0.23, h / 2), m["dark"]),
    ]
    tine_w = w * 0.16
    for index, x in enumerate((-w * 0.42, -w * 0.14, w * 0.14, w * 0.42)):
        parts.append(rounded_box(f"tine_{index}", (tine_w, d * 0.19, h * 0.72), (x, -d * 0.405, h * 0.36), m["dark"]))
    return parts


def template_spoon(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [
        ellipsoid("bowl", (w, d * 0.32, h), (0, -d * 0.34, h / 2), m["dark"]),
        rounded_box("handle", (w * 0.24, d * 0.68, h * 0.58), (0, d * 0.16, h * 0.29), m["dark"]),
        ellipsoid("handle_tip", (w * 0.3, d * 0.12, h * 0.68), (0, d * 0.44, h * 0.34), m["accent"]),
    ]


def template_stapler(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [
        rounded_box("base", (w, d, h * 0.38), (0, 0, h * 0.19), m["dark"]),
        rounded_box("top", (w * 0.82, d, h * 0.42), (0, 0, h * 0.79), m["accent"]),
        rounded_box("metal_channel", (w * 0.32, d * 0.72, h * 0.12), (0, -d * 0.04, h * 0.48), m["glass"]),
        sphere("hinge", min(w, h) * 0.16, (0, d * 0.39, h * 0.52), m["yellow"]),
    ]


def template_keyring(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [
        ellipsoid("ring", (w, d, h), (0, 0, h / 2), m["dark"]),
        ellipsoid("ring_inset", (w * 0.56, d * 0.5, h * 0.22), (-w * 0.1, 0, h * 0.62), m["cream"]),
        rounded_box("key", (w * 0.34, d * 0.48, h * 0.55), (w * 0.3, 0, h * 0.34), m["yellow"]),
    ]


def template_umbrella(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    shaft_r = min(w, d) * 0.055
    return [
        rounded_box("grip", (w * 0.42, d * 0.22, h * 0.08), (w * 0.17, 0, h * 0.04), m["wood"]),
        cylinder("shaft", shaft_r, h * 0.82, (0, 0, h * 0.45), m["dark"], 20),
        ellipsoid("canopy", (w, d, h * 0.18), (0, 0, h * 0.91), m["fabric"]),
        sphere("tip", shaft_r * 1.2, (0, 0, h - shaft_r * 1.2), m["yellow"]),
    ]


def template_range_hood(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [
        rounded_box("hood", (w, d, h * 0.42), (0, 0, h * 0.21), m["cream"]),
        rounded_box("chimney", (w * 0.38, d * 0.48, h * 0.72), (0, d * 0.14, h * 0.64), m["green"]),
        rounded_box("vent", (w * 0.68, d * 0.7, h * 0.05), (0, -d * 0.08, h * 0.08), m["dark"]),
        sphere("light", min(w, d) * 0.04, (w * 0.28, -d * 0.25, h * 0.07), m["light"]),
    ]


def template_candle_holder(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    radius = min(w, d) / 2
    return [
        cylinder("foot", radius, h * 0.08, (0, 0, h * 0.04), m["wood"], 36),
        cylinder("stem", radius * 0.16, h * 0.58, (0, 0, h * 0.35), m["dark"], 24),
        cylinder("candle", radius * 0.42, h * 0.3, (0, 0, h * 0.79), m["cream"], 32),
        ellipsoid("flame", (radius * 0.34, radius * 0.34, h * 0.12), (0, 0, h * 0.94), m["light"]),
    ]


def template_shower_enclosure(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    post = min(w, d) * 0.045
    parts = [rounded_box("base", (w, d, h * 0.035), (0, 0, h * 0.0175), m["white"])]
    for ix, x in enumerate((-(w - post) / 2, (w - post) / 2)):
        for iy, y in enumerate((-(d - post) / 2, (d - post) / 2)):
            parts.append(rounded_box(f"post_{ix}_{iy}", (post, post, h), (x, y, h / 2), m["dark"]))
    parts.extend(
        [
            rounded_box("back_glass", (w - post * 2, post * 0.45, h * 0.86), (0, (d - post) / 2, h * 0.5), m["glass"]),
            rounded_box("side_glass", (post * 0.45, d - post * 2, h * 0.86), ((w - post) / 2, 0, h * 0.5), m["glass"]),
            rounded_box("door_glass", (w * 0.56, post * 0.45, h * 0.82), (-w * 0.17, -(d - post) / 2, h * 0.48), m["glass"]),
            sphere("door_knob", post * 0.9, (w * 0.12, -d / 2 + post * 0.9, h * 0.52), m["accent"]),
        ]
    )
    return parts


def template_towel_rack(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [
        rounded_box("backplate", (w, d, h * 0.2), (0, 0, h * 0.1), m["cream"]),
        rounded_box("left_mount", (w * 0.1, d, h), (-w * 0.42, 0, h / 2), m["wood"]),
        rounded_box("right_mount", (w * 0.1, d, h), (w * 0.42, 0, h / 2), m["wood"]),
        rounded_box("bar", (w * 0.86, d * 0.34, h * 0.18), (0, -d * 0.25, h * 0.68), m["dark"]),
    ]


def template_toilet_paper_holder(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [
        rounded_box("backplate", (w, d * 0.26, h * 0.22), (0, d * 0.37, h * 0.11), m["wood"]),
        ellipsoid("paper_roll", (w * 0.72, d, h * 0.68), (0, 0, h * 0.52), m["white"]),
        ellipsoid("roll_core", (w * 0.22, d * 0.08, h * 0.22), (0, -d / 2 + d * 0.04, h * 0.52), m["dark"]),
        rounded_box("top_bar", (w * 0.82, d * 0.16, h * 0.18), (0, 0, h * 0.91), m["accent"]),
    ]


def template_decor(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    return [
        ellipsoid("sculpted_body", (w, d, h), (0, 0, h / 2), m["accent"]),
        rounded_box("base", (w * 0.72, d * 0.72, h * 0.12), (0, 0, h * 0.06), m["wood"]),
    ]


def template_generic(w: float, d: float, h: float, m: dict[str, str]) -> list[dict[str, Any]]:
    panel_d = max(d * 0.03, 0.002)
    detail_r = min(w, h) * 0.05
    return [
        rounded_box("body", (w, d, h), (0, 0, h / 2), m["accent"]),
        rounded_box("front_panel", (w * 0.68, panel_d, h * 0.42), (0, -(d - panel_d) / 2, h * 0.5), m["cream"]),
        sphere("detail", detail_r, (w * 0.24, -d / 2 + detail_r, h * 0.68), m["yellow"]),
    ]


Template = Callable[[float, float, float, dict[str, str]], list[dict[str, Any]]]


def resolve_template(archetype: str, item_id: str = "") -> tuple[str, Template]:
    value = archetype.lower().replace("_", "-")
    descriptor = f"{value} {item_id.lower()}"
    if "sofa" in value or "loveseat" in value:
        return "sofa", template_sofa
    if any(token in value for token in ("chair", "armchair")):
        return "chair", template_chair
    if any(token in value for token in ("stool", "bench", "ottoman")):
        return "stool", template_stool
    if any(token in value for token in ("table", "desk", "island", "counter")):
        return "table", template_table
    if any(token in value for token in ("shelf", "bookcase", "rack")):
        return "shelf", template_shelf
    if any(token in value for token in ("drawer", "dresser")):
        return "drawer-unit", lambda w, d, h, m: template_cabinet(w, d, h, m, True)
    if any(token in value for token in ("cabinet", "wardrobe", "cupboard", "vanity")):
        return "cabinet", template_cabinet
    if any(token in value for token in ("bed", "crib")):
        return "bed", template_bed
    if "lamp" in value or "light" in value:
        return "lamp", template_lamp
    if any(token in descriptor for token in ("cushion", "pillow", "bean-bag")):
        return "cushion", lambda w, d, h, m: [ellipsoid("cushion", (w, d, h), (0, 0, h / 2), m["fabric"])]
    if any(token in descriptor for token in ("rug", "mat", "textile", "curtain", "towel", "blanket", "duvet", "bedsheet", "runner")):
        return "textile", lambda w, d, h, m: [rounded_box("textile", (w, d, h), (0, 0, h / 2), m["fabric"])]
    if any(token in value for token in ("plant", "flower")):
        return "plant", template_plant
    if "mirror" in value:
        return "mirror", lambda w, d, h, m: template_frame(w, d, h, m, True)
    if any(token in value for token in ("frame", "picture", "art")):
        return "frame", template_frame
    if "refrigerator" in descriptor:
        return "appliance", template_refrigerator
    if any(token in descriptor for token in ("laundry-washer", "laundry-dryer")):
        return "appliance", template_front_loader
    if "oven-range" in descriptor:
        return "appliance", template_oven_range
    if "microwave" in descriptor:
        return "appliance", template_microwave
    if "toaster" in descriptor:
        return "appliance", template_toaster
    if "kettle" in descriptor:
        return "appliance", template_kettle
    if "kitchen-blender" in descriptor:
        return "appliance", template_counter_blender
    if "coffee-maker" in descriptor:
        return "appliance", template_coffee_maker
    if "study-printer" in descriptor:
        return "appliance", template_printer
    if "laundry-iron" in descriptor:
        return "appliance", template_iron
    if "vacuum" in descriptor:
        return "appliance", template_vacuum
    if "garment-steamer" in descriptor:
        return "appliance", template_garment_steamer
    if any(token in value for token in ("basket", "box", "bin", "organizer", "hamper")):
        return "container", template_container
    if any(token in descriptor for token in ("screen", "television", "tv", "monitor", "laptop")):
        return "screen", template_screen
    if any(token in value for token in ("appliance", "fridge", "oven", "microwave", "toaster", "washer", "dryer", "dishwasher", "coffee-maker", "blender", "kettle", "cooker")):
        return "appliance", template_appliance
    if any(token in value for token in ("bottle", "vase", "jar")):
        if "salt-pepper" in descriptor:
            return "bottle", template_salt_pepper
        return "bottle", lambda w, d, h, m: template_radial(w, d, h, m, "bottle")
    if any(token in value for token in ("cup", "mug", "glass")):
        if "kitchen-mug" in descriptor:
            return "cup", template_mug
        if "wine-glass" in descriptor:
            return "cup", template_wine_glass
        return "cup", lambda w, d, h, m: template_radial(w, d, h, m, "cup")
    if "bowl" in value:
        return "bowl", lambda w, d, h, m: template_radial(w, d, h, m, "bowl")
    if "plate" in value or "dish" in value:
        return "plate", lambda w, d, h, m: template_radial(w, d, h, m, "plate")
    if any(token in value for token in ("cookware", "pot", "pan")):
        return "cookware", template_cookware
    # Fixture-specific routing must precede the broad sanitary/hanger keyword
    # fallbacks (for example, shower and toilet-paper-holder).
    if "kitchen-range-hood" in descriptor:
        return "fixture", template_range_hood
    if "candle-holder" in descriptor:
        return "fixture", template_candle_holder
    if "shower-enclosure" in descriptor:
        return "fixture", template_shower_enclosure
    if "towel-rack" in descriptor:
        return "fixture", template_towel_rack
    if "toilet-paper-holder" in descriptor:
        return "fixture", template_toilet_paper_holder
    if "bathroom-bathtub" in descriptor:
        return "sanitary", template_bathtub
    if "bathroom-sink-basin" in descriptor:
        return "sanitary", template_wash_basin
    if "bathroom-toilet" in descriptor:
        return "sanitary", template_toilet
    if "laundry-utility-sink" in descriptor:
        return "sanitary", template_utility_sink
    if any(token in descriptor for token in ("sanitary", "sink", "toilet", "bathtub", "shower", "basin")):
        return "sanitary", template_sanitary
    if "teddy-bear" in descriptor:
        return "toy", template_teddy_bear
    if "doll" in descriptor:
        return "toy", template_doll
    if "toy-car" in descriptor:
        return "toy", template_toy_car
    if "building-block" in descriptor:
        return "toy", template_building_blocks
    if "rocking-horse" in descriptor:
        return "toy", template_rocking_horse
    if "wall-mobile" in descriptor:
        return "toy", template_wall_mobile
    if "play-ball" in descriptor:
        return "toy", template_play_ball
    if any(token in value for token in ("toy", "teddy", "doll", "block", "ball")):
        return "toy", template_toy
    if "clock" in value or "timer" in value:
        return "clock", template_clock
    if any(token in value for token in ("cleaning", "broom", "mop", "brush", "vacuum")):
        return "cleaning-tool", template_cleaning_tool
    if value == "hanger" or any(token in descriptor for token in ("coat-rack", "coat-hooks", "towel-rack", "holder")):
        return "hanger", template_hanger
    if value == "footwear" or any(token in descriptor for token in ("shoe-pair", "boot-pair", "slippers")):
        return "footwear", template_footwear
    if value == "bag" or any(token in descriptor for token in ("backpack", "tote-bag")):
        return "bag", template_bag
    if "remote-control" in descriptor:
        return "electronics", template_remote
    if "living-room-speaker" in descriptor:
        return "electronics", template_speaker
    if "study-keyboard" in descriptor:
        return "electronics", template_keyboard
    if "study-mouse" in descriptor:
        return "electronics", template_mouse
    if "study-headphones" in descriptor:
        return "electronics", template_headphones
    if "study-router" in descriptor:
        return "electronics", template_router
    if "bathroom-hair-dryer" in descriptor:
        return "electronics", template_hair_dryer
    if "bathroom-scale" in descriptor:
        return "electronics", template_bathroom_scale
    if value == "electronics":
        return "electronics", template_electronics
    if "study-stapler" in descriptor:
        return "tool", template_stapler
    if "cutting-board" in descriptor:
        return "tool", template_cutting_board
    if any(token in descriptor for token in ("chef-knife", "table-knife")):
        return "tool", template_knife
    if "dining-fork" in descriptor:
        return "tool", template_fork
    if "dining-spoon" in descriptor:
        return "tool", template_spoon
    if "entryway-keyring" in descriptor:
        return "tool", template_keyring
    if "entryway-umbrella" in descriptor:
        return "tool", template_umbrella
    if value == "tool":
        return "tool", template_tool
    if "kitchen-range-hood" in descriptor:
        return "fixture", template_range_hood
    if "candle-holder" in descriptor:
        return "fixture", template_candle_holder
    if "shower-enclosure" in descriptor:
        return "fixture", template_shower_enclosure
    if "towel-rack" in descriptor:
        return "fixture", template_towel_rack
    if "toilet-paper-holder" in descriptor:
        return "fixture", template_toilet_paper_holder
    if value == "fixture":
        return "fixture", template_generic
    if value == "decor-object":
        return "decor-object", template_decor
    if any(token in value for token in ("book", "notebook", "keyboard", "tray")):
        return "book", lambda w, d, h, m: [rounded_box("body", (w, d, h), (0, 0, h / 2), m["accent"])]
    return "generic", template_generic


def primitive_size(part: dict[str, Any]) -> tuple[float, float, float]:
    primitive = part["primitive"]
    dimensions = part["dimensions"]
    if primitive in {"box", "ellipsoid"}:
        return tuple(float(value) for value in dimensions["size"])
    if primitive in {"cylinder", "cone"}:
        radius = float(dimensions.get("radius", max(dimensions.get("radius1", 0), dimensions.get("radius2", 0))))
        return radius * 2, radius * 2, float(dimensions["depth"])
    if primitive == "sphere":
        diameter = float(dimensions["radius"]) * 2
        return diameter, diameter, diameter
    if primitive == "torus":
        diameter = 2 * (float(dimensions["major_radius"]) + float(dimensions["minor_radius"]))
        return diameter, diameter, float(dimensions["minor_radius"]) * 2
    raise ValueError(f"unsupported compiled primitive: {primitive}")


def validate_compiled_bounds(spec: dict[str, Any]) -> None:
    minimum = [math.inf, math.inf, math.inf]
    maximum = [-math.inf, -math.inf, -math.inf]
    names: set[str] = set()
    for part in spec["parts"]:
        if part["name"] in names:
            raise ValueError(f"{spec['id']} has duplicate part name {part['name']}")
        names.add(part["name"])
        if part["material"] not in spec["materials"]:
            raise ValueError(f"{spec['id']} part {part['name']} references an unknown material")
        size = primitive_size(part)
        location = tuple(float(value) for value in part["location"])
        for axis in range(3):
            minimum[axis] = min(minimum[axis], location[axis] - size[axis] / 2)
            maximum[axis] = max(maximum[axis], location[axis] + size[axis] / 2)
    actual = [maximum[index] - minimum[index] for index in range(3)]
    expected = [float(spec["dimensions"][key]) for key in ("width", "depth", "height")]
    errors = []
    for axis, (got, target) in enumerate(zip(actual, expected)):
        allowed = max(0.00001, target * 0.0001)
        if abs(got - target) > allowed:
            errors.append(f"axis {axis}: expected {target:.6f}, compiled {got:.6f}")
    if abs(minimum[2]) > 0.00001:
        errors.append(f"minimum Z must be zero, compiled {minimum[2]:.6f}")
    if errors:
        raise ValueError(f"{spec['id']} template bounds mismatch: {'; '.join(errors)}")


def compile_item(item: dict[str, Any], available_materials: dict[str, dict[str, Any]]) -> tuple[dict[str, Any], str]:
    dimensions = item["dimensions"]
    width = positive_number(dimensions["width"], f"{item['id']}.width")
    depth = positive_number(dimensions["depth"], f"{item['id']}.depth")
    height = positive_number(dimensions["height"], f"{item['id']}.height")
    roles = material_roles(available_materials, item["id"])
    normalized_archetype, template = resolve_template(item["archetype"], item["id"])
    parts = template(width, depth, height, roles)
    used_materials = sorted({part["material"] for part in parts})
    tags = list(dict.fromkeys([*item["tags"], item["room"], "household-200", "cute-cozy", normalized_archetype]))
    spec = {
        "schema_version": 1,
        "id": item["id"],
        "name": item["nameEn"],
        "description": f"{item['nameEn']} ({item['nameZh']}) in the ObjectStudio cute and cozy dollhouse style.",
        "units": "meters",
        "origin": "ground_center",
        "dimensions": {"width": width, "depth": depth, "height": height},
        "metadata": {
            "category": item["category"],
            "room": item["room"],
            "archetype": normalized_archetype,
            "sourceArchetype": item["archetype"],
            "nameZh": item["nameZh"],
            "styleVariant": item["styleVariant"],
            "complexity": item.get("complexity", "medium"),
            "priority": item.get("priority", 3),
            "tags": tags,
            "version": "1.0.0",
            "designer": "Codex household collection pipeline",
            "design_notes": "Rounded toy-house proportions, warm wood, soft textiles, and muted candy colors derived from the supplied reference image.",
        },
        "materials": {name: available_materials[name] for name in used_materials},
        "parts": parts,
        "validation": {"bounds_tolerance_m": 0.004, "bounds_relative_tolerance": 0.03},
    }
    validate_compiled_bounds(spec)
    return spec, normalized_archetype


def main() -> None:
    args = parse_args()
    inventory_path = args.inventory.expanduser().resolve()
    palette_path = args.palette.expanduser().resolve()
    output_directory = args.output_directory.expanduser().resolve()
    report_path = args.report.expanduser().resolve()

    inventory = load_json(inventory_path)
    items = validate_inventory(inventory)
    available_materials = palette_materials(load_json(palette_path))
    output_directory.mkdir(parents=True, exist_ok=True)
    report_path.parent.mkdir(parents=True, exist_ok=True)

    archetypes: Counter[str] = Counter()
    rooms: Counter[str] = Counter()
    outputs: list[str] = []
    for item in items:
        spec, archetype = compile_item(item, available_materials)
        destination = output_directory / f"{item['id']}.json"
        destination.write_text(json.dumps(spec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        archetypes[archetype] += 1
        rooms[item["room"]] += 1
        outputs.append(destination.relative_to(REPOSITORY_ROOT).as_posix())

    report = {
        "schemaVersion": 1,
        "collectionId": inventory.get("id", "household-200"),
        "inventory": inventory_path.relative_to(REPOSITORY_ROOT).as_posix(),
        "palette": palette_path.relative_to(REPOSITORY_ROOT).as_posix(),
        "outputDirectory": output_directory.relative_to(REPOSITORY_ROOT).as_posix(),
        "count": len(outputs),
        "rooms": dict(sorted(rooms.items())),
        "compiledArchetypes": dict(sorted(archetypes.items())),
        "outputs": outputs,
    }
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"COMPILED_SPECS={len(outputs)}")
    print(f"COMPILE_REPORT={report_path}")


if __name__ == "__main__":
    main()
