# relaton-mcp

Model Context Protocol access to the [Relaton Index](https://api.relaton.org) —
search, identifier resolution, citations, relation graphs, realizations,
timelines and update feeds for the standards of ~48 SDOs (ISO, IEC, ITU, IEEE,
NIST, BIPM, OGC, IETF, ETSI, BSI, ...).

Epic: relaton/relaton-api-js#175 (Week 4). Implementation charter lives in this
repo's issue tracker. Publishing issue: relaton/relaton-mcp#11.

Two ways to connect, same nine tools:

| Transport | Endpoint |
|---|---|
| Hosted (Streamable HTTP) | `https://mcp.relaton.org/mcp` |
| npm package (stdio) | `npx -y @relaton/mcp` |

## Tools

Every tool is a thin wrapper over one `api.relaton.org` v3 endpoint — the MCP
layer adds no semantics of its own (discovery, not authority).

| Tool | Backing endpoint | Parameters |
|---|---|---|
| `search` | `GET /v3/search` | `q` (title fragment or identifier), `flavor`, `doctype`, `status`, `year`, `limit` (1-100), `cursor`, `semantic` (boolean; hybrid retrieval is on by default) |
| `resolve` | `GET /v3/resolve` | `q` (identifier string), `flavor`, `limit`, `cursor` → pubid parse + ranked candidate keys |
| `cite` | `POST /v3/cite` | `key` or inline `record`, `style` (`iso690` \| `chicago` \| `apa` \| `mla` \| `bibtex` \| `ris` \| `csl-json`), `lang` |
| `get_document` | `GET /v3/documents/{key}` | `key`, `format` (`json` \| `xml` \| `yaml`) |
| `graph` | `GET /v3/documents/{key}/graph` | `key`, `depth` (1-4), `types` (comma-separated relation types) |
| `realizations` | `GET /v3/documents/{key}/realizations` | `key` — the same work across flavors (e.g. ISO + BSI adoption) |
| `timeline` | `GET /v3/documents/{key}/timeline` | `key` — classified, date-ordered publication-history events |
| `citation_chain` | `GET /v3/citations/{key}/chain` | `key` — edition chain along the structural relation types |
| `updates` | `GET /v3/updates` | `since` (YYYY-MM-DD or ISO timestamp), `flavor` (keep only that flavor's entry) |

Keys are the corpus keys the API uses (e.g. `ISO 9001:2015`); call `resolve`
first when the exact key is unknown — it returns candidates with their keys.

## Client configuration

Hosted endpoint (no install, no account):

```json
{
  "mcpServers": {
    "relaton": { "url": "https://mcp.relaton.org/mcp" }
  }
}
```

…or the npm package over stdio (Node 20+, nothing installed globally):

```json
{
  "mcpServers": {
    "relaton": {
      "command": "npx",
      "args": ["-y", "@relaton/mcp"]
    }
  }
}
```

### Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or
`%APPDATA%\Claude\claude_desktop_config.json` (Windows) — use either block
above. To add the hosted endpoint without editing files: Settings →
Connectors → Add custom connector → URL `https://mcp.relaton.org/mcp`.

### Cursor

`~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project) — either block
above under `mcpServers`.

### VS Code

`.vscode/mcp.json` — the `servers` key, HTTP first:

```json
{
  "servers": {
    "relaton": { "type": "http", "url": "https://mcp.relaton.org/mcp" }
  }
}
```

or the npm package:

```json
{
  "servers": {
    "relaton": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@relaton/mcp"]
    }
  }
}
```

### From code (JSON-RPC over HTTP)

```sh
curl -s https://mcp.relaton.org/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call",
       "params":{"name":"search","arguments":{"q":"ISO 9001","limit":3}}}'
```

The npm entry reads `RELATON_API_BASE` to point at a different API
(directory: `default https://api.relaton.org`).

## Privacy

- **No accounts.** The hosted endpoint is public read-only; no sign-up, no API
  key, no cookies.
- **No telemetry.** Neither the server nor the npm package records queries,
  sets analytics, or phones home. The Worker only writes its own logs.
- The only network destination is `https://api.relaton.org` (the Relaton
  Index), or whatever `RELATON_API_BASE` you point the stdio server at.

## Hosted deployment (Cloudflare Worker)

- Worker: `mcp-relaton-org` (`wrangler.jsonc`), route `mcp.relaton.org`
  (custom domain) plus `mcp-relaton-org.relaton.workers.dev`
- `https://mcp.relaton.org/mcp` — Streamable HTTP (stateless, no session, no
  Durable Object); `GET /healthz` reports service health
- `API_BASE` points at the API's workers.dev hostname, not the zone:
  Cloudflare edge bot mitigation 403s worker→worker subrequests that
  traverse the relaton.org zone, while external clients on api.relaton.org
  are unaffected. A service binding (`services` → `api-relaton-org`) is
  the owner-side hardening option if the workers.dev lane ever needs to
  disappear.
- OAuth 2.1 (RFC 9728): serves `/.well-known/oauth-protected-resource` and
  supports enforced Bearer token introspection (`OAUTH_REQUIRED=true`,
  `OAUTH_ISSUER`, `OAUTH_INTROSPECTION_URL`, `OAUTH_CLIENT_ID`,
  `OAUTH_CLIENT_SECRET`). Defaults to `OAUTH_REQUIRED=false` so public
  read-only tools remain accessible to registry clients until write scopes are
  enabled.
- Deploy: `.github/workflows/deploy.yml` — push to `main` → `npm test`,
  `npm run typecheck`, `wrangler deploy`, then `npm run smoke` against
  `https://mcp.relaton.org/mcp`
- GitHub secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
- Wrangler secrets (owner-side): OAuth app credentials
- Listed in the official MCP registry as `org.relaton/mcp` (domain-verified
  via a DNS TXT record; publish with `mcp-publisher publish`). `server.json`
  also declares the npm package (`packages[0]`), so the registry listing
  gains the `npx @relaton/mcp` install path once the package is on npm and
  the entry is re-published.

## npm package

`@relaton/mcp` — `bin: relaton-mcp` (stdio), `files: dist`, Node >= 20. The
package version is the one in `package.json`; `server.json` `version` must
match it.

```sh
npm run build     # tsc -p tsconfig.build.json → dist/
npm pack --dry-run
npx relaton-mcp   # from the built tree: starts the stdio server
```

Release: `.github/workflows/release.yml` publishes on a `v*` tag through npm
**Trusted Publishing** (OIDC, no tokens; provenance automatic). Requirements,
once the package exists on npm:

- npm CLI >= 11.5.1 and Node >= 22.14 on the runner (the workflow upgrades npm)
- npmjs.com → `@relaton/mcp` → Settings → Trusted publishing → Add a trusted
  publisher → GitHub Actions: Organization or user `relaton`, Repository
  `relaton-mcp`, Workflow filename `release.yml`, tick **Allow npm publish**
  (configurations created after 2026-09-03 only allow `npm stage publish` by
  default; a fresh configuration must complete its first publish within
  2 days or it expires).
- The first publish to an empty registry must be bootstrapped once (web UI or
  `npm publish --access public`), because a trusted publisher can only be
  configured for a package that already exists.
- Push the tag the package version names: `git tag v0.1.0 && git push --tags`
  (the workflow fails if the tag disagrees with `package.json`).

## Laws (binding)

- LML-first SSOT: data and wire shapes derive from relaton-models; no
  hand-rolled serialization.
- pubid is the identifier authority: resolution goes through the @pubid
  engines; never hand-roll parsing.
- API-tier semantics: resolve returns candidates (discovery), never
  authoritative answers.

## Development

```sh
npm install
npm run dev      # local workerd
npm test         # vitest
npm run typecheck
npm run build    # dist/ — the npm package's bin
npm run smoke    # hit https://mcp.relaton.org/mcp (or pass a URL)
npm run deploy   # requires CF secrets
```
