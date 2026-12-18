import { apiTestConnection, type ApiConnectionTestResult } from "./api.js";
import { McpApiError } from "./errors.js";

const BULLSPOT_API_URL_DEFAULT = "https://www.bullspot.app";
const DEFAULT_READ_TIMEOUT_MS = 30_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;

type Env = Readonly<Record<string, string | undefined>>;

export interface DoctorCheck {
  id: string;
  ok: boolean;
  severity: "info" | "warning" | "error";
  message: string;
}

export interface DoctorReport {
  ok: boolean;
  api_base_url: string;
  api_base_url_source: "env" | "default";
  user_id_prefix: string | null;
  api_key_present: boolean;
  read_only_mode: boolean;
  command_confirmation_configured: boolean;
  command_tools_policy: "blocked_by_read_only" | "requires_connection_preflight";
  read_timeout_ms: number;
  command_timeout_ms: number;
  checks: DoctorCheck[];
  next_steps: string[];
  connection?: ApiConnectionTestResult | DoctorConnectionFailure;
}

export interface DoctorConnectionFailure {
  success: false;
  error: {
    kind: string;
    message: string;
    status_code?: number;
  };
}

export interface DoctorRuntime {
  env?: Env;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  testConnection?: (env: Env) => Promise<ApiConnectionTestResult>;
}

function isReadOnly(value: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(value || "");
}

function userPrefix(userId: string | undefined): string | null {
  return userId ? `${userId.slice(0, 8)}...` : null;
}

function parseTimeout(value: string | undefined, fallback: number): { value: number; ok: boolean } {
  if (!value) return { value: fallback, ok: true };
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return { value: fallback, ok: false };
  return { value: parsed, ok: true };
}

export function buildDoctorReport(env: Env = process.env): DoctorReport {
  const apiBase = env.BULLSPOT_API_URL || BULLSPOT_API_URL_DEFAULT;
  const apiBaseSource: "env" | "default" = env.BULLSPOT_API_URL ? "env" : "default";
  const userId = env.BULLSPOT_USER_ID || "";
  const apiKey = env.BULLSPOT_API_KEY || "";
  // A 1Password `op://…` reference passed through without `op run` reached /api/openclaw
  // as the literal user id and failed every call.
  const userIdUnresolved = /^(op:|\$\{|<)/.test(userId.trim());
  const readOnlyMode = isReadOnly(env.BULLSPOT_MCP_READ_ONLY);
  const commandConfirmationConfigured = Boolean(env.BULLSPOT_MCP_COMMAND_CONFIRMATION?.trim());
  const readTimeout = parseTimeout(env.BULLSPOT_MCP_READ_TIMEOUT_MS, DEFAULT_READ_TIMEOUT_MS);
  const commandTimeout = parseTimeout(
    env.BULLSPOT_MCP_COMMAND_TIMEOUT_MS,
    DEFAULT_COMMAND_TIMEOUT_MS
  );

  const checks: DoctorCheck[] = [
    {
      id: "api_base_url",
      ok: true,
      severity: apiBaseSource === "env" ? "info" : "warning",
      message:
        apiBaseSource === "env"
          ? "BULLSPOT_API_URL is explicitly set."
          : "BULLSPOT_API_URL is unset; default target is production.",
    },
    {
      id: "user_id",
      ok: userId.length > 0 && !userIdUnresolved,
      severity: userId && !userIdUnresolved ? "info" : "error",
      message: !userId
        ? "BULLSPOT_USER_ID is missing."
        : userIdUnresolved
          ? "BULLSPOT_USER_ID is an unresolved secret reference (op://, ${…} or <…>); the API rejects it."
          : "BULLSPOT_USER_ID is present.",
    },
    {
      id: "api_key",
      ok: apiKey.length > 0,
      severity: apiKey ? "info" : "error",
      message: apiKey ? "BULLSPOT_API_KEY is present." : "BULLSPOT_API_KEY is missing.",
    },
    {
      id: "read_only_mode",
      ok: true,
      severity: readOnlyMode ? "info" : "warning",
      message: readOnlyMode
        ? "BULLSPOT_MCP_READ_ONLY is enabled; command tools are locally blocked."
        : "BULLSPOT_MCP_READ_ONLY is not enabled; command tools require connection preflight.",
    },
    {
      id: "command_confirmation",
      ok: readOnlyMode || commandConfirmationConfigured,
      severity: readOnlyMode || commandConfirmationConfigured ? "info" : "error",
      message: readOnlyMode
        ? "Command confirmation is not required while read-only mode blocks command tools."
        : commandConfirmationConfigured
          ? "BULLSPOT_MCP_COMMAND_CONFIRMATION is set; command tools require matching confirmation_code."
          : "BULLSPOT_MCP_COMMAND_CONFIRMATION is missing; command tools are locally blocked.",
    },
    {
      id: "read_timeout",
      ok: readTimeout.ok,
      severity: readTimeout.ok ? "info" : "error",
      message: readTimeout.ok
        ? `Read timeout resolves to ${readTimeout.value}ms.`
        : "BULLSPOT_MCP_READ_TIMEOUT_MS must be a positive number.",
    },
    {
      id: "command_timeout",
      ok: commandTimeout.ok,
      severity: commandTimeout.ok ? "info" : "error",
      message: commandTimeout.ok
        ? `Command timeout resolves to ${commandTimeout.value}ms.`
        : "BULLSPOT_MCP_COMMAND_TIMEOUT_MS must be a positive number.",
    },
  ];

  const nextSteps: string[] = [];
  if (!userId)
    nextSteps.push("Set BULLSPOT_USER_ID from Agent -> Integrations -> AI Client Access.");
  else if (userIdUnresolved)
    nextSteps.push(
      "Resolve BULLSPOT_USER_ID before launch (e.g. start the client under `op run`), or paste the UUID itself."
    );
  if (!apiKey) nextSteps.push("Set BULLSPOT_API_KEY from the one-time AI client token secret.");
  if (apiBaseSource === "default")
    nextSteps.push("Set BULLSPOT_API_URL explicitly before production use.");
  if (readOnlyMode) {
    nextSteps.push("Keep read-only mode on for first OpenClaw/Hermes runs.");
  } else {
    if (!commandConfirmationConfigured) {
      nextSteps.push("Set BULLSPOT_MCP_COMMAND_CONFIRMATION before command-capable runs.");
    }
    nextSteps.push("Run bullspot-mcp doctor --connect before using command tools.");
  }

  return {
    ok: checks.every(check => check.ok),
    api_base_url: apiBase,
    api_base_url_source: apiBaseSource,
    user_id_prefix: userPrefix(userId),
    api_key_present: Boolean(apiKey),
    read_only_mode: readOnlyMode,
    command_confirmation_configured: commandConfirmationConfigured,
    command_tools_policy: readOnlyMode ? "blocked_by_read_only" : "requires_connection_preflight",
    read_timeout_ms: readTimeout.value,
    command_timeout_ms: commandTimeout.value,
    checks,
    next_steps: nextSteps,
  };
}

async function defaultTestConnection(env: Env): Promise<ApiConnectionTestResult> {
  const apiBase = env.BULLSPOT_API_URL || BULLSPOT_API_URL_DEFAULT;
  const readTimeout = parseTimeout(env.BULLSPOT_MCP_READ_TIMEOUT_MS, DEFAULT_READ_TIMEOUT_MS);
  return apiTestConnection(
    apiBase,
    {
      "x-user-id": env.BULLSPOT_USER_ID || "",
      "x-api-key": env.BULLSPOT_API_KEY || "",
      "Content-Type": "application/json",
    },
    {
      timeoutMs: readTimeout.value,
      userIdPrefix: userPrefix(env.BULLSPOT_USER_ID),
      readOnlyMode: isReadOnly(env.BULLSPOT_MCP_READ_ONLY),
    }
  );
}

function connectionFailure(err: unknown): DoctorConnectionFailure {
  if (err instanceof McpApiError) {
    return {
      success: false,
      error: {
        kind: err.kind,
        message: err.message,
        status_code: err.statusCode,
      },
    };
  }

  return {
    success: false,
    error: {
      kind: "unknown",
      message: err instanceof Error ? err.message : String(err),
    },
  };
}

function getAuthRecord(connection: ApiConnectionTestResult): Record<string, unknown> {
  return connection.auth && typeof connection.auth === "object"
    ? (connection.auth as Record<string, unknown>)
    : {};
}

function appendConnectionChecks(report: DoctorReport, connection: ApiConnectionTestResult): void {
  const auth = getAuthRecord(connection);
  const authPath = typeof auth.auth_path === "string" ? auth.auth_path : null;
  const commandToolsEnabled = auth.command_tools_enabled === true;

  report.checks.push({
    id: "connection",
    ok: true,
    severity: "info",
    message: "Read-only BullSpot status call succeeded.",
  });

  if (connection.exchange_mode === "PAPER") {
    report.checks.push({
      id: "exchange_mode",
      ok: true,
      severity: "info",
      message: "Exchange mode is PAPER.",
    });
    report.next_steps.push("PAPER mode confirmed; safe for first read-only client runs.");
  } else if (connection.exchange_mode === "LIVE") {
    report.checks.push({
      id: "exchange_mode",
      ok: true,
      severity: "warning",
      message: "Exchange mode is LIVE; command tools can affect real-money trading state.",
    });
    report.next_steps.push("LIVE mode detected; confirm operator approval before command tools.");
  } else {
    report.checks.push({
      id: "exchange_mode",
      ok: false,
      severity: "error",
      message: "Connected status did not prove PAPER or LIVE exchange mode.",
    });
    report.next_steps.push("Fix the BullSpot status payload before using command tools.");
  }

  if (authPath === "scoped_token") {
    report.checks.push({
      id: "auth_path",
      ok: true,
      severity: "info",
      message: "Authenticated with a scoped AI client token.",
    });
  } else if (authPath === "legacy_webhook_secret") {
    report.checks.push({
      id: "auth_path",
      ok: true,
      severity: "warning",
      message: "Authenticated with legacy webhook-secret fallback.",
    });
    report.next_steps.push("Generate a scoped AI client token and retire the legacy secret path.");
  } else {
    report.checks.push({
      id: "auth_path",
      ok: false,
      severity: "error",
      message: "Connected status did not return a recognized auth path.",
    });
  }

  if (report.read_only_mode) {
    report.checks.push({
      id: "command_scope",
      ok: true,
      severity: "info",
      message: commandToolsEnabled
        ? "Token can run command tools, but local read-only mode blocks them."
        : "Read-only token and local read-only mode both block command tools.",
    });
  } else if (commandToolsEnabled) {
    report.checks.push({
      id: "command_scope",
      ok: true,
      severity: "info",
      message: "Token has command-tool scope and local read-only mode is off.",
    });
    report.next_steps.push(
      "Command tools are eligible; still confirm exchange_mode and provide confirmation_code before use."
    );
  } else {
    report.checks.push({
      id: "command_scope",
      ok: false,
      severity: "error",
      message: "Local read-only mode is off, but the token does not have command-tool scope.",
    });
    report.next_steps.push(
      "Enable BULLSPOT_MCP_READ_ONLY=true or generate a Read + Commands token before command runs."
    );
  }

  report.ok = report.checks.every(check => check.ok);
}

function renderText(report: DoctorReport): string {
  const lines = [
    `BullSpot MCP doctor: ${report.ok ? "ok" : "needs attention"}`,
    `Target: ${report.api_base_url} (${report.api_base_url_source})`,
    `User: ${report.user_id_prefix ?? "(missing)"}`,
    `Read-only mode: ${report.read_only_mode ? "on" : "off"}`,
    `Command confirmation: ${report.command_confirmation_configured ? "configured" : "missing"}`,
    `Command policy: ${report.command_tools_policy}`,
    "",
    "Checks:",
    ...report.checks.map(check => `- [${check.ok ? "ok" : check.severity}] ${check.message}`),
  ];

  if (report.connection) {
    lines.push("", "Connection:", JSON.stringify(report.connection, null, 2));
  }
  if (report.next_steps.length) {
    lines.push("", "Next steps:", ...report.next_steps.map(step => `- ${step}`));
  }
  return `${lines.join("\n")}\n`;
}

export async function runDoctor(args: string[], runtime: DoctorRuntime = {}): Promise<number> {
  const env = runtime.env ?? process.env;
  const stdout = runtime.stdout ?? (text => process.stdout.write(text));
  const stderr = runtime.stderr ?? (text => process.stderr.write(text));
  const json = args.includes("--json");
  const connect = args.includes("--connect");

  if (args.includes("--help") || args.includes("-h")) {
    stdout(
      [
        "Usage: bullspot-mcp doctor [--json] [--connect]",
        "",
        "--json     Print machine-readable JSON.",
        "--connect  Run a read-only BullSpot credential self-test.",
        "",
      ].join("\n")
    );
    return 0;
  }

  const report = buildDoctorReport(env);
  if (connect && report.ok) {
    try {
      report.connection = await (runtime.testConnection ?? defaultTestConnection)(env);
      appendConnectionChecks(report, report.connection);
    } catch (err) {
      report.connection = connectionFailure(err);
      report.ok = false;
    }
  }

  const output = json ? `${JSON.stringify(report, null, 2)}\n` : renderText(report);
  if (json || report.ok) {
    stdout(output);
  } else {
    stderr(output);
  }

  return report.ok ? 0 : 1;
}
