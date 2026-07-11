/* Static Doxygen AI Search companion.  All DOM output is text, never HTML. */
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
      { role: "system", content: "Answer only from tool results. Use search_docs before naming a symbol. Be concise and state uncertainty." },
      ...state.messages,
      { role: "user", content: question }
    ];
    let totalBytes = bytes(JSON.stringify(messages));
    let totalToolCalls = 0;
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
      state.controller = new AbortController();
      const timeout = setTimeout(() => state.controller.abort(), timeoutMilliseconds());
      let response;
      try {
        debugLog("chat request", { round, endpoint: baseUrl, model: configuredModel(), messageCount: messages.length });
        response = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
          method: "POST", headers: { "Content-Type": "application/json" }, signal: state.controller.signal,
          body: JSON.stringify({ model: configuredModel(), messages, tools: TOOLS, stream: false })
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
      if (round === MAX_TOOL_ROUNDS || calls.length > MAX_TOOL_CALLS || totalToolCalls + calls.length > MAX_TOTAL_TOOL_CALLS) {
        throw new Error("AI Search tool-call limit reached");
      }
      for (const call of calls) {
        const fn = call && call.function;
        const result = executeTool(fn && fn.name, fn && fn.arguments);
        let content = JSON.stringify(result);
        if (bytes(content) > MAX_TOOL_BYTES) content = JSON.stringify({ error: "tool result exceeds context limit" });
        debugLog("tool result", { round, tool: fn && fn.name, bytes: bytes(content), result });
        totalBytes += bytes(content);
        if (totalBytes > MAX_CONTEXT_BYTES) throw new Error("AI Search context limit reached");
        messages.push({ role: "tool", tool_call_id: call.id || "", content });
        totalToolCalls += 1;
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

  function renderSources(container) {
    container.replaceChildren();
    if (!state.sources.size) return;
    const list = element("ul", "doxygen-ai-search-sources");
    for (const source of state.sources.values()) {
      const item = element("li");
      const link = element("a", "", source.name || source.title || source.id);
      link.href = source.html_href;
      item.append(link);
      list.append(item);
    }
    container.append(element("div", "doxygen-ai-search-sources-title", "Sources"), list);
  }

  function mount() {
    const button = document.getElementById("doxygen-ai-search-button");
    if (!button) return;
    const dialog = element("dialog", "doxygen-ai-search-dialog");
    const close = element("button", "doxygen-ai-search-close", "Close");
    const answer = element("pre", "doxygen-ai-search-answer", "Ask a question about this documentation.");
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
    dialog.append(close, settings, answer, sources, form);
    document.body.append(dialog);
    button.addEventListener("click", () => dialog.showModal());
    close.addEventListener("click", () => dialog.close());
    cancel.addEventListener("click", () => state.controller && state.controller.abort());
    send.addEventListener("click", async () => {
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
      try { answer.textContent = await requestChat(question); renderSources(sources); }
      catch (error) { answer.textContent = `AI Search unavailable: ${error.message || error}`; }
      finally { send.disabled = false; cancel.disabled = true; }
    });
  }

  cfg.searchDocs = async (query, limit) => { await loadPayload(); return searchDocs(query, limit); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
}());
