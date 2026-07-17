# Codex parametric object-design prompt

Create a production-ready design specification for this everyday object:

`[OBJECT_DESCRIPTION]`

Target physical envelope: `[WIDTH] m × [DEPTH] m × [HEIGHT] m`.

Return exactly one JSON object that validates against
`pipeline/blender/model_spec.schema.json`. Do not wrap it in Markdown and do not
add commentary.

Design rules:

1. Use meters, a right-handed coordinate system, Z-up, and `ground_center` as
   the origin unless the object must rotate around its center.
2. Build the object from overlapping `box`, `cylinder`, `cone`, `sphere`, and
   `torus` parts. Do not request booleans, text, curves, external meshes, image
   textures, geometry nodes, or unsupported modifiers.
3. Every part needs a unique ASCII `name`, a valid material key, a three-number
   `location`, and only the dimensions required by its primitive:
   - box: `size: [x, y, z]`
   - cylinder: `radius`, `depth`
   - cone: `radius1`, `radius2`, `depth`
   - sphere: `radius`
   - torus: `major_radius`, `minor_radius`
4. Use `rotation_deg` only when needed. Prefer 32–64 radial segments and 8–16
   torus minor segments. Keep the full model suitable for real-time display.
5. Materials use linear RGBA `base_color`, `metallic`, and `roughness`. Emissive
   materials may also use `emission_color` and `emission_strength`.
6. Bevel hard manufactured edges by roughly 0.5–3 mm, never more than half the
   thinnest local dimension. Use smooth shading on curved parts.
7. Ensure the union of all part bounds matches the declared overall width,
   depth, and height within 2.5% or 3 mm, whichever is greater. For
   `ground_center`, the lowest geometry must sit at Z=0.
8. Include concise user-facing `name` and `description`, plus metadata with
   `category`, `tags`, semantic `version`, `designer`, `license`, and useful
   `design_notes`.
9. Give each visually distinct surface an intentional PBR material. Avoid
   copyright-protected logos and branded trade dress.
10. Before returning JSON, mentally verify unique names, material references,
    positive dimensions, finite coordinates, envelope bounds, and JSON syntax.

The output becomes both the source for a technical SVG blueprint and the exact
input to Blender, so dimensions must describe manufacturable geometry rather
than an illustration.
