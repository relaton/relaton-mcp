#!/usr/bin/env node
// npm bin entry: `npx -y @relaton/mcp` — the same tool set as the hosted
// endpoint (https://mcp.relaton.org/mcp), served over MCP's stdio transport.
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { readFileSync } from "node:fs";
import { DEFAULT_API_BASE } from "./api.ts";
import { createServer } from "./server.ts";

// Read the version from the package's own manifest: after the build the
// CLI is dist/cli.js (../package.json), from source it is src/cli.ts.
const pkgFile = decodeURIComponent(new URL("../package.json", import.meta.url).pathname);
const pkg = JSON.parse(readFileSync(pkgFile, "utf8")) as { version: string };

const USAGE = `relaton-mcp ${pkg.version} — Relaton Index over MCP (stdio)

Usage:
  relaton-mcp              start the MCP stdio server
  relaton-mcp --help       show this message
  relaton-mcp --version    print the version

Environment:
  RELATON_API_BASE   API base URL (default ${DEFAULT_API_BASE})
`;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write(USAGE);
  process.exit(0);
}
if (args.includes("--version")) {
  process.stdout.write(`${pkg.version}\n`);
  process.exit(0);
}

const base = process.env.RELATON_API_BASE || DEFAULT_API_BASE;
serveStdio(() => createServer(base));
