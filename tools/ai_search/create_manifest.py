#!/usr/bin/env python3
"""Create the provenance manifest consumed by build_index.py."""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path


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
    parser.add_argument("--source-revision", required=True)
    parser.add_argument("--html-file-extension", required=True)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args(argv)
    args.doxygen = resolve_doxygen(parser, args.doxygen)
    try:
        # Doxygen --version may append a git hash, while XML stores the release
        # token only (for example, "1.16.1" instead of "1.16.1 (abcdef)").
        version = subprocess.run([args.doxygen, "--version"], check=True, capture_output=True, text=True).stdout.split()[0]
        # -x produces Doxygen's normalized non-default configuration; coupled
        # with the exact Doxygen version this is the effective-config identity.
        effective = subprocess.run([args.doxygen, "-x", str(args.doxyfile)], check=True, capture_output=True, text=True).stdout
    except (OSError, subprocess.CalledProcessError) as error:
        print(f"create_manifest.py: error: {error}", file=sys.stderr)
        return 2
    manifest = {
        "source_revision": args.source_revision,
        "doxygen_version": version,
        "doxyfile_digest": hashlib.sha256(effective.encode("utf-8")).hexdigest(),
        "html_file_extension": args.html_file_extension,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(manifest, sort_keys=True, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
