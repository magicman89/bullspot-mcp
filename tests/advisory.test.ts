import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiPostAdvisory } from "../src/api.js";

const HEADERS = { "x-user-id": "u", "x-api-key": "k", "Content-Type": "application/json" };

// ---------------------------------------------------------------------------
// 2026-07-09 advisory lane (v1.5.0) — apiPostAdvisory gate contract.
// Advisory commands (recommend_setup / report_issue) are shadow-only records:
// they skip the local command-scope and confirmation gates that trading
// commands use (the SERVER still enforces write:advisory), but a read-only
// client must stay read-only.
// ---------------------------------------------------------------------------

describe("apiPostAdvisory read-only gate", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("throws McpApiError{kind:'disabled'} when read-only mode is enabled, without network", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      apiPostAdvisory(
        "http://test.local",
        HEADERS,
        "recommend_setup",
        { asset: "BTC", direction: "LONG" },
        {
          timeoutMs: 5000,
          readOnlyMode: true,
        }
      )
    ).rejects.toMatchObject({
      name: "McpApiError",
      kind: "disabled",
      message: expect.stringContaining("BULLSPOT_MCP_READ_ONLY"),
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("apiPostAdvisory skips command-scope and confirmation gates", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("proceeds to the network POST with NO commandConfirmation and NO commandAccess", async () => {
    const fetchSpy = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ success: true, recorded: true }),
      } as Response)
    );
    vi.stubGlobal("fetch", fetchSpy);

    // Deliberately omits commandAccess (unchecked connection) and
    // commandConfirmation — apiPost would throw "disabled" for both; the
    // advisory path must not.
    await expect(
      apiPostAdvisory(
        "http://test.local",
        HEADERS,
        "report_issue",
        { severity: "warn", category: "data", summary: "stale candles" },
        {
          timeoutMs: 5000,
          readOnlyMode: false,
        }
      )
    ).resolves.toEqual({ success: true, recorded: true });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      "http://test.local/api/openclaw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          command: "report_issue",
          params: { severity: "warn", category: "data", summary: "stale candles" },
        }),
      })
    );
  });

  it("proceeds even when commandAccess says command tools are NOT enabled (server owns advisory scope)", async () => {
    const fetchSpy = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ success: true }),
      } as Response)
    );
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      apiPostAdvisory(
        "http://test.local",
        HEADERS,
        "recommend_setup",
        { asset: "ETH", direction: "SHORT", entry: 2500, stop_loss: 2600, target: 2300 },
        {
          timeoutMs: 5000,
          readOnlyMode: false,
          // A read-only-scoped token: apiPost would block this locally with
          // "write:agent"; apiPostAdvisory forwards it and lets the server
          // decide (it enforces write:advisory OR write:agent).
          commandAccess: {
            checked: true,
            commandToolsEnabled: false,
            authPath: "scoped_token",
            scopes: ["read:agent"],
          },
        }
      )
    ).resolves.toEqual({ success: true });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("apiPostAdvisory dry-run interception (BULLSPOT_DRY_RUN=1)", () => {
  const ORIGINAL_DRY_RUN = process.env.BULLSPOT_DRY_RUN;

  beforeEach(() => {
    process.env.BULLSPOT_DRY_RUN = "1";
  });
  afterEach(() => {
    if (ORIGINAL_DRY_RUN === undefined) {
      delete process.env.BULLSPOT_DRY_RUN;
    } else {
      process.env.BULLSPOT_DRY_RUN = ORIGINAL_DRY_RUN;
    }
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("returns a dry-run envelope reflecting only the read-only gate, no network call", async () => {
    vi.resetModules();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { apiPostAdvisory: apiPostAdvisoryFresh } = await import("../src/api.js");

    const result = await apiPostAdvisoryFresh(
      "http://test.local",
      HEADERS,
      "recommend_setup",
      { asset: "BTC", direction: "LONG", entry: 60000, stop_loss: 58000, target: 65000 },
      {
        timeoutMs: 5000,
        readOnlyMode: false,
      }
    );

    expect(result).toMatchObject({
      dry_run: true,
      command: "recommend_setup",
      params: { asset: "BTC", direction: "LONG", entry: 60000, stop_loss: 58000, target: 65000 },
      gate_decisions: {
        read_only_blocked: false,
        // Advisory writes skip the local scope + confirmation gates, so the
        // envelope never flags them.
        scope_blocked: false,
        confirmation_blocked: false,
      },
      api_base_url: "http://test.local",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("flags read_only_blocked in the dry-run envelope when read-only mode is on", async () => {
    vi.resetModules();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { apiPostAdvisory: apiPostAdvisoryFresh } = await import("../src/api.js");

    const result = await apiPostAdvisoryFresh(
      "http://test.local",
      HEADERS,
      "report_issue",
      { severity: "info", category: "system", summary: "hb" },
      {
        timeoutMs: 5000,
        readOnlyMode: true,
      }
    );

    expect(result).toMatchObject({
      dry_run: true,
      gate_decisions: {
        read_only_blocked: true,
        scope_blocked: false,
        confirmation_blocked: false,
      },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("apiPostAdvisory shares the command error taxonomy", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("403 from POST → kind='premium' (server-side scope rejection surfaces cleanly)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 403,
          text: () => Promise.resolve("Insufficient token scope"),
        } as Response)
      )
    );

    await expect(
      apiPostAdvisory(
        "http://test.local",
        HEADERS,
        "recommend_setup",
        { asset: "SOL", direction: "LONG" },
        { timeoutMs: 5000, readOnlyMode: false }
      )
    ).rejects.toMatchObject({ name: "McpApiError", kind: "premium", statusCode: 403 });
  });
});
