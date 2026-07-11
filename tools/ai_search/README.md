# Doxygen AI Search companion

This companion package adds a static documentation index and an "AI Assistant"
chat page to Doxygen 1.16.1 output. It does not modify Doxygen itself: the
chat page is a normal Markdown input page (`assets/ai-search-page.md`), so
Doxygen places its navigation-tree entry alongside the project's other
Markdown pages and the chat inherits the site's theme.

The first release supports lexical documentation search, symbol details,
caller/callee and hierarchy lookups, and a bounded tool-calling conversation
with a shared Ollama server. Raw source snippets, embeddings, and cloud API
credentials are intentionally out of scope.

## Generating AI Assistant documentation for a project

The pipeline turns any Doxygen 1.16.1 project into a documentation site with
an "AI Assistant" page: Doxygen generates XML, HTML, and a tag file; the
companion indexes them into `ai-search-data.json`; the browser UI answers
questions through bounded tool calls against that index and cites sources as
links. The assistant page itself is a Markdown input page, so its
navigation-tree entry and theming come from Doxygen, and answers are rendered
from Markdown with `@ref`/auto-linked symbol references.

1. Create an AI-enabled header from the project's current header. Generate a
   default header with `doxygen -w html` when the project does not have one.
   The header injection carries the per-page `$relpath^`, so `CREATE_SUBDIRS`
   layouts resolve links correctly.

   ```sh
   python3 tools/ai_search/prepare_header.py \
     --input header.html --output build/ai-search-header.html \
     --api-base-url http://192.168.0.209:11434/v1
   ```

2. Generate a Doxyfile fragment, then include it from the project's Doxyfile
   with `@INCLUDE = build/ai-search.Doxyfile`. The fragment appends the AI
   Assistant page through `INPUT +=`, so the `@INCLUDE` must come after the
   project's own `INPUT` assignment:

   ```sh
   python3 tools/ai_search/write_doxyfile_fragment.py \
     --header build/ai-search-header.html \
     --xml-output build/xml --html-output build/html \
     --tagfile build/ai-search.tag \
     --output build/ai-search.Doxyfile
   ```

3. Create provenance for the exact Doxygen configuration and source revision,
   then execute the ordered build. Build `HTML_OUTPUT` in a staging location
   and only publish it after both commands succeed.

   ```sh
   python3 tools/ai_search/create_manifest.py \
     --doxygen doxygen --doxyfile Doxyfile \
     --source-revision "$(git rev-parse HEAD)" \
     --html-file-extension .html --output build/ai-search-manifest.json

   python3 tools/ai_search/build_site.py \
     --doxygen doxygen --doxyfile Doxyfile \
     --xml build/xml --html build/html \
     --tagfile build/ai-search.tag \
     --manifest build/ai-search-manifest.json
   ```

   `build_site.py` runs Doxygen, validates the XML version and manifest,
   writes `ai-search-data.json`, and copies the JavaScript and CSS into
   `HTML_OUTPUT`. It fails rather than installing an index built from a
   mismatched Doxygen run.

4. Serve the resulting HTML over HTTP(S), never directly through `file://`,
   and open the "AI Assistant" entry in the navigation tree:

   ```sh
   (cd build/html && python3 -m http.server 8000)
   ```

### Runtime service requirements

The assistant talks to an OpenAI-compatible `chat/completions` endpoint (for
example Ollama). The generated default endpoint is
`http://192.168.0.209:11434/v1` and the default model is `glm-5.2:cloud`; the
page exposes editable endpoint/model fields persisted in browser local
storage for the docs origin. HTTPS documentation requires an HTTPS endpoint.
The Ollama server must permit the documentation origin using
`OLLAMA_ORIGINS`.

Requests default to a 120-second timeout (configurable 5–600 seconds), with
verbose browser-console logging available for tool-call diagnostics. The
agent permits up to 32 total tool calls across up to 32 rounds per prompt;
when the budget is spent it produces a final answer from the gathered
context instead of failing.

## Tests

Run the package tests directly:

```sh
python3 -m unittest tools/ai_search/tests/test_build_index.py \
  tools/ai_search/tests/test_prepare_header.py
python3 tools/ai_search/tests/test_pipeline.py --doxygen /path/to/doxygen
node tools/ai_search/tests/test_ai_search.js
# Optional: validates the local OpenAI-compatible Ollama endpoint.
AI_SEARCH_OLLAMA_INTEGRATION=1 \
  python3 tools/ai_search/tests/test_ollama_local.py
```

When built through CMake, these are registered as `ai_search_index_unit`,
`ai_search_pipeline`, and, when Node is available, `ai_search_browser_mock`.
