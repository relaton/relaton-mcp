#!/usr/bin/env node
// Smoke test against the hosted relaton MCP endpoint (or any base URL):
//
//   node scripts/smoke.mjs [https://mcp.relaton.org/mcp]
//   MCP_URL=... node scripts/smoke.mjs
//
// Drives the same JSON-RPC surface an MCP client sees: initialize, tools/list,
// and one live tools/call per tool. Exits non-zero when any check fails.
// No dependencies — plain fetch, like the clients it stands in for.

const url = process.argv[2] ?? process.env.MCP_URL ?? "https://mcp.relaton.org/mcp";
const host = new URL(url).origin;
let nextId = 1;
let protocolVersion = "2025-06-18";

async function rpc(method, params) {
  const id = nextId++;
  let res;
  for (let attempt = 1; ; attempt++) {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": protocolVersion,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }),
    });
    // The API answers 503 "dataset busy" when its query budget is briefly
    // spent; an agent would retry, so does the smoke.
    if (res.status !== 503 || attempt >= 3) break;
    await new Promise((r) => setTimeout(r, 5000));
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status} ${text.slice(0, 200)}`);
  const contentType = res.headers.get("content-type") ?? "";
  let payload;
  if (contentType.includes("text/event-stream")) {
    const frame = text.split("\n").find((l) => l.startsWith("data:"));
    if (!frame) throw new Error(`${method}: no data frame in SSE response`);
    payload = JSON.parse(frame.slice(5).trim());
  } else {
    payload = JSON.parse(text);
  }
  if (payload.error) throw new Error(`${method}: ${JSON.stringify(payload.error).slice(0, 300)}`);
  return payload.result;
}

async function tool(name, args) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const result = await rpc("tools/call", { name, arguments: args });
    const text = (result.content ?? []).map((c) => c.text ?? "").join("\n");
    if (!result.isError) return text;
    lastError = new Error(`${name}: ${text.slice(0, 300)}`);
    // The API's query budget answers 503 "dataset busy" and the server marks
    // it retryable — an agent waits it out, so does the smoke.
    if (!text.includes("retry in ~1 minute")) break;
    await new Promise((r) => setTimeout(r, 10000));
  }
  throw lastError;
}

// One live call per tool, paced: the API's query budget is per short window.
const pace = () => new Promise((r) => setTimeout(r, 2000));

let failures = 0;
function check(name, ok, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const health = await fetch(`${host}/healthz`);
const healthBody = health.ok ? await health.json() : {};
check("GET /healthz", health.status === 200 && healthBody.status === "ok", `status ${health.status}`);

const init = await rpc("initialize", {
  protocolVersion,
  capabilities: {},
  clientInfo: { name: "relaton-mcp-smoke", version: "0" },
});
protocolVersion = init.protocolVersion ?? protocolVersion;
check(
  "initialize",
  init.serverInfo?.name === "relaton-mcp",
  `${init.serverInfo?.name} ${init.serverInfo?.version} (protocol ${protocolVersion})`,
);

const { tools } = await rpc("tools/list");
const names = tools.map((t) => t.name);
const expected = ["search", "resolve", "cite", "get_document", "graph", "realizations", "timeline", "citation_chain", "updates"];
check("tools/list", expected.every((n) => names.includes(n)), names.join(", "));

const searchText = await tool("search", { q: "ISO 9001", limit: 1 });
const search = JSON.parse(searchText);
const key = search.items?.[0]?.key;
check("search", typeof key === "string" && key.length > 0, key ?? "no items");

await pace();
check("resolve", (await tool("resolve", { q: key ?? "ISO 9001:2015" })).includes("parse_ok"));
await pace();
check("get_document", (await tool("get_document", { key })).includes(key));
await pace();
check("cite", (await tool("cite", { key, style: "iso690" })).trim().length > 20);
await pace();
check("graph", (await tool("graph", { key })).includes("edges"));
await pace();
check("realizations", (await tool("realizations", { key })).includes("realizations"));
await pace();
check("timeline", (await tool("timeline", { key })).includes("events"));
await pace();
check("citation_chain", (await tool("citation_chain", { key })).length > 0);
await pace();
const updates = JSON.parse(await tool("updates", { flavor: "iso" }));
check("updates", Array.isArray(updates.flavors) && updates.flavors[0]?.flavor === "iso");

console.log(failures === 0 ? `\nsmoke passed against ${url}` : `\nsmoke FAILED (${failures} check(s)) against ${url}`);
process.exit(failures === 0 ? 0 : 1);
