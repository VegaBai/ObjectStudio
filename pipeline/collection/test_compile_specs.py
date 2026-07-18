from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import compile_specs


ROOT = Path(__file__).resolve().parents[2]


class CompileSpecsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        palette = json.loads((ROOT / "designs" / "household-200" / "style-palette.json").read_text(encoding="utf-8"))
        cls.materials = compile_specs.palette_materials(palette)

    def item(self, archetype: str, index: int) -> dict[str, object]:
        item_id = f"test-{index:02d}-{archetype.replace('_', '-')}"
        return {
            "id": item_id,
            "nameZh": "测试物品",
            "nameEn": "Test Object",
            "room": "living-room",
            "category": "test",
            "archetype": archetype,
            "dimensions": {"width": 0.8, "depth": 0.55, "height": 0.9},
            "styleVariant": "cozy",
            "complexity": "medium",
            "priority": 3,
            "specPath": f"designs/household-200/specs/{item_id}.json",
            "tags": ["test"],
        }

    def test_controlled_archetypes_compile_with_exact_bounds(self) -> None:
        archetypes = [
            "sofa",
            "armchair",
            "stool",
            "bench",
            "coffee-table",
            "desk",
            "bookcase",
            "drawer-unit",
            "wardrobe",
            "bed",
            "table-lamp",
            "rug",
            "cushion",
            "plant",
            "vase",
            "picture-frame",
            "mirror",
            "basket",
            "appliance-box",
            "television",
            "bottle",
            "cup",
            "bowl",
            "plate",
            "cookware",
            "sanitary",
            "toy",
            "clock",
            "cleaning-tool",
            "hanger",
            "footwear",
            "bag",
            "electronics",
            "tool",
            "fixture",
            "decor-object",
            "book",
            "unclassified-object",
        ]
        for index, archetype in enumerate(archetypes):
            with self.subTest(archetype=archetype):
                spec, normalized = compile_specs.compile_item(self.item(archetype, index), self.materials)
                self.assertTrue(normalized)
                self.assertGreater(len(spec["parts"]), 0)
                self.assertLessEqual(len(spec["materials"]), 6)
                compile_specs.validate_compiled_bounds(spec)


if __name__ == "__main__":
    unittest.main()
