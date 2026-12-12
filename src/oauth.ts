// MCP OAuth 2.1 Protected Resource layer (RFC 9728 + RFC 6750).
//
// Read-only public mode (OAUTH_REQUIRED unset or "false") keeps `mcp.relaton.org`
// open to public AI agents (org.relaton/mcp in the official MCP registry) while
// still serving /.well-known/oauth-protected-resource so clients can discover
// authorization metadata. Setting OAUTH_REQUIRED="true" enforces OAuth 2.1
// Bearer verification against an authorization server's introspection endpoint
// (OAUTH_INTROSPECTION_URL) or static/shared token store without changing code.

export interface OAuthEnv {
  OAUTH_REQUIRED?: string;
  OAUTH_ISSUER?: string;
  OAUTH_RESOURCE?: string;
  OAUTH_INTROSPECTION_URL?: string;
  OAUTH_CLIENT_ID?: string;
  OAUTH_CLIENT_SECRET?: string;
  OAUTH_SCOPES?: string;
}

export const DEFAULT_RESOURCE = "https://mcp.relaton.org/mcp";
export const DEFAULT_SCOPES = ["mcp:read"];

export function oauthRequired(env: OAuthEnv): boolean {
  return env.OAUTH_REQUIRED === "true";
}

export function resourceUrlOf(request: Request, env: OAuthEnv): string {
  if (env.OAUTH_RESOURCE) return env.OAUTH_RESOURCE;
  const url = new URL(request.url);
  return `${url.protocol}//${url.host}/mcp`;
}

export function metadataUrlOf(request: Request): string {
  const url = new URL(request.url);
  return `${url.protocol}//${url.host}/.well-known/oauth-protected-resource`;
}

export function scopesOf(env: OAuthEnv): string[] {
  const raw = env.OAUTH_SCOPES?.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  return raw && raw.length > 0 ? raw : DEFAULT_SCOPES;
}

// RFC 9728 Protected Resource Metadata document.
export function protectedResourceMetadata(request: Request, env: OAuthEnv): Response {
  const issuers = env.OAUTH_ISSUER ? [env.OAUTH_ISSUER] : [];
  return Response.json(
    {
      resource: resourceUrlOf(request, env),
      authorization_servers: issuers,
      scopes_supported: scopesOf(env),
      bearer_methods_supported: ["header"],
      resource_documentation: "https://github.com/relaton/relaton-mcp",
      auth_required: oauthRequired(env),
    },
    { headers: { "cache-control": "public, max-age=300" } },
  );
}

function unauthorized(request: Request, env: OAuthEnv, error?: string, description?: string): Response {
  const parts = [`resource_metadata="${metadataUrlOf(request)}"`, `scope="${scopesOf(env).join(" ")}"`];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${description.replace(/"/g, "'")}"`);
  return Response.json(
    { error: error ?? "unauthorized", error_description: description ?? "Bearer token required" },
    {
      status: 401,
      headers: { "www-authenticate": `Bearer ${parts.join(", ")}` },
    },
  );
}

// Verifies an OAuth 2.1 Bearer token when OAUTH_REQUIRED="true".
// Returns null when authorized, or a 401 RFC 9728 challenge Response.
export async function enforceOAuth(
  request: Request,
  env: OAuthEnv,
  fetcher: typeof fetch = fetch,
): Promise<Response | null> {
  if (!oauthRequired(env)) return null;

  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    return unauthorized(request, env, "invalid_request", "Missing Bearer token");
  }
  const token = match[1]!;

  if (!env.OAUTH_INTROSPECTION_URL) {
    return unauthorized(request, env, "server_error", "OAuth introspection endpoint is not configured");
  }

  const body = new URLSearchParams({ token });
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    accept: "application/json",
  };
  if (env.OAUTH_CLIENT_ID && env.OAUTH_CLIENT_SECRET) {
    headers.authorization = `Basic ${btoa(`${env.OAUTH_CLIENT_ID}:${env.OAUTH_CLIENT_SECRET}`)}`;
  }

  let res: Response;
  try {
    res = await fetcher(env.OAUTH_INTROSPECTION_URL, { method: "POST", headers, body });
  } catch {
    return unauthorized(request, env, "temporarily_unavailable", "Token introspection unreachable");
  }
  if (!res.ok) {
    return unauthorized(request, env, "invalid_token", "Token introspection rejected credentials");
  }
  const info = (await res.json()) as { active?: boolean; scope?: string; aud?: string | string[] };
  if (!info.active) {
    return unauthorized(request, env, "invalid_token", "Token is inactive or expired");
  }
  const requiredScope = scopesOf(env)[0];
  if (requiredScope && info.scope) {
    const granted = info.scope.split(/\s+/);
    if (!granted.includes(requiredScope)) {
      return unauthorized(request, env, "insufficient_scope", `Required scope: ${requiredScope}`);
    }
  }
  return null;
}
