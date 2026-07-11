"use strict";

const assert = require("assert");

class Element {
  constructor(name) { this.name = name; this.children = []; this.listeners = new Map(); this.ownText = ""; this.disabled = false; }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join(""); }
  set textContent(value) { this.ownText = String(value); this.children = []; }
  append(...children) { this.children.push(...children.map(child => typeof child === "string" ? { name: "#text", textContent: child, children: [] } : child)); }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  addEventListener(name, listener) { this.listeners.set(name, [...(this.listeners.get(name) || []), listener]); }
  async dispatch(name) { await Promise.all((this.listeners.get(name) || []).map(listener => listener())); }
  showModal() { this.open = true; }
  close() { this.open = false; }
}

function descendants(node) {
  return (node.children || []).flatMap(child => [child, ...descendants(child)]);
}

const created = [];
const page = new Element("div");
const document = {
  readyState: "complete",
  body: new Element("body"),
  getElementById(id) { return id === "doxygen-ai-search-page" ? page : null; },
  createElement(name) { const item = new Element(name); created.push(item); return item; },
  createTextNode(text) { return { name: "#text", textContent: String(text), children: [] }; },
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
  model: "mock-model",
  // Simulates a CREATE_SUBDIRS page two levels below the HTML root.
  relPath: "../../"
};

const payload = {
  schema_version: 1,
  symbols: {
    "classUploadManager_1aretry": { id: "classUploadManager_1aretry", kind: "function", name: "bool UploadManager::retryUpload()", short_name: "retryUpload", brief: "Retries an upload.", detailed_text: "", html_href: "classUploadManager.html#aretry" },
    // Deeper-nested twin: bare "retryUpload" mentions must pick the outer one.
    "classUploadManager_1_1impl_1aretry": { id: "classUploadManager_1_1impl_1aretry", kind: "function", name: "bool UploadManager::impl::retryUpload()", short_name: "retryUpload", brief: "", detailed_text: "", html_href: "classUploadManager_1_1impl.html#aretry" }
  },
  pages: {}, groups: {}, files: {}, hierarchy: {}, callgraph: { "classUploadManager_1aretry": { calls: [], called_by: [] } },
  search_index: { max_query_length: 512, terms: { retry: [["classUploadManager_1aretry", 12]], upload: [["classUploadManager_1aretry", 6]] } }
};
const markdownAnswer = [
  "## Retry logic",
  "",
  "Use **`retryUpload`** on <img src=x onerror=alert(1)> uploads.",
  "",
  "- first *step*",
  "- second step",
  "  - nested step",
  "",
  "```cpp",
  "bool ok = manager.retryUpload();",
  "```",
  "",
  "| Member | Kind |",
  "| --- | --- |",
  "| `retryUpload` | function |",
  "",
  "See [UploadManager](classUploadManager.html#aretry) but not [evil](javascript:alert(1)).",
  "",
  "Details in [the retry call](@ref classUploadManager_1aretry); mangled @ref d0/d1/classUploadManager_1aretry; href-like [again](@ref classUploadManager.html#aretry); [missing](@ref not_a_real_id) stays text.",
  "",
  "Auto: UploadManager::retryUpload plus bare retryUpload() get links; ambiguous retry stays text."
].join("\n");
const greedyCalls = () => Array.from({ length: 6 }, (item, index) => ({ id: `greedy_${Date.now()}_${index}`, type: "function", function: { name: "search_docs", arguments: '{"query":"retry"}' } }));
const requests = [];
global.fetch = async (url, options) => {
  if (url === global.DoxygenAiSearch.indexUrl) return { ok: true, json: async () => payload };
  requests.push(JSON.parse(options.body));
  if (requests.length === 1) return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", tool_calls: [{ id: "call_1", type: "function", function: { name: "search_docs", arguments: '{"query":"retry upload"}' } }] } }] }) };
  if (requests.length === 2) return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", content: markdownAnswer } }] }) };
  // Second question: a greedy model requests 6 tools per round until the
  // 32-call budget is spent (8 rounds of 4 counted calls each).
  if (requests[requests.length - 1].tools) return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", tool_calls: greedyCalls() } }] }) };
  return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", content: "Budget exhausted answer." } }] }) };
};

require("../assets/ai-search.js");

(async () => {
  const results = await global.DoxygenAiSearch.searchDocs("RETRY upload", 10);
  assert.strictEqual(results.results.length, 1);
  const inheritedName = await global.DoxygenAiSearch.searchDocs("constructor", 10);
  assert.deepStrictEqual(inheritedName.results, []);
  // The chat UI mounts inline into the AI Assistant page container.
  assert.deepStrictEqual(page.children.map(child => child.name), ["details", "div", "div", "div"]);
  const input = created.find(item => item.className === "doxygen-ai-search-input");
  const send = created.find(item => item.className === "doxygen-ai-search-send");
  const answer = created.find(item => (item.className || "").includes("doxygen-ai-search-answer"));
  input.value = "Where is retry logic?";
  await send.dispatch("click");
  assert.strictEqual(requests.length, 2);
  const toolMessage = requests[1].messages.find(message => message.role === "tool");
  assert.strictEqual(toolMessage.tool_call_id, "call_1");
  assert.match(toolMessage.content, /classUploadManager_1aretry/);

  const nodes = descendants(answer);
  const names = nodes.map(node => node.name);
  // Markdown structure: heading, code block, nested list, and table exist.
  assert.strictEqual(nodes.find(node => node.name === "h2").textContent, "Retry logic");
  const codeBlock = nodes.find(node => node.name === "pre");
  assert.strictEqual(codeBlock.textContent, "bool ok = manager.retryUpload();");
  // Doxygen theme classes so doxygen.css / Doxygen Awesome style the answer.
  assert.strictEqual(codeBlock.className, "fragment");
  assert.strictEqual(nodes.find(node => node.name === "table").className, "doxtable");
  // A code span holding a known symbol name is wrapped in its doc link.
  const strong = nodes.find(node => node.name === "strong");
  assert.strictEqual(strong.children[0].name, "a");
  assert.strictEqual(strong.children[0].children[0].name, "code");
  assert.strictEqual(strong.textContent, "retryUpload");
  const lists = nodes.filter(node => node.name === "ul");
  assert.strictEqual(lists.length, 2);
  assert.strictEqual(nodes.find(node => node.name === "em").textContent, "step");
  assert.deepStrictEqual(nodes.filter(node => node.name === "th").map(node => node.textContent), ["Member", "Kind"]);
  assert.strictEqual(nodes.filter(node => node.name === "td").length, 2);
  // Raw HTML from the model must never become elements.
  assert.ok(!names.includes("img"));
  assert.match(answer.textContent, /<img src=x onerror=alert\(1\)>/);
  // Links: relative documentation links are kept, unsafe schemes become text.
  const links = nodes.filter(node => node.name === "a" && node.href);
  // Model-authored Markdown links stay as written; every index-derived link
  // (@ref citations and auto-linked mentions) resolves to the HTML root
  // through the per-page relPath.  Mangled ids (path-prefixed or href-like)
  // still resolve; unknown ids keep only their readable label.
  const resolved = "../../classUploadManager.html#aretry";
  assert.deepStrictEqual(links.map(link => link.href), [resolved, resolved, "classUploadManager.html#aretry", resolved, resolved, resolved, resolved, resolved]);
  assert.match(answer.textContent, /\[evil\]\(javascript:alert\(1\)\)/);
  assert.strictEqual(links[3].className, "el");
  assert.strictEqual(links[3].textContent, "the retry call");
  assert.strictEqual(links[4].textContent, "retryUpload");
  assert.match(answer.textContent, /missing stays text/);
  assert.ok(!answer.textContent.includes("not_a_real_id"));
  // Plain-text mentions: qualified and unique identifier-like names link;
  // ambiguous short names stay text.
  assert.strictEqual(links[6].textContent, "UploadManager::retryUpload");
  assert.strictEqual(links[7].textContent, "retryUpload()");
  assert.match(answer.textContent, /ambiguous retry stays text/);

  // A greedy model burns the 32-call budget; the client must respond to every
  // tool call, then force a final tools-off answer instead of erroring.
  input.value = "Exhaust the budget";
  await send.dispatch("click");
  assert.strictEqual(answer.textContent, "Budget exhausted answer.");
  assert.strictEqual(requests.length, 11);
  const finalRequest = requests[requests.length - 1];
  assert.strictEqual(finalRequest.tools, undefined);
  assert.ok(finalRequest.messages.some(message => message.role === "system" && /budget is spent/.test(message.content)));
  const stubs = finalRequest.messages.filter(message => message.role === "tool" && /budget exceeded/.test(message.content));
  assert.strictEqual(stubs.length, 16);
  console.log("AI Search mock browser test passed");
})().catch(error => { console.error(error); process.exitCode = 1; });
