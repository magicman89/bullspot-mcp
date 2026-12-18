// ---------------------------------------------------------------------------
// Phase 48 Plan 03 — MCP-03: startup stderr warning + banner (D-10, D-12).
// Spies on `console.error` (which writes to stderr) and re-imports
// mcp-server/src/index.ts with different BULLSPOT_API_URL states so both
// branches of the warning path are exercised. We set
// BULLSPOT_MCP_SKIP_AUTO_START=1 so the module's module-level main() call is
// skipped on import; the test then invokes the exported main() manually after
// stubbing StdioServerTransport + McpServer so connect() does not open a real
// stdio connection.
// ---------------------------------------------------------------------------
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("Phase 48 MCP-03 — startup stderr warning (D-10)", () => {
  const ORIGINAL_ENV = { ...process.env };
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    process.env.BULLSPOT_USER_ID = "abcdef0123456789-user-id-full";
    process.env.BULLSPOT_API_KEY = "test-api-key";
    process.env.BULLSPOT_MCP_SKIP_AUTO_START = "1";
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.resetModules();
  });

  afterEach(() => {
    errorSpy.mockRestore();
    process.env = { ...ORIGINAL_ENV };
    vi.doUnmock("@modelcontextprotocol/sdk/server/stdio.js");
    vi.doUnmock("@modelcontextprotocol/sdk/server/mcp.js");
  });

  function getCapturedStderr(): string {
    return errorSpy.mock.calls.map((args: unknown[]) => args.map(String).join(" ")).join("\n");
  }

  it("prints (PRODUCTION) warning when BULLSPOT_API_URL is unset (D-10)", async () => {
    delete process.env.BULLSPOT_API_URL;
    await runFreshMain();
    const captured = getCapturedStderr();
    expect(captured).toContain("BULLSPOT_API_URL not set");
    expect(captured).toContain("(PRODUCTION)");
  });

  it("does NOT print (PRODUCTION) when BULLSPOT_API_URL is explicitly set", async () => {
    process.env.BULLSPOT_API_URL = "https://staging.bullspot.app";
    await runFreshMain();
    const captured = getCapturedStderr();
    expect(captured).not.toContain("(PRODUCTION)");
  });

  it("always prints banner `[bullspot-mcp] Target: ...` regardless of URL source", async () => {
    process.env.BULLSPOT_API_URL = "https://staging.bullspot.app";
    await runFreshMain();
    const captured = getCapturedStderr();
    expect(captured).toMatch(/\[bullspot-mcp\] Target: https:\/\/staging\.bullspot\.app/);
  });

  it("banner uses 8-char USER_ID prefix + '...', never the full USER_ID (STRIDE Information Disclosure)", async () => {
    process.env.BULLSPOT_API_URL = "https://staging.bullspot.app";
    process.env.BULLSPOT_USER_ID = "abcdef0123456789-user-id-full";
    await runFreshMain();
    const captured = getCapturedStderr();
    // Must contain the 8-char prefix
    expect(captured).toMatch(/\(user: abcdef01\.\.\.\)/);
    // Must NOT contain the full ID
    expect(captured).not.toContain("abcdef0123456789-user-id-full");
  });
});

// ---------------------------------------------------------------------------
// Helper: reset modules, stub transport + McpServer, re-import the module
// (which re-reads process.env at the top level thanks to vi.resetModules),
// and invoke the exported main() manually. BULLSPOT_MCP_SKIP_AUTO_START=1 in
// beforeEach prevents the module-level auto-start so the per-test env
// assignment happens before main() ever runs.
// ---------------------------------------------------------------------------
async function runFreshMain(): Promise<void> {
  vi.resetModules();
  vi.doMock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
    StdioServerTransport: class {
      // no-op constructor
    },
  }));
  vi.doMock("@modelcontextprotocol/sdk/server/mcp.js", () => ({
    McpServer: class {
      registerTool() {
        // no-op; the actual tool list does not matter for stderr capture
      }
      registerPrompt() {
        // no-op; prompt registration also does not matter for stderr capture
      }
      connect = vi.fn().mockResolvedValue(undefined);
    },
  }));
  try {
    const mod = (await import("../src/index.js")) as {
      main: () => Promise<void>;
    };
    await mod.main();
  } catch {
    // main() may throw after stubbing — ignore; stderr captured up to that
    // point is what the test asserts on.
  }
}
