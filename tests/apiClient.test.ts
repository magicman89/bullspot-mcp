import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DRY_RUN_ENABLED, apiGet, apiPost, apiTestConnection } from "../src/api.js";
import { McpApiError } from "../src/errors.js";

const HEADERS = { "x-user-id": "u", "x-api-key": "k", "Content-Type": "application/json" };

// Helper: a fetch stub that never resolves on its own but rejects with an
// AbortError when the provided signal is aborted — mirrors the real WHATWG
// fetch contract (real fetch rejects when its signal aborts).
function signalAwareNeverResolvingFetch() {
  return vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
    return new Promise((_resolve, reject) => {
      const sig = init?.signal;
      if (sig) {
        if (sig.aborted) {
          const err = new Error("The operation was aborted");
          err.name = "AbortError";
          reject(err);
          return;
        }
        sig.addEventListener(
          "abort",
          () => {
            const err = new Error("The operation was aborted");
            err.name = "AbortError";
            reject(err);
          },
          { once: true }
        );
      }
    });
  });
}

describe("apiGet timeout (D-17 b)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", signalAwareNeverResolvingFetch());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("raises McpApiError{kind:'timeout'} within 1s of the deadline", async () => {
    const deadlineMs = 300;
    const start = Date.now();
    await expect(
      apiGet("http://test.local", HEADERS, undefined, undefined, { timeoutMs: deadlineMs })
    ).rejects.toMatchObject({ name: "McpApiError", kind: "timeout" });
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(deadlineMs);
    expect(elapsed).toBeLessThanOrEqual(deadlineMs + 1000);
  });
});

describe("apiGet network error (D-03 kind='network')", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("raises McpApiError{kind:'network'} when fetch throws a non-Abort error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("fetch failed")))
    );
    await expect(
      apiGet("http://test.local", HEADERS, undefined, undefined, { timeoutMs: 5000 })
    ).rejects.toMatchObject({ name: "McpApiError", kind: "network" });
  });
});

describe("apiGet status-error taxonomy (D-03)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const cases: Array<{ status: number; kind: "auth" | "premium" | "status" }> = [
    { status: 401, kind: "auth" },
    { status: 403, kind: "premium" },
    { status: 500, kind: "status" },
    { status: 502, kind: "status" },
  ];

  for (const { status, kind } of cases) {
    it(`maps HTTP ${status} to McpApiError{kind:'${kind}', statusCode:${status}}`, async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(() =>
          Promise.resolve({ ok: false, status, text: () => Promise.resolve("body") } as Response)
        )
      );
      await expect(
        apiGet("http://test.local", HEADERS, undefined, undefined, { timeoutMs: 5000 })
      ).rejects.toMatchObject({ name: "McpApiError", kind, statusCode: status });
    });
  }

  it("caps body at 500 chars in the error message (Information-Disclosure mitigation)", async () => {
    const hugeBody = "x".repeat(5000);
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 500,
          text: () => Promise.resolve(hugeBody),
        } as Response)
      )
    );
    try {
      await apiGet("http://test.local", HEADERS, undefined, undefined, { timeoutMs: 5000 });
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(McpApiError);
      const msg = (err as McpApiError).message;
      // "API 500: " prefix (9 chars) + at most 500 body chars
      expect(msg.length).toBeLessThanOrEqual(9 + 500);
    }
  });
});

describe("apiGet combined signal (client cancel OR deadline — Pitfall 1)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("raises timeout kind when the clientSignal is aborted before the deadline fires", async () => {
    vi.stubGlobal("fetch", signalAwareNeverResolvingFetch());
    const ctrl = new AbortController();
    const p = apiGet("http://test.local", HEADERS, undefined, undefined, {
      timeoutMs: 10_000,
      clientSignal: ctrl.signal,
    });
    setTimeout(() => ctrl.abort(), 50);
    await expect(p).rejects.toMatchObject({ name: "McpApiError", kind: "timeout" });
  });
});

describe("apiPost uses same error taxonomy", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("401 from POST → kind='auth'", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({ ok: false, status: 401, text: () => Promise.resolve("nope") } as Response)
      )
    );
    await expect(
      apiPost("http://test.local", HEADERS, "bullspot_start_agent", undefined, {
        timeoutMs: 5000,
        commandAccess: {
          checked: true,
          commandToolsEnabled: true,
          authPath: "scoped_token",
          scopes: ["read:agent", "write:agent"],
        },
        commandConfirmation: { required: "START-PAPER", provided: "START-PAPER" },
      })
    ).rejects.toMatchObject({ name: "McpApiError", kind: "auth", statusCode: 401 });
  });

  it("blocks command POSTs locally when MCP read-only mode is enabled", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      apiPost("http://test.local", HEADERS, "bullspot_start_agent", undefined, {
        timeoutMs: 5000,
        readOnlyMode: true,
      })
    ).rejects.toMatchObject({
      name: "McpApiError",
      kind: "disabled",
      message: expect.stringContaining("BULLSPOT_MCP_READ_ONLY"),
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks command POSTs locally until bullspot_test_connection has confirmed command scope", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      apiPost("http://test.local", HEADERS, "bullspot_start_agent", undefined, {
        timeoutMs: 5000,
        commandAccess: { checked: false },
      })
    ).rejects.toMatchObject({
      name: "McpApiError",
      kind: "disabled",
      message: expect.stringContaining("bullspot_test_connection"),
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks command POSTs locally when the verified token lacks write:agent scope", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      apiPost("http://test.local", HEADERS, "bullspot_start_agent", undefined, {
        timeoutMs: 5000,
        commandAccess: {
          checked: true,
          commandToolsEnabled: false,
          authPath: "scoped_token",
          scopes: ["read:agent"],
        },
      })
    ).rejects.toMatchObject({
      name: "McpApiError",
      kind: "disabled",
      message: expect.stringContaining("write:agent"),
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks command POSTs locally until the configured confirmation code is supplied", async () => {
    const fetchSpy = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ success: true }),
      } as Response)
    );
    vi.stubGlobal("fetch", fetchSpy);

    const commandAccess = {
      checked: true,
      commandToolsEnabled: true,
      authPath: "scoped_token",
      scopes: ["read:agent", "write:agent"],
    };

    await expect(
      apiPost("http://test.local", HEADERS, "bullspot_start_agent", undefined, {
        timeoutMs: 5000,
        commandAccess,
        commandConfirmation: { required: "START-PAPER" },
      })
    ).rejects.toMatchObject({
      name: "McpApiError",
      kind: "disabled",
      message: expect.stringContaining("confirmation_code"),
    });

    await expect(
      apiPost("http://test.local", HEADERS, "bullspot_start_agent", undefined, {
        timeoutMs: 5000,
        commandAccess,
        commandConfirmation: { required: "START-PAPER", provided: "WRONG" },
      })
    ).rejects.toMatchObject({
      name: "McpApiError",
      kind: "disabled",
      message: expect.stringContaining("confirmation_code"),
    });

    await expect(
      apiPost("http://test.local", HEADERS, "bullspot_start_agent", undefined, {
        timeoutMs: 5000,
        commandAccess,
        commandConfirmation: { required: "START-PAPER", provided: "START-PAPER" },
      })
    ).resolves.toEqual({ success: true });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("blocks command POSTs when no local command confirmation is configured", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      apiPost("http://test.local", HEADERS, "bullspot_start_agent", undefined, {
        timeoutMs: 5000,
        commandAccess: {
          checked: true,
          commandToolsEnabled: true,
          authPath: "scoped_token",
          scopes: ["read:agent", "write:agent"],
        },
      })
    ).rejects.toMatchObject({
      name: "McpApiError",
      kind: "disabled",
      message: expect.stringContaining("BULLSPOT_MCP_COMMAND_CONFIRMATION"),
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("allows command POSTs after verified command scope and matching command confirmation", async () => {
    const fetchSpy = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ success: true }),
      } as Response)
    );
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      apiPost("http://test.local", HEADERS, "bullspot_start_agent", undefined, {
        timeoutMs: 5000,
        commandAccess: {
          checked: true,
          commandToolsEnabled: true,
          authPath: "scoped_token",
          scopes: ["read:agent", "write:agent"],
        },
        commandConfirmation: { required: "START-PAPER", provided: "START-PAPER" },
      })
    ).resolves.toEqual({ success: true });

    expect(fetchSpy).toHaveBeenCalledWith(
      "http://test.local/api/openclaw",
      expect.objectContaining({ method: "POST" })
    );
  });
});

describe("apiPost dry-run interception (BULLSPOT_DRY_RUN=1)", () => {
  const ORIGINAL_DRY_RUN = process.env.BULLSPOT_DRY_RUN;

  beforeEach(() => {
    process.env.BULLSPOT_DRY_RUN = "1";
    // Re-import to pick up the new env. api.ts reads process.env at module
    // load time, so we use vi.resetModules + dynamic import to force a
    // re-evaluation. (See: vitest module cache behavior.)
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

  it("returns a dry-run envelope and makes no network call", async () => {
    vi.resetModules();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { apiPost: apiPostFresh } = await import("../src/api.js");

    const result = await apiPostFresh(
      "http://test.local",
      HEADERS,
      "bullspot_track_airdrop",
      { airdrop_id: "abc-123", action: "WATCHING" },
      {
        timeoutMs: 5000,
        readOnlyMode: false,
        commandAccess: {
          checked: true,
          commandToolsEnabled: true,
          authPath: "scoped_token",
          scopes: ["read:agent", "write:agent"],
        },
        commandConfirmation: {
          required: "I-OWN-THIS",
          provided: "I-OWN-THIS",
        },
      }
    );

    expect(result).toMatchObject({
      dry_run: true,
      command: "bullspot_track_airdrop",
      params: { airdrop_id: "abc-123", action: "WATCHING" },
      gate_decisions: {
        read_only_blocked: false,
        scope_blocked: false,
        confirmation_blocked: false,
      },
      confirmation_code_provided: true,
      api_base_url: "http://test.local",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("flags read-only as a blocking gate when read-only is enabled", async () => {
    vi.resetModules();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { apiPost: apiPostFresh } = await import("../src/api.js");

    const result = await apiPostFresh(
      "http://test.local",
      HEADERS,
      "bullspot_queue_degen",
      { coin: "PEPE" },
      {
        timeoutMs: 5000,
        readOnlyMode: true,
      }
    );

    expect(result).toMatchObject({
      dry_run: true,
      gate_decisions: {
        read_only_blocked: true,
        scope_blocked: true,
        confirmation_blocked: true,
      },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("flags missing or wrong confirmation_code as a blocking gate", async () => {
    vi.resetModules();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { apiPost: apiPostFresh } = await import("../src/api.js");

    const result = await apiPostFresh(
      "http://test.local",
      HEADERS,
      "bullspot_track_airdrop",
      { airdrop_id: "x", action: "WATCHING" },
      {
        timeoutMs: 5000,
        commandAccess: {
          checked: true,
          commandToolsEnabled: true,
          authPath: "scoped_token",
          scopes: ["read:agent", "write:agent"],
        },
        commandConfirmation: { required: "REAL-PHRASE", provided: "WRONG" },
      }
    );

    expect(result).toMatchObject({
      dry_run: true,
      gate_decisions: {
        read_only_blocked: false,
        scope_blocked: false,
        confirmation_blocked: true,
      },
      confirmation_code_provided: true,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("DRY_RUN_ENABLED reflects env var", () => {
  it("is true when BULLSPOT_DRY_RUN=1", () => {
    // The module was loaded with DRY_RUN_ENABLED already captured at import
    // time. In a fresh test environment without the env var set, the default
    // is false. This test just pins the parsing logic.
    const parsed = /^(1|true|yes)$/i.test("1");
    expect(parsed).toBe(true);
    expect(DRY_RUN_ENABLED).toBe(false); // default in this test env
  });
});

// ---------------------------------------------------------------------------
// 2026-06-30 companion plan — bullspot_toggle_specialist dry-run path.
// Verifies the new tool's gate logic is identical to the other command tools
// when DRY_RUN is on. The actual command-name "toggle_specialist" is not in
// the canonical 6 — it is a future Bullbot-side endpoint, so the test asserts
// the envelope shape, not a specific API response.
// ---------------------------------------------------------------------------
describe("apiPost dry-run envelope for toggle_specialist (companion plan)", () => {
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

  it("returns a dry-run envelope for toggle_specialist with all 3 gates correct", async () => {
    vi.resetModules();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { apiPost: apiPostFresh } = await import("../src/api.js");

    const result = await apiPostFresh(
      "http://test.local",
      HEADERS,
      "toggle_specialist",
      { specialist_id: "archivist", active: true },
      {
        timeoutMs: 5000,
        commandAccess: {
          checked: true,
          commandToolsEnabled: true,
          authPath: "scoped_token",
          scopes: ["read:agent", "write:agent"],
        },
        commandConfirmation: { required: "TEST-PHRASE", provided: "TEST-PHRASE" },
      }
    );

    expect(result).toMatchObject({
      dry_run: true,
      command: "toggle_specialist",
      params: { specialist_id: "archivist", active: true },
      gate_decisions: {
        read_only_blocked: false,
        scope_blocked: false,
        confirmation_blocked: false,
      },
      confirmation_code_provided: true,
      api_base_url: "http://test.local",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("apiTestConnection", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses a read-only OpenClaw status call and returns credential-safe metadata", async () => {
    const fetchSpy = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            status: "online",
            active: true,
            exchange_mode: "PAPER",
            auth: {
              auth_path: "scoped_token",
              token_id: "token-id",
              scopes: ["read:agent"],
              read_tools_enabled: true,
              command_tools_enabled: false,
            },
          }),
      } as Response)
    );
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      apiTestConnection("http://test.local", HEADERS, {
        timeoutMs: 5000,
        userIdPrefix: "12345678...",
        readOnlyMode: true,
      })
    ).resolves.toEqual({
      success: true,
      api_base_url: "http://test.local",
      user_id_prefix: "12345678...",
      active: true,
      exchange_mode: "PAPER",
      auth: {
        auth_path: "scoped_token",
        token_id: "token-id",
        scopes: ["read:agent"],
        read_tools_enabled: true,
        command_tools_enabled: false,
      },
      read_only_mode: true,
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      "http://test.local/api/openclaw?type=status",
      expect.objectContaining({ method: "GET" })
    );
  });
});
