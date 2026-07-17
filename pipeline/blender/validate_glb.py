"""Validate a GLB container and round-trip it through Blender."""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import bpy


REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
MINIMUM_BLENDER_VERSION = (5, 2, 0)


def script_args() -> list[str]:
    return sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path, help="Input .glb path")
    parser.add_argument("--spec", required=True, type=Path, help="Source model spec")
    parser.add_argument("--report", type=Path, help="Validation report path")
    return parser.parse_args(script_args())


def require_supported_blender() -> None:
    if tuple(bpy.app.version[:3]) < MINIMUM_BLENDER_VERSION:
        minimum = ".".join(str(part) for part in MINIMUM_BLENDER_VERSION)
        raise RuntimeError(f"Blender {minimum} or newer is required; running {bpy.app.version_string}")


def inspect_container(path: Path) -> dict[str, Any]:
    actual_length = path.stat().st_size
    if actual_length < 20:
        raise ValueError("GLB file is too small to contain a valid header and JSON chunk")
    with path.open("rb") as stream:
        magic, version, declared_length = struct.unpack("<4sII", stream.read(12))
        chunk_length, chunk_type = struct.unpack("<II", stream.read(8))
        json_bytes = stream.read(chunk_length)
    if magic != b"glTF":
        raise ValueError(f"Invalid GLB magic: {magic!r}")
    if version != 2:
        raise ValueError(f"Expected GLB version 2, got {version}")
    if declared_length != actual_length:
        raise ValueError(f"GLB declares {declared_length} bytes but file contains {actual_length}")
    if chunk_type != 0x4E4F534A:
        raise ValueError("The first GLB chunk is not JSON")
    document = json.loads(json_bytes.rstrip(b" \t\r\n\0").decode("utf-8"))
    asset_version = str(document.get("asset", {}).get("version", ""))
    if not asset_version.startswith("2"):
        raise ValueError(f"glTF asset.version must be 2.x, got {asset_version!r}")
    return {
        "magic": magic.decode("ascii"),
        "version": version,
        "bytes": actual_length,
        "assetVersion": asset_version,
        "generator": document.get("asset", {}).get("generator"),
        "sceneCount": len(document.get("scenes", [])),
        "nodeCount": len(document.get("nodes", [])),
        "meshCount": len(document.get("meshes", [])),
        "materialCount": len(document.get("materials", [])),
    }


def imported_geometry() -> tuple[list[bpy.types.Object], list[float], list[float], list[float], int, int]:
    depsgraph = bpy.context.evaluated_depsgraph_get()
    objects = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not objects:
        raise ValueError("Round-trip import produced no mesh objects")
    points = []
    vertex_count = 0
    polygon_count = 0
    for obj in objects:
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        try:
            vertex_count += len(mesh.vertices)
            polygon_count += len(mesh.polygons)
            for vertex in mesh.vertices:
                point = evaluated.matrix_world @ vertex.co
                if not all(math.isfinite(value) for value in point):
                    raise ValueError(f"Mesh {obj.name} contains non-finite vertex coordinates")
                points.append(point)
        finally:
            evaluated.to_mesh_clear()
    minimum = [min(point[axis] for point in points) for axis in range(3)]
    maximum = [max(point[axis] for point in points) for axis in range(3)]
    size = [maximum[axis] - minimum[axis] for axis in range(3)]
    return objects, minimum, maximum, size, vertex_count, polygon_count


def validate_bounds(spec: dict[str, Any], minimum: list[float], size: list[float]) -> list[dict[str, Any]]:
    expected = [float(spec["dimensions"][key]) for key in ("width", "depth", "height")]
    validation = spec.get("validation", {})
    absolute = float(validation.get("bounds_tolerance_m", 0.003))
    relative = float(validation.get("bounds_relative_tolerance", 0.025))
    checks: list[dict[str, Any]] = []
    for label, actual, target in zip(("width", "depth", "height"), size, expected):
        allowed = max(absolute, target * relative)
        delta = abs(actual - target)
        checks.append(
            {"name": f"bounds.{label}", "passed": delta <= allowed, "expected": target, "actual": actual, "tolerance": allowed}
        )
    if spec.get("origin") == "ground_center":
        checks.append(
            {"name": "origin.ground", "passed": abs(minimum[2]) <= absolute, "expected": 0.0, "actual": minimum[2], "tolerance": absolute}
        )
    return checks


def artifact_path(path: Path) -> str:
    """Keep reports portable and avoid exposing local absolute paths."""
    try:
        return path.relative_to(REPOSITORY_ROOT).as_posix()
    except ValueError:
        return path.name


def main() -> None:
    require_supported_blender()
    args = parse_args()
    input_path = args.input.expanduser().resolve()
    spec_path = args.spec.expanduser().resolve()
    report_path = (args.report or input_path.with_suffix(".validation.json")).expanduser().resolve()
    report_path.parent.mkdir(parents=True, exist_ok=True)
    with spec_path.open("r", encoding="utf-8") as stream:
        spec = json.load(stream)

    errors: list[str] = []
    container: dict[str, Any] = {}
    geometry: dict[str, Any] = {}
    checks: list[dict[str, Any]] = []
    try:
        container = inspect_container(input_path)
        bpy.ops.wm.read_factory_settings(use_empty=True)
        result = bpy.ops.import_scene.gltf(filepath=str(input_path))
        if result != {"FINISHED"}:
            raise RuntimeError(f"glTF import failed: {result}")
        bpy.context.view_layer.update()
        objects, minimum, maximum, size, vertex_count, polygon_count = imported_geometry()
        material_names = sorted({slot.material.name for obj in objects for slot in obj.material_slots if slot.material})
        geometry = {
            "meshCount": len(objects),
            "vertexCount": vertex_count,
            "polygonCount": polygon_count,
            "materialCount": len(material_names),
            "materials": material_names,
            "bounds": {"min": minimum, "max": maximum, "size": size},
        }
        checks = validate_bounds(spec, minimum, size)
        errors.extend(check["name"] for check in checks if not check["passed"])
    except Exception as exc:
        errors.append(str(exc))

    report = {
        "schemaVersion": 1,
        "validatedAt": datetime.now(timezone.utc).isoformat(),
        "input": artifact_path(input_path),
        "sourceSpec": artifact_path(spec_path),
        "blenderVersion": bpy.app.version_string,
        "minimumBlenderVersion": ".".join(str(part) for part in MINIMUM_BLENDER_VERSION),
        "passed": not errors,
        "container": container,
        "geometry": geometry,
        "checks": checks,
        "errors": errors,
    }
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"VALIDATION_REPORT={report_path}")
    if errors:
        raise RuntimeError("GLB validation failed: " + "; ".join(errors))
    print(f"VALIDATION_OK={input_path}")


if __name__ == "__main__":
    main()
