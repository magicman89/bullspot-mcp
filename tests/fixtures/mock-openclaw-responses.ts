// Canonical mock responses for mcp-server parity tests.
// Shape must stay in sync with what api/openclaw.ts actually returns.
//
// Phase 48 Plan 02 (D-06): adds exchange_mode at top-level AND inside
// configuration so the LLM has a safety-critical signal before issuing
// bullspot_start_agent / bullspot_stop_agent / bullspot_set_mode.
// Plans 48-03 (server_info) and 48-04 (trending enrichment) extend this
// file with additional exports; do not collapse or restructure existing
// exports when appending.

export const STATUS_RESPONSE = {
  status: "online" as const,
  mode: "UNIFIED",
  active: true,
  exchange_mode: "LIVE" as "PAPER" | "LIVE", // D-06 top-level
  auth: {
    auth_path: "scoped_token" as "scoped_token" | "legacy_webhook_secret",
    token_id: "token-id",
    scopes: ["read:agent", "write:agent"] as Array<"read:agent" | "write:agent">,
    read_tools_enabled: true,
    command_tools_enabled: true,
  },
  last_updated: "2026-04-18T12:00:00.000Z",
  recent_activity: [] as unknown[],
  pending_decisions: null as unknown,
  ai_provider: null as unknown,
  kelly_sizing: null as unknown,
  risk_gate_status: null as unknown,
  active_setups: [] as unknown[],
  market_analysis: [] as unknown[],
  configuration: {
    risk_level: "moderate",
    intelligence: "high",
    exchange: "hyperliquid",
    exchange_mode: "LIVE" as "PAPER" | "LIVE", // D-06 back-compat placement
    specialists: [
      { id: "executor", name: "Execution Lead", active: true, module: "AgentBrain", model: "MiniMax-M3", rationale: "Fallback single-brain execution path." },
      { id: "strategist", name: "Strategist", active: false, module: "AgentPlanner", model: "MiniMax-M3", rationale: "Daily planning is enabled for this agent." },
      { id: "skeptic", name: "Skeptic", active: true, module: "devilsAdvocate", model: "DETERMINISTIC", rationale: "deterministic structural validation runs before trade execution." },
      { id: "memory", name: "Archivist", active: false, module: "AgentMemory / AgentLearning", model: "MiniMax-M3", rationale: "Memory or learning features are enabled." },
      { id: "meta", name: "Meta-Critic", active: false, module: "CognitiveAgentBrain meta-cognition", model: "MiniMax-M3", rationale: "Meta-cognition or counterfactual reasoning is enabled." },
    ],
  },
};

export const STATUS_RESPONSE_PAPER = {
  ...STATUS_RESPONSE,
  exchange_mode: "PAPER" as const,
  configuration: {
    ...STATUS_RESPONSE.configuration,
    exchange_mode: "PAPER" as const,
  },
};

// STATUS_RESPONSE_EMPTY_SPECIALISTS is the legacy/edge-case shape where
// configuration.specialists is missing or empty. Tools must handle this
// without crashing (the toggle test asserts this).
export const STATUS_RESPONSE_EMPTY_SPECIALISTS = {
  ...STATUS_RESPONSE,
  configuration: {
    ...STATUS_RESPONSE.configuration,
    specialists: [] as unknown[],
  },
};

// Plan D will extend this with TRENDING_RESPONSE (degen_score + risk_level per coin).

// ---------------------------------------------------------------------------
// Phase 48 Plan 03 (D-12): bullspot_get_server_info resolved-runtime-config
// shape. Matches the fields the tool is required to return so tests can
// assert byte-identity against a strict zod schema. `user_id_prefix` uses the
// XXXXXXXX... pattern (8-char prefix + '...') — STRIDE Information Disclosure
// mitigation for T-48-03a.
// ---------------------------------------------------------------------------
export const SERVER_INFO = {
  api_base_url: "https://www.bullspot.app",
  api_base_url_source: "default" as "env" | "default",
  user_id_prefix: "abcdef01...",
  read_timeout_ms: 30_000,
  command_timeout_ms: 15_000,
  read_only_mode: false,
  command_confirmation_required: true,
  package_version: "1.5.1",
  sdk_version: "1.29.0",
};

// ---------------------------------------------------------------------------
// Phase 48 Plan 04 (D-14): /api/openclaw?type=trending enriched response.
// Each coin carries degen_score (0-100) + risk_level ('EXTREME' | 'HIGH' |
// 'MEDIUM') computed inline per services/degenService.ts:108-140 (byte-
// identical math; cache intentionally not ported — Pitfall 5, serverless
// can't hold it). Blacklisted symbols (BTC/ETH/USDT/…) and coins with
// market_cap_rank <= 50 are filtered out before enrichment so the response
// matches the subset the human-visible Degen Zone already sees.
// ---------------------------------------------------------------------------
export const TRENDING_RESPONSE = {
  trending: [
    {
      symbol: "PEPE",
      market_cap_rank: 600,
      data: {
        price_change_percentage_24h: { usd: 55 },
        market_cap: "$1,000,000",
        total_volume: "$1,500,000",
      },
      degen_score: 95,
      risk_level: "EXTREME" as "EXTREME" | "HIGH" | "MEDIUM",
    },
    {
      symbol: "ARB",
      market_cap_rank: 300,
      data: {
        price_change_percentage_24h: { usd: 25 },
        market_cap: "$500,000,000",
        total_volume: "$60,000,000",
      },
      degen_score: 60,
      risk_level: "HIGH" as "EXTREME" | "HIGH" | "MEDIUM",
    },
  ],
};

// ---------------------------------------------------------------------------
// Companion Plan 2026-06-30 — /api/openclaw POST { command: "toggle_specialist" }
// success response. This is the Bullbot-side handler the MCP command tool
// bullspot_toggle_specialist targets. The `specialists` array here MUST share
// the exact shape of STATUS_RESPONSE.configuration.specialists (same six-field
// rows) so a get_specialist_state read-back agrees with the toggle write —
// toolParity asserts that agreement. This fixture models toggling the
// strategist ON: strategist.active flips true, the rest keep the baseline.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Companion Plan 2026-07-02 — analyst-panel read surface. When the backend flag
// ENABLE_BULLSPOT_ANALYST_PANEL is on, the STATUS response carries a top-level
// `analyst_panel` field derived by getBullbotAnalystPanel (bullbotCouncil.ts):
// the same five specialist rows as configuration.specialists PLUS `purpose` and
// `toggleable` per row, and ensemble-level context. The MCP read tool
// bullspot_get_analyst_panel returns this field verbatim (plus available: true).
// ---------------------------------------------------------------------------
export const ANALYST_PANEL = {
  cognitive_core_enabled: true,
  total: 5,
  active: 2,
  inactive: 3,
  summary: "Execution Lead (AgentBrain), Skeptic (devilsAdvocate)",
  specialists: [
    { id: "executor", name: "Execution Lead", purpose: "Turns market context into concrete trade decisions and order plans.", active: true, module: "AgentBrain", model: "MiniMax-M3", rationale: "Fallback single-brain execution path.", toggleable: false },
    { id: "strategist", name: "Strategist", purpose: "Builds the daily plan, regime posture, and contingency map.", active: false, module: "AgentPlanner", model: "MiniMax-M3", rationale: "Daily planning is disabled in config.", toggleable: true },
    { id: "skeptic", name: "Skeptic", purpose: "Attempts to veto weak trades before any execution path proceeds.", active: true, module: "devilsAdvocate", model: "DETERMINISTIC", rationale: "deterministic structural validation runs before trade execution.", toggleable: false },
    { id: "memory", name: "Archivist", purpose: "Stores experiences, recalls patterns, and calibrates confidence from history.", active: false, module: "AgentMemory / AgentLearning", model: "MiniMax-M3", rationale: "Memory-driven learning is disabled in config.", toggleable: true },
    { id: "meta", name: "Meta-Critic", purpose: "Checks for bias, irrationality, and fragile assumptions before approval.", active: false, module: "CognitiveAgentBrain meta-cognition", model: "MiniMax-M3", rationale: "Higher-order reflection is disabled in config.", toggleable: true },
  ],
};

export const STATUS_RESPONSE_WITH_ANALYST_PANEL = {
  ...STATUS_RESPONSE,
  analyst_panel: ANALYST_PANEL,
};

export const TOGGLE_SPECIALIST_RESPONSE = {
  success: true as const,
  message: "Specialist strategist set to active",
  specialist: {
    id: "strategist",
    name: "Strategist",
    active: true,
    module: "AgentPlanner",
    model: "MiniMax-M3",
    rationale: "Daily planning is enabled for this agent.",
  },
  specialists: [
    { id: "executor", name: "Execution Lead", active: true, module: "AgentBrain", model: "MiniMax-M3", rationale: "Fallback single-brain execution path." },
    { id: "strategist", name: "Strategist", active: true, module: "AgentPlanner", model: "MiniMax-M3", rationale: "Daily planning is enabled for this agent." },
    { id: "skeptic", name: "Skeptic", active: true, module: "devilsAdvocate", model: "DETERMINISTIC", rationale: "deterministic structural validation runs before trade execution." },
    { id: "memory", name: "Archivist", active: false, module: "AgentMemory / AgentLearning", model: "MiniMax-M3", rationale: "Memory-driven learning is disabled in config." },
    { id: "meta", name: "Meta-Critic", active: false, module: "CognitiveAgentBrain meta-cognition", model: "MiniMax-M3", rationale: "Higher-order reflection is disabled in config." },
  ],
  note: 'Set enable_daily_planning = true for specialist "strategist".',
};
