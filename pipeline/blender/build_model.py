"""Build a parametric Blender scene from JSON and export a GLB artifact."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import bpy
from mathutils import Vector


SUPPORTED_PRIMITIVES = {"box", "cylinder", "cone", "sphere", "ellipsoid", "torus"}
MINIMUM_BLENDER_VERSION = (5, 2, 0)
REPOSITORY_ROOT = Path(__file__).resolve().parents[2]


def script_args() -> list[str]:
    return sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--spec", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path, help="Output .glb path")
    parser.add_argument("--manifest", type=Path, help="Output manifest JSON path")
    parser.add_argument("--blend-output", type=Path, help="Optional .blend output path")
    return parser.parse_args(script_args())


def require_supported_blender() -> None:
    if tuple(bpy.app.version[:3]) < MINIMUM_BLENDER_VERSION:
        minimum = ".".join(str(part) for part in MINIMUM_BLENDER_VERSION)
        raise RuntimeError(f"Blender {minimum} or newer is required; running {bpy.app.version_string}")


def finite_number(value: Any, label: str, *, minimum: float | None = None) -> float:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        raise ValueError(f"{label} must be a number")
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"{label} must be finite")
    if minimum is not None and result < minimum:
        raise ValueError(f"{label} must be >= {minimum}")
    return result


def vector(value: Any, label: str, length: int) -> tuple[float, ...]:
    if not isinstance(value, list) or len(value) != length:
        raise ValueError(f"{label} must be an array of {length} numbers")
    return tuple(finite_number(item, f"{label}[{index}]") for index, item in enumerate(value))


def positive(value: Any, label: str) -> float:
    result = finite_number(value, label)
    if result <= 0:
        raise ValueError(f"{label} must be > 0")
    return result


def validate_spec(spec: dict[str, Any]) -> None:
    required = ("schema_version", "id", "name", "description", "units", "origin", "dimensions", "metadata", "materials", "parts")
    missing = [key for key in required if key not in spec]
    if missing:
        raise ValueError(f"Spec is missing required fields: {', '.join(missing)}")
    if spec["schema_version"] != 1:
        raise ValueError("Only schema_version 1 is supported")
    if spec["units"] != "meters":
        raise ValueError("Only meter-based specs are supported")
    if spec["origin"] not in ("ground_center", "center"):
        raise ValueError("origin must be ground_center or center")
    for key in ("width", "depth", "height"):
        positive(spec["dimensions"].get(key), f"dimensions.{key}")
    if not isinstance(spec["materials"], dict) or not spec["materials"]:
        raise ValueError("materials must be a non-empty object")
    if not isinstance(spec["parts"], list) or not spec["parts"]:
        raise ValueError("parts must be a non-empty array")

    names: set[str] = set()
    for index, part in enumerate(spec["parts"]):
        label = f"parts[{index}]"
        if not isinstance(part, dict):
            raise ValueError(f"{label} must be an object")
        name = part.get("name")
        if not isinstance(name, str) or not name:
            raise ValueError(f"{label}.name must be a non-empty string")
        if name in names:
            raise ValueError(f"Duplicate part name: {name}")
        names.add(name)
        primitive = part.get("primitive")
        if primitive not in SUPPORTED_PRIMITIVES:
            raise ValueError(f"{name}.primitive must be one of {sorted(SUPPORTED_PRIMITIVES)}")
        vector(part.get("location"), f"{name}.location", 3)
        if "rotation_deg" in part:
            vector(part["rotation_deg"], f"{name}.rotation_deg", 3)
        if part.get("material") not in spec["materials"]:
            raise ValueError(f"{name} references unknown material {part.get('material')!r}")
        dims = part.get("dimensions")
        if not isinstance(dims, dict):
            raise ValueError(f"{name}.dimensions must be an object")
        if primitive in {"box", "ellipsoid"}:
            if any(value <= 0 for value in vector(dims.get("size"), f"{name}.dimensions.size", 3)):
                raise ValueError(f"{name}.dimensions.size values must be > 0")
        elif primitive == "cylinder":
            positive(dims.get("radius"), f"{name}.dimensions.radius")
            positive(dims.get("depth"), f"{name}.dimensions.depth")
        elif primitive == "cone":
            r1 = finite_number(dims.get("radius1"), f"{name}.dimensions.radius1", minimum=0)
            r2 = finite_number(dims.get("radius2"), f"{name}.dimensions.radius2", minimum=0)
            if r1 == 0 and r2 == 0:
                raise ValueError(f"{name} cone radii cannot both be zero")
            positive(dims.get("depth"), f"{name}.dimensions.depth")
        elif primitive == "sphere":
            positive(dims.get("radius"), f"{name}.dimensions.radius")
        elif primitive == "torus":
            major = positive(dims.get("major_radius"), f"{name}.dimensions.major_radius")
            minor = positive(dims.get("minor_radius"), f"{name}.dimensions.minor_radius")
            if minor >= major:
                raise ValueError(f"{name}.minor_radius must be smaller than major_radius")


def color(value: Any, label: str) -> tuple[float, float, float, float]:
    channels = vector(value, label, len(value) if isinstance(value, list) else 0)
    if len(channels) not in (3, 4):
        raise ValueError(f"{label} must contain RGB or RGBA")
    if any(channel < 0 or channel > 1 for channel in channels):
        raise ValueError(f"{label} channels must be between 0 and 1")
    return (channels[0], channels[1], channels[2], channels[3] if len(channels) == 4 else 1.0)


def make_material(name: str, definition: dict[str, Any]) -> bpy.types.Material:
    material = bpy.data.materials.new(name=name)
    if material.node_tree is None:
        raise RuntimeError("Blender 5.2 materials must provide a shader node tree")
    base_color = color(definition.get("base_color"), f"materials.{name}.base_color")
    metallic = finite_number(definition.get("metallic"), f"materials.{name}.metallic", minimum=0)
    roughness = finite_number(definition.get("roughness"), f"materials.{name}.roughness", minimum=0)
    if metallic > 1 or roughness > 1:
        raise ValueError(f"Material {name} metallic and roughness must be <= 1")
    material.diffuse_color = base_color
    principled = material.node_tree.nodes.get("Principled BSDF")
    if principled is None:
        raise RuntimeError("The Principled BSDF node is unavailable")
    principled.inputs["Base Color"].default_value = base_color
    principled.inputs["Metallic"].default_value = metallic
    principled.inputs["Roughness"].default_value = roughness
    if "emission_color" in definition:
        emission = color(definition["emission_color"], f"materials.{name}.emission_color")
        emission_input = principled.inputs.get("Emission Color") or principled.inputs.get("Emission")
        if emission_input is not None:
            emission_input.default_value = emission
        strength_input = principled.inputs.get("Emission Strength")
        if strength_input is not None:
            strength_input.default_value = finite_number(
                definition.get("emission_strength", 1), f"materials.{name}.emission_strength", minimum=0
            )
    return material


def add_primitive(part: dict[str, Any]) -> bpy.types.Object:
    primitive = part["primitive"]
    dims = part["dimensions"]
    location = vector(part["location"], f"{part['name']}.location", 3)
    rotation = tuple(math.radians(value) for value in vector(part.get("rotation_deg", [0, 0, 0]), f"{part['name']}.rotation_deg", 3))
    segments = int(part.get("segments", 48))
    if not 8 <= segments <= 256:
        raise ValueError(f"{part['name']}.segments must be between 8 and 256")

    if primitive == "box":
        bpy.ops.mesh.primitive_cube_add(size=1, location=location, rotation=rotation)
        obj = bpy.context.object
        obj.dimensions = vector(dims["size"], f"{part['name']}.dimensions.size", 3)
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    elif primitive == "ellipsoid":
        ring_count = int(part.get("ring_count", max(8, segments // 2)))
        bpy.ops.mesh.primitive_uv_sphere_add(
            segments=segments, ring_count=ring_count, radius=1.0, location=location, rotation=rotation
        )
        obj = bpy.context.object
        obj.dimensions = vector(dims["size"], f"{part['name']}.dimensions.size", 3)
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    elif primitive == "cylinder":
        bpy.ops.mesh.primitive_cylinder_add(
            vertices=segments, radius=float(dims["radius"]), depth=float(dims["depth"]), location=location, rotation=rotation
        )
        obj = bpy.context.object
    elif primitive == "cone":
        bpy.ops.mesh.primitive_cone_add(
            vertices=segments,
            radius1=float(dims["radius1"]),
            radius2=float(dims["radius2"]),
            depth=float(dims["depth"]),
            location=location,
            rotation=rotation,
        )
        obj = bpy.context.object
    elif primitive == "sphere":
        ring_count = int(part.get("ring_count", max(8, segments // 2)))
        bpy.ops.mesh.primitive_uv_sphere_add(
            segments=segments, ring_count=ring_count, radius=float(dims["radius"]), location=location, rotation=rotation
        )
        obj = bpy.context.object
    else:
        minor_segments = int(part.get("minor_segments", 12))
        bpy.ops.mesh.primitive_torus_add(
            major_segments=segments,
            minor_segments=minor_segments,
            location=location,
            rotation=rotation,
            major_radius=float(dims["major_radius"]),
            minor_radius=float(dims["minor_radius"]),
        )
        obj = bpy.context.object

    obj.name = part["name"]
    obj.data.name = f"{part['name']}_mesh"
    obj["primitive"] = primitive
    return obj


def finish_object(obj: bpy.types.Object, part: dict[str, Any], material: bpy.types.Material) -> None:
    obj.data.materials.append(material)
    bevel_width = finite_number(part.get("bevel", 0), f"{part['name']}.bevel", minimum=0)
    if bevel_width > 0:
        bevel = obj.modifiers.new(name="Edge bevel", type="BEVEL")
        bevel.width = bevel_width
        bevel.segments = int(part.get("bevel_segments", 2))
        bevel.limit_method = "ANGLE"
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        bpy.ops.object.modifier_apply(modifier=bevel.name)
    if bool(part.get("smooth", False)):
        for polygon in obj.data.polygons:
            # Keep manufactured end caps planar while smoothing curved walls.
            polygon.use_smooth = (
                abs(polygon.normal.z) < 0.999
                if part["primitive"] in ("cylinder", "cone")
                else True
            )


def scene_bounds(objects: list[bpy.types.Object]) -> tuple[list[float], list[float], list[float]]:
    points = [obj.matrix_world @ Vector(corner) for obj in objects for corner in obj.bound_box]
    if not points:
        raise ValueError("Cannot compute bounds for an empty model")
    minimum = [min(point[axis] for point in points) for axis in range(3)]
    maximum = [max(point[axis] for point in points) for axis in range(3)]
    size = [maximum[axis] - minimum[axis] for axis in range(3)]
    return minimum, maximum, size


def check_bounds(spec: dict[str, Any], minimum: list[float], size: list[float]) -> None:
    expected = [float(spec["dimensions"][key]) for key in ("width", "depth", "height")]
    validation = spec.get("validation", {})
    absolute = float(validation.get("bounds_tolerance_m", 0.003))
    relative = float(validation.get("bounds_relative_tolerance", 0.025))
    errors = []
    for axis, (actual, target) in enumerate(zip(size, expected)):
        allowed = max(absolute, target * relative)
        if abs(actual - target) > allowed:
            errors.append(f"axis {axis}: expected {target:.6f} m, got {actual:.6f} m (allowed {allowed:.6f} m)")
    if spec["origin"] == "ground_center" and abs(minimum[2]) > absolute:
        errors.append(f"ground_center requires min Z near 0, got {minimum[2]:.6f} m")
    if errors:
        raise ValueError("Model bounds do not match the spec: " + "; ".join(errors))


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def artifact_path(path: Path) -> str:
    """Keep public manifests portable and avoid leaking machine-local paths."""
    try:
        return path.relative_to(REPOSITORY_ROOT).as_posix()
    except ValueError:
        return path.name


def main() -> None:
    require_supported_blender()
    args = parse_args()
    spec_path = args.spec.expanduser().resolve()
    output_path = args.output.expanduser().resolve()
    manifest_path = (args.manifest or output_path.with_suffix(".manifest.json")).expanduser().resolve()
    blend_path = args.blend_output.expanduser().resolve() if args.blend_output else None
    if output_path.suffix.lower() != ".glb":
        raise ValueError("--output must end in .glb")
    with spec_path.open("r", encoding="utf-8") as stream:
        spec = json.load(stream)
    validate_spec(spec)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    if blend_path:
        blend_path.parent.mkdir(parents=True, exist_ok=True)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.name = spec["id"]
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.length_unit = "METERS"
    scene.unit_settings.scale_length = 1.0

    root = bpy.data.objects.new(spec["id"], None)
    root.empty_display_type = "PLAIN_AXES"
    root["model_id"] = spec["id"]
    root["model_name"] = spec["name"]
    root["metadata_json"] = json.dumps(spec["metadata"], ensure_ascii=False, sort_keys=True)
    scene.collection.objects.link(root)

    materials = {name: make_material(name, definition) for name, definition in spec["materials"].items()}
    objects: list[bpy.types.Object] = []
    for part in spec["parts"]:
        obj = add_primitive(part)
        obj.parent = root
        finish_object(obj, part, materials[part["material"]])
        objects.append(obj)

    bpy.context.view_layer.update()
    minimum, maximum, size = scene_bounds(objects)
    check_bounds(spec, minimum, size)

    bpy.ops.object.select_all(action="DESELECT")
    root.select_set(True)
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = root

    if blend_path:
        bpy.ops.wm.save_as_mainfile(filepath=str(blend_path), check_existing=False)

    result = bpy.ops.export_scene.gltf(
        filepath=str(output_path),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_extras=True,
        export_cameras=False,
        export_lights=False,
        export_yup=True,
    )
    if result != {"FINISHED"} or not output_path.is_file():
        raise RuntimeError(f"glTF export failed: {result}")

    mesh_count = len(objects)
    vertex_count = sum(len(obj.data.vertices) for obj in objects)
    polygon_count = sum(len(obj.data.polygons) for obj in objects)
    manifest = {
        "schemaVersion": 1,
        "id": spec["id"],
        "name": spec["name"],
        "description": spec["description"],
        "version": spec["metadata"].get("version", "1.0.0"),
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "generator": "pipeline/blender/build_model.py",
        "sourceSpec": artifact_path(spec_path),
        "blender": {
            "version": bpy.app.version_string,
            "versionTuple": list(bpy.app.version),
            "minimumSupportedVersion": ".".join(str(part) for part in MINIMUM_BLENDER_VERSION),
        },
        "artifacts": {
            "glb": output_path.name,
            "blend": blend_path.name if blend_path else None,
            "sha256": sha256(output_path),
            "bytes": output_path.stat().st_size,
        },
        "geometry": {
            "meshCount": mesh_count,
            "vertexCount": vertex_count,
            "polygonCount": polygon_count,
            "materialCount": len(materials),
            "bounds": {"min": minimum, "max": maximum, "size": size},
            "expectedDimensions": spec["dimensions"],
        },
        "metadata": spec["metadata"],
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"MODEL_OUTPUT={output_path}")
    print(f"MANIFEST_OUTPUT={manifest_path}")
    if blend_path:
        print(f"BLEND_OUTPUT={blend_path}")


if __name__ == "__main__":
    main()
