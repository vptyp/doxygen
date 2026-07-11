#!/usr/bin/env python3
"""Run the ordered Doxygen + AI-search asset build pipeline.

The Doxyfile must already reference an AI-enabled header produced by
``prepare_header.py``.  Build into a staging HTML output and publish that
directory only after this command succeeds.
"""

from __future__ import annotations

import argparse
import importlib.util
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).parent
SPEC = importlib.util.spec_from_file_location("build_index", ROOT / "build_index.py")
build_index = importlib.util.module_from_spec(SPEC)
assert SPEC.loader
SPEC.loader.exec_module(build_index)


ASSETS = ("ai-search.js", "ai-search.css")


def resolve_doxygen(parser: argparse.ArgumentParser, value: str) -> str:
    # An unset shell variable ("--doxygen $DOXYGEN") otherwise surfaces as a
    # cryptic "[Errno 13] Permission denied: ''" from subprocess.
    if not value.strip():
        parser.error("--doxygen is empty (is the DOXYGEN shell variable set in this shell?)")
    resolved = shutil.which(str(Path(value).expanduser()))
    if resolved is None:
        parser.error(f"Doxygen binary not found or not executable: {value}")
    return resolved


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--doxygen", default="doxygen")
    parser.add_argument("--doxyfile", required=True, type=Path)
    parser.add_argument("--xml", required=True, type=Path, help="XML_OUTPUT configured in the Doxyfile")
    parser.add_argument("--html", required=True, type=Path, help="HTML_OUTPUT configured in the Doxyfile")
    parser.add_argument("--tagfile", required=True, type=Path, help="GENERATE_TAGFILE configured in the Doxyfile")
    parser.add_argument("--manifest", required=True, type=Path)
    args = parser.parse_args(argv)
    args.doxygen = resolve_doxygen(parser, args.doxygen)
    if not args.doxyfile.is_file():
        parser.error(f"missing Doxyfile: {args.doxyfile}")
    try:
        subprocess.run([args.doxygen, str(args.doxyfile)], check=True)
        manifest = build_index.load_manifest(args.manifest)
        with tempfile.TemporaryDirectory(prefix="doxygen-ai-search-") as temporary:
            temporary_path = Path(temporary)
            payload = build_index.build_index(args.xml, args.html, manifest, args.tagfile)
            data_path = temporary_path / "ai-search-data.json"
            data_path.write_text(build_index.json.dumps(payload, ensure_ascii=False, sort_keys=True, indent=2) + "\n", encoding="utf-8")
            if not args.html.is_dir():
                raise build_index.IndexBuildError(f"missing Doxygen HTML output: {args.html}")
            for asset in ASSETS:
                source = ROOT / "assets" / asset
                if not source.is_file():
                    raise build_index.IndexBuildError(f"missing companion asset: {source}")
                shutil.copy2(source, args.html / asset)
            shutil.copy2(data_path, args.html / data_path.name)
    except (OSError, subprocess.CalledProcessError, build_index.IndexBuildError) as error:
        print(f"build_site.py: error: {error}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
