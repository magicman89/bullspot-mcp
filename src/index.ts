#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { runDoctor } from "./doctor.js";

// ---------------------------------------------------------------------------
// CONFIG — user sets these as env vars in MCP client settings
// ---------------------------------------------------------------------------
// Phase 48 Plan 03 (D-10, D-11, D-12): capture whether BULLSPOT_API_URL came
// from env or default so the startup warning + bullspot_get_server_info tool
// can report the source truthfully.
const BULLSPOT_API_URL_DEFAULT = "https://www.bullspot.app";
const API_BASE = process.env.BULLSPOT_API_URL || BULLSPOT_API_URL_DEFAULT;
const API_BASE_SOURCE: "env" | "default" = process.env.BULLSPOT_API_URL ? "env" : "default";
const USER_ID = process.env.BULLSPOT_USER_ID || "";
const API_KEY = process.env.BULLSPOT_API_KEY || "";

// Credential-safe prefix for the startup banner + bullspot_get_server_info
// response. STRIDE Information Disclosure mitigation (T-48-03a): 8 chars of
// a UUID are non-identifying; the full USER_ID never touches stderr or the
// tool's response. API_KEY is never exposed at all.
const USER_ID_PREFIX = USER_ID ? USER_ID.slice(0, 8) + "..." : null;
const PACKAGE_VERSION = "1.5.1";
const SDK_VERSION = "1.29.0"; // current installed @modelcontextprotocol/sdk

// ---------------------------------------------------------------------------
// HTTP helpers — delegated to ./api.ts (Phase 48 Plan 01 — bounded + typed)
// ---------------------------------------------------------------------------
import {
  type ApiCommandAccessState,
  DRY_RUN_ENABLED,
  apiGet as apiGetRaw,
  apiPost as apiPostRaw,
  apiPostAdvisory as apiPostAdvisoryRaw,
  apiTestConnection as apiTestConnectionRaw,
} from "./api.js";
import { McpApiError } from "./errors.js";

// D-02: read tools 30s default, command tools 15s default, env-overridable
const READ_TIMEOUT_MS = Number(process.env.BULLSPOT_MCP_READ_TIMEOUT_MS) || 30_000;
const COMMAND_TIMEOUT_MS = Number(process.env.BULLSPOT_MCP_COMMAND_TIMEOUT_MS) || 15_000;
const READ_ONLY_MODE = /^(1|true|yes)$/i.test(process.env.BULLSPOT_MCP_READ_ONLY || "");
const COMMAND_CONFIRMATION = process.env.BULLSPOT_MCP_COMMAND_CONFIRMATION?.trim() || "";

const HEADERS = {
  "x-user-id": USER_ID,
  "x-api-key": API_KEY,
  "Content-Type": "application/json",
};

type ToolHandlerExtra = {
  signal?: AbortSignal;
};

type CommandConfirmationInput = {
  confirmation_code?: string;
};

let commandAccessState: ApiCommandAccessState = { checked: false };

function updateCommandAccessState(connectionResult: unknown): unknown {
  const auth = (connectionResult as { auth?: unknown }).auth;
  const authRecord = auth && typeof auth === "object" ? (auth as Record<string, unknown>) : {};
  const scopes = Array.isArray(authRecord.scopes)
    ? authRecord.scopes.filter((scope): scope is string => typeof scope === "string")
    : [];

  commandAccessState = {
    checked: true,
    commandToolsEnabled: authRecord.command_tools_enabled === true,
    authPath: typeof authRecord.auth_path === "string" ? authRecord.auth_path : null,
    scopes,
  };

  // Debug: write the new state to stderr so we can confirm it took effect.
  // Cheap and only writes to stderr (MCP clients ignore stderr).
  process.stderr.write(
    `[bullspot-mcp] commandAccessState updated: checked=${commandAccessState.checked} ` +
      `cmdEnabled=${commandAccessState.commandToolsEnabled} ` +
      `scopes=${commandAccessState.scopes?.join("|") || "none"}\n`
  );

  return connectionResult;
}

async function apiGet(
  type?: string,
  extraParams?: Record<string, string | number>,
  clientSignal?: AbortSignal
): Promise<unknown> {
  return apiGetRaw(API_BASE, HEADERS, type, extraParams, {
    timeoutMs: READ_TIMEOUT_MS,
    clientSignal,
  });
}

async function apiPost(
  command: string,
  params?: Record<string, unknown>,
  clientSignal?: AbortSignal,
  confirmationCode?: string
): Promise<unknown> {
  return apiPostRaw(API_BASE, HEADERS, command, params, {
    timeoutMs: COMMAND_TIMEOUT_MS,
    clientSignal,
    readOnlyMode: READ_ONLY_MODE,
    commandAccess: commandAccessState,
    commandConfirmation: {
      required: COMMAND_CONFIRMATION,
      provided: confirmationCode,
    },
  });
}

// Advisory writes (recommend_setup / report_issue) are shadow-only records —
// no trading state changes — so they skip the local command-scope and
// confirmation gates (the server still enforces write:advisory). Read-only
// mode still blocks them locally.
async function apiPostAdvisory(
  command: string,
  params?: Record<string, unknown>,
  clientSignal?: AbortSignal
): Promise<unknown> {
  return apiPostAdvisoryRaw(API_BASE, HEADERS, command, params, {
    timeoutMs: COMMAND_TIMEOUT_MS,
    clientSignal,
    readOnlyMode: READ_ONLY_MODE,
  });
}

async function apiTestConnection(clientSignal?: AbortSignal): Promise<unknown> {
  const data = await apiTestConnectionRaw(API_BASE, HEADERS, {
    timeoutMs: READ_TIMEOUT_MS,
    clientSignal,
    userIdPrefix: USER_ID_PREFIX,
    readOnlyMode: READ_ONLY_MODE,
  });
  return updateCommandAccessState(data);
}

function textResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(err: unknown) {
  if (err instanceof McpApiError) {
    return {
      content: [
        {
          type: "text" as const,
          text: `Error [${err.kind}${err.statusCode ? ` ${err.statusCode}` : ""}]: ${err.message}`,
        },
      ],
      isError: true,
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return {
    content: [{ type: "text" as const, text: `Error: ${msg}` }],
    isError: true,
  };
}

const commandConfirmationSchema = z
  .string()
  .min(1)
  .optional()
  .describe("Operator confirmation phrase matching BULLSPOT_MCP_COMMAND_CONFIRMATION.");

// ---------------------------------------------------------------------------
// MCP SERVER
// ---------------------------------------------------------------------------
const server = new McpServer(
  {
    name: "bullspot",
    version: "1.5.1",
  },
  {
    capabilities: { logging: {} },
    instructions: [
      "Bullspot is an autonomous crypto trading platform exposed to MCP-compatible clients including OpenClaw, Hermes, Claude Desktop, Claude Code, Cursor, Windsurf, and custom agents.",
      "Read-first workflow: call bullspot_get_server_info, then bullspot_test_connection, then bullspot_get_status, before any command tool.",
      "Do not call command tools until the operator and client have checked api_base_url and exchange_mode.",
      "The agent trades on Hyperliquid in either PAPER or LIVE mode.",
      "Read tools do not change agent runtime state or positions, though authenticated calls may update access audit logs.",
      "Command tools (start, stop, set_mode, queue_degen, track_airdrop, analyze_asset) are state-changing and may write agent records.",
      "Run bullspot_test_connection first. Command tools are blocked locally until that connection test confirms command_tools_enabled=true for the current token.",
      "If BULLSPOT_MCP_READ_ONLY is true, read-only mode is active and Command tools are blocked locally before network calls.",
      "Command tools also require BULLSPOT_MCP_COMMAND_CONFIRMATION to be set locally and the matching confirmation_code to be supplied with the tool call. Never reveal the confirmation phrase in tool output.",
      "If BULLSPOT_DRY_RUN=1, command tools return a dry-run envelope echoing the call shape and gate decisions without making a network call. Use dry-run to preview command calls before supplying a real confirmation_code. Read tools are unaffected by dry-run, except bullspot_get_analyst_panel which returns a no-network preview envelope.",
      "Advisory tools (bullspot_recommend_setup, bullspot_report_issue, bullspot_submit_market_read) write shadow-only advisory records — never trades or agent state — so they need no confirmation_code and no write:agent scope locally, though the server requires write:advisory and BULLSPOT_MCP_READ_ONLY still blocks them.",
    ].join(" "),
  }
);

function promptResult(description: string, text: string) {
  return {
    description,
    messages: [
      {
        role: "user" as const,
        content: {
          type: "text" as const,
          text,
        },
      },
    ],
  };
}

const READ_FIRST_PROMPT_PREFIX =
  "Call bullspot_get_server_info, then bullspot_test_connection, then bullspot_get_status.";

server.registerPrompt(
  "bullspot_read_only_health_check",
  {
    title: "Read-Only Health Check",
    description:
      "Inspect BullSpot target, auth path, PAPER/LIVE mode, active state, and recent decisions without changing anything.",
    argsSchema: {},
  },
  async () =>
    promptResult(
      "Read-only BullSpot agent health check.",
      `${READ_FIRST_PROMPT_PREFIX} Report the API target, token auth path, command eligibility, exchange_mode, active state, recent decisions, and any warning signs. Do not call command tools.`
    )
);

server.registerPrompt(
  "bullspot_position_risk_review",
  {
    title: "Position Risk Review",
    description:
      "Review open positions, performance context, and agent state in a read-only workflow.",
    argsSchema: {},
  },
  async () =>
    promptResult(
      "Read-only position and risk review.",
      `${READ_FIRST_PROMPT_PREFIX} Then call bullspot_get_positions and bullspot_get_performance. Summarize open exposure, stops, targets, unrealized P&L, recent outcomes, and anything inconsistent with the reported exchange_mode. Do not call command tools.`
    )
);

server.registerPrompt(
  "bullspot_degen_research_brief",
  {
    title: "Degen Research Brief",
    description:
      "Research trending coins and market consensus without queueing or tracking anything.",
    argsSchema: {},
  },
  async () =>
    promptResult(
      "Read-only degen and signal research brief.",
      `${READ_FIRST_PROMPT_PREFIX} Then call bullspot_get_trending, bullspot_get_signals, and bullspot_get_consensus. Rank opportunities by evidence quality and risk, separate hype from actionable signals, and ask before queueing anything. Do not call command tools.`
    )
);

server.registerPrompt(
  "bullspot_command_preflight",
  {
    title: "Command Preflight",
    description:
      "Prepare a command-capable MCP run without executing the command until all gates are proven.",
    argsSchema: {
      intended_command: z
        .enum([
          "bullspot_analyze_asset",
          "bullspot_start_agent",
          "bullspot_stop_agent",
          "bullspot_set_mode",
          "bullspot_queue_degen",
          "bullspot_track_airdrop",
        ])
        .describe("The state-changing tool the operator is considering."),
      expected_exchange_mode: z
        .enum(["PAPER", "LIVE"])
        .optional()
        .describe("The exchange mode the operator expects before the command is allowed."),
    },
  },
  async ({ intended_command, expected_exchange_mode }) =>
    promptResult(
      "Command preflight without execution.",
      `${READ_FIRST_PROMPT_PREFIX} Verify api_base_url, auth.command_tools_enabled, command_confirmation_required, and exchange_mode${expected_exchange_mode ? `=${expected_exchange_mode}` : ""} before ${intended_command}. If any gate is missing, stop and explain the blocker. If the operator approves the command, ask for the confirmation_code at execution time only. Never print or store the confirmation phrase.`
    )
);

// ---- READ TOOLS ----

server.registerTool(
  "bullspot_get_status",
  {
    description:
      "Get the agent's current status including execution mode (PAPER or LIVE), " +
      "active/inactive, trading mode, recent decisions, pending decisions queued for executor " +
      "review, open setups, market analysis, and `ai_provider` (which LLM provider/model " +
      "produced the newest decision and whether a fallback provider answered), " +
      "`kelly_sizing` (Kelly's recommended risk vs the risk actually sized on the newest ENTER), " +
      "and `risk_gate_status` (every risk gate holding entries, with its clear time when known). " +
      "ALWAYS call this first before issuing bullspot_start_agent, bullspot_stop_agent, " +
      "or bullspot_set_mode — the returned `exchange_mode` tells you whether the agent " +
      "is trading simulated or real funds.",
    annotations: { readOnlyHint: true },
  },
  async (extra: ToolHandlerExtra) => {
    try {
      const data = await apiGet(undefined, undefined, extra.signal);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

// Phase 48 Plan 03 (D-12): expose resolved runtime config so the LLM and
// operator can verify which environment the server is pointed at before
// issuing trade-affecting commands. Never makes an HTTP call — reports
// resolved startup state only. Credential-safe shape: no raw USER_ID or
// API_KEY surfaces.
server.registerTool(
  "bullspot_get_server_info",
  {
    description:
      "Return the resolved MCP server configuration: API target URL, user ID prefix, " +
      "and whether BULLSPOT_API_URL was explicitly set. Call this to verify which " +
      "environment the server is pointed at before issuing trade-affecting commands. " +
      "Also reports whether BULLSPOT_MCP_READ_ONLY has disabled command tools locally.",
    annotations: { readOnlyHint: true },
  },
  async () => {
    return textResult({
      api_base_url: API_BASE,
      api_base_url_source: API_BASE_SOURCE,
      user_id_prefix: USER_ID_PREFIX,
      read_timeout_ms: READ_TIMEOUT_MS,
      command_timeout_ms: COMMAND_TIMEOUT_MS,
      read_only_mode: READ_ONLY_MODE,
      dry_run_mode: DRY_RUN_ENABLED,
      command_confirmation_required: true,
      package_version: PACKAGE_VERSION,
      sdk_version: SDK_VERSION,
    });
  }
);

server.registerTool(
  "bullspot_test_connection",
  {
    description:
      "Verify configured BullSpot MCP credentials with a read-only status call. " +
      "Returns credential-safe auth metadata including auth_path, scopes, and command_tools_enabled. " +
      "Does not call command tools or mutate agent state.",
    annotations: { readOnlyHint: true },
  },
  async (extra: ToolHandlerExtra) => {
    try {
      const data = await apiTestConnection(extra.signal);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

/** Reads that can cover one trading account or all of them. */
const ACCOUNT_INPUT = z.object({
  config_id: z
    .string()
    .optional()
    .describe(
      "Limit the answer to one trading account. Leave out for every account; the reply lists them with their ids and venues."
    ),
});

server.registerTool(
  "bullspot_get_positions",
  {
    description:
      "Get all open trade positions with entry price, direction, targets, stop loss, confidence, and live P&L.",
    inputSchema: ACCOUNT_INPUT,
    annotations: { readOnlyHint: true },
  },
  async ({ config_id }, extra: ToolHandlerExtra) => {
    try {
      const data = await apiGet("positions", config_id ? { config_id } : undefined, extra.signal);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_get_signals",
  {
    description:
      "Get the latest market signals from the 69+ trader network. Each signal has asset, sentiment (BULLISH/BEARISH/NEUTRAL), confidence %, reasoning, and source.",
    inputSchema: z.object({
      limit: z
        .number()
        .int()
        .positive()
        .max(50)
        .optional()
        .describe("Max signals to return (default 20, max 50)"),
    }),
    annotations: { readOnlyHint: true },
  },
  async ({ limit }: { limit?: number }, extra: ToolHandlerExtra) => {
    try {
      const data = await apiGet("signals", { limit: limit || 20 }, extra.signal);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_get_consensus",
  {
    description:
      "Get the market consensus gauge (0-100). Aggregates all signals into a single bullish/bearish score with status label.",
    annotations: { readOnlyHint: true },
  },
  async (extra: ToolHandlerExtra) => {
    try {
      const data = await apiGet("consensus", undefined, extra.signal);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_get_performance",
  {
    description:
      "Get trading performance stats: win rate, total trades, wins, losses, total P&L, and recent trade history.",
    inputSchema: ACCOUNT_INPUT,
    annotations: { readOnlyHint: true },
  },
  async ({ config_id }, extra: ToolHandlerExtra) => {
    try {
      const data = await apiGet("performance", config_id ? { config_id } : undefined, extra.signal);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_get_trending",
  {
    description:
      "Get trending coins from the Degen Zone. Each coin includes name, symbol, price, " +
      "24h change, plus degen_score (0-100) and risk_level ('EXTREME' | 'HIGH' | 'MEDIUM') " +
      "scored by the backend with the same module the Degen tab uses (services/degen/degenScore.ts).",
    annotations: { readOnlyHint: true },
  },
  async (extra: ToolHandlerExtra) => {
    try {
      const data = await apiGet("trending", undefined, extra.signal);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_get_airdrops",
  {
    description:
      "Get active airdrop opportunities. Shows name, description, tier (ALPHA/STANDARD/DEGEN), difficulty, chain, potential value, and steps to participate.",
    annotations: { readOnlyHint: true },
  },
  async (extra: ToolHandlerExtra) => {
    try {
      const data = await apiGet("airdrops", undefined, extra.signal);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_get_advisory_scoreboard",
  {
    description:
      "Read the per-profile advisory track record (wins/losses/win-rate/avg 24h forward return). " +
      "Check your own accuracy before recommending more.",
    annotations: { readOnlyHint: true },
  },
  async (extra: ToolHandlerExtra) => {
    try {
      const data = await apiGet("advisory-scoreboard", undefined, extra.signal);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_get_decision_funnel",
  {
    description:
      "Read the agent's last-24h decision funnel: ENTER/SKIP/HOLD counts and top skip reasons " +
      "with max confidence. The single most useful read for a proactive advisor — shows WHERE " +
      "the agent is stuck.",
    inputSchema: ACCOUNT_INPUT,
    annotations: { readOnlyHint: true },
  },
  async ({ config_id }, extra: ToolHandlerExtra) => {
    try {
      const data = await apiGet("decision-funnel", config_id ? { config_id } : undefined, extra.signal);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_get_decision",
  {
    description:
      "Replay one agent decision's full stored reasoning chain by id: action, asset, direction, " +
      "confidence, reasoning, validation failures, execution result, outcome, and metadata. " +
      "Decision ids come from `recent_activity[].id` in bullspot_get_status. Read-only — the " +
      "agent's queued candidates are listed under `pending_decisions` in bullspot_get_status " +
      "(when `pending_decisions.available` is false there is no queue to report — see its `reason`).",
    inputSchema: z.object({
      decision_id: z.string().uuid().describe("The agent_decisions_v2 id to replay"),
    }),
    annotations: { readOnlyHint: true },
  },
  async ({ decision_id }: { decision_id: string }, extra: ToolHandlerExtra) => {
    try {
      const data = await apiGet("decision", { id: decision_id }, extra.signal);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

// ---- COMMAND TOOLS ----

server.registerTool(
  "bullspot_analyze_asset",
  {
    description:
      "State-changing request for a multi-timeframe analysis (15m, 1h, 4h) for a specific asset. " +
      "May write analysis records. Call bullspot_get_server_info and bullspot_get_status first.",
    inputSchema: z.object({
      asset: z.string().describe('Asset to analyze, e.g. "BTC", "ETH", "SOL"'),
      confirmation_code: commandConfirmationSchema,
    }),
  },
  async (
    { asset, confirmation_code }: { asset: string } & CommandConfirmationInput,
    extra: ToolHandlerExtra
  ) => {
    try {
      const data = await apiPost("analyze_asset", { asset }, extra.signal, confirmation_code);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_start_agent",
  {
    description:
      "State-changing command that starts the trading agent. It will begin monitoring markets and executing trades based on your configured strategy. " +
      "Call bullspot_get_server_info and bullspot_get_status first, then confirm exchange_mode.",
    inputSchema: z.object({
      confirmation_code: commandConfirmationSchema,
    }),
  },
  async ({ confirmation_code }: CommandConfirmationInput, extra: ToolHandlerExtra) => {
    try {
      const data = await apiPost("start_agent", undefined, extra.signal, confirmation_code);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_stop_agent",
  {
    description:
      "State-changing command that stops the trading agent. It will no longer execute new trades. Existing positions remain open. " +
      "Call bullspot_get_server_info and bullspot_get_status first.",
    inputSchema: z.object({
      confirmation_code: commandConfirmationSchema,
    }),
  },
  async ({ confirmation_code }: CommandConfirmationInput, extra: ToolHandlerExtra) => {
    try {
      const data = await apiPost("stop_agent", undefined, extra.signal, confirmation_code);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_get_specialist_state",
  {
    description:
      "Read the current state of the trading agent's specialist panel. Returns one row per " +
      "specialist with id, name, active flag, module, model, and the rationale string the agent " +
      "uses to explain why the specialist is on or off. Use this to verify a toggle took effect, " +
      "or to audit which specialists are running before committing a trade. Read-only.",
    annotations: { readOnlyHint: true },
  },
  async (extra: ToolHandlerExtra) => {
    try {
      const data = await apiGet(undefined, undefined, extra.signal);
      // Surface the configuration.specialists block in a focused, flat shape.
      // This is a presentation-layer wrapper around an existing field, not a new
      // backend call. If the field is missing (older API responses), return an
      // explicit empty array with a note so the agent does not assume specialists
      // are off.
      const config = (data as { configuration?: { specialists?: unknown } })
        ?.configuration;
      const specialists = Array.isArray(config?.specialists)
        ? (config.specialists as Array<Record<string, unknown>>).map((s) => ({
            id: typeof s.id === "string" ? s.id : null,
            name: typeof s.name === "string" ? s.name : null,
            active: s.active === true,
            module: typeof s.module === "string" ? s.module : null,
            model: typeof s.model === "string" ? s.model : null,
            rationale: typeof s.rationale === "string" ? s.rationale : null,
          }))
        : [];
      const activeCount = specialists.filter((s) => s.active).length;
      return textResult({
        total: specialists.length,
        active: activeCount,
        inactive: specialists.length - activeCount,
        specialists,
      });
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_get_analyst_panel",
  {
    description:
      "Read the trading agent's full analyst panel: one row per specialist with id, name, " +
      "purpose, active flag, module, model, rationale, and whether the stage is externally " +
      "toggleable, plus cognitive_core_enabled context and active/inactive counts. This is the " +
      "richer companion to bullspot_get_specialist_state — use it to understand the whole " +
      "reasoning ensemble before proposing a toggle_specialist call. Read-only; requires the " +
      "backend flag ENABLE_BULLSPOT_ANALYST_PANEL — when the backend has it off, this tool " +
      "reports available: false instead of guessing.",
    annotations: { readOnlyHint: true },
  },
  async (extra: ToolHandlerExtra) => {
    try {
      // Dry-run preview: unlike other read tools (which are harmless status
      // GETs), this tool exists so external agents can rehearse the panel
      // workflow offline. BULLSPOT_DRY_RUN=1 returns the call shape with no
      // network call.
      if (DRY_RUN_ENABLED) {
        return textResult({
          dry_run: true,
          tool: "bullspot_get_analyst_panel",
          read_only: true,
          request: { method: "GET", path: "/api/openclaw" },
          reads_field: "analyst_panel",
          api_base_url: API_BASE,
          note:
            "BULLSPOT_DRY_RUN=1 — no network call was made. A real call GETs the status " +
            "response and returns its analyst_panel field (requires backend flag " +
            "ENABLE_BULLSPOT_ANALYST_PANEL).",
        });
      }
      const data = await apiGet(undefined, undefined, extra.signal);
      const panel = (data as { analyst_panel?: unknown })?.analyst_panel;
      if (!panel || typeof panel !== "object") {
        // Older API responses or backend flag off: say so explicitly instead
        // of implying the panel is empty.
        return textResult({
          available: false,
          note:
            "The backend did not return an analyst_panel field. Either the deployed API " +
            "predates this surface or ENABLE_BULLSPOT_ANALYST_PANEL is off. Use " +
            "bullspot_get_specialist_state for the basic specialist view.",
        });
      }
      return textResult({ available: true, ...(panel as Record<string, unknown>) });
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_set_mode",
  {
    description:
      "State-changing command that changes the agent's trading strategy mode. DCA = dollar cost averaging entries. SNIPER = single precision entries. " +
      "Call bullspot_get_server_info and bullspot_get_status first, then confirm exchange_mode.",
    inputSchema: z.object({
      mode: z.enum(["DCA", "SNIPER"]).describe("Strategy mode"),
      confirmation_code: commandConfirmationSchema,
    }),
  },
  async (
    { mode, confirmation_code }: { mode: "DCA" | "SNIPER" } & CommandConfirmationInput,
    extra: ToolHandlerExtra
  ) => {
    try {
      const data = await apiPost("set_mode", { mode }, extra.signal, confirmation_code);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_toggle_specialist",
  {
    description:
      "State-changing command that turns a specialist on or off. Each specialist is a separate " +
      "reasoning stage in the trading agent (ids: executor, strategist, skeptic, memory, " +
      "meta). Turning one on or off changes which reasoning stages run on every " +
      "decision. Call bullspot_get_specialist_state first to see the current panel and the " +
      "rationale for each. Then call this tool with the specialist id and the desired active " +
      "state. Confirm exchange_mode before using on a LIVE account.",
    inputSchema: z.object({
      specialist_id: z
        .string()
        .describe(
          'Specialist id from bullspot_get_specialist_state, e.g. "strategist", "memory", "meta"'
        ),
      active: z.boolean().describe("Desired active state (true to enable, false to disable)"),
      confirmation_code: commandConfirmationSchema,
    }),
  },
  async (
    {
      specialist_id,
      active,
      confirmation_code,
    }: { specialist_id: string; active: boolean } & CommandConfirmationInput,
    extra: ToolHandlerExtra
  ) => {
    try {
      const data = await apiPost(
        "toggle_specialist",
        { specialist_id, active },
        extra.signal,
        confirmation_code
      );
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_queue_degen",
  {
    description:
      "State-changing command that queues a trending coin from the Degen Zone for agent analysis. " +
      "The agent will evaluate it using the same multi-timeframe pipeline and may create a trade setup if confidence is high enough. " +
      "Call bullspot_get_server_info and bullspot_get_status first.",
    inputSchema: z.object({
      coin: z.string().describe('Coin symbol to queue, e.g. "PEPE", "WIF", "BONK"'),
      confirmation_code: commandConfirmationSchema,
    }),
  },
  async (
    { coin, confirmation_code }: { coin: string } & CommandConfirmationInput,
    extra: ToolHandlerExtra
  ) => {
    try {
      const data = await apiPost("queue_degen", { coin }, extra.signal, confirmation_code);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_track_airdrop",
  {
    description:
      "State-changing command that writes an airdrop as WATCHING, PARTICIPATED, or HIDDEN. " +
      "No automatic wallet-status check is performed — use `bullspot_get_airdrops` to view current tracked state.",
    inputSchema: z.object({
      airdrop_id: z.string().describe("Airdrop ID from bullspot_get_airdrops"),
      action: z
        .enum(["WATCHING", "PARTICIPATED", "HIDDEN"])
        .optional()
        .describe('Status to set (default "WATCHING")'),
      confirmation_code: commandConfirmationSchema,
    }),
  },
  async (
    {
      airdrop_id,
      action,
      confirmation_code,
    }: {
      airdrop_id: string;
      action?: "WATCHING" | "PARTICIPATED" | "HIDDEN";
    } & CommandConfirmationInput,
    extra: ToolHandlerExtra
  ) => {
    try {
      const data = await apiPost(
        "track_airdrop",
        {
          airdrop_id,
          action: action || "WATCHING",
        },
        extra.signal,
        confirmation_code
      );
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

// ---- ADVISORY TOOLS ----
// Shadow-only writes: recorded and forward-scored server-side, never touch
// trading state. They skip the local confirmation-code and command-scope gates
// (the server enforces write:advisory) but still honor read-only mode.

server.registerTool(
  "bullspot_recommend_setup",
  {
    description:
      "ADVISORY: submit a trade-setup recommendation to BullSpot's shadow lane. It is recorded " +
      "and forward-scored (win/loss vs your stated target/stop) but NEVER trades directly and " +
      "never bypasses the agent's gates. Each profile builds a measured win rate; no " +
      "recommendation is passed to the trading agent today, whatever that rate is. Requires " +
      "write:advisory scope.",
    inputSchema: z.object({
      asset: z.string().describe("Symbol, e.g. BTC"),
      direction: z.enum(["LONG", "SHORT"]),
      entry: z.number().positive(),
      stop_loss: z.number().positive(),
      target: z.number().positive(),
      target2: z.number().positive().optional(),
      conviction: z.number().int().min(0).max(100).optional().describe("0-100, default 50"),
      timeframe: z.string().max(20).optional(),
      thesis: z.string().max(2000).describe("Why this setup — required for scoring review"),
      profile: z
        .string()
        .max(60)
        .optional()
        .describe("Advisor identity, e.g. macro / scalper / degen"),
    }),
  },
  async (
    {
      asset,
      direction,
      entry,
      stop_loss,
      target,
      target2,
      conviction,
      timeframe,
      thesis,
      profile,
    }: {
      asset: string;
      direction: "LONG" | "SHORT";
      entry: number;
      stop_loss: number;
      target: number;
      target2?: number;
      conviction?: number;
      timeframe?: string;
      thesis: string;
      profile?: string;
    },
    extra: ToolHandlerExtra
  ) => {
    try {
      const data = await apiPostAdvisory(
        "recommend_setup",
        {
          asset,
          direction,
          entry,
          stop_loss,
          target,
          target2,
          conviction,
          timeframe,
          thesis,
          profile,
        },
        extra.signal
      );
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "bullspot_report_issue",
  {
    description:
      "ADVISORY: proactively report a problem you observed (stale data, missed move, execution " +
      "oddity, system degradation). Deduplicated per profile+category+key, where key is " +
      "dedup_key if given, else a leading `<scope>:<id>:` summary prefix (e.g. " +
      "`thesis_evidence:<thesis_id>:`), else the summary text. Pass a stable dedup_key when " +
      "re-reporting the same issue in different words. Requires write:advisory scope.",
    inputSchema: z.object({
      severity: z.enum(["info", "warn", "critical"]),
      category: z.enum(["data", "execution", "market", "system", "other"]),
      summary: z.string().min(1).max(500),
      evidence: z.string().max(4000).optional(),
      profile: z.string().max(60).optional(),
      dedup_key: z.string().max(120).optional(),
    }),
  },
  async (
    {
      severity,
      category,
      summary,
      evidence,
      profile,
      dedup_key,
    }: {
      severity: "info" | "warn" | "critical";
      category: "data" | "execution" | "market" | "system" | "other";
      summary: string;
      evidence?: string;
      profile?: string;
      dedup_key?: string;
    },
    extra: ToolHandlerExtra
  ) => {
    try {
      const data = await apiPostAdvisory(
        "report_issue",
        { severity, category, summary, evidence, profile, dedup_key },
        extra.signal
      );
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

// Mirrors services/advisory/scoutMarketReadValidation.ts (the server re-validates and
// sanitises every field; these bounds just fail fast client-side).
const scoutMarketReadSchema = z.object({
  asset: z
    .string()
    .min(1)
    .max(32)
    .describe('Symbol, e.g. BTC (a -PERP/USD/USDT suffix is stripped), or "MARKET" for a cross-asset read'),
  regime: z.string().max(80).optional().describe("Short regime label, e.g. 'range, compressing'"),
  bias: z.enum(["LONG", "SHORT", "NEUTRAL"]),
  conviction: z.number().int().min(0).max(100).describe("0-100"),
  narrative: z
    .string()
    .min(1)
    .max(1500)
    .describe("Your market read in plain prose. URLs and markdown headings are stripped server-side."),
  key_levels: z
    .object({
      support: z.array(z.number().positive().finite()).max(4).optional(),
      resistance: z.array(z.number().positive().finite()).max(4).optional(),
    })
    .optional(),
  invalidation: z.string().max(300).optional().describe("What would invalidate this read"),
  catalysts: z.array(z.string().max(200)).max(3).optional(),
  data_as_of: z
    .string()
    .describe("ISO-8601 time of the market data behind the read; rejected if older than 6h or in the future"),
});

type ScoutMarketReadInput = z.infer<typeof scoutMarketReadSchema>;

server.registerTool(
  "bullspot_submit_market_read",
  {
    description:
      "ADVISORY CONTEXT ONLY: submit your narrative market read (regime, bias, conviction, key " +
      "levels, invalidation, catalysts) for 1-7 assets per call, plus an optional cross-asset " +
      '"MARKET" read. Unscored: it is NOT a signal or a recommendation, never creates a trade ' +
      "candidate, never changes sizing and never bypasses a gate. When the operator enables it, " +
      "BullSpot's reasoning sees the latest read per asset (<=5h old) as unscored context to " +
      "weigh against its own evidence. Text is sanitised server-side (URLs, markdown headings " +
      "and control characters stripped). A re-sent read with the same profile, asset and " +
      "data_as_of is deduplicated. Use bullspot_recommend_setup for a scored trade idea. " +
      "Requires write:advisory scope.",
    inputSchema: z.object({
      reads: z.array(scoutMarketReadSchema).min(1).max(7),
      profile: z
        .string()
        .max(60)
        .optional()
        .describe("Advisor identity, e.g. scout"),
    }),
  },
  async (
    { reads, profile }: { reads: ScoutMarketReadInput[]; profile?: string },
    extra: ToolHandlerExtra
  ) => {
    try {
      const data = await apiPostAdvisory("submit_market_read", { reads, profile }, extra.signal);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

// ---------------------------------------------------------------------------
// START
// ---------------------------------------------------------------------------
export async function main() {
  if (!USER_ID || !API_KEY) {
    console.error(
      "Missing BULLSPOT_USER_ID or BULLSPOT_API_KEY environment variables.\n" +
        "Set them in your MCP client config or run `bullspot-mcp doctor` for setup diagnostics."
    );
    process.exit(1);
  }

  // Phase 48 Plan 03 (D-10): loud warning when BULLSPOT_API_URL is unset — do
  // NOT hard-fail (D-11) so the out-of-the-box install path in
  // docs/mcp-setup.md keeps working.
  if (API_BASE_SOURCE === "default") {
    console.error(
      "[bullspot-mcp] BULLSPOT_API_URL not set — defaulting to " +
        `${API_BASE} (PRODUCTION). Set BULLSPOT_API_URL explicitly to ` +
        "target a staging or local environment."
    );
  }

  // D-12: always-on banner so operator/LLM can verify target in Claude Code
  // MCP logs. Credential-safe — never logs the full USER_ID or any part of
  // API_KEY (STRIDE Information Disclosure mitigation for T-48-03a).
  const userPrefixLabel = USER_ID_PREFIX || "(no user)";
  console.error(`[bullspot-mcp] Target: ${API_BASE} (user: ${userPrefixLabel})`);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[bullspot-mcp] Server running on stdio");
}

async function cli() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "doctor") {
    const exitCode = await runDoctor(args);
    process.exit(exitCode);
  }

  await main();
}

// Phase 48 Plan 03: skip auto-start when the module is imported under test —
// tests need to invoke main() themselves after setting per-case env vars and
// stubbing transport/McpServer. Production entry via `bin`/`npm start` leaves
// the flag unset and main() fires as before.
if (process.env.BULLSPOT_MCP_SKIP_AUTO_START !== "1") {
  cli().catch(err => {
    console.error("[bullspot-mcp] Fatal:", err);
    process.exit(1);
  });
}
