# Doxygen AI Search companion

This companion package adds a static documentation index and an in-page chat
panel to Doxygen 1.16.1 output. It does not modify Doxygen itself.

The first release supports lexical documentation search, symbol details,
caller/callee and hierarchy lookups, and a bounded tool-calling conversation
with a shared Ollama server. Raw source snippets, embeddings, and cloud API
credentials are intentionally out of scope.

## Build sequence

Serve the resulting HTML over HTTP(S), never directly through `file://`.
For the current internal service, HTTP documentation uses the OpenAI-compatible
endpoint `http://192.168.0.209:11434/v1`. The panel exposes editable endpoint
and model fields and persists them in browser local storage for that docs
origin. Its default model is `glm-5.2:cloud`. HTTPS documentation requires an
HTTPS endpoint. The Ollama server must permit the documentation origin using
`OLLAMA_ORIGINS`.

The panel defaults to a 120-second request timeout. Its service settings also
allow changing that timeout (5–600 seconds) and enabling verbose browser-console
logs for tool calls and raw chat responses. The agent permits up to 32 total
tool calls across up to 32 sequential tool rounds per prompt.

First create an AI-enabled header from the project's current header. Generate
a default header with `doxygen -w html` when the project does not have one.

```sh
python3 tools/ai_search/prepare_header.py \
  --input header.html --output build/ai-search-header.html \
  --api-base-url http://192.168.0.209:11434/v1
```

Generate a Doxyfile fragment, then include it from the project's Doxyfile with
`@INCLUDE = build/ai-search.Doxyfile`:

```sh
python3 tools/ai_search/write_doxyfile_fragment.py \
  --header build/ai-search-header.html \
  --xml-output build/xml --html-output build/html \
  --tagfile build/ai-search.tag \
  --output build/ai-search.Doxyfile
```

Create provenance for the exact Doxygen configuration and source revision,
then execute the ordered build. Build `HTML_OUTPUT` in a staging location and
only publish it after both commands succeed.

```sh
python3 tools/ai_search/create_manifest.py \
  --doxyfile Doxyfile --source-revision "$(git rev-parse HEAD)" \
  --html-file-extension .html --output build/ai-search-manifest.json

python3 tools/ai_search/build_site.py \
  --doxyfile Doxyfile --xml build/xml --html build/html \
  --tagfile build/ai-search.tag \
  --manifest build/ai-search-manifest.json
```

`build_site.py` runs Doxygen, validates the XML version and manifest, writes
`ai-search-data.json`, and copies the JavaScript and CSS into `HTML_OUTPUT`.
It fails rather than installing an index built from a mismatched Doxygen run.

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
