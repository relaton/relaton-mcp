import { describe, expect, it } from "vitest";
import { enforceOAuth, protectedResourceMetadata, type OAuthEnv } from "../src/oauth.ts";

describe("MCP OAuth 2.1 protected resource layer", () => {
  const req = (auth?: string) =>
    new Request("https://mcp.relaton.org/mcp", {
      method: "POST",
      headers: auth ? { authorization: auth } : {},
    });

  it("publishes RFC 9728 protected resource metadata", async () => {
    const res = protectedResourceMetadata(
      new Request("https://mcp.relaton.org/.well-known/oauth-protected-resource"),
      { OAUTH_REQUIRED: "true", OAUTH_ISSUER: "https://auth.relaton.org", OAUTH_SCOPES: "mcp:read mcp:write" },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.resource).toBe("https://mcp.relaton.org/mcp");
    expect(body.authorization_servers).toEqual(["https://auth.relaton.org"]);
    expect(body.scopes_supported).toEqual(["mcp:read", "mcp:write"]);
    expect(body.bearer_methods_supported).toEqual(["header"]);
    expect(body.auth_required).toBe(true);
  });

  it("allows unauthenticated requests when OAUTH_REQUIRED is false or unset", async () => {
    expect(await enforceOAuth(req(), {})).toBeNull();
    expect(await enforceOAuth(req(), { OAUTH_REQUIRED: "false" })).toBeNull();
  });

  it("challenges unauthenticated requests with RFC 9728 WWW-Authenticate when enforced", async () => {
    const res = await enforceOAuth(req(), {
      OAUTH_REQUIRED: "true",
      OAUTH_INTROSPECTION_URL: "https://auth.relaton.org/oauth/introspect",
    });
    expect(res).not.toBeNull();
    expect(res!.status).toBe(401);
    expect(res!.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://mcp.relaton.org/.well-known/oauth-protected-resource"',
    );
  });

  it("accepts active Bearer tokens with required scope and rejects inactive or under-scoped tokens", async () => {
    const env: OAuthEnv = {
      OAUTH_REQUIRED: "true",
      OAUTH_INTROSPECTION_URL: "https://auth.relaton.org/oauth/introspect",
      OAUTH_CLIENT_ID: "relaton-mcp",
      OAUTH_CLIENT_SECRET: "secret",
      OAUTH_SCOPES: "mcp:read",
    };

    const activeFetcher: typeof fetch = async () => Response.json({ active: true, scope: "mcp:read" });
    expect(await enforceOAuth(req("Bearer good-token"), env, activeFetcher)).toBeNull();

    const inactiveFetcher: typeof fetch = async () => Response.json({ active: false });
    const denied1 = await enforceOAuth(req("Bearer expired-token"), env, inactiveFetcher);
    expect(denied1?.status).toBe(401);

    const wrongScopeFetcher: typeof fetch = async () => Response.json({ active: true, scope: "other:scope" });
    const denied2 = await enforceOAuth(req("Bearer wrong-scope"), env, wrongScopeFetcher);
    expect(denied2?.status).toBe(401);
    expect(denied2?.headers.get("www-authenticate")).toContain("insufficient_scope");
  });
});
