"use strict";

const assert = require("assert");

class Element {
  constructor(name) { this.name = name; this.children = []; this.listeners = new Map(); this.textContent = ""; this.disabled = false; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener(name, listener) { this.listeners.set(name, [...(this.listeners.get(name) || []), listener]); }
  async dispatch(name) { await Promise.all((this.listeners.get(name) || []).map(listener => listener())); }
  showModal() { this.open = true; }
  close() { this.open = false; }
}

const created = [];
const button = new Element("button");
const document = {
  readyState: "complete",
  body: new Element("body"),
  getElementById(id) { return id === "doxygen-ai-search-button" ? button : null; },
  createElement(name) { const item = new Element(name); created.push(item); return item; },
  addEventListener() {}
};
global.window = global;
global.document = document;
global.location = { protocol: "http:" };
global.localStorage = new Map();
global.localStorage.getItem = global.localStorage.get.bind(global.localStorage);
global.localStorage.setItem = global.localStorage.set.bind(global.localStorage);
global.DoxygenAiSearch = {
  indexUrl: "http://docs.example/ai-search-data.json",
  apiBaseUrl: "http://192.168.0.209:11434/v1",
  model: "mock-model"
};

const payload = {
  schema_version: 1,
  symbols: {
    "classUploadManager_1aretry": { id: "classUploadManager_1aretry", kind: "function", name: "bool UploadManager::retryUpload()", short_name: "retryUpload", brief: "Retries an upload.", detailed_text: "", html_href: "classUploadManager.html#aretry" }
  },
  pages: {}, groups: {}, files: {}, hierarchy: {}, callgraph: { "classUploadManager_1aretry": { calls: [], called_by: [] } },
  search_index: { max_query_length: 512, terms: { retry: [["classUploadManager_1aretry", 12]], upload: [["classUploadManager_1aretry", 6]] } }
};
const requests = [];
global.fetch = async (url, options) => {
  if (url === global.DoxygenAiSearch.indexUrl) return { ok: true, json: async () => payload };
  requests.push(JSON.parse(options.body));
  if (requests.length === 1) return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", tool_calls: [{ id: "call_1", type: "function", function: { name: "search_docs", arguments: '{"query":"retry upload"}' } }] } }] }) };
  return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", content: "Use <img src=x onerror=alert(1)> retryUpload." } }] }) };
};

require("../assets/ai-search.js");

(async () => {
  const results = await global.DoxygenAiSearch.searchDocs("RETRY upload", 10);
  assert.strictEqual(results.results.length, 1);
  const inheritedName = await global.DoxygenAiSearch.searchDocs("constructor", 10);
  assert.deepStrictEqual(inheritedName.results, []);
  const input = created.find(item => item.className === "doxygen-ai-search-input");
  const send = created.find(item => item.className === "doxygen-ai-search-send");
  const answer = created.find(item => item.className === "doxygen-ai-search-answer");
  input.value = "Where is retry logic?";
  await send.dispatch("click");
  assert.strictEqual(requests.length, 2);
  const toolMessage = requests[1].messages.find(message => message.role === "tool");
  assert.strictEqual(toolMessage.tool_call_id, "call_1");
  assert.match(toolMessage.content, /classUploadManager_1aretry/);
  assert.strictEqual(answer.textContent, "Use <img src=x onerror=alert(1)> retryUpload.");
  assert.strictEqual(answer.children.length, 0);
  console.log("AI Search mock browser test passed");
})().catch(error => { console.error(error); process.exitCode = 1; });
