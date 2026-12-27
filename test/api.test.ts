import { describe, expect, it, vi, afterEach } from "vitest";
import {
  ApiError,
  cite,
  getCitationChain,
  getDocument,
  getDocumentText,
  getGraph,
  getRealizations,
  getTimeline,
  getUpdates,
  listDocuments,
  resolveIdentifier,
  searchDocuments,
} from "../src/api.ts";

const BASE = "https://api.relaton.org";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(handler: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      calls.push({ url, init });
      return handler(url, init);
    }),
  );
  return calls;
}

describe("api client", () => {
  it("search passes the query and filters to /v3/search", async () => {
    const calls = stubFetch(() => new Response(JSON.stringify({ items: [], next_cursor: null }), {}));
    const { body } = await searchDocuments(BASE, { q: "9001", flavor: "iso", limit: 5, year: undefined });
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/v3/search");
    expect(url.searchParams.get("q")).toBe("9001");
    expect(url.searchParams.get("flavor")).toBe("iso");
    expect(url.searchParams.get("limit")).toBe("5");
    expect(url.searchParams.has("year")).toBe(false);
    expect(url.searchParams.has("semantic")).toBe(false);
    expect(body).toEqual({ items: [], next_cursor: null });
  });

  it("search forwards the semantic flag as the API's 1/0 form", async () => {
    const calls = stubFetch(() => new Response(JSON.stringify({ items: [] }), {}));
    await searchDocuments(BASE, { q: "quality", semantic: false });
    await searchDocuments(BASE, { q: "quality", semantic: true });
    await searchDocuments(BASE, { q: "quality", doctype: "standard", status: "published" });
    expect(new URL(calls[0]!.url).searchParams.get("semantic")).toBe("0");
    expect(new URL(calls[1]!.url).searchParams.get("semantic")).toBe("1");
    expect(new URL(calls[2]!.url).searchParams.get("doctype")).toBe("standard");
    expect(new URL(calls[2]!.url).searchParams.get("status")).toBe("published");
  });

  it("listDocuments pages filters through /v3/documents", async () => {
    const calls = stubFetch(
      () =>
        new Response(JSON.stringify({ items: [], next_cursor: "abc" }), {
          headers: { link: '<https://api.relaton.org/v3/documents?q=x&cursor=abc>; rel="next"' },
        }),
    );
    const { nextCursor } = await listDocuments(BASE, { flavor: "iso", limit: 5, status: "published" });
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/v3/documents");
    expect(url.searchParams.get("flavor")).toBe("iso");
    expect(url.searchParams.get("status")).toBe("published");
    expect(nextCursor).toBe("abc");
  });

  it("resolve hits the resolve endpoint with flavor, limit and cursor", async () => {
    const calls = stubFetch(() => new Response(JSON.stringify({ parse_ok: true }), {}));
    const { body } = await resolveIdentifier(BASE, "ISO 9001:2015", { flavor: "iso", limit: 20, cursor: "5" });
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/v3/resolve");
    expect(url.searchParams.get("q")).toBe("ISO 9001:2015");
    expect(url.searchParams.get("flavor")).toBe("iso");
    expect(url.searchParams.get("limit")).toBe("20");
    expect(url.searchParams.get("cursor")).toBe("5");
    expect(body).toEqual({ parse_ok: true });
  });

  it("document/graph/realizations/chain/timeline encode the key into the path", async () => {
    for (const [fn, path] of [
      [getDocument, "/v3/documents/iso%209001-2015"],
      [(b: string, k: string) => getGraph(b, k), "/v3/documents/iso%209001-2015/graph"],
      [getRealizations, "/v3/documents/iso%209001-2015/realizations"],
      [getCitationChain, "/v3/citations/iso%209001-2015/chain"],
      [getTimeline, "/v3/documents/iso%209001-2015/timeline"],
    ] as const) {
      const calls = stubFetch(() => new Response("{}", {}));
      await fn(BASE, "iso 9001-2015");
      expect(new URL(calls[0]!.url).pathname).toBe(path);
    }
  });

  it("getDocumentText asks for the xml/yaml serialization as text", async () => {
    const calls = stubFetch(() => new Response("<bibdata/>", {}));
    const text = await getDocumentText(BASE, "ISO 9001:2015", "xml");
    expect(text).toContain("<bibdata/>");
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/v3/documents/ISO%209001%3A2015");
    expect(url.searchParams.get("format")).toBe("xml");
  });

  it("getGraph passes depth and types", async () => {
    const calls = stubFetch(() => new Response("{}", {}));
    await getGraph(BASE, "ISO 9001:2015", 2, "amends,updates");
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("depth")).toBe("2");
    expect(url.searchParams.get("types")).toBe("amends,updates");
  });

  it("updates passes since through and reads the fleet envelope", async () => {
    const calls = stubFetch(() => new Response(JSON.stringify({ generated_at: "x", flavors: [] }), {}));
    const { body } = await getUpdates(BASE, "2026-12-20");
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/v3/updates");
    expect(url.searchParams.get("since")).toBe("2026-12-20");
    expect(body).toEqual({ generated_at: "x", flavors: [] });
  });

  it("updates without since sends no since param", async () => {
    const calls = stubFetch(() => new Response(JSON.stringify({ flavors: [] }), {}));
    await getUpdates(BASE);
    expect(new URL(calls[0]!.url).searchParams.has("since")).toBe(false);
  });

  it("cite POSTs the style input as JSON and unwraps the citation envelope", async () => {
    const calls = stubFetch(
      () =>
        new Response(
          JSON.stringify({ key: "ISO 9001:2015", style: "bibtex", lang: null, citation: "@misc{ISO90012015, title = {x}}" }),
          {},
        ),
    );
    const text = await cite(BASE, { key: "ISO 9001:2015", style: "bibtex" });
    expect(text).toContain("@misc");
    expect(text).not.toContain("citation");
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/v3/cite");
    expect(url.host).toBe("api.relaton.org");
    const init = calls[0]!.init!;
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ key: "ISO 9001:2015", style: "bibtex" });
  });

  it("cite passes through a plain-text body unchanged", async () => {
    stubFetch(() => new Response("@misc{iso9001, title = {x}}", {}));
    const text = await cite(BASE, { key: "iso-9001-2015", style: "bibtex" });
    expect(text).toContain("@misc{iso9001");
  });

  it("raises ApiError with the status and body on a non-2xx response", async () => {
    stubFetch(() => new Response('{"title":"Not Found"}', { status: 404 }));
    const err = await getDocument(BASE, "nope").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(404);
    expect((err as ApiError).body).toContain("Not Found");
  });
});
