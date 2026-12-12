import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { createServer } from "./server.ts";
import { DEFAULT_API_BASE } from "./api.ts";
import { enforceOAuth, protectedResourceMetadata, type OAuthEnv } from "./oauth.ts";

const SERVICE = "relaton-mcp";
const mcpHandler = createMcpHandler(
  () => createServer((env as { API_BASE?: string }).API_BASE ?? DEFAULT_API_BASE),
  {
    route: "/mcp",
    // The handler validates browser Origin headers and the Host of custom
    // domains against an allowlist that by default only covers localhost and
    // workers.dev — both served hostnames are listed explicitly.
    allowedHostnames: ["mcp.relaton.org", "mcp-relaton-org.relaton.workers.dev"],
  },
);

export default {
  async fetch(request: Request, reqEnv?: unknown, ctx?: ExecutionContext): Promise<Response> {
    const runtimeEnv = (reqEnv ?? env) as OAuthEnv & { API_BASE?: string };
    const { pathname } = new URL(request.url);
    if (pathname === "/healthz") {
      return Response.json({ status: "ok", service: SERVICE });
    }
    if (pathname === "/.well-known/oauth-protected-resource") {
      return protectedResourceMetadata(request, runtimeEnv);
    }
    const denied = await enforceOAuth(request, runtimeEnv);
    if (denied) return denied;

    const executionContext =
      ctx ?? ({ waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext);
    return mcpHandler(request, env, executionContext);
  },
} satisfies ExportedHandler;
