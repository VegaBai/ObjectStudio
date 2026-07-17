#!/usr/bin/env python3
"""Generate a dependency-free SVG technical blueprint from a model spec."""

from __future__ import annotations

import argparse
import html
import json
import math
import sys
from pathlib import Path
from typing import Any, Iterable


CANVAS_WIDTH = 1440
CANVAS_HEIGHT = 980
LINE = "#6bdcff"
ACCENT = "#ffb25b"
MUTED = "#87a9bd"
PANEL = "#0b2135"


def script_args() -> list[str]:
    """Return arguments after Blender's `--`, or ordinary CLI arguments."""
    return sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--spec", required=True, type=Path, help="Model-spec JSON path")
    parser.add_argument("--output", required=True, type=Path, help="Output SVG path")
    return parser.parse_args(script_args())


def number(value: Any, label: str) -> float:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        raise ValueError(f"{label} must be a number")
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"{label} must be finite")
    return result


def vec3(value: Any, label: str) -> tuple[float, float, float]:
    if not isinstance(value, list) or len(value) != 3:
        raise ValueError(f"{label} must contain exactly three numbers")
    return tuple(number(item, f"{label}[{index}]") for index, item in enumerate(value))


def rgba_css(value: Any) -> str:
    if not isinstance(value, list) or len(value) not in (3, 4):
        return "#6bdcff"
    rgb = [max(0, min(255, round(number(channel, "color") * 255))) for channel in value[:3]]
    return "#{:02x}{:02x}{:02x}".format(*rgb)


def mm(value: float) -> str:
    millimeters = value * 1000
    return f"{millimeters:.1f} mm" if abs(millimeters - round(millimeters)) > 0.01 else f"{millimeters:.0f} mm"


def primitive_size(part: dict[str, Any]) -> tuple[float, float, float]:
    primitive = part["primitive"]
    dims = part.get("dimensions", {})
    if primitive in ("box", "ellipsoid"):
        return vec3(dims.get("size"), f"{part['name']}.dimensions.size")
    if primitive == "cylinder":
        diameter = 2 * number(dims.get("radius"), f"{part['name']}.radius")
        return diameter, diameter, number(dims.get("depth"), f"{part['name']}.depth")
    if primitive == "cone":
        diameter = 2 * max(
            number(dims.get("radius1"), f"{part['name']}.radius1"),
            number(dims.get("radius2"), f"{part['name']}.radius2"),
        )
        return diameter, diameter, number(dims.get("depth"), f"{part['name']}.depth")
    if primitive == "sphere":
        diameter = 2 * number(dims.get("radius"), f"{part['name']}.radius")
        return diameter, diameter, diameter
    if primitive == "torus":
        outer = 2 * (
            number(dims.get("major_radius"), f"{part['name']}.major_radius")
            + number(dims.get("minor_radius"), f"{part['name']}.minor_radius")
        )
        return outer, outer, 2 * number(dims.get("minor_radius"), f"{part['name']}.minor_radius")
    raise ValueError(f"Unsupported primitive: {primitive}")


def svg_rect(x: float, y: float, width: float, height: float, css: str = "part") -> str:
    return f'<rect class="{css}" x="{x:.2f}" y="{y:.2f}" width="{width:.2f}" height="{height:.2f}" rx="2"/>'


def svg_ellipse(cx: float, cy: float, rx: float, ry: float, css: str = "part") -> str:
    return f'<ellipse class="{css}" cx="{cx:.2f}" cy="{cy:.2f}" rx="{rx:.2f}" ry="{ry:.2f}"/>'


def project_part(
    part: dict[str, Any], view: str, origin_x: float, origin_y: float, scale: float
) -> list[str]:
    x, y, z = vec3(part["location"], f"{part['name']}.location")
    sx, sy, sz = primitive_size(part)
    primitive = part["primitive"]

    if view == "front":
        cx, cy = origin_x + x * scale, origin_y - z * scale
        width, height = sx * scale, sz * scale
    elif view == "side":
        cx, cy = origin_x + y * scale, origin_y - z * scale
        width, height = sy * scale, sz * scale
    else:
        cx, cy = origin_x + x * scale, origin_y + y * scale
        width, height = sx * scale, sy * scale

    left, top = cx - width / 2, cy - height / 2
    output: list[str] = [f'<g data-part="{html.escape(str(part["name"]))}">']

    if view == "top":
        if primitive in ("cylinder", "cone", "sphere", "ellipsoid"):
            output.append(svg_ellipse(cx, cy, width / 2, height / 2))
        elif primitive == "torus":
            output.append(svg_ellipse(cx, cy, width / 2, height / 2))
            minor = number(part["dimensions"]["minor_radius"], "minor_radius") * 2 * scale
            output.append(svg_ellipse(cx, cy, max(1, width / 2 - minor), max(1, height / 2 - minor), "inner"))
        else:
            output.append(svg_rect(left, top, width, height))
    elif primitive in ("sphere", "ellipsoid"):
        output.append(svg_ellipse(cx, cy, width / 2, height / 2))
    elif primitive == "cone":
        dims = part["dimensions"]
        lower = number(dims["radius1"], "radius1") * scale
        upper = number(dims["radius2"], "radius2") * scale
        output.append(
            f'<path class="part" d="M {cx-lower:.2f} {cy+height/2:.2f} '
            f'L {cx-upper:.2f} {cy-height/2:.2f} L {cx+upper:.2f} {cy-height/2:.2f} '
            f'L {cx+lower:.2f} {cy+height/2:.2f} Z"/>'
        )
    elif primitive == "torus":
        output.append(svg_rect(left, top, width, height))
        output.append(f'<line class="centerline" x1="{left:.2f}" y1="{cy:.2f}" x2="{left+width:.2f}" y2="{cy:.2f}"/>')
    else:
        output.append(svg_rect(left, top, width, height))

    output.append("</g>")
    return output


def dimension_line(
    x1: float, y1: float, x2: float, y2: float, label: str, text_dx: float = 0, text_dy: float = -8
) -> str:
    mx, my = (x1 + x2) / 2 + text_dx, (y1 + y2) / 2 + text_dy
    return (
        f'<g class="dimension"><line x1="{x1:.2f}" y1="{y1:.2f}" x2="{x2:.2f}" y2="{y2:.2f}" '
        'marker-start="url(#arrow)" marker-end="url(#arrow)"/>'
        f'<text x="{mx:.2f}" y="{my:.2f}">{html.escape(label)}</text></g>'
    )


def view_panel(
    spec: dict[str, Any], title: str, view: str, x: float, y: float, width: float, height: float
) -> list[str]:
    dims = spec["dimensions"]
    model_w = number(dims["width"], "dimensions.width")
    model_d = number(dims["depth"], "dimensions.depth")
    model_h = number(dims["height"], "dimensions.height")
    horizontal = model_w if view in ("front", "top") else model_d
    vertical = model_h if view in ("front", "side") else model_d
    scale = min((width - 110) / horizontal, (height - 120) / vertical)
    center_x = x + width / 2
    origin_y = y + height - 62 if view != "top" else y + height / 2 + 12

    output = [
        f'<g id="view-{view}">',
        f'<rect class="panel" x="{x}" y="{y}" width="{width}" height="{height}" rx="10"/>',
        f'<text class="view-title" x="{x+22}" y="{y+34}">{html.escape(title)}</text>',
    ]

    for part in spec["parts"]:
        output.extend(project_part(part, view, center_x, origin_y, scale))

    if view in ("front", "side"):
        left, right = center_x - horizontal * scale / 2, center_x + horizontal * scale / 2
        top, bottom = origin_y - model_h * scale, origin_y
        output.append(f'<line class="ground" x1="{left-24:.2f}" y1="{bottom:.2f}" x2="{right+24:.2f}" y2="{bottom:.2f}"/>')
        output.append(dimension_line(left, bottom + 26, right, bottom + 26, mm(horizontal), text_dy=-7))
        output.append(dimension_line(right + 30, top, right + 30, bottom, mm(model_h), text_dx=36, text_dy=4))
    else:
        left, right = center_x - model_w * scale / 2, center_x + model_w * scale / 2
        top, bottom = origin_y - model_d * scale / 2, origin_y + model_d * scale / 2
        output.append(dimension_line(left, bottom + 27, right, bottom + 27, mm(model_w), text_dy=-7))
        output.append(dimension_line(right + 30, top, right + 30, bottom, mm(model_d), text_dx=34, text_dy=4))

    output.append("</g>")
    return output


def text_lines(lines: Iterable[str], x: float, y: float, css: str, line_height: int = 22) -> list[str]:
    output = [f'<text class="{css}" x="{x}" y="{y}">']
    for index, line in enumerate(lines):
        dy = 0 if index == 0 else line_height
        output.append(f'<tspan x="{x}" dy="{dy}">{html.escape(line)}</tspan>')
    output.append("</text>")
    return output


def build_svg(spec: dict[str, Any]) -> str:
    required = ("id", "name", "description", "dimensions", "materials", "parts")
    missing = [key for key in required if key not in spec]
    if missing:
        raise ValueError(f"Spec is missing required fields: {', '.join(missing)}")
    if not isinstance(spec["parts"], list) or not spec["parts"]:
        raise ValueError("Spec must contain at least one part")

    output = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{CANVAS_WIDTH}" height="{CANVAS_HEIGHT}" viewBox="0 0 {CANVAS_WIDTH} {CANVAS_HEIGHT}" role="img">',
        f'<title>{html.escape(str(spec["name"]))} technical blueprint</title>',
        "<defs>",
        '<pattern id="minorGrid" width="12" height="12" patternUnits="userSpaceOnUse"><path d="M 12 0 L 0 0 0 12" fill="none" stroke="#153852" stroke-width="0.65"/></pattern>',
        '<pattern id="majorGrid" width="60" height="60" patternUnits="userSpaceOnUse"><rect width="60" height="60" fill="url(#minorGrid)"/><path d="M 60 0 L 0 0 0 60" fill="none" stroke="#22516d" stroke-width="1"/></pattern>',
        '<marker id="arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 Z" fill="#ffb25b"/></marker>',
        "<style>",
        f'.panel{{fill:{PANEL};stroke:#27516a;stroke-width:1.4}}',
        f'.part{{fill:{LINE};fill-opacity:.075;stroke:{LINE};stroke-width:1.8}}',
        f'.inner{{fill:none;stroke:{LINE};stroke-width:1.3}}',
        f'.centerline{{stroke:{MUTED};stroke-width:1;stroke-dasharray:7 5}}',
        '.ground{stroke:#55778b;stroke-width:1.4;stroke-dasharray:10 5}',
        f'.dimension line{{stroke:{ACCENT};stroke-width:1.2}}',
        f'.dimension text{{fill:{ACCENT};font:600 13px ui-monospace,monospace;text-anchor:middle}}',
        '.eyebrow{fill:#81a9bf;font:600 13px ui-monospace,monospace;letter-spacing:2.4px}',
        '.title{fill:#f2f8fb;font:700 34px system-ui,sans-serif}',
        '.subtitle{fill:#9bb8c8;font:400 14px system-ui,sans-serif}',
        '.view-title{fill:#b7d6e5;font:700 13px ui-monospace,monospace;letter-spacing:1.3px}',
        '.section-title{fill:#f2f8fb;font:700 15px system-ui,sans-serif}',
        '.body{fill:#a7c3d1;font:400 13px system-ui,sans-serif}',
        '.mono{fill:#87a9bd;font:400 12px ui-monospace,monospace}',
        "</style></defs>",
        '<rect width="1440" height="980" fill="#071726"/>',
        '<rect width="1440" height="980" fill="url(#majorGrid)" opacity=".72"/>',
        '<text class="eyebrow" x="54" y="52">CODEX / PARAMETRIC OBJECT STUDY</text>',
        f'<text class="title" x="54" y="94">{html.escape(str(spec["name"]))}</text>',
        f'<text class="subtitle" x="54" y="122">{html.escape(str(spec["description"]))}</text>',
        f'<text class="mono" x="1386" y="52" text-anchor="end">SPEC {html.escape(str(spec.get("metadata", {}).get("version", "1.0.0")))}</text>',
        f'<text class="mono" x="1386" y="76" text-anchor="end">UNITS / METERS · DISPLAY / MILLIMETERS</text>',
    ]

    output.extend(view_panel(spec, "FRONT ELEVATION · X / Z", "front", 46, 154, 416, 550))
    output.extend(view_panel(spec, "SIDE ELEVATION · Y / Z", "side", 482, 154, 416, 550))
    output.extend(view_panel(spec, "PLAN · X / Y", "top", 918, 154, 476, 550))

    output.extend([
        '<rect class="panel" x="46" y="724" width="852" height="208" rx="10"/>',
        '<text class="section-title" x="70" y="756">ASSEMBLY / PRIMITIVE PARTS</text>',
    ])
    columns = 3
    rows = math.ceil(len(spec["parts"]) / columns)
    for index, part in enumerate(spec["parts"]):
        column, row = index // rows, index % rows
        px, py = 70 + column * 272, 785 + row * 24
        label = f"{index + 1:02d}  {part['name']}  /  {part['primitive']}"
        output.append(f'<text class="mono" x="{px}" y="{py}">{html.escape(label)}</text>')

    output.extend([
        '<rect class="panel" x="918" y="724" width="476" height="208" rx="10"/>',
        '<text class="section-title" x="942" y="756">MATERIAL PALETTE</text>',
    ])
    for index, (name, material) in enumerate(spec["materials"].items()):
        row = index % 5
        py = 786 + row * 28
        color = rgba_css(material.get("base_color"))
        output.append(f'<rect x="942" y="{py-14}" width="18" height="18" rx="4" fill="{color}" stroke="#d2ecf7" stroke-opacity=".45"/>')
        output.append(f'<text class="mono" x="972" y="{py}">{html.escape(name)} · M {material.get("metallic", 0):.2f} / R {material.get("roughness", 0.5):.2f}</text>')

    dims = spec["dimensions"]
    output.append(
        f'<text class="mono" x="1386" y="958" text-anchor="end">ENVELOPE {mm(float(dims["width"]))} × {mm(float(dims["depth"]))} × {mm(float(dims["height"]))} · {html.escape(str(spec["id"]))}</text>'
    )
    output.append("</svg>")
    return "\n".join(output) + "\n"


def main() -> None:
    args = parse_args()
    spec_path = args.spec.expanduser().resolve()
    output_path = args.output.expanduser().resolve()
    with spec_path.open("r", encoding="utf-8") as stream:
        spec = json.load(stream)
    svg = build_svg(spec)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(svg, encoding="utf-8", newline="\n")
    print(f"BLUEPRINT_OUTPUT={output_path}")


if __name__ == "__main__":
    main()
