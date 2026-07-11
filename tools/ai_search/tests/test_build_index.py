#!/usr/bin/env python3
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).parents[1] / "build_index.py"
SPEC = importlib.util.spec_from_file_location("build_index", SCRIPT)
build_index = importlib.util.module_from_spec(SPEC)
assert SPEC.loader
SPEC.loader.exec_module(build_index)


INDEX_XML = """<?xml version='1.0'?><doxygenindex version='1.16.1'>
<compound refid='classWidget' kind='class'><name>Widget</name></compound>
<compound refid='widget_8cpp' kind='file'><name>widget.cpp</name></compound>
<compound refid='overview' kind='page'><name>overview</name></compound>
<compound refid='group__widgets' kind='group'><name>widgets</name></compound>
</doxygenindex>"""

CLASS_XML = """<doxygen><compounddef id='classWidget' kind='class'>
<compoundname>Widget</compoundname><basecompoundref refid='classBase'>Base</basecompoundref>
<derivedcompoundref refid='classButton'>Button</derivedcompoundref>
<sectiondef><memberdef kind='function' id='classWidget_1aabc'>
<type>void</type><definition>void Widget::retry</definition><argsstring>(int count)</argsstring><name>retry</name>
<briefdescription><para>Retries an upload.</para></briefdescription>
<detaileddescription><para>Retry the upload on failure. <simplesect kind='return'><para>Success.</para></simplesect></para><parameterlist><parameteritem><parameternamelist><parametername direction='in'>count</parametername></parameternamelist><parameterdescription><para>Attempts.</para></parameterdescription></parameteritem></parameterlist></detaileddescription>
<location file='widget.cpp' line='10' bodystart='11' bodyend='20'/><references refid='widget_8cpp_1adef'/><referencedby refid='classButton_1azzz'/>
</memberdef></sectiondef></compounddef></doxygen>"""

FILE_XML = """<doxygen><compounddef id='widget_8cpp' kind='file'>
<compoundname>widget.cpp</compoundname><includes refid='base_8h'>base.h</includes>
<sectiondef><memberdef kind='function' id='widget_8cpp_1adef'>
<type>void</type><definition>void helper</definition><argsstring>()</argsstring><name>helper</name>
<briefdescription><para>Upload helper.</para></briefdescription><detaileddescription><para>Prepares upload.</para></detaileddescription>
<location file='widget.cpp' line='30'/></memberdef></sectiondef></compounddef></doxygen>"""

PAGE_XML = """<doxygen><compounddef id='overview' kind='page'><compoundname>overview</compoundname><title>Upload Overview</title><briefdescription><para>Architecture.</para></briefdescription><detaileddescription><para>Uploads are retried.</para></detaileddescription></compounddef></doxygen>"""
GROUP_XML = """<doxygen><compounddef id='group__widgets' kind='group'><compoundname>widgets</compoundname><title>Widgets</title><briefdescription><para>Widget API.</para></briefdescription><detaileddescription><para>Widget details.</para></detaileddescription></compounddef></doxygen>"""
TAG_XML = """<tagfile><compound><member kind='function'><type>void</type><name>retry</name><anchorfile>classWidget.html</anchorfile><anchor>aabc</anchor><arglist>(int count)</arglist></member></compound><compound><member kind='function'><type>void</type><name>helper</name><anchorfile>widget_8cpp.html</anchorfile><anchor>adef</anchor><arglist>()</arglist></member></compound></tagfile>"""


class BuildIndexTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.xml = self.root / "xml"
        self.html = self.root / "html"
        self.xml.mkdir()
        self.html.mkdir()
        self.tagfile = self.root / "fixture.tag"
        self.tagfile.write_text(TAG_XML, encoding="utf-8")
        (self.xml / "index.xml").write_text(INDEX_XML, encoding="utf-8")
        for name, content in {"classWidget.xml": CLASS_XML, "widget_8cpp.xml": FILE_XML, "overview.xml": PAGE_XML, "group__widgets.xml": GROUP_XML}.items():
            (self.xml / name).write_text(content, encoding="utf-8")
        (self.html / "classWidget.html").write_text('<a id="aabc"></a>', encoding="utf-8")
        (self.html / "widget_8cpp.html").write_text('<a id="adef"></a>', encoding="utf-8")
        (self.html / "overview.html").write_text('', encoding="utf-8")
        (self.html / "group__widgets.html").write_text('', encoding="utf-8")
        self.manifest = {"source_revision": "abc123", "doxygen_version": "1.16.1", "doxyfile_digest": "digest", "html_file_extension": ".html"}

    def tearDown(self):
        self.temp.cleanup()

    def test_extracts_canonical_records_links_and_lexical_index(self):
        payload = build_index.build_index(self.xml, self.html, self.manifest, self.tagfile)
        retry = payload["symbols"]["classWidget_1aabc"]
        self.assertEqual(retry["html_href"], "classWidget.html#aabc")
        self.assertEqual(retry["location"]["body_end"], 20)
        self.assertEqual(retry["params"], [{"name": "count", "direction": "in", "doc": "Attempts."}])
        self.assertEqual(payload["callgraph"]["classWidget_1aabc"]["calls"], ["widget_8cpp_1adef"])
        self.assertEqual(payload["hierarchy"]["classWidget"]["bases"], ["classBase"])
        self.assertEqual(payload["files"]["widget_8cpp"]["members"], ["widget_8cpp_1adef"])
        self.assertEqual(payload["pages"]["overview"]["html_href"], "overview.html")
        self.assertIn(["classWidget_1aabc", 6], payload["search_index"]["terms"]["upload"])

    def test_rejects_version_mismatch(self):
        manifest = dict(self.manifest, doxygen_version="1.17.0")
        with self.assertRaisesRegex(build_index.IndexBuildError, "version mismatch"):
            build_index.build_index(self.xml, self.html, manifest, self.tagfile)

    def test_rejects_missing_html_anchor(self):
        (self.html / "classWidget.html").write_text("", encoding="utf-8")
        with self.assertRaisesRegex(build_index.IndexBuildError, "anchor does not exist"):
            build_index.build_index(self.xml, self.html, self.manifest, self.tagfile)

    def test_resolves_create_subdirs_member_paths(self):
        nested = self.html / "d0" / "d11"
        nested.mkdir(parents=True)
        (self.html / "classWidget.html").rename(nested / "classWidget.html")
        self.tagfile.write_text(
            TAG_XML.replace("classWidget.html", "d0/d11/classWidget.html"), encoding="utf-8"
        )
        # XML refids carry the same output base when CREATE_SUBDIRS is enabled.
        class_xml = (self.xml / "classWidget.xml").read_text(encoding="utf-8")
        class_xml = class_xml.replace("classWidget_1aabc", "d0/d11/classWidget_1aabc")
        (self.xml / "classWidget.xml").write_text(class_xml, encoding="utf-8")
        payload = build_index.build_index(self.xml, self.html, self.manifest, self.tagfile)
        self.assertEqual(payload["symbols"]["d0/d11/classWidget_1aabc"]["html_href"], "d0/d11/classWidget.html#aabc")

    def test_cli_writes_deterministic_json(self):
        manifest_path = self.root / "manifest.json"
        output = self.root / "assets"
        manifest_path.write_text(json.dumps(self.manifest), encoding="utf-8")
        self.assertEqual(build_index.main(["--xml", str(self.xml), "--html", str(self.html), "--tagfile", str(self.tagfile), "--output", str(output), "--manifest", str(manifest_path)]), 0)
        payload = json.loads((output / "ai-search-data.json").read_text(encoding="utf-8"))
        self.assertEqual(payload["source_revision"], "abc123")


if __name__ == "__main__":
    unittest.main()
