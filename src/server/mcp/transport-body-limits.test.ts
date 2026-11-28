import type * as McpServerModule from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkersOAuthMcpProps } from "@/server/mcp/context";
import { MCP_MAX_REQUEST_BODY_BYTES } from "@/server/mcp/limits";
import { handleAuthenticatedOpenSeoMcpRequest } from "@/server/mcp/transport";

const mocks = vi.hoisted(() => ({
  getMembership: vi.fn(),
  supportsApps: vi.fn(),
  classify: vi.fn(),
  createHandler: vi.fn(),
  createServer: vi.fn(),
}));

vi.mock("@modelcontextprotocol/server", async (importOriginal) => ({
  ...(await importOriginal<typeof McpServerModule>()),
  isLegacyRequest: mocks.classify,
}));
vi.mock("@/server/mcp/ui-capabilities", () => ({
  supportsMcpApps: mocks.supportsApps,
}));
vi.mock("agents/mcp/server", () => ({
  createMcpHandler: mocks.createHandler,
}));
vi.mock("@/server/mcp/server", () => ({
  createOpenSeoMcpServer: mocks.createServer,
}));
vi.mock("@/lib/auth", () => ({
  getHostedBaseUrl: () => "https://open-seo.test",
}));
vi.mock("@/middleware/ensure-user/cloudflareAccess", () => ({
  resolveCloudflareAccessContext: vi.fn(),
}));
vi.mock("@/middleware/ensure-user/delegated", () => ({
  resolveLocalNoAuthContext: vi.fn(),
}));
vi.mock("@/server/auth/repositories/AuthRepository", () => ({
  AuthRepository: { getMembership: mocks.getMembership },
}));
vi.mock("@/server/auth/default-hosted-organization", () => ({
  resolveExistingActiveHostedOrganization: vi.fn(),
}));

beforeEach(() => {
  mocks.getMembership.mockResolvedValue({ role: "owner" });
});

const ctx: ExecutionContext = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
};

const props = createWorkersOAuthMcpProps({
  userId: "user_test",
  userEmail: "synthetic@example.invalid",
  organizationId: "org_test",
  clientId: "client_test",
  baseUrl: "https://open-seo.test",
  scopes: ["mcp"],
});

describe("authenticated MCP streamed body limits", () => {
  it.each([
    ["modern", undefined],
    ["legacy", undefined],
    ["modern", "1"],
    ["legacy", "1"],
  ])(
    "rejects a streamed %s body one byte over the cap with Content-Length %s before parsing",
    async (era, contentLength) => {
      const prefix = new TextEncoder().encode(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          ...(era === "modern"
            ? {
                params: {
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {},
                  },
                },
              }
            : {}),
        }),
      );
      const firstChunk = new Uint8Array(MCP_MAX_REQUEST_BODY_BYTES - 1).fill(
        32,
      );
      firstChunk.set(prefix);
      const cancel = vi.fn();
      let pulls = 0;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulls += 1;
            if (pulls === 1) controller.enqueue(firstChunk);
            else if (pulls === 2)
              controller.enqueue(new TextEncoder().encode("é"));
            else throw new Error("must stop reading at the byte limit");
          },
          cancel,
        },
        { highWaterMark: 0 },
      );
      const headers = new Headers({
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      });
      if (contentLength) headers.set("Content-Length", contentLength);
      const init = { method: "POST", headers, body, duplex: "half" };
      const response = await handleAuthenticatedOpenSeoMcpRequest(
        new Request("https://open-seo.test/mcp", init),
        props,
        {},
        ctx,
      );

      expect(response.status).toBe(413);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(pulls).toBe(2);
      expect(cancel).toHaveBeenCalledOnce();
      expect(mocks.supportsApps).not.toHaveBeenCalled();
      expect(mocks.classify).not.toHaveBeenCalled();
      expect(mocks.createHandler).not.toHaveBeenCalled();
      expect(mocks.createServer).not.toHaveBeenCalled();
    },
  );
});
