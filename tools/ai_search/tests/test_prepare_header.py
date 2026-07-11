#!/usr/bin/env python3
import importlib.util
import unittest
from pathlib import Path


SCRIPT = Path(__file__).parents[1] / "prepare_header.py"
SPEC = importlib.util.spec_from_file_location("prepare_header", SCRIPT)
prepare_header = importlib.util.module_from_spec(SPEC)
assert SPEC.loader
SPEC.loader.exec_module(prepare_header)


class PrepareHeaderTest(unittest.TestCase):
    def test_preserves_markers_and_injects_relative_assets(self):
        header = "<html><head><!--BEGIN X--><!--END X--></head><body><!-- end header part -->"
        result = prepare_header.augment_header(header, "$relpath^ai-search-data.json", "http://192.168.0.209:11434/v1", "test-model")
        self.assertIn("<!--BEGIN X--><!--END X-->", result)
        self.assertIn('$relpath^ai-search.js', result)
        self.assertIn('"apiBaseUrl": "http://192.168.0.209:11434/v1"', result)
        self.assertIn('"relPath": "$relpath^"', result)
        # The chat now lives on the generated AI Assistant page; the header
        # must not inject a button.
        self.assertNotIn("doxygen-ai-search-button", result)

    def test_refuses_duplicate_injection(self):
        with self.assertRaisesRegex(ValueError, "already contains"):
            prepare_header.augment_header('<head><script src="ai-search.js"></script></head><body>', "x", "y", "z")


if __name__ == "__main__":
    unittest.main()
