from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import compile_replenishment
import compile_specs


ROOT = Path(__file__).resolve().parents[2]


class CompileReplenishmentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.inventory = json.loads(
            (ROOT / "designs" / "household-200" / "inventory.json").read_text(encoding="utf-8")
        )
        cls.palette = json.loads(
            (ROOT / "designs" / "household-200" / "style-palette.json").read_text(encoding="utf-8")
        )

    def test_compiles_compact_variants_with_stable_semantic_ids(self) -> None:
        requests = compile_replenishment.validate_requests(
            {
                "schemaVersion": 1,
                "stylePreset": "household-200-cute-cozy",
                "requests": [
                    {
                        "semanticRole": "vanity-cabinet",
                        "count": 2,
                        "maxDimensions": {"width": 0.58, "depth": 0.42, "height": 0.82},
                    }
                ],
            }
        )
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / "specs"
            items = compile_replenishment.build_items(requests, self.inventory, output)
            self.assertEqual(len(items), 2)
            self.assertTrue(all("bathroom-vanity-cabinet" in item["id"] for item in items))
            self.assertTrue(all(item["dimensions"]["width"] <= 0.58 for item in items))
            self.assertTrue(all(item["dimensions"]["depth"] <= 0.42 for item in items))
            compiled = compile_replenishment.compile_items(items, self.palette)
            for _, spec, _ in compiled:
                self.assertEqual(spec["metadata"]["collectionId"], "household-replenishment")
                self.assertIn("household-replenishment", spec["metadata"]["tags"])
                self.assertNotIn("household-200", spec["metadata"]["tags"])
                compile_specs.validate_compiled_bounds(spec)

    def test_explicit_dimensions_are_preserved(self) -> None:
        dimensions = {"width": 0.42, "depth": 0.44, "height": 0.78}
        requests = compile_replenishment.validate_requests(
            {
                "schemaVersion": 1,
                "requests": [{"semanticRole": "dining-chair", "dimensions": dimensions}],
            }
        )
        items = compile_replenishment.build_items(requests, self.inventory, ROOT / "work" / "test-specs")
        self.assertEqual(items[0]["dimensions"], dimensions)

    def test_rejects_unknown_fields_and_unsupported_roles(self) -> None:
        with self.assertRaisesRegex(ValueError, "unknown keys"):
            compile_replenishment.validate_requests(
                {"schemaVersion": 1, "requests": [{"semanticRole": "sofa", "address": "private"}]}
            )
        with self.assertRaisesRegex(ValueError, "unsupported"):
            compile_replenishment.validate_requests(
                {"schemaVersion": 1, "requests": [{"semanticRole": "spaceship"}]}
            )


if __name__ == "__main__":
    unittest.main()
