#!/usr/bin/env python3
"""Add the AI-search assets and runtime configuration to a Doxygen header."""

from __future__ import annotations

import argparse
import json
from pathlib import Path


MARKER = "doxygen-ai-search-button"


def augment_header(header: str, index_url: str, api_base_url: str, model: str) -> str:
    if MARKER in header:
        raise ValueError("header already contains AI Search integration")
    if "</head>" not in header:
        raise ValueError("header has no </head> marker")
    config = json.dumps({"indexUrl": index_url, "apiBaseUrl": api_base_url, "model": model})
    head = (
        '\n<link href="$relpath^ai-search.css" rel="stylesheet" type="text/css"/>\n'
        f"<script>window.DoxygenAiSearch={config};</script>\n"
        '<script defer="defer" src="$relpath^ai-search.js"></script>\n'
    )
    header = header.replace("</head>", head + "</head>", 1)
    button = '\n<button id="doxygen-ai-search-button" type="button">AI Search</button>\n'
    marker = "<!-- end header part -->"
    if marker in header:
        return header.replace(marker, button + marker, 1)
    if "<body>" in header:
        return header.replace("<body>", "<body>" + button, 1)
    raise ValueError("header has no insertion marker")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--index-url", default="$relpath^ai-search-data.json")
    parser.add_argument("--api-base-url", default="http://192.168.0.209:11434/v1")
    parser.add_argument("--model", default="glm-5.2:cloud")
    args = parser.parse_args()
    try:
        result = augment_header(args.input.read_text(encoding="utf-8"), args.index_url, args.api_base_url, args.model)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(result, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
