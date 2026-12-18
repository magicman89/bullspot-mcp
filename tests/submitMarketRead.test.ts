// bullspot_submit_market_read: advisory-context-only tool. Captures the registered
// tool (McpServer stubbed), checks its schema mirrors the server validator's bounds,
// and that a call posts `submit_market_read` through the advisory path.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

type Handler = (args: unknown, extra: { signal?: AbortSignal }) => Promise<unknown>;
type ToolConfig = { description: string; inputSchema: z.ZodTypeAny };

const tools = new Map<string, { config: ToolConfig; handler: Handler }>();
const ORIGINAL_ENV = { ...process.env };

async function loadTools(): Promise<void> {
  tools.clear();
  vi.resetModules();
  vi.doMock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
    StdioServerTransport: class {},
  }));
  vi.doMock("@modelcontextprotocol/sdk/server/mcp.js", () => ({
    McpServer: class {
      registerTool(name: string, config: ToolConfig, handler: Handler) {
        tools.set(name, { config, handler });
      }
      registerPrompt() {}
      connect = vi.fn().mockResolvedValue(undefined);
    },
  }));
  await import("../src/index.js");
}

function validRead(overrides: Record<string, unknown> = {}) {
  return {
    asset: "BTC",
    bias: "LONG",
    conviction: 60,
    narrative: "Higher lows above 95k.",
    key_levels: { support: [95000], resistance: [98000] },
    catalysts: ["CPI"],
    data_as_of: "2026-12-05T11:00:00Z",
    ...overrides,
  };
}

beforeEach(async () => {
  process.env.BULLSPOT_USER_ID = "00000000-0000-4000-8000-0000000000aa";
  process.env.BULLSPOT_API_KEY = "test-api-key";
  process.env.BULLSPOT_API_URL = "http://test.local";
  process.env.BULLSPOT_MCP_SKIP_AUTO_START = "1";
  delete process.env.BULLSPOT_MCP_READ_ONLY;
  delete process.env.BULLSPOT_DRY_RUN;
  vi.spyOn(console, "error").mockImplementation(() => {});
  await loadTools();
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.doUnmock("@modelcontextprotocol/sdk/server/stdio.js");
  vi.doUnmock("@modelcontextprotocol/sdk/server/mcp.js");
});

describe("bullspot_submit_market_read", () => {
  it("is registered and described as advisory context only, unscored", () => {
    const tool = tools.get("bullspot_submit_market_read");
    expect(tool).toBeDefined();
    const d = tool!.config.description;
    expect(d).toContain("ADVISORY CONTEXT ONLY");
    expect(d).toContain("Unscored");
    expect(d).toContain("never creates a trade candidate");
    expect(d).toContain("write:advisory");
  });

  it("schema accepts a valid batch and enforces the server's bounds", () => {
    const schema = tools.get("bullspot_submit_market_read")!.config.inputSchema;
    expect(
      schema.safeParse({ reads: [validRead(), validRead({ asset: "MARKET", bias: "NEUTRAL" })] })
        .success
    ).toBe(true);
    const bad = [
      { reads: [] },
      { reads: Array.from({ length: 8 }, (_, i) => validRead({ asset: `A${i}` })) },
      { reads: [validRead({ bias: "UP" })] },
      { reads: [validRead({ conviction: 101 })] },
      { reads: [validRead({ narrative: "n".repeat(1501) })] },
      { reads: [validRead({ invalidation: "i".repeat(301) })] },
      { reads: [validRead({ regime: "r".repeat(81) })] },
      { reads: [validRead({ catalysts: ["a", "b", "c", "d"] })] },
      { reads: [validRead({ catalysts: ["c".repeat(201)] })] },
      { reads: [validRead({ key_levels: { support: [1, 2, 3, 4, 5] } })] },
      { reads: [validRead({ key_levels: { resistance: [-1] } })] },
      { reads: [validRead({ data_as_of: undefined })] },
    ];
    for (const input of bad) expect(schema.safeParse(input).success).toBe(false);
  });

  it("posts submit_market_read to /api/openclaw with no confirmation code", async () => {
    const fetchSpy = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ success: true, status: "context_recorded" }),
      } as Response)
    );
    vi.stubGlobal("fetch", fetchSpy);
    const reads = [validRead()];
    await tools.get("bullspot_submit_market_read")!.handler({ reads, profile: "scout" }, {});
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://test.local/api/openclaw");
    expect(JSON.parse(String(init.body))).toEqual({
      command: "submit_market_read",
      params: { reads, profile: "scout" },
    });
  });

  it("read-only mode blocks it locally, without network", async () => {
    process.env.BULLSPOT_MCP_READ_ONLY = "true";
    await loadTools();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const out = (await tools
      .get("bullspot_submit_market_read")!
      .handler({ reads: [validRead()] }, {})) as {
      isError?: boolean;
    };
    expect(out.isError).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
