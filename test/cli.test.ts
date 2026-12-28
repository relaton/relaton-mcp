import { describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

// The npm bin (`npx -y @relaton/mcp`) serves the same tool set over MCP's
// stdio transport from the same createServer factory. Node 24 runs the
// TypeScript source directly (type stripping), so these tests exercise the
// shipped entry without a build step.
const CLI = decodeURIComponent(new URL("../src/cli.ts", import.meta.url).pathname);
const PKG_VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url).pathname, "utf8")) as { version: string }).version;

describe("relaton-mcp stdio CLI", () => {
  it("prints usage with --help", () => {
    const res = spawnSync(process.execPath, [CLI, "--help"], { encoding: "utf8" });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("relaton-mcp");
    expect(res.stdout).toContain("RELATON_API_BASE");
  }, 30000);

  it("prints the package version with --version", () => {
    const res = spawnSync(process.execPath, [CLI, "--version"], { encoding: "utf8" });
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe(PKG_VERSION);
  }, 30000);

  it("answers the MCP initialize handshake and lists the tools over stdio", async () => {
    const child = spawn(process.execPath, [CLI], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, RELATON_API_BASE: "http://127.0.0.1:9" },
    });
    const messages: { id?: number; method?: string; result?: Record<string, unknown> }[] = [];
    let buf = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buf += chunk;
      let idx: number;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) messages.push(JSON.parse(line));
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const send = (msg: unknown) => child.stdin.write(`${JSON.stringify(msg)}\n`);
    const waitFor = async (id: number) => {
      for (let i = 0; i < 200; i++) {
        const hit = messages.find((m) => m.id === id);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`no reply for id ${id}; stderr: ${stderr}`);
    };

    try {
      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "vitest", version: "0" } },
      });
      const init = await waitFor(1);
      expect((init.result!.serverInfo as { name: string }).name).toBe("relaton-mcp");
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const list = await waitFor(2);
      const names = (list.result!.tools as { name: string }[]).map((t) => t.name);
      expect(names).toContain("search");
      expect(names).toContain("cite");
      expect(names).toContain("updates");
    } finally {
      child.stdin.end();
      child.kill();
    }
  }, 30000);
});
