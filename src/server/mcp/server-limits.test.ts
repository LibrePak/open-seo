import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createWorkersOAuthMcpProps } from "@/server/mcp/context";
import { MCP_MAX_TOOL_INPUT_ELEMENTS } from "@/server/mcp/limits";
import { createOpenSeoMcpServer } from "@/server/mcp/server";
import { addRankTrackingKeywordsTool } from "@/server/mcp/tools/add-rank-tracking-keywords";
import { updateProjectContextTool } from "@/server/mcp/tools/project-context";
import { saveKeywordsTool } from "@/server/mcp/tools/save-keywords";

vi.mock("cloudflare:workers", () => ({
  env: {},
  waitUntil: vi.fn(),
  DurableObject: class {
    readonly ctx = null;
  },
}));

const handler = vi.fn();
beforeEach(() => {
  handler.mockReturnValue({ content: [{ type: "text", text: "accepted" }] });
});

// The production factory supplies the limit; a harmless probe supplies the
// real input schema without touching authorization, storage or paid providers.
async function callProbe(schema: z.ZodType, args: Record<string, unknown>) {
  const server = createOpenSeoMcpServer(
    createWorkersOAuthMcpProps({
      userId: "user_test",
      userEmail: "test@example.com",
      organizationId: "org_test",
      baseUrl: "https://open-seo.test",
    }),
  );
  server.registerTool("limit_probe", { inputSchema: schema }, handler);
  const client = new Client({ name: "limit-test", version: "1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return await client.callTool({ name: "limit_probe", arguments: args });
  } finally {
    await client.close();
    await server.close();
  }
}

describe("OpenSEO MCP tool input limits", () => {
  it("rejects input one element over the cap before schema validation or the handler", async () => {
    const schema = z.object({ items: z.array(z.string()) });
    const validate = vi.spyOn(schema["~standard"], "validate");
    const result = await callProbe(schema, {
      // One object key plus exactly the configured number of array elements.
      items: Array.from({ length: MCP_MAX_TOOL_INPUT_ELEMENTS }, () => "x"),
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(
      `more than the maximum of ${MCP_MAX_TOOL_INPUT_ELEMENTS} elements`,
    );
    expect(validate).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("preserves the largest bounded context patch schema (25,102 elements)", async () => {
    const result = await callProbe(
      z.object(updateProjectContextTool.config.inputSchema),
      {
        projectId: "project_test",
        updates: Array.from({ length: 50 }, () => ({
          addKeyPages: Array.from({ length: 100 }, () => ({
            url: "https://example.com/",
            role: "other",
            topic: "SEO",
            notes: "Keep this page",
          })),
        })),
      },
    );

    expect(result.isError).not.toBe(true);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("preserves 2,000 tracked keywords at the supported 200-character maximum", async () => {
    const result = await callProbe(
      z.object(addRankTrackingKeywordsTool.config.inputSchema),
      {
        projectId: "project_test",
        trackerId: "00000000-0000-4000-8000-000000000001",
        keywords: Array.from({ length: 2000 }, () => "k".repeat(200)),
      },
    );

    expect(result.isError).not.toBe(true);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("preserves 100 saved keywords with full metrics and two years of monthly history", async () => {
    const keywords = Array.from(
      { length: 100 },
      (_, index) => `keyword ${index}`,
    );
    const result = await callProbe(
      z.object(saveKeywordsTool.config.inputSchema),
      {
        projectId: "project_test",
        keywords,
        tags: Array.from({ length: 20 }, (_, index) => `tag ${index}`),
        metrics: keywords.map((keyword) => ({
          keyword,
          searchVolume: 100,
          cpc: 1,
          competition: 0.5,
          keywordDifficulty: 10,
          intent: "informational",
          monthlySearches: Array.from({ length: 24 }, (_, index) => ({
            year: 2025 + Math.floor(index / 12),
            month: (index % 12) + 1,
            searchVolume: 100,
          })),
        })),
      },
    );

    expect(result.isError).not.toBe(true);
    expect(handler).toHaveBeenCalledOnce();
  });
});
