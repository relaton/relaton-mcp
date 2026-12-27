import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  ApiError,
  DEFAULT_API_BASE,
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
} from "./api.ts";

// Stateless MCP server factory (agents/mcp/server createMcpHandler pattern):
// every request gets a fresh McpServer; tools are pure reads against the
// api.relaton.org v3 surface, formatted for an LLM consumer as JSON text.
// The same factory backs the hosted Worker (src/index.ts) and the stdio
// package entry (src/cli.ts, `npx @relaton/mcp`).
export function createServer(base: string = DEFAULT_API_BASE): McpServer {
  const server = new McpServer({ name: "relaton-mcp", version: "0.1.0" });

  const run = async (
    fn: () => Promise<string>,
  ): Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }> => {
    try {
      return { content: [{ type: "text", text: await fn() }] };
    } catch (e) {
      let detail: string;
      let hint = "";
      if (e instanceof ApiError) {
        detail = `status ${e.status}: ${e.body}`;
        // relaton-api-js#190: D1 import windows 500 every read route; tell the
        // agent this is temporary instead of surfacing a bare server error.
        if (e.retryable) hint = " — the API is temporarily serving errors; retry in ~1 minute";
      } else {
        detail = e instanceof Error ? e.message : String(e);
      }
      return {
        isError: true,
        content: [{ type: "text", text: `API request failed (${detail})${hint}` }],
      };
    }
  };

  const json = (v: unknown) => JSON.stringify(v, null, 2);

  server.registerTool(
    "search",
    {
      description:
        "Ranked hybrid search over the Relaton bibliographic corpus (48 SDO flavors: ISO, IEC, ITU, IEEE, NIST, BIPM, OGC, ...). " +
        "Matches titles and document identifiers; returns scored items, facets, and a next cursor. " +
        "Without `q` (filter-only), lists documents in key order by the same filters.",
      inputSchema: {
        q: z.string().optional().describe("Query text: a title fragment or a document identifier like 'ISO 9001:2015'"),
        flavor: z.string().optional().describe("Restrict to one data flavor, e.g. 'iso', 'ieee', 'nist'"),
        doctype: z.string().optional().describe("Document type filter, e.g. 'standard', 'technical-report'"),
        status: z.string().optional().describe("Publication status filter, e.g. 'published', 'withdrawn'"),
        year: z.number().int().optional().describe("Publication year filter"),
        limit: z.number().int().min(1).max(100).optional().describe("Page size (1-100, default 25)"),
        cursor: z.string().optional().describe("Opaque cursor from a previous page's next_cursor"),
        semantic: z
          .boolean()
          .optional()
          .describe("Hybrid semantic retrieval (default on); set false for keyword-only ranking"),
      },
    },
    async (args) =>
      run(async () => {
        if (!args.q || args.q.trim() === "") {
          const { body } = await listDocuments(base, args);
          return json(body);
        }
        const { body } = await searchDocuments(base, { ...args, q: args.q });
        return json(body);
      }),
  );

  server.registerTool(
    "resolve",
    {
      description:
        "Resolve a bibliographic identifier string to parsed pubid components plus ranked canonical candidate documents. " +
        "Use this when the exact corpus key is unknown; candidates carry the keys the other tools take.",
      inputSchema: {
        q: z.string().describe("Identifier string, e.g. 'ISO 9001:2015', 'ITU-T G.989.2', 'IEEE 802.3'"),
        flavor: z.string().optional().describe("Hint the identifier's SDO flavor to bias parsing and candidates"),
        limit: z.number().int().min(1).max(100).optional().describe("Candidate page size (default 10)"),
        cursor: z.string().optional().describe("Opaque cursor from a previous page's next_cursor"),
      },
    },
    async ({ q, flavor, limit, cursor }) =>
      run(async () => {
        const { body } = await resolveIdentifier(base, q, { flavor, limit, cursor });
        return json(body);
      }),
  );

  server.registerTool(
    "cite",
    {
      description:
        "Render a citation for a document in a bibliography style: ISO 690 (default), Chicago, APA, MLA, BibTeX, RIS, or CSL-JSON. " +
        "Give a corpus key, or an inline Relaton record when the document is not in the corpus.",
      inputSchema: {
        key: z.string().optional().describe("Corpus key of the record to cite, e.g. 'ISO 9001:2015'"),
        record: z.record(z.string(), z.unknown()).optional().describe("Inline Relaton record (use when the document is not in the corpus)"),
        style: z
          .enum(["iso690", "chicago", "apa", "mla", "bibtex", "ris", "csl-json"])
          .optional()
          .describe("Citation style (default iso690)"),
        lang: z.string().optional().describe("Render language, e.g. 'en', 'ja'"),
      },
    },
    async (args) =>
      run(async () => {
        if (!args.key && !args.record) {
          return "Either 'key' or 'record' is required.";
        }
        return cite(base, args);
      }),
  );

  server.registerTool(
    "get_document",
    {
      description:
        "Fetch the full bibliographic record for a corpus key (from search or resolve): identifiers, titles, dates, " +
        "abstract, relations — as JSON (Relaton's YAML-semantic shape), Relaton XML, or Relaton YAML.",
      inputSchema: {
        key: z.string().describe("Corpus key, e.g. 'ISO 9001:2015'"),
        format: z.enum(["json", "xml", "yaml"]).optional().describe("Response format (default json)"),
      },
    },
    async ({ key, format }) =>
      run(async () => {
        if (format === "xml" || format === "yaml") return getDocumentText(base, key, format);
        const { body } = await getDocument(base, key);
        return json(body);
      }),
  );

  server.registerTool(
    "graph",
    {
      description:
        "Fetch the typed relation graph around a document: nodes (related documents, external targets) and edges " +
        "(amends, updates, supersedes, adoptions, ...). Walk the citation network around a standard.",
      inputSchema: {
        key: z.string().describe("Corpus key"),
        depth: z.number().int().min(1).max(4).optional().describe("Traversal depth 1-4 (default 1)"),
        types: z.string().optional().describe("Comma-separated relation types to keep, e.g. 'amends,updates'"),
      },
    },
    async ({ key, depth, types }) =>
      run(async () => {
        const { body } = await getGraph(base, key, depth, types);
        return json(body);
      }),
  );

  server.registerTool(
    "realizations",
    {
      description:
        "List the realizations of a work: every corpus record that is the same document across flavors " +
        "(e.g. an ISO standard as also adopted by BSI), with the primary realization flagged.",
      inputSchema: {
        key: z.string().describe("Corpus key (any realization of the work)"),
      },
    },
    async ({ key }) =>
      run(async () => {
        const { body } = await getRealizations(base, key);
        return json(body);
      }),
  );

  server.registerTool(
    "timeline",
    {
      description:
        "Fetch the full publication history of a document as classified date-ordered events: publication, amendments, " +
        "corrigenda, supersedence, obsolescence, adoptions — inbound and outbound edges.",
      inputSchema: {
        key: z.string().describe("Corpus key"),
      },
    },
    async ({ key }) =>
      run(async () => {
        const { body } = await getTimeline(base, key);
        return json(body);
      }),
  );

  server.registerTool(
    "citation_chain",
    {
      description:
        "Fetch the edition chain of a document: its ancestors and descendants along the structural relation types " +
        "(amends/updates/corrigenda), date-ordered. Answers 'which edition is current?'",
      inputSchema: {
        key: z.string().describe("Corpus key"),
      },
    },
    async ({ key }) =>
      run(async () => {
        const { body } = await getCitationChain(base, key);
        return json(body);
      }),
  );

  server.registerTool(
    "updates",
    {
      description:
        "List the flavors whose record sets changed recently: per flavor, its record count, last-update date and index hash. " +
        "Use it to decide whether a search answer is stale.",
      inputSchema: {
        since: z.string().optional().describe("YYYY-MM-DD (UTC day start) or ISO 8601 timestamp; keep only record sets updated on/after it"),
        flavor: z.string().optional().describe("Keep only this flavor's entry in the returned fleet list"),
      },
    },
    async ({ since, flavor }) =>
      run(async () => {
        const { body } = await getUpdates(base, since);
        const envelope = body as { flavors?: { flavor?: string }[] };
        if (flavor && Array.isArray(envelope.flavors)) {
          const kept = envelope.flavors.filter((f) => f.flavor === flavor);
          return json({ ...envelope, flavors: kept });
        }
        return json(body);
      }),
  );

  return server;
}
