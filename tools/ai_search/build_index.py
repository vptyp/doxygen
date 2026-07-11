#!/usr/bin/env python3
"""Build the static AI-search payload from Doxygen XML output.

The payload deliberately uses Doxygen refids as opaque identifiers.  Display
names are retrieval data only and must never be used to address a symbol.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path
from typing import Any, Iterable


SCHEMA_VERSION = 1
REQUIRED_MANIFEST_KEYS = {
    "source_revision",
    "doxygen_version",
    "doxyfile_digest",
    "html_file_extension",
}
FIELD_WEIGHTS = {"name": 12, "brief": 5, "detail": 1}
MAX_QUERY_LENGTH = 512
TOKEN_RE = re.compile(r"[^\W_]+(?:_[^\W_]+)*", re.UNICODE)


class IndexBuildError(RuntimeError):
    """Raised for invalid or mutually inconsistent build inputs."""


def normalized_tokens(text: str) -> list[str]:
    """Return stable Unicode-aware tokens used by schema version 1."""
    normalized = unicodedata.normalize("NFKC", text).casefold()
    return TOKEN_RE.findall(normalized)


def collapse_whitespace(value: str) -> str:
    return " ".join(value.split())


def node_text(node: ET.Element | None) -> str:
    """Flatten a Doxygen documentation node, retaining program listings."""
    if node is None:
        return ""

    parts: list[str] = []

    def walk(element: ET.Element) -> None:
        tag = element.tag.rsplit("}", 1)[-1]
        if tag == "programlisting":
            lines = []
            for line in element.findall(".//codeline"):
                lines.append("".join(line.itertext()).rstrip())
            code = "\n".join(lines).strip()
            if code:
                parts.append("\n" + code + "\n")
            if element.tail:
                parts.append(element.tail)
            return
        if element.text:
            parts.append(element.text)
        for child in element:
            walk(child)
            if child.tail:
                parts.append(child.tail)

    walk(node)
    text = "".join(parts)
    # Preserve code block boundaries while normalizing prose.
    paragraphs = [collapse_whitespace(part) for part in text.split("\n")]
    return "\n".join(part for part in paragraphs if part)


def child_text(node: ET.Element, tag: str) -> str:
    return node_text(node.find(tag))


def member_anchor(member_id: str) -> tuple[str, str] | None:
    """Split Doxygen's ``output-file-base_1anchor`` member id."""
    output_base, separator, anchor = member_id.rpartition("_1")
    if not separator or not output_base or not anchor:
        return None
    return output_base, anchor


def html_files(html_dir: Path, extension: str) -> dict[str, list[Path]]:
    if not extension.startswith("."):
        raise IndexBuildError("manifest html_file_extension must start with '.'")
    files: dict[str, list[Path]] = defaultdict(list)
    for path in sorted(html_dir.rglob(f"*{extension}")):
        relative = path.relative_to(html_dir)
        # Keep both Doxygen's full CREATE_SUBDIRS output base and its filename
        # as lookup keys. The former is authoritative; the latter supports
        # flat output and older tag files.
        for key in {relative.as_posix()[: -len(extension)], path.name[: -len(extension)]}:
            files[key].append(relative)
    return files


def href_for_base(base: str, anchor: str | None, files: dict[str, list[Path]]) -> str:
    # Doxygen's main page uses index.html while its XML compound is indexpage.
    candidates = files.get(base) or (files.get("index") if base == "indexpage" else [])
    if len(candidates) != 1:
        return ""
    href = candidates[0].as_posix()
    return f"{href}#{anchor}" if anchor else href


def tag_key(output_base: str, kind: str, type_name: str, name: str, args: str) -> tuple[str, str, str, str, str]:
    """Return the most specific member identity shared by XML and tag files."""
    return (
        output_base,
        kind,
        collapse_whitespace(type_name),
        collapse_whitespace(name.rsplit("::", 1)[-1]),
        collapse_whitespace(args),
    )


def load_tag_anchors(tagfile: Path) -> dict[tuple[str, str, str, str, str], str | None]:
    """Load Doxygen's authoritative HTML member anchors from a tag file."""
    if not tagfile.is_file():
        raise IndexBuildError(f"missing Doxygen tag file: {tagfile}")
    anchors: dict[tuple[str, str, str, str, str], str | None] = {}
    root = ET.parse(tagfile).getroot()
    for member in root.findall(".//member"):
        anchorfile = child_text(member, "anchorfile")
        anchor = child_text(member, "anchor")
        name = child_text(member, "name")
        args = child_text(member, "arglist")
        type_name = child_text(member, "type")
        if anchorfile and anchor and name:
            output_base = anchorfile.rsplit(".", 1)[0]
            key = tag_key(output_base, member.attrib.get("kind", ""), type_name, name, args)
            if key in anchors and anchors[key] != anchor:
                # Tag files sometimes omit information needed to distinguish
                # duplicate members. Cite the containing page rather than
                # guessing a possibly incorrect anchor.
                anchors[key] = None
            else:
                anchors[key] = anchor
    return anchors


def description_fields(member: ET.Element) -> tuple[str, str, list[dict[str, str]], str, list[str], list[str]]:
    brief = child_text(member, "briefdescription")
    detail_node = member.find("detaileddescription")
    detail = node_text(detail_node)
    params: list[dict[str, str]] = []
    if detail_node is not None:
        for item in detail_node.findall(".//parameteritem"):
            names = item.findall(".//parametername")
            doc = node_text(item.find("parameterdescription"))
            for name in names:
                params.append({
                    "name": collapse_whitespace("".join(name.itertext())),
                    "direction": name.attrib.get("direction", ""),
                    "doc": doc,
                })
    returns = ""
    notes: list[str] = []
    warnings: list[str] = []
    if detail_node is not None:
        for section in detail_node.findall(".//simplesect"):
            kind = section.attrib.get("kind", "")
            value = node_text(section)
            if kind == "return":
                returns = value
            elif kind in {"note", "see"}:
                notes.append(value)
            elif kind == "warning":
                warnings.append(value)
    return brief, detail, params, returns, notes, warnings


def location_fields(member: ET.Element) -> dict[str, Any]:
    location = member.find("location")
    if location is None:
        return {"file": "", "line": None, "body_start": None, "body_end": None}

    def number(name: str) -> int | None:
        value = location.attrib.get(name)
        return int(value) if value and value.isdigit() else None

    return {
        "file": location.attrib.get("file", ""),
        "line": number("line"),
        "body_start": number("bodystart"),
        "body_end": number("bodyend"),
    }


def make_search_index(records: Iterable[dict[str, Any]]) -> dict[str, Any]:
    postings: dict[str, dict[str, int]] = defaultdict(dict)
    for record in records:
        record_id = record["id"]
        fields = (
            ("name", record.get("name", "")),
            ("brief", record.get("brief", "")),
            ("detail", record.get("detailed_text", record.get("text", ""))),
        )
        for field, value in fields:
            weight = FIELD_WEIGHTS[field]
            for token in set(normalized_tokens(value)):
                postings[token][record_id] = postings[token].get(record_id, 0) + weight
    return {
        "normalization": "NFKC casefold",
        "tokenization": "unicode words; underscores are retained",
        "field_weights": FIELD_WEIGHTS,
        "max_query_length": MAX_QUERY_LENGTH,
        "terms": {
            token: [[record_id, score] for record_id, score in sorted(values.items())]
            for token, values in sorted(postings.items())
        },
    }


def validate_local_hrefs(payload: dict[str, Any], html_dir: Path) -> None:
    """Reject missing output files and anchors before an index is published."""
    for section in ("symbols", "files", "pages", "groups"):
        for record in payload[section].values():
            href = record.get("html_href", "")
            if not href:
                raise IndexBuildError(f"cannot resolve HTML link for {section[:-1]} {record['id']}")
            file_name, separator, anchor = href.partition("#")
            path = (html_dir / file_name).resolve()
            try:
                path.relative_to(html_dir.resolve())
            except ValueError as error:
                raise IndexBuildError(f"HTML link escapes output directory: {href}") from error
            if not path.is_file():
                raise IndexBuildError(f"HTML link target does not exist for {record['id']}: {href}")
            if separator:
                content = path.read_text(encoding="utf-8", errors="replace")
                escaped = re.escape(anchor)
                if not re.search(rf'\b(?:id|name)=["\']{escaped}["\']', content):
                    available = re.findall(r'\b(?:id|name)=["\']([^"\']+)["\']', content)
                    nearby = [value for value in available if value.startswith("a")]
                    raise IndexBuildError(
                        f"HTML link anchor does not exist for {record['id']}: {href} "
                        f"(member anchors: {', '.join(nearby[:5])})"
                    )


def load_manifest(path: Path) -> dict[str, Any]:
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise IndexBuildError(f"cannot read manifest {path}: {error}") from error
    missing = REQUIRED_MANIFEST_KEYS - manifest.keys()
    if missing:
        raise IndexBuildError("manifest is missing required keys: " + ", ".join(sorted(missing)))
    return manifest


def build_index(xml_dir: Path, html_dir: Path, manifest: dict[str, Any], tagfile: Path) -> dict[str, Any]:
    index_path = xml_dir / "index.xml"
    if not index_path.is_file():
        raise IndexBuildError(f"missing Doxygen XML index: {index_path}")
    if not html_dir.is_dir():
        raise IndexBuildError(f"missing Doxygen HTML output: {html_dir}")

    root = ET.parse(index_path).getroot()
    xml_version = root.attrib.get("version")
    if not xml_version:
        raise IndexBuildError("Doxygen XML index has no version attribute")
    if xml_version != manifest["doxygen_version"]:
        raise IndexBuildError(
            f"Doxygen version mismatch: XML is {xml_version}, manifest is {manifest['doxygen_version']}"
        )

    files = html_files(html_dir, manifest["html_file_extension"])
    tag_anchors = load_tag_anchors(tagfile)
    symbols: dict[str, dict[str, Any]] = {}
    callgraph: dict[str, dict[str, list[str]]] = {}
    hierarchy: dict[str, dict[str, list[str]]] = {}
    file_records: dict[str, dict[str, Any]] = {}
    pages: dict[str, dict[str, Any]] = {}
    groups: dict[str, dict[str, Any]] = {}

    compounds = sorted(root.findall("compound"), key=lambda item: item.attrib.get("refid", ""))
    for compound in compounds:
        compound_id = compound.attrib.get("refid", "")
        if not compound_id:
            continue
        compound_path = xml_dir / f"{compound_id}.xml"
        if not compound_path.is_file():
            raise IndexBuildError(f"index references missing compound XML: {compound_path}")
        compound_def = ET.parse(compound_path).getroot().find("compounddef")
        if compound_def is None:
            raise IndexBuildError(f"missing compounddef in {compound_path}")
        kind = compound_def.attrib.get("kind", compound.attrib.get("kind", ""))
        compound_name = child_text(compound_def, "compoundname")
        title = child_text(compound_def, "title") or compound_name
        compound_href = href_for_base(compound_id, None, files)

        if kind in {"class", "struct", "interface", "exception"}:
            hierarchy[compound_id] = {
                "bases": [node.attrib["refid"] for node in compound_def.findall("basecompoundref") if "refid" in node.attrib],
                "derived": [node.attrib["refid"] for node in compound_def.findall("derivedcompoundref") if "refid" in node.attrib],
            }
        elif kind == "file":
            file_records[compound_id] = {
                "id": compound_id,
                "path": compound_name,
                "members": [],
                "includes": [node.attrib["refid"] for node in compound_def.findall("includes") if "refid" in node.attrib],
                "included_by": [node.attrib["refid"] for node in compound_def.findall("includedby") if "refid" in node.attrib],
                "html_href": compound_href,
            }
        elif kind in {"page", "example"}:
            pages[compound_id] = {
                "id": compound_id,
                "title": title,
                "name": title,
                "text": "\n".join(filter(None, [child_text(compound_def, "briefdescription"), child_text(compound_def, "detaileddescription")])),
                "html_href": compound_href,
            }
        elif kind == "group":
            groups[compound_id] = {
                "id": compound_id,
                "title": title,
                "name": title,
                "text": "\n".join(filter(None, [child_text(compound_def, "briefdescription"), child_text(compound_def, "detaileddescription")])),
                "members": [],
                "html_href": compound_href,
            }

        for member in compound_def.findall(".//memberdef"):
            member_id = member.attrib.get("id", "")
            if not member_id or member_id in symbols:
                continue
            output = member_anchor(member_id)
            args = child_text(member, "argsstring")
            tag_anchor = tag_anchors.get(
                tag_key(output[0], member.attrib.get("kind", ""), child_text(member, "type"), child_text(member, "name"), args)
            ) if output else None
            # Doxygen's tag file contains linkable members.  EXTRACT_ALL can
            # additionally expose private/non-linkable members in XML; link
            # those safely to their containing page when no member anchor is
            # available.
            href = href_for_base(output[0], tag_anchor, files) if output else ""
            brief, detail, params, returns, notes, warnings = description_fields(member)
            name = child_text(member, "definition") + child_text(member, "argsstring")
            symbols[member_id] = {
                "id": member_id,
                "name": name or child_text(member, "name"),
                "short_name": child_text(member, "name"),
                "kind": member.attrib.get("kind", ""),
                "brief": brief,
                "detailed_text": detail,
                "params": params,
                "returns": returns,
                "notes": notes,
                "warnings": warnings,
                "location": location_fields(member),
                "html_href": href,
            }
            callgraph[member_id] = {
                "calls": [node.attrib["refid"] for node in member.findall("references") if "refid" in node.attrib],
                "called_by": [node.attrib["refid"] for node in member.findall("referencedby") if "refid" in node.attrib],
            }
            if kind == "file":
                file_records[compound_id]["members"].append(member_id)
            if kind == "group":
                groups[compound_id]["members"].append(member_id)

    search_records = list(symbols.values()) + list(pages.values()) + list(groups.values())
    payload = {
        "schema_version": SCHEMA_VERSION,
        "doxygen_version": manifest["doxygen_version"],
        "source_revision": manifest["source_revision"],
        "doxyfile_digest": manifest["doxyfile_digest"],
        "symbols": dict(sorted(symbols.items())),
        "callgraph": dict(sorted(callgraph.items())),
        "hierarchy": dict(sorted(hierarchy.items())),
        "files": dict(sorted(file_records.items())),
        "pages": dict(sorted(pages.items())),
        "groups": dict(sorted(groups.items())),
        "search_index": make_search_index(search_records),
    }
    validate_local_hrefs(payload, html_dir)
    return payload


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--xml", required=True, type=Path, help="Doxygen XML output directory")
    parser.add_argument("--html", required=True, type=Path, help="completed Doxygen HTML output directory")
    parser.add_argument("--tagfile", required=True, type=Path, help="Doxygen GENERATED_TAGFILE for this HTML output")
    parser.add_argument("--output", required=True, type=Path, help="output directory for ai-search-data.json")
    parser.add_argument("--manifest", required=True, type=Path, help="required build manifest JSON")
    args = parser.parse_args(argv)
    try:
        payload = build_index(args.xml, args.html, load_manifest(args.manifest), args.tagfile)
        args.output.mkdir(parents=True, exist_ok=True)
        (args.output / "ai-search-data.json").write_text(
            json.dumps(payload, ensure_ascii=False, sort_keys=True, indent=2) + "\n", encoding="utf-8"
        )
    except IndexBuildError as error:
        print(f"build_index.py: error: {error}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
