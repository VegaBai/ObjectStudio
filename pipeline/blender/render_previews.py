"""Render consistent cozy-dollhouse preview PNGs for exported GLB assets."""

from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable

import bpy
from mathutils import Vector


MINIMUM_BLENDER_VERSION = (5, 2, 0)


def script_args() -> list[str]:
    return sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", action="append", type=Path, default=[])
    parser.add_argument("--input-directory", type=Path)
    parser.add_argument("--output-directory", required=True, type=Path)
    parser.add_argument("--size", type=int, default=512)
    parser.add_argument("--report", type=Path)
    parser.add_argument("--resume", action="store_true")
    return parser.parse_args(script_args())


def inputs(options: argparse.Namespace) -> list[Path]:
    paths = [path.expanduser().resolve() for path in options.input]
    if options.input_directory:
        paths.extend(sorted(options.input_directory.expanduser().resolve().glob("*.glb")))
    unique = list(dict.fromkeys(paths))
    if not unique:
        raise ValueError("Provide at least one --input or an --input-directory containing GLB files")
    missing = [path for path in unique if not path.is_file()]
    if missing:
        raise FileNotFoundError(f"Missing GLB input: {missing[0]}")
    return unique


def material(name: str, color: tuple[float, float, float, float], roughness: float) -> bpy.types.Material:
    result = bpy.data.materials.new(name=name)
    if result.node_tree is None:
        raise RuntimeError("Blender material node tree is unavailable")
    result.diffuse_color = color
    principled = result.node_tree.nodes.get("Principled BSDF")
    if principled is None:
        raise RuntimeError("Principled BSDF is unavailable")
    principled.inputs["Base Color"].default_value = color
    principled.inputs["Roughness"].default_value = roughness
    return result


def bounds(objects: Iterable[bpy.types.Object]) -> tuple[Vector, Vector, Vector]:
    points = [obj.matrix_world @ Vector(corner) for obj in objects for corner in obj.bound_box]
    if not points:
        raise ValueError("Imported GLB contains no mesh bounds")
    minimum = Vector(tuple(min(point[axis] for point in points) for axis in range(3)))
    maximum = Vector(tuple(max(point[axis] for point in points) for axis in range(3)))
    return minimum, maximum, maximum - minimum


def add_area(name: str, location: Vector, target: Vector, energy: float, size: float, color: tuple[float, float, float]) -> None:
    light_data = bpy.data.lights.new(name=name, type="AREA")
    light_data.energy = energy
    light_data.shape = "DISK"
    light_data.size = size
    light_data.color = color
    light = bpy.data.objects.new(name=name, object_data=light_data)
    bpy.context.scene.collection.objects.link(light)
    light.location = location
    light.rotation_euler = (target - location).to_track_quat("-Z", "Y").to_euler()


def configure_scene(meshes: list[bpy.types.Object], size: int) -> None:
    scene = bpy.context.scene
    minimum, maximum, extent = bounds(meshes)
    diameter = max(extent.x, extent.y, extent.z, 0.1)
    target = Vector(((minimum.x + maximum.x) / 2, (minimum.y + maximum.y) / 2, minimum.z + extent.z * 0.45))

    # Blender 5.2 exposes Eevee through the BLENDER_EEVEE identifier.
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = size
    scene.render.resolution_y = size
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.film_transparent = False
    scene.render.use_file_extension = True
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 0.3
    scene.view_settings.gamma = 1.0

    world = bpy.data.worlds.new("Cozy sage world")
    background = world.node_tree.nodes.get("Background") if world.node_tree else None
    if background is not None:
        background.inputs["Color"].default_value = (0.242281, 0.323143, 0.23074, 1.0)
        background.inputs["Strength"].default_value = 0.35
    scene.world = world

    bpy.ops.mesh.primitive_plane_add(
        size=diameter * 8,
        location=(target.x, target.y, minimum.z - diameter * 0.003),
    )
    ground = bpy.context.object
    ground.name = "Preview ground"
    ground.data.materials.append(material("Warm cream ground", (0.693872, 0.603827, 0.283149, 1.0), 0.88))

    camera_data = bpy.data.cameras.new("Preview camera")
    camera_data.type = "ORTHO"
    camera_data.ortho_scale = 1.35 * max(extent.z, 0.72 * (extent.x + extent.y))
    camera = bpy.data.objects.new("Preview camera", camera_data)
    scene.collection.objects.link(camera)
    azimuth = math.radians(45)
    elevation = math.radians(32)
    direction = Vector((math.cos(elevation) * math.cos(azimuth), -math.cos(elevation) * math.sin(azimuth), math.sin(elevation)))
    camera.location = target + direction * diameter * 4
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
    scene.camera = camera

    # Power must scale with the square of the scene size because every light's
    # distance and emitting area scale with the imported asset.  Keeping watts
    # constant makes small props clip to white and large furniture render dull.
    power_scale = diameter * diameter
    add_area("Warm key", target + Vector((3 * diameter, -4 * diameter, 5 * diameter)), target, 600 * power_scale, 2.5 * diameter, (1.0, 0.72, 0.48))
    add_area("Cool fill", target + Vector((-4 * diameter, -1 * diameter, 3 * diameter)), target, 220 * power_scale, 3.0 * diameter, (0.72, 0.86, 1.0))
    add_area("Soft rim", target + Vector((1 * diameter, 4 * diameter, 4 * diameter)), target, 300 * power_scale, 2.0 * diameter, (1.0, 0.82, 0.62))


def render(input_path: Path, output_path: Path, size: int) -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    result = bpy.ops.import_scene.gltf(filepath=str(input_path))
    if result != {"FINISHED"}:
        raise RuntimeError(f"Failed to import {input_path}: {result}")
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    configure_scene(meshes, size)
    bpy.context.scene.render.filepath = str(output_path)
    result = bpy.ops.render.render(write_still=True)
    if result != {"FINISHED"} or not output_path.is_file():
        raise RuntimeError(f"Failed to render preview for {input_path}: {result}")
    print(f"PREVIEW_OUTPUT={output_path}")


def main() -> None:
    if tuple(bpy.app.version[:3]) < MINIMUM_BLENDER_VERSION:
        raise RuntimeError("Blender 5.2 or newer is required")
    options = parse_args()
    if options.size < 128 or options.size > 2048:
        raise ValueError("--size must be between 128 and 2048")
    output_directory = options.output_directory.expanduser().resolve()
    output_directory.mkdir(parents=True, exist_ok=True)
    results: list[dict[str, str]] = []
    for input_path in inputs(options):
        output_path = output_directory / f"{input_path.stem}.png"
        if options.resume and output_path.is_file() and output_path.stat().st_size > 0:
            results.append({"id": input_path.stem, "status": "skipped", "output": str(output_path)})
            print(f"PREVIEW_SKIPPED={output_path}")
            continue
        try:
            render(input_path, output_path, options.size)
            results.append({"id": input_path.stem, "status": "success", "output": str(output_path)})
        except Exception as error:  # noqa: BLE001 - one bad asset must not hide the rest of the batch
            results.append({"id": input_path.stem, "status": "failed", "error": str(error)})
            print(f"PREVIEW_FAILED={input_path}:{error}", file=sys.stderr)

    report_path = (
        options.report.expanduser().resolve()
        if options.report
        else output_directory / "preview-report.json"
    )
    summary = {
        "schemaVersion": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "blenderVersion": bpy.app.version_string,
        "size": options.size,
        "total": len(results),
        "success": sum(result["status"] == "success" for result in results),
        "skipped": sum(result["status"] == "skipped" for result in results),
        "failed": sum(result["status"] == "failed" for result in results),
        "results": results,
    }
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"PREVIEW_REPORT={report_path}")
    if summary["failed"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
