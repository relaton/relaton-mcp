import { describe, expect, it, vi, afterEach } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "../src/server.ts";
import { withHost } from "./request.ts";

// Full-protocol tests: the stateless createMcpHandler pattern runs on plain
// node (AsyncLocalStorage is standard), so the JSON-RPC surface is driven
// through the same handler the Worker serves at /mcp. Fetch is stubbed, so
// the tool layer is exercised without api.relaton.org.
afterEach(() => {
  vi.unstubAllGlobals();
});

const REQ = (id: number, method: string, params?: unknown) =>
  withHost(
    new Request("http://localhost:8787/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }),
    }),
    "localhost:8787",
  );

const NULL_CTX = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

async function rpc(handler: ReturnType<typeof createMcpHandler>, id: number, method: string, params?: unknown) {
  const res = await handler(REQ(id, method, params), {}, NULL_CTX);
  expect(res.status).toBe(200);
  const text = await res.text();
  // With an SSE-capable Accept header the handler answers as an SSE stream;
  // the JSON-RPC reply rides the first `data:` frame.
  const frame = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(frame!.slice(5).trim()) as { result: Record<string, unknown>; error?: unknown };
}

function stubApi(payload: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(typeof payload === "string" ? payload : JSON.stringify(payload), { status })),
  );
}

const server = () => createMcpHandler(() => createServer("https://api.relaton.org"));

describe("relaton MCP server", () => {
  it("answers initialize with the server identity", async () => {
    const { result } = await rpc(server(), 1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "vitest", version: "0" },
    });
    const info = result.serverInfo as { name: string; version: string };
    expect(info.name).toBe("relaton-mcp");
    expect(info.version).toBe("0.1.0");
  });

  it("lists the corpus tools", async () => {
    const { result } = await rpc(server(), 2, "tools/list");
    const names = (result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toEqual([
      "search",
      "resolve",
      "cite",
      "get_document",
      "graph",
      "realizations",
      "timeline",
      "citation_chain",
      "updates",
    ]);
  });

  it("search tool hits /v3/search and forwards filters plus the semantic flag", async () => {
    stubApi({ items: [{ key: "ISO 9001:2015", title: "Quality management systems" }], next_cursor: null });
    const { result } = await rpc(server(), 3, "tools/call", {
      name: "search",
      arguments: { q: "quality", flavor: "iso", limit: 1, semantic: false, doctype: "standard", year: 2015 },
    });
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    expect(text).toContain("ISO 9001:2015");
    const url = new URL((vi.mocked(globalThis.fetch).mock.calls[0] as unknown as [string])[0]);
    expect(url.pathname).toBe("/v3/search");
    expect(url.searchParams.get("flavor")).toBe("iso");
    expect(url.searchParams.get("semantic")).toBe("0");
    expect(url.searchParams.get("doctype")).toBe("standard");
    expect(url.searchParams.get("year")).toBe("2015");
    expect(result.isError).toBeUndefined();
  });

  it("search without q falls back to the key-ordered filter listing", async () => {
    stubApi({ items: [{ key: "ISO 9001:2015", title: "Quality management systems" }], next_cursor: null });
    const { result } = await rpc(server(), 16, "tools/call", {
      name: "search",
      arguments: { flavor: "iso", year: 2015, limit: 2 },
    });
    expect(result.isError).toBeUndefined();
    const url = new URL((vi.mocked(globalThis.fetch).mock.calls[0] as unknown as [string])[0]);
    expect(url.pathname).toBe("/v3/documents");
    expect(url.searchParams.get("flavor")).toBe("iso");
    expect(url.searchParams.get("year")).toBe("2015");
    expect(url.searchParams.has("semantic")).toBe(false);
  });

  it("resolve tool surfaces parsed components and candidates", async () => {
    stubApi({ input: "ISO 9001:2015", parse_ok: true, candidates: [{ key: "ISO 9001:2015", match: "exact" }] });
    const { result } = await rpc(server(), 4, "tools/call", {
      name: "resolve",
      arguments: { q: "ISO 9001:2015", flavor: "iso", limit: 5 },
    });
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    expect(text).toContain("parse_ok");
    expect(text).toContain("ISO 9001:2015");
    const url = new URL((vi.mocked(globalThis.fetch).mock.calls[0] as unknown as [string])[0]);
    expect(url.pathname).toBe("/v3/resolve");
    expect(url.searchParams.get("limit")).toBe("5");
  });

  it("get_document tool returns the full record", async () => {
    stubApi({ key: "ISO 9001:2015", docid: "ISO 9001:2015" });
    const { result } = await rpc(server(), 5, "tools/call", {
      name: "get_document",
      arguments: { key: "ISO 9001:2015" },
    });
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    expect(text).toContain("ISO 9001:2015");
  });

  it("get_document xml fetches the text serialization", async () => {
    stubApi("<bibdata><title>ISO 9001</title></bibdata>");
    const { result } = await rpc(server(), 6, "tools/call", {
      name: "get_document",
      arguments: { key: "ISO 9001:2015", format: "xml" },
    });
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    expect(text).toContain("<bibdata>");
    const url = new URL((vi.mocked(globalThis.fetch).mock.calls[0] as unknown as [string])[0]);
    expect(url.searchParams.get("format")).toBe("xml");
  });

  it("graph tool passes depth and types to the graph endpoint", async () => {
    stubApi({ nodes: [], edges: [] });
    const { result } = await rpc(server(), 7, "tools/call", {
      name: "graph",
      arguments: { key: "ISO 9001:2015", depth: 2, types: "obsoletes,amends" },
    });
    expect(result.isError).toBeUndefined();
    const url = new URL((vi.mocked(globalThis.fetch).mock.calls[0] as unknown as [string])[0]);
    expect(url.pathname).toBe("/v3/documents/ISO%209001%3A2015/graph");
    expect(url.searchParams.get("depth")).toBe("2");
    expect(url.searchParams.get("types")).toBe("obsoletes,amends");
  });

  it("realizations tool hits the realizations endpoint", async () => {
    stubApi({ work: "ISO 9001:2015", realizations: [{ flavor: "iso", key: "ISO 9001:2015", primary: true }] });
    const { result } = await rpc(server(), 8, "tools/call", {
      name: "realizations",
      arguments: { key: "ISO 9001:2015" },
    });
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    expect(text).toContain("realizations");
    const url = new URL((vi.mocked(globalThis.fetch).mock.calls[0] as unknown as [string])[0]);
    expect(url.pathname).toBe("/v3/documents/ISO%209001%3A2015/realizations");
  });

  it("timeline tool hits the timeline endpoint", async () => {
    stubApi({ events: [] });
    await rpc(server(), 9, "tools/call", { name: "timeline", arguments: { key: "ISO 9001:2015" } });
    const url = new URL((vi.mocked(globalThis.fetch).mock.calls[0] as unknown as [string])[0]);
    expect(url.pathname).toBe("/v3/documents/ISO%209001%3A2015/timeline");
  });

  it("citation_chain tool hits the chain endpoint", async () => {
    stubApi({ chain: [] });
    await rpc(server(), 10, "tools/call", { name: "citation_chain", arguments: { key: "ISO 9001:2015" } });
    const url = new URL((vi.mocked(globalThis.fetch).mock.calls[0] as unknown as [string])[0]);
    expect(url.pathname).toBe("/v3/citations/ISO%209001%3A2015/chain");
  });

  it("updates tool passes since and filters the fleet list to one flavor", async () => {
    stubApi({ generated_at: "2026-12-27T00:00:00Z", flavors: [{ flavor: "iso" }, { flavor: "iec" }] });
    const { result } = await rpc(server(), 11, "tools/call", {
      name: "updates",
      arguments: { since: "2026-12-20", flavor: "iso" },
    });
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    expect(text).toContain('"iso"');
    expect(text).not.toContain('"iec"');
    const url = new URL((vi.mocked(globalThis.fetch).mock.calls[0] as unknown as [string])[0]);
    expect(url.pathname).toBe("/v3/updates");
    expect(url.searchParams.get("since")).toBe("2026-12-20");
  });

  it("cite tool POSTs the key and style to /v3/cite and returns the citation", async () => {
    stubApi({ key: "ISO 9001:2015", style: "bibtex", lang: null, citation: "@misc{ISO90012015}" });
    const { result } = await rpc(server(), 12, "tools/call", {
      name: "cite",
      arguments: { key: "ISO 9001:2015", style: "bibtex" },
    });
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    expect(text).toContain("@misc{ISO90012015}");
    const call = vi.mocked(globalThis.fetch).mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(call[0]).pathname).toBe("/v3/cite");
    expect(call[1].method).toBe("POST");
    expect(JSON.parse(String(call[1].body))).toEqual({ key: "ISO 9001:2015", style: "bibtex" });
  });

  it("cite without key or record reports a usage error, not a crash", async () => {
    stubApi({}, 500);
    const { result } = await rpc(server(), 13, "tools/call", {
      name: "cite",
      arguments: { style: "bibtex" },
    });
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    expect(text).toContain("key");
    expect(result.isError).toBeUndefined();
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(0);
  });

  it("API failures surface as tool errors with the status", async () => {
    stubApi('{"title":"Not Found","status":404}', 404);
    const { result } = await rpc(server(), 14, "tools/call", {
      name: "get_document",
      arguments: { key: "does-not-exist" },
    });
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    expect(result.isError).toBe(true);
    expect(text).toContain("404");
    expect(text).not.toContain("retry");
  });

  it("import-window 500s tell the agent to retry instead of looking like an outage", async () => {
    stubApi("Internal server error: D1_ERROR: Currently processing a long-running import.", 500);
    const { result } = await rpc(server(), 15, "tools/call", {
      name: "get_document",
      arguments: { key: "ISO 9001:2015" },
    });
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    expect(result.isError).toBe(true);
    expect(text).toContain("retry in ~1 minute");
  });
});
