/* Static Doxygen AI Search companion.  Answers are rendered from Markdown by
   constructing DOM nodes only; raw HTML in model output always stays text. */
(function () {
  "use strict";

  const cfg = (window.DoxygenAiSearch = window.DoxygenAiSearch || {});
  const state = { payload: null, messages: [], sources: new Map(), controller: null };
  const MAX_TOOL_CALLS = 4;
  // Search, detail, and graph traversal commonly need three retrieval turns
  // before a final answer. Keep the loop bounded while allowing that path.
  const MAX_TOOL_ROUNDS = 32;
  const MAX_TOOL_BYTES = 12000;
  const MAX_TOTAL_TOOL_CALLS = 32;
  const MAX_CONTEXT_BYTES = 128000;
  const DEFAULT_REQUEST_TIMEOUT_SECONDS = 120;

  function tokenize(value) {
    return (value || "").normalize("NFKC").toLowerCase().match(/[^\W_]+(?:_[^\W_]+)*/gu) || [];
  }

  function bytes(value) {
    return new TextEncoder().encode(value).length;
  }

  function debugLog(...values) {
    if (cfg.debug) console.debug("[Doxygen AI Search]", ...values);
  }

  function timeoutMilliseconds() {
    const seconds = Number(cfg.timeoutSeconds || DEFAULT_REQUEST_TIMEOUT_SECONDS);
    return Math.min(Math.max(seconds, 5), 600) * 1000;
  }

  function recordById(id) {
    const payload = state.payload;
    return payload.symbols[id] || payload.pages[id] || payload.groups[id] || null;
  }

  function compact(record) {
    return {
      id: record.id,
      kind: record.kind || "page",
      name: record.name || record.title,
      snippet: (record.brief || record.detailed_text || record.text || "").slice(0, 360),
      html_href: record.html_href || ""
    };
  }

  function searchDocs(query, limit) {
    if (typeof query !== "string" || query.length > state.payload.search_index.max_query_length) {
      return { error: "query must be a short string" };
    }
    const scores = new Map();
    for (const token of new Set(tokenize(query))) {
      const terms = state.payload.search_index.terms;
      const postings = Object.prototype.hasOwnProperty.call(terms, token) && Array.isArray(terms[token]) ? terms[token] : [];
      for (const [id, score] of postings) {
        scores.set(id, (scores.get(id) || 0) + score);
      }
    }
    const results = [...scores.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, Math.min(Number(limit) || 10, 10))
      .map(([id]) => compact(recordById(id)));
    results.forEach(addSource);
    return { results };
  }

  function addSource(record) {
    if (record && record.html_href) state.sources.set(record.id, record);
  }

  function detail(id) {
    const record = state.payload.symbols[id];
    if (!record) return { error: "unknown symbol id" };
    addSource(record);
    return record;
  }

  function graph(id, key) {
    if (!state.payload.symbols[id]) return { error: "unknown symbol id" };
    const ids = (state.payload.callgraph[id] || {})[key] || [];
    const results = ids.map(recordById).filter(Boolean).map(compact);
    results.forEach(addSource);
    return { id, results };
  }

  function executeTool(name, args) {
    if (typeof args === "string") {
      try { args = JSON.parse(args); } catch (_) { return { error: "tool arguments must be valid JSON" }; }
    }
    args = args && typeof args === "object" ? args : {};
    switch (name) {
      case "search_docs": return searchDocs(args.query, args.limit);
      case "get_symbol_details": return detail(args.id);
      case "get_callers": return graph(args.id, "called_by");
      case "get_callees": return graph(args.id, "calls");
      case "get_class_hierarchy": {
        const value = state.payload.hierarchy[args.id];
        return value ? { id: args.id, ...value } : { error: "unknown class id" };
      }
      case "get_file_members": {
        const file = state.payload.files[args.id];
        return file ? { ...file, members: file.members.map(recordById).filter(Boolean).map(compact) } : { error: "unknown file id" };
      }
      case "get_page": return state.payload.pages[args.id] || { error: "unknown page id" };
      case "get_group": return state.payload.groups[args.id] || { error: "unknown group id" };
      default: return { error: "unknown tool" };
    }
  }

  const tool = (name, description, properties, required) => ({
    type: "function", function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } }
  });
  const TOOLS = [
    tool("search_docs", "Search documentation using a natural-language query.", { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 10 } }, ["query"]),
    tool("get_symbol_details", "Get a symbol by canonical id returned by search_docs.", { id: { type: "string" } }, ["id"]),
    tool("get_callers", "Get symbols that call a canonical symbol id.", { id: { type: "string" } }, ["id"]),
    tool("get_callees", "Get symbols called by a canonical symbol id.", { id: { type: "string" } }, ["id"]),
    tool("get_class_hierarchy", "Get bases and derived classes for a canonical class id.", { id: { type: "string" } }, ["id"]),
    tool("get_file_members", "Get members for a canonical file id.", { id: { type: "string" } }, ["id"]),
    tool("get_page", "Get an architecture page by canonical id.", { id: { type: "string" } }, ["id"]),
    tool("get_group", "Get a group by canonical id.", { id: { type: "string" } }, ["id"])
  ];

  async function loadPayload() {
    if (state.payload) return state.payload;
    if (!cfg.indexUrl) throw new Error("AI Search index URL is not configured");
    const response = await fetch(cfg.indexUrl, { credentials: "same-origin" });
    if (!response.ok) throw new Error(`Unable to load AI Search index (${response.status})`);
    const payload = await response.json();
    if (payload.schema_version !== 1 || !payload.search_index || !payload.symbols) throw new Error("Unsupported AI Search index");
    state.payload = payload;
    return payload;
  }

  function apiBaseUrl() {
    return cfg.apiBaseUrl || "http://192.168.0.209:11434/v1";
  }

  function configuredModel() {
    return cfg.model || "glm-5.2:cloud";
  }

  async function requestChat(question) {
    await loadPayload();
    const baseUrl = apiBaseUrl();
    if (location.protocol === "https:" && baseUrl.startsWith("http:")) {
      throw new Error("An HTTPS documentation site requires an HTTPS AI Search service");
    }
    state.sources.clear();
    const messages = [
      { role: "system", content: "Answer only from tool results. Use search_docs before naming a symbol. Be concise and state uncertainty. Cite documented symbols, files, and pages as Markdown links of the form [readable name](@ref id), where id is exactly the id field from a tool result; the UI resolves each citation into a documentation link. Never show raw ids in the answer text." },
      ...state.messages,
      { role: "user", content: question }
    ];
    let totalBytes = bytes(JSON.stringify(messages));
    let totalToolCalls = 0;
    let exhausted = false;
    for (let round = 0; round <= MAX_TOOL_ROUNDS + 1; round += 1) {
      state.controller = new AbortController();
      const timeout = setTimeout(() => state.controller.abort(), timeoutMilliseconds());
      let response;
      try {
        debugLog("chat request", { round, exhausted, endpoint: baseUrl, model: configuredModel(), messageCount: messages.length });
        response = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
          method: "POST", headers: { "Content-Type": "application/json" }, signal: state.controller.signal,
          // After the tool budget is spent, request one final answer without
          // tools so the user gets a best-effort reply instead of an error.
          body: JSON.stringify(exhausted
            ? { model: configuredModel(), messages, stream: false }
            : { model: configuredModel(), messages, tools: TOOLS, stream: false })
        });
      } finally { clearTimeout(timeout); state.controller = null; }
      if (!response.ok) throw new Error(`AI Search service returned HTTP ${response.status}`);
      let payload;
      try { payload = await response.json(); } catch (_) { throw new Error("AI Search service returned invalid JSON"); }
      const message = payload && payload.choices && payload.choices[0] && payload.choices[0].message;
      debugLog("chat response", payload);
      if (!message || message.role !== "assistant") throw new Error("AI Search service returned an invalid chat response");
      messages.push(message);
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      if (!calls.length) {
        state.messages = messages.slice(1);
        return message.content || "No answer was returned.";
      }
      if (exhausted) throw new Error("AI Search service kept requesting tools after the tool budget was spent");
      let callsThisRound = 0;
      for (const call of calls) {
        const fn = call && call.function;
        const allowed = callsThisRound < MAX_TOOL_CALLS && totalToolCalls < MAX_TOTAL_TOOL_CALLS;
        const result = allowed
          ? executeTool(fn && fn.name, fn && fn.arguments)
          : { error: "tool-call budget exceeded; answer with the information gathered so far" };
        let content = JSON.stringify(result);
        if (bytes(content) > MAX_TOOL_BYTES) content = JSON.stringify({ error: "tool result exceeds context limit" });
        debugLog("tool result", { round, tool: fn && fn.name, allowed, bytes: bytes(content), result });
        totalBytes += bytes(content);
        if (totalBytes > MAX_CONTEXT_BYTES) throw new Error("AI Search context limit reached");
        messages.push({ role: "tool", tool_call_id: call.id || "", content });
        if (allowed) { callsThisRound += 1; totalToolCalls += 1; }
      }
      if (round === MAX_TOOL_ROUNDS || totalToolCalls >= MAX_TOTAL_TOOL_CALLS) {
        exhausted = true;
        debugLog("tool budget exhausted", { round, totalToolCalls });
        messages.push({ role: "system", content: "The tool budget is spent. Answer the question now using only the tool results above; state any remaining uncertainty." });
      }
    }
    throw new Error("AI Search tool-call limit reached");
  }

  function element(name, className, text) {
    const value = document.createElement(name);
    if (className) value.className = className;
    if (text !== undefined) value.textContent = text;
    return value;
  }

  function textNode(value) {
    return document.createTextNode(value);
  }

  function safeHref(url) {
    if (/^(https?:|mailto:)/i.test(url)) return url;
    if (!url || /^[a-z][a-z0-9+.-]*:/i.test(url)) return null;
    return url;
  }

  // Inline Markdown: code spans, Doxygen-style "[name](@ref id)" citations,
  // plain links, bold, italic, and bare "@ref id" as a fallback.  Alternation
  // order makes code spans win, so markup inside backticks stays literal.
  const INLINE_PATTERN = /(`+)([\s\S]+?)\1|\[([^\]\n]+)\]\(\s*[@\\]ref\s+([^)\s]+)\s*\)|\[([^\]\n]+)\]\(([^)\s]*)\)|(\*\*|__)([\s\S]+?)\7|(?<![\w*])([*_])(?![\s*_])([\s\S]+?)\9(?![\w])|[@\\]ref\s+([\w/#.~-]*\w)/g;

  // html_href values are relative to the HTML root; the current page may sit
  // in a CREATE_SUBDIRS subdirectory, so prefix Doxygen's per-page $relpath^.
  function docHref(href) {
    return (cfg.relPath || "") + href;
  }

  // Models sometimes mangle canonical ids into output paths or href-like
  // strings ("d0/d1/classFoo_1abc", "classFoo.html#abc"); try those readings.
  function resolveRef(raw) {
    if (!state.payload) return null;
    const base = raw.split("/").pop();
    const [file, anchor] = base.split("#");
    const candidates = [raw, base, base.replace(/\.\w+$/, "")];
    if (anchor) candidates.push(file.replace(/\.\w+$/, "") + "_1" + anchor);
    for (const id of candidates) {
      const record = recordById(id);
      if (record && record.html_href) return record;
    }
    return null;
  }

  function refLink(record, label) {
    addSource(record);
    const link = element("a", "el", label);
    link.href = docHref(record.html_href);
    return link;
  }

  // Auto-link symbol mentions the model wrote as plain text or code spans.
  // Qualified names ("Class::member") need an exact short-name match plus a
  // word-bounded qualified match against the symbol's signature.  Bare names
  // must look like identifiers (uppercase letter, underscore, or "()") and
  // match exactly one symbol.  Ambiguous or unknown names stay text.
  const MENTION_PATTERN = /[A-Za-z_]\w*(?:::~?[A-Za-z_]\w*)*(?:\(\))?/g;
  const mentionCache = new Map();

  function scanSymbols(qualified) {
    const short = qualified.split("::").pop();
    const matches = [];
    for (const record of Object.values(state.payload.symbols)) {
      if (record.short_name !== short || !record.html_href) continue;
      if (qualified.includes("::")) {
        const name = record.name || "";
        const index = name.indexOf(qualified);
        if (index < 0) continue;
        const before = index > 0 ? name[index - 1] : "";
        const after = name[index + qualified.length] || "";
        if (/[\w~:]/.test(before) || /\w/.test(after)) continue;
      }
      matches.push(record);
    }
    if (matches.length <= 1) return matches[0] || null;
    // Prefer the least-nested scope: prose "findClassAndMember" means
    // Foo::findClassAndMember rather than Foo::impl::findClassAndMember.
    const depth = (record) => ((record.name || "").split("(")[0].match(/::/g) || []).length;
    matches.sort((left, right) => depth(left) - depth(right));
    if (depth(matches[0]) < depth(matches[1])) return matches[0];
    // Same-depth candidates (e.g. overloads) on one page: cite the page.
    const files = new Set(matches.map(record => record.html_href.split("#")[0]));
    if (files.size === 1) return { ...matches[0], html_href: matches[0].html_href.split("#")[0] };
    return null;
  }

  function recordForMention(token) {
    if (!state.payload) return null;
    const name = token.replace(/\(\)$/, "");
    if (!name.includes("::") && !/[A-Z_]/.test(name) && !token.endsWith("()")) return null;
    if (!mentionCache.has(name)) mentionCache.set(name, scanSymbols(name));
    return mentionCache.get(name);
  }

  function emitText(text, parent) {
    let last = 0;
    for (const match of text.matchAll(MENTION_PATTERN)) {
      const record = recordForMention(match[0]);
      if (!record) continue;
      if (match.index > last) parent.append(textNode(text.slice(last, match.index)));
      parent.append(refLink(record, match[0]));
      last = match.index + match[0].length;
    }
    if (last < text.length) parent.append(textNode(text.slice(last)));
  }

  function renderInline(text, parent) {
    let last = 0;
    for (const match of text.matchAll(INLINE_PATTERN)) {
      if (match.index > last) emitText(text.slice(last, match.index), parent);
      if (match[1] !== undefined) {
        const code = element("code", "", match[2]);
        const record = recordForMention(match[2].trim().replace(/\(.*\)$/, ""));
        if (record) {
          const link = refLink(record, "");
          link.append(code);
          parent.append(link);
        } else {
          parent.append(code);
        }
      } else if (match[3] !== undefined) {
        const record = resolveRef(match[4]);
        // An unresolvable citation keeps its readable label, never the raw id.
        const target = record ? refLink(record, "") : parent;
        renderInline(match[3], target);
        if (record) parent.append(target);
      } else if (match[5] !== undefined) {
        const href = safeHref(match[6]);
        if (href) {
          const link = element("a");
          link.href = href;
          renderInline(match[5], link);
          parent.append(link);
        } else {
          parent.append(textNode(match[0]));
        }
      } else if (match[7] !== undefined) {
        const strong = element("strong");
        renderInline(match[8], strong);
        parent.append(strong);
      } else if (match[9] !== undefined) {
        const emphasis = element("em");
        renderInline(match[10], emphasis);
        parent.append(emphasis);
      } else {
        const record = resolveRef(match[11]);
        if (record) parent.append(refLink(record, record.short_name || record.name || record.title || match[11]));
        else parent.append(textNode(match[11]));
      }
      last = match.index + match[0].length;
    }
    if (last < text.length) emitText(text.slice(last), parent);
  }

  function listItemMatch(line) {
    return line.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/);
  }

  function renderList(lines, index, container, ordered) {
    const indent = listItemMatch(lines[index])[1].length;
    const list = element(ordered ? "ol" : "ul");
    let item = null;
    while (index < lines.length && lines[index].trim()) {
      const match = listItemMatch(lines[index]);
      if (match && match[1].length < indent) break;
      if (match && match[1].length === indent) {
        item = element("li");
        renderInline(match[2], item);
        list.append(item);
        index += 1;
      } else if (match) {
        index = renderList(lines, index, item || list, /^\s*\d/.test(lines[index]));
      } else if (item) {
        item.append(textNode(" "));
        renderInline(lines[index].trim(), item);
        index += 1;
      } else {
        break;
      }
    }
    container.append(list);
    return index;
  }

  function splitTableRow(line) {
    return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
  }

  function isTableSeparator(line) {
    return line !== undefined && line.includes("-") && line.includes("|") && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line);
  }

  function renderTable(lines, index, container) {
    const table = element("table", "doxtable");
    const headRow = element("tr");
    for (const cell of splitTableRow(lines[index])) {
      const heading = element("th");
      renderInline(cell, heading);
      headRow.append(heading);
    }
    const head = element("thead");
    head.append(headRow);
    const body = element("tbody");
    index += 2;
    while (index < lines.length && lines[index].includes("|") && lines[index].trim()) {
      const row = element("tr");
      for (const cell of splitTableRow(lines[index])) {
        const data = element("td");
        renderInline(cell, data);
        row.append(data);
      }
      body.append(row);
      index += 1;
    }
    table.append(head, body);
    container.append(table);
    return index;
  }

  function renderMarkdown(text, container) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i += 1; continue; }
      const fence = line.match(/^\s*(```|~~~)/);
      if (fence) {
        const code = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith(fence[1])) { code.push(lines[i]); i += 1; }
        i += 1;
        // "fragment" is Doxygen's code-block class, so the active theme
        // (doxygen.css or e.g. Doxygen Awesome) styles it like generated docs.
        const block = element("pre", "fragment");
        block.append(element("code", "", code.join("\n")));
        container.append(block);
        continue;
      }
      const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
      if (heading) {
        const title = element("h" + heading[1].length);
        renderInline(heading[2], title);
        container.append(title);
        i += 1;
        continue;
      }
      if (/^\s{0,3}([-*_])( *\1){2,}\s*$/.test(line)) {
        container.append(element("hr"));
        i += 1;
        continue;
      }
      if (/^\s*>/.test(line)) {
        const quoted = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { quoted.push(lines[i].replace(/^\s*> ?/, "")); i += 1; }
        const quote = element("blockquote");
        renderMarkdown(quoted.join("\n"), quote);
        container.append(quote);
        continue;
      }
      if (listItemMatch(line)) {
        i = renderList(lines, i, container, /^\s*\d/.test(line));
        continue;
      }
      if (line.includes("|") && isTableSeparator(lines[i + 1])) {
        i = renderTable(lines, i, container);
        continue;
      }
      const paragraph = [];
      while (i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,6}\s|>)/.test(lines[i]) && !listItemMatch(lines[i])) {
        paragraph.push(lines[i]);
        i += 1;
      }
      const block = element("p");
      renderInline(paragraph.join("\n"), block);
      container.append(block);
    }
  }

  function renderSources(container) {
    container.replaceChildren();
    if (!state.sources.size) return;
    const list = element("ul", "doxygen-ai-search-sources");
    for (const source of state.sources.values()) {
      const item = element("li");
      const link = element("a", "", source.name || source.title || source.id);
      link.href = docHref(source.html_href);
      item.append(link);
      list.append(item);
    }
    container.append(element("div", "doxygen-ai-search-sources-title", "Sources"), list);
  }

  function mount() {
    const container = document.getElementById("doxygen-ai-search-page");
    if (!container) return;
    const answer = element("div", "doxygen-ai-search-answer textblock", "Ask a question about this documentation.");
    const sources = element("div", "doxygen-ai-search-source-container");
    const endpoint = element("input", "doxygen-ai-search-endpoint");
    endpoint.type = "url";
    endpoint.value = localStorage.getItem("doxygen-ai-search-api-base-url") || apiBaseUrl();
    endpoint.placeholder = "http://192.168.0.209:11434/v1";
    const model = element("input", "doxygen-ai-search-model");
    model.type = "text";
    model.value = localStorage.getItem("doxygen-ai-search-model") || configuredModel();
    const settings = element("details", "doxygen-ai-search-settings");
    const summary = element("summary", "", "AI service settings");
    const endpointLabel = element("label", "", "Endpoint");
    endpointLabel.append(endpoint);
    const modelLabel = element("label", "", "Model");
    modelLabel.append(model);
    const timeoutSeconds = element("input", "doxygen-ai-search-timeout");
    timeoutSeconds.type = "number";
    timeoutSeconds.min = "5";
    timeoutSeconds.max = "600";
    timeoutSeconds.value = localStorage.getItem("doxygen-ai-search-timeout-seconds") || String(DEFAULT_REQUEST_TIMEOUT_SECONDS);
    const timeoutLabel = element("label", "", "Request timeout (seconds)");
    timeoutLabel.append(timeoutSeconds);
    const debug = element("input", "doxygen-ai-search-debug");
    debug.type = "checkbox";
    debug.checked = localStorage.getItem("doxygen-ai-search-debug") === "true";
    const debugLabel = element("label", "", "Verbose browser-console logs");
    debugLabel.append(debug);
    settings.append(summary, endpointLabel, modelLabel, timeoutLabel, debugLabel);
    const input = element("textarea", "doxygen-ai-search-input");
    input.placeholder = "Where is retry logic implemented?";
    const send = element("button", "doxygen-ai-search-send", "Ask");
    const cancel = element("button", "doxygen-ai-search-cancel", "Cancel");
    cancel.disabled = true;
    const form = element("div", "doxygen-ai-search-form");
    form.append(input, send, cancel);
    container.replaceChildren(settings, answer, sources, form);
    cancel.addEventListener("click", () => state.controller && state.controller.abort());
    const ask = async () => {
      const question = input.value.trim();
      if (!question) return;
      cfg.apiBaseUrl = endpoint.value.trim();
      cfg.model = model.value.trim();
      cfg.timeoutSeconds = timeoutSeconds.value;
      cfg.debug = debug.checked;
      localStorage.setItem("doxygen-ai-search-api-base-url", cfg.apiBaseUrl);
      localStorage.setItem("doxygen-ai-search-model", cfg.model);
      localStorage.setItem("doxygen-ai-search-timeout-seconds", cfg.timeoutSeconds);
      localStorage.setItem("doxygen-ai-search-debug", String(cfg.debug));
      send.disabled = true; cancel.disabled = false; answer.textContent = "Searching…";
      try {
        const content = await requestChat(question);
        answer.textContent = "";
        renderMarkdown(content, answer);
        renderSources(sources);
      }
      catch (error) { answer.textContent = `AI Search unavailable: ${error.message || error}`; }
      finally { send.disabled = false; cancel.disabled = true; }
    };
    send.addEventListener("click", ask);
    input.addEventListener("keydown", (event) => {
      if (event && event.key === "Enter" && !event.shiftKey && !send.disabled) {
        event.preventDefault();
        ask();
      }
    });
  }

  cfg.searchDocs = async (query, limit) => { await loadPayload(); return searchDocs(query, limit); };
  cfg.renderMarkdown = renderMarkdown;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
}());
