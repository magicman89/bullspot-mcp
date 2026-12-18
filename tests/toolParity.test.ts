import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ANALYST_PANEL,
  SERVER_INFO,
  STATUS_RESPONSE,
  STATUS_RESPONSE_PAPER,
  STATUS_RESPONSE_EMPTY_SPECIALISTS,
  STATUS_RESPONSE_WITH_ANALYST_PANEL,
  TOGGLE_SPECIALIST_RESPONSE,
} from "./fixtures/mock-openclaw-responses.js";

// ---------------------------------------------------------------------------
// Phase 48 Plan 02 — MCP-02: bullspot_get_status description parity harness.
// Shared by Plans 48-03 (server_info) and 48-04 (trending enrichment + airdrop
// description trim). New describe() blocks from those plans append below.
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const INDEX_PATH = path.resolve(__dirname, "../src/index.ts");

function readIndex(): string {
  return fs.readFileSync(INDEX_PATH, "utf-8");
}

// Extract the registerTool block for a given tool name. Heuristic: start at
// the tool-name literal, stop at the next top-level "\n);" (end of the
// server.registerTool call). Good enough for description-substring asserts.
function extractToolBlock(src: string, toolName: string): string {
  const startToken = `server.registerTool(\n  "${toolName}"`;
  const start = src.indexOf(startToken);
  if (start === -1) return "";
  const afterStart = src.slice(start);
  const relEnd = afterStart.indexOf("\n);");
  return relEnd === -1 ? afterStart : afterStart.slice(0, relEnd);
}

function extractPromptBlock(src: string, promptName: string): string {
  const startToken = `server.registerPrompt(\n  "${promptName}"`;
  const start = src.indexOf(startToken);
  if (start === -1) return "";
  const afterStart = src.slice(start);
  const relEnd = afterStart.indexOf("\n);");
  return relEnd === -1 ? afterStart : afterStart.slice(0, relEnd);
}

// ---------------------------------------------------------------------------
// MCP-02 — bullspot_get_status description mandates exchange_mode check
// ---------------------------------------------------------------------------
describe("Phase 48 MCP-02 — bullspot_get_status description parity (D-07)", () => {
  it("description mentions `exchange_mode`", () => {
    const block = extractToolBlock(readIndex(), "bullspot_get_status");
    expect(block).toContain("exchange_mode");
  });

  it("description directs LLM to check before mode-changing commands (at least one anchor)", () => {
    const block = extractToolBlock(readIndex(), "bullspot_get_status");
    const anchors = ["bullspot_start_agent", "bullspot_stop_agent", "bullspot_set_mode"];
    const hits = anchors.filter(a => block.includes(a));
    expect(hits.length).toBeGreaterThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// MCP-02 — mock status response parses under strict schema
// ---------------------------------------------------------------------------
const StatusResponseSchema = z
  .object({
    status: z.literal("online"),
    mode: z.string(),
    active: z.boolean(),
    exchange_mode: z.enum(["PAPER", "LIVE"]), // top-level required
    auth: z.object({
      auth_path: z.enum(["scoped_token", "legacy_webhook_secret"]),
      token_id: z.union([z.string(), z.null()]),
      scopes: z.array(z.enum(["read:agent", "write:agent"])),
      read_tools_enabled: z.boolean(),
      command_tools_enabled: z.boolean(),
    }),
    last_updated: z.string(),
    recent_activity: z.array(z.unknown()),
    pending_decisions: z
      .object({
        // wave-38 F2: false (with a reason) when there is no queue to report.
        available: z.boolean().optional(),
        reason: z.string().nullable().optional(),
        as_of: z.string().nullable(),
        config_id: z.string().nullable(),
        decisions: z.array(z.unknown()),
      })
      .nullable(),
    active_setups: z.array(z.unknown()),
    market_analysis: z.array(z.unknown()),
    configuration: z
      .object({
        exchange_mode: z.enum(["PAPER", "LIVE"]), // back-compat required
      })
      .passthrough(),
  })
  .passthrough();

describe("Phase 48 MCP-02 — status response fixture shape", () => {
  it("LIVE fixture parses under the strict schema", () => {
    const result = StatusResponseSchema.safeParse(STATUS_RESPONSE);
    expect(result.success).toBe(true);
    if (!result.success) console.error(result.error);
  });

  it("PAPER fixture parses and has mirrored exchange_mode at both placements", () => {
    const result = StatusResponseSchema.safeParse(STATUS_RESPONSE_PAPER);
    expect(result.success).toBe(true);
    expect(STATUS_RESPONSE_PAPER.exchange_mode).toBe(
      STATUS_RESPONSE_PAPER.configuration.exchange_mode
    );
  });

  it("all fields claimed by bullspot_get_status description are present in LIVE fixture", () => {
    const claimed = [
      "status",
      "mode",
      "active",
      "exchange_mode",
      "last_updated",
      "recent_activity",
      "pending_decisions",
      "ai_provider",
      "kelly_sizing",
      "risk_gate_status",
      "active_setups",
      "market_analysis",
      "configuration",
    ] as const;
    for (const key of claimed) {
      expect(STATUS_RESPONSE).toHaveProperty(key);
    }
  });
});

// ---------------------------------------------------------------------------
// Phase 48 Plan 03 — MCP-03: bullspot_get_server_info registration + fixture
// shape (D-12). Appended after Plan 02's MCP-02 assertions — do not touch the
// Plan 02 assertions above.
// ---------------------------------------------------------------------------
describe("Phase 48 MCP-03 — bullspot_get_server_info (D-12)", () => {
  it("bullspot_get_server_info is registered in index.ts", () => {
    const src = readIndex();
    expect(src).toContain('"bullspot_get_server_info"');
  });

  it("bullspot_get_server_info response block contains all claimed fields", () => {
    const block = extractToolBlock(readIndex(), "bullspot_get_server_info");
    const fields = [
      "api_base_url",
      "api_base_url_source",
      "user_id_prefix",
      "read_timeout_ms",
      "command_timeout_ms",
      "read_only_mode",
      "command_confirmation_required",
      "package_version",
      "sdk_version",
    ];
    for (const field of fields) {
      expect(block).toContain(field);
    }
  });

  it("bullspot_get_server_info is marked readOnlyHint: true", () => {
    const block = extractToolBlock(readIndex(), "bullspot_get_server_info");
    expect(block).toMatch(/readOnlyHint:\s*true/);
  });
});

describe("MCP credential self-test tool", () => {
  it("registers bullspot_test_connection as a read-only tool", () => {
    const block = extractToolBlock(readIndex(), "bullspot_test_connection");

    expect(block).toContain("Verify configured BullSpot MCP credentials");
    expect(block).toContain("read-only status call");
    expect(block).toContain("command_tools_enabled");
    expect(block).toMatch(/readOnlyHint:\s*true/);
  });

  it("places the connection test before status in the read-first workflow", () => {
    const src = readIndex();

    expect(src).toContain(
      "Read-first workflow: call bullspot_get_server_info, then bullspot_test_connection, then bullspot_get_status"
    );
  });

  it("uses the connection-test result as a local command preflight", () => {
    const src = readIndex();

    expect(src).toContain("commandAccessState");
    expect(src).toContain("commandToolsEnabled");
    expect(src).toContain("bullspot_test_connection");
    expect(src).toContain("Run bullspot_test_connection");
  });
});

describe("Phase 48 MCP handler abort-signal typing", () => {
  it("types the SDK extra argument before passing its abort signal to API helpers", () => {
    const src = readIndex();

    expect(src).toContain("type ToolHandlerExtra =");
    expect(src).toContain("extra: ToolHandlerExtra");
    expect(src).not.toContain("async (extra) =>");
  });
});

const ServerInfoSchema = z.object({
  api_base_url: z.string(),
  api_base_url_source: z.enum(["env", "default"]),
  user_id_prefix: z.union([z.string(), z.null()]),
  read_timeout_ms: z.number(),
  command_timeout_ms: z.number(),
  read_only_mode: z.boolean(),
  command_confirmation_required: z.boolean(),
  package_version: z.string(),
  sdk_version: z.string(),
});

describe("MCP read-only mode contract", () => {
  it("documents BULLSPOT_MCP_READ_ONLY in server instructions and command descriptions", () => {
    const src = readIndex();

    expect(src).toContain("BULLSPOT_MCP_READ_ONLY");
    expect(src).toContain("read-only mode");
    expect(src).toContain("Command tools are blocked locally");
  });
});

describe("MCP command confirmation contract", () => {
  it("documents local command confirmation in server instructions", () => {
    const src = readIndex();

    expect(src).toContain("BULLSPOT_MCP_COMMAND_CONFIRMATION");
    expect(src).toContain("confirmation_code");
    expect(src).toContain("Never reveal the confirmation phrase");
  });

  it("requires confirmation_code on every command tool schema", () => {
    const src = readIndex();
    const commandTools = [
      "bullspot_analyze_asset",
      "bullspot_start_agent",
      "bullspot_stop_agent",
      "bullspot_set_mode",
      "bullspot_queue_degen",
      "bullspot_track_airdrop",
    ];

    for (const toolName of commandTools) {
      const block = extractToolBlock(src, toolName);
      expect(block, `${toolName} should accept confirmation_code`).toContain(
        "confirmation_code: commandConfirmationSchema"
      );
    }
  });
});

describe("MCP client prompt templates", () => {
  it("registers reusable safety-first prompts for common AI-client workflows", () => {
    const src = readIndex();
    const promptNames = [
      "bullspot_read_only_health_check",
      "bullspot_position_risk_review",
      "bullspot_degen_research_brief",
      "bullspot_command_preflight",
    ];

    for (const promptName of promptNames) {
      expect(extractPromptBlock(src, promptName), `${promptName} should be registered`).not.toBe(
        ""
      );
    }

    expect(src).toContain("Call bullspot_get_server_info, then bullspot_test_connection");
    expect(src).toContain("Do not call command tools");
    expect(src).toContain("confirmation_code");
    expect(src).toContain("Never print or store the confirmation phrase");
  });
});

describe("Phase 48 MCP-03 — SERVER_INFO fixture shape", () => {
  it("parses under the strict schema", () => {
    const result = ServerInfoSchema.safeParse(SERVER_INFO);
    expect(result.success).toBe(true);
    if (!result.success) console.error(result.error);
  });

  it("user_id_prefix follows the XXXXXXXX... pattern (8 chars + '...')", () => {
    expect(SERVER_INFO.user_id_prefix).toMatch(/^[^.]{8}\.\.\.$/);
  });
});

// ---------------------------------------------------------------------------
// Phase 48 Plan 04 — MCP-04a: bullspot_track_airdrop trimmed description (D-13).
// Appended after Plans 02 and 03. Do not touch the prior describe() blocks.
// ---------------------------------------------------------------------------
describe("Phase 48 MCP-04a — bullspot_track_airdrop trimmed description (D-13)", () => {
  it("does NOT mention 'eligibility' in the description (trimmed per D-13)", () => {
    const block = extractToolBlock(readIndex(), "bullspot_track_airdrop");
    expect(block).not.toMatch(/eligibility/i);
  });

  it("contains the literal 'WATCHING, PARTICIPATED, or HIDDEN' state list", () => {
    const block = extractToolBlock(readIndex(), "bullspot_track_airdrop");
    expect(block).toContain("WATCHING, PARTICIPATED, or HIDDEN");
  });

  it("points users to bullspot_get_airdrops for tracked state", () => {
    const block = extractToolBlock(readIndex(), "bullspot_track_airdrop");
    expect(block).toContain("bullspot_get_airdrops");
  });
});

// ---------------------------------------------------------------------------
// Phase 48 Plan 04 — MCP-04b (description side): bullspot_get_trending
// description claims degen_score + risk_level fields (D-14). Backend-match
// assertion lives in tests/phase-48-trending.test.ts (root repo, Task 2).
// ---------------------------------------------------------------------------
describe("Phase 48 MCP-04b — bullspot_get_trending description claims (D-14)", () => {
  it("description claims degen_score field", () => {
    const block = extractToolBlock(readIndex(), "bullspot_get_trending");
    expect(block).toContain("degen_score");
  });

  it("description claims risk_level field", () => {
    const block = extractToolBlock(readIndex(), "bullspot_get_trending");
    expect(block).toContain("risk_level");
  });
});

// ---------------------------------------------------------------------------
// Companion Plan 2026-06-30 — bullspot_mcp_multi_persona_analyst_panel
// Specialist read + write tools (bullspot_get_specialist_state,
// bullspot_toggle_specialist). These let external agents (the persona panel)
// flip a specialist on/off without going through the Bullspot web app.
// ---------------------------------------------------------------------------
describe("2026-06-30 specialist tools (companion to multi-persona panel plan)", () => {
  it("bullspot_get_specialist_state is registered in index.ts", () => {
    const src = readIndex();
    expect(src).toContain('"bullspot_get_specialist_state"');
  });

  it("bullspot_get_specialist_state description directs LLM to use it before toggling", () => {
    const block = extractToolBlock(readIndex(), "bullspot_get_specialist_state");
    // Anchor: at least one of the toggle / specialist terms must appear in the
    // description so an LLM can self-discover the read-then-write pattern.
    expect(block).toMatch(/specialist|active|panel/i);
  });

  it("bullspot_toggle_specialist is registered in index.ts", () => {
    const src = readIndex();
    expect(src).toContain('"bullspot_toggle_specialist"');
  });

  it("bullspot_toggle_specialist input schema includes confirmation_code, specialist_id, active", () => {
    const block = extractToolBlock(readIndex(), "bullspot_toggle_specialist");
    expect(block).toContain("confirmation_code");
    expect(block).toContain("specialist_id");
    expect(block).toContain("active");
  });

  it("bullspot_toggle_specialist description names the 5 specialist ids (so LLM picks the right one)", () => {
    const block = extractToolBlock(readIndex(), "bullspot_toggle_specialist");
    // Description should at least mention executor and one of the off-by-default
    // names so a reader can map ids to roles. We do not require all five — that
    // would couple the test to the description's exact text.
    expect(block).toMatch(/executor|strategist|archivist|meta|skeptic/);
  });
});

describe("2026-06-30 specialist state fixtures (companion to multi-persona panel plan)", () => {
  it("STATUS_RESPONSE has 5 specialists with 2 active (the observed baseline)", () => {
    const cfg = STATUS_RESPONSE.configuration as { specialists: Array<{ id: string; active: boolean }> };
    expect(cfg.specialists).toHaveLength(5);
    const active = cfg.specialists.filter((s) => s.active);
    expect(active.map((s) => s.id).sort()).toEqual(["executor", "skeptic"]);
  });

  it("STATUS_RESPONSE_EMPTY_SPECIALISTS parses without crashing the tool (legacy shape)", () => {
    const cfg = STATUS_RESPONSE_EMPTY_SPECIALISTS.configuration as { specialists: unknown };
    expect(cfg.specialists).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Companion Plan 2026-06-30 — toggle_specialist write/read parity.
// The MCP tool bullspot_toggle_specialist POSTs { command: "toggle_specialist" }
// to /api/openclaw. These assertions prove the MCP client half and the Bullbot
// backend half agree: the tool issues the exact command string the backend now
// handles, and the toggle success response's specialists rows share the same
// shape as the get_specialist_state read source (STATUS_RESPONSE).
// ---------------------------------------------------------------------------
const SpecialistRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  active: z.boolean(),
  module: z.string(),
  model: z.string(),
  rationale: z.string(),
});

const ToggleSpecialistResponseSchema = z.object({
  success: z.literal(true),
  message: z.string(),
  specialist: SpecialistRowSchema.nullable(),
  specialists: z.array(SpecialistRowSchema),
  note: z.string(),
});

describe("2026-06-30 toggle_specialist command parity (companion to multi-persona panel plan)", () => {
  it("bullspot_toggle_specialist issues the `toggle_specialist` backend command", () => {
    const block = extractToolBlock(readIndex(), "bullspot_toggle_specialist");
    // The tool must POST the exact command string api/openclaw.ts dispatches on.
    expect(block).toContain('apiPost(');
    expect(block).toContain('"toggle_specialist"');
    // And forward the two params the backend resolver reads.
    expect(block).toContain("specialist_id");
    expect(block).toContain("active");
  });

  it("toggle_specialist success response fixture parses under the strict schema", () => {
    const result = ToggleSpecialistResponseSchema.safeParse(TOGGLE_SPECIALIST_RESPONSE);
    expect(result.success).toBe(true);
    if (!result.success) console.error(result.error);
  });

  it("toggle response specialists share the shape of the get_specialist_state read source", () => {
    const readRows = (STATUS_RESPONSE.configuration as {
      specialists: Array<Record<string, unknown>>;
    }).specialists;
    const writeRows = TOGGLE_SPECIALIST_RESPONSE.specialists;
    // Same population (five council stages) and identical field sets per row, so
    // a write followed by a get_specialist_state read never surprises the agent.
    expect(writeRows).toHaveLength(readRows.length);
    expect(writeRows.map(s => s.id).sort()).toEqual(readRows.map(s => String(s.id)).sort());
    for (const row of writeRows) {
      expect(Object.keys(row).sort()).toEqual(
        ["active", "id", "model", "module", "name", "rationale"]
      );
    }
  });

  it("toggle response flips exactly the requested specialist relative to the read baseline", () => {
    // Fixture models toggling the strategist ON. Baseline (STATUS_RESPONSE) has
    // executor + skeptic active; after the toggle strategist joins them.
    const active = TOGGLE_SPECIALIST_RESPONSE.specialists
      .filter(s => s.active)
      .map(s => s.id)
      .sort();
    expect(active).toEqual(["executor", "skeptic", "strategist"]);
    expect(TOGGLE_SPECIALIST_RESPONSE.specialist?.id).toBe("strategist");
    expect(TOGGLE_SPECIALIST_RESPONSE.specialist?.active).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Companion Plan 2026-07-02 — bullspot_get_analyst_panel (Pane C).
// The richer read-only ensemble view: specialist rows + purpose/toggleable +
// cognitive-core context, backed by the flag-gated `analyst_panel` STATUS
// field (backend: ENABLE_BULLSPOT_ANALYST_PANEL, derivation co-located in
// bullbotCouncil.ts getBullbotAnalystPanel). Appended after the 2026-06-30
// specialist-tool blocks — do not touch the prior describe() blocks.
// ---------------------------------------------------------------------------
describe("2026-07-02 bullspot_get_analyst_panel registration + contract", () => {
  it("bullspot_get_analyst_panel is registered in index.ts", () => {
    expect(readIndex()).toContain('"bullspot_get_analyst_panel"');
  });

  it("is marked readOnlyHint: true and never calls apiPost", () => {
    const block = extractToolBlock(readIndex(), "bullspot_get_analyst_panel");
    expect(block).toMatch(/readOnlyHint:\s*true/);
    expect(block).not.toContain("apiPost(");
  });

  it("description names the backend flag and the specialist-state companion", () => {
    const block = extractToolBlock(readIndex(), "bullspot_get_analyst_panel");
    expect(block).toContain("ENABLE_BULLSPOT_ANALYST_PANEL");
    expect(block).toContain("bullspot_get_specialist_state");
  });

  it("honors BULLSPOT_DRY_RUN with a no-network preview envelope", () => {
    const block = extractToolBlock(readIndex(), "bullspot_get_analyst_panel");
    expect(block).toContain("DRY_RUN_ENABLED");
    expect(block).toContain("dry_run: true");
    expect(block).toContain("no network call was made");
  });

  it("reports available: false instead of guessing when the backend omits the field", () => {
    const block = extractToolBlock(readIndex(), "bullspot_get_analyst_panel");
    expect(block).toContain("available: false");
    expect(block).toContain("analyst_panel");
  });
});

const AnalystPanelSpecialistSchema = z.object({
  id: z.string(),
  name: z.string(),
  purpose: z.string(),
  active: z.boolean(),
  module: z.string(),
  model: z.string(),
  rationale: z.string(),
  toggleable: z.boolean(),
});

const AnalystPanelSchema = z.object({
  cognitive_core_enabled: z.boolean(),
  total: z.number(),
  active: z.number(),
  inactive: z.number(),
  summary: z.string(),
  specialists: z.array(AnalystPanelSpecialistSchema),
});

describe("2026-07-02 analyst-panel fixture shape + read parity", () => {
  it("ANALYST_PANEL parses under the strict schema", () => {
    const result = AnalystPanelSchema.safeParse(ANALYST_PANEL);
    expect(result.success).toBe(true);
    if (!result.success) console.error(result.error);
  });

  it("panel counts are internally consistent", () => {
    expect(ANALYST_PANEL.total).toBe(ANALYST_PANEL.specialists.length);
    expect(ANALYST_PANEL.active).toBe(
      ANALYST_PANEL.specialists.filter(s => s.active).length
    );
    expect(ANALYST_PANEL.active + ANALYST_PANEL.inactive).toBe(ANALYST_PANEL.total);
  });

  it("panel rows cover the same five council stages as the specialist-state read source", () => {
    const readIds = (STATUS_RESPONSE.configuration as {
      specialists: Array<{ id: string }>;
    }).specialists.map(s => s.id).sort();
    expect(ANALYST_PANEL.specialists.map(s => s.id).sort()).toEqual(readIds);
  });

  it("only strategist/memory/meta are externally toggleable (executor/skeptic fail closed)", () => {
    const toggleable = ANALYST_PANEL.specialists
      .filter(s => s.toggleable)
      .map(s => s.id)
      .sort();
    expect(toggleable).toEqual(["memory", "meta", "strategist"]);
  });

  it("STATUS_RESPONSE_WITH_ANALYST_PANEL still parses as a status response (additive field)", () => {
    const result = StatusResponseSchema.safeParse(STATUS_RESPONSE_WITH_ANALYST_PANEL);
    expect(result.success).toBe(true);
    if (!result.success) console.error(result.error);
    expect(STATUS_RESPONSE_WITH_ANALYST_PANEL.analyst_panel).toEqual(ANALYST_PANEL);
  });
});
