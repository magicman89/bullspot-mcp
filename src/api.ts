// Bounded fetch helpers for the mcp-server package.
// Extracted from index.ts so vitest can import without spinning up transport.
// D-04/D-05: NO automatic retry — command tools must not double-fire.

import { McpApiError, type McpErrorKind } from "./errors.js";

export interface ApiOptions {
  timeoutMs: number;
  clientSignal?: AbortSignal;
  readOnlyMode?: boolean;
  commandAccess?: ApiCommandAccessState;
  commandConfirmation?: ApiCommandConfirmationState;
}

export interface ApiCommandAccessState {
  checked: boolean;
  commandToolsEnabled?: boolean;
  authPath?: string | null;
  scopes?: string[];
}

export interface ApiCommandConfirmationState {
  required?: string | null;
  provided?: string | null;
}

// Dry-run support: when BULLSPOT_DRY_RUN=1, command tools return a synthetic
// envelope echoing the args and the gate decisions without making a network
// call. Read tools are unaffected (this is a command-only escape hatch). The
// gate decisions (read-only, scope, confirmation) are still evaluated so the
// envelope tells the operator exactly which block fired.
//
// Why this exists: external agents (Hermes, OpenClaw, Claude Code) need a way
// to demonstrate the shape of a command call before the operator commits to
// the real confirmation phrase. The wrapper at wrapper.sh maps the operator
// flag BULLSPOT_MCP_DRY_RUN to this BULLSPOT_DRY_RUN env var.
export const DRY_RUN_ENV = process.env.BULLSPOT_DRY_RUN;
export const DRY_RUN_ENABLED = /^(1|true|yes)$/i.test(DRY_RUN_ENV || "");

export interface DryRunEnvelope {
  dry_run: true;
  command: string;
  params: Record<string, unknown> | undefined;
  gate_decisions: {
    read_only_blocked: boolean;
    scope_blocked: boolean;
    confirmation_blocked: boolean;
  };
  confirmation_code_provided: boolean;
  api_base_url: string;
  note: string;
  _debug?: string;
}

export interface ApiTestConnectionOptions extends ApiOptions {
  userIdPrefix: string | null;
  readOnlyMode: boolean;
}

export interface ApiConnectionTestResult {
  success: boolean;
  api_base_url: string;
  user_id_prefix: string | null;
  active: boolean | null;
  exchange_mode: "PAPER" | "LIVE" | null;
  auth: unknown;
  read_only_mode: boolean;
}

function buildSignal(opts: ApiOptions): AbortSignal {
  const deadlineSignal = AbortSignal.timeout(opts.timeoutMs);
  return opts.clientSignal ? AbortSignal.any([deadlineSignal, opts.clientSignal]) : deadlineSignal;
}

function mapFetchError(err: unknown, url: string, timeoutMs: number): never {
  // AbortSignal.timeout() rejects with TimeoutError; a plain abort rejects with AbortError.
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
    throw new McpApiError("timeout", `Request to ${url} aborted after ${timeoutMs}ms`);
  }
  throw new McpApiError(
    "network",
    `Network error calling ${url}: ${err instanceof Error ? err.message : String(err)}`
  );
}

async function mapStatusError(res: Response): Promise<never> {
  const body = await res.text();
  const kind: McpErrorKind =
    res.status === 401 ? "auth" : res.status === 403 ? "premium" : "status";
  throw new McpApiError(kind, `API ${res.status}: ${body.slice(0, 500)}`, res.status);
}

export async function apiGet(
  baseUrl: string,
  headers: Record<string, string>,
  type: string | undefined,
  extraParams: Record<string, string | number> | undefined,
  opts: ApiOptions
): Promise<unknown> {
  const params = new URLSearchParams();
  if (type) params.set("type", type);
  if (extraParams) {
    for (const [k, v] of Object.entries(extraParams)) {
      params.set(k, String(v));
    }
  }
  const qs = params.toString();
  const url = qs ? `${baseUrl}/api/openclaw?${qs}` : `${baseUrl}/api/openclaw`;

  const signal = buildSignal(opts);
  let res: Response;
  try {
    res = await fetch(url, { method: "GET", headers, signal });
  } catch (err) {
    return mapFetchError(err, url, opts.timeoutMs);
  }
  if (!res.ok) return mapStatusError(res);
  return res.json();
}

export async function apiTestConnection(
  baseUrl: string,
  headers: Record<string, string>,
  opts: ApiTestConnectionOptions
): Promise<ApiConnectionTestResult> {
  const status = (await apiGet(baseUrl, headers, "status", undefined, opts)) as {
    active?: unknown;
    exchange_mode?: unknown;
    auth?: unknown;
  };
  const exchangeMode =
    status.exchange_mode === "PAPER" || status.exchange_mode === "LIVE"
      ? status.exchange_mode
      : null;

  return {
    success: true,
    api_base_url: baseUrl,
    user_id_prefix: opts.userIdPrefix,
    active: typeof status.active === "boolean" ? status.active : null,
    exchange_mode: exchangeMode,
    auth: status.auth ?? null,
    read_only_mode: opts.readOnlyMode,
  };
}

export async function apiPost(
  baseUrl: string,
  headers: Record<string, string>,
  command: string,
  params: Record<string, unknown> | undefined,
  opts: ApiOptions
): Promise<unknown> {
  // Dry-run interception: evaluated first so a dry-run can also be used to
  // preview what would happen if read-only / scope / confirmation gates were
  // not in place. The envelope below mirrors each gate decision so the
  // operator can see exactly which block would fire on a real call.
  if (DRY_RUN_ENABLED) {
    const requiredConfirmation = opts.commandConfirmation?.required?.trim() || "";
    const providedConfirmation = opts.commandConfirmation?.provided?.trim() || "";
    // Surface the actual commandAccess shape so we can verify the gate
    // decision reflects the live state. This only runs in dry-run mode and
    // costs nothing — remove once gate_decisions are reliable.
    const ca = opts.commandAccess;
    const caShape = ca
      ? `checked=${ca.checked} cmdEnabled=${ca.commandToolsEnabled} scopes=${(ca.scopes || []).join("|")}`
      : "undefined";
    // Scope is blocked unless we have a confirmed, command-enabled connection.
    const scopeBlocked = !(ca?.checked === true && ca.commandToolsEnabled === true);
    const envelope: DryRunEnvelope = {
      dry_run: true,
      command,
      params,
      gate_decisions: {
        read_only_blocked: opts.readOnlyMode === true,
        scope_blocked: scopeBlocked,
        confirmation_blocked:
          !requiredConfirmation || providedConfirmation !== requiredConfirmation,
      },
      confirmation_code_provided: !!providedConfirmation,
      api_base_url: baseUrl,
      note: "BULLSPOT_DRY_RUN=1 — no network call was made. This envelope shows the call shape and which gates would block a real call. Set BULLSPOT_DRY_RUN=0 (or unset) and provide a matching confirmation_code to actually execute.",
    };
    envelope._debug = `commandAccess: ${caShape}`;
    return envelope;
  }
  if (opts.readOnlyMode) {
    throw new McpApiError(
      "disabled",
      `Command tool ${command} blocked locally because BULLSPOT_MCP_READ_ONLY is enabled.`
    );
  }
  if (opts.commandAccess?.checked === false) {
    throw new McpApiError(
      "disabled",
      `Command tool ${command} blocked locally. Run bullspot_test_connection first so BullSpot can verify token scope and exchange_mode.`
    );
  }
  if (opts.commandAccess?.checked === true && opts.commandAccess.commandToolsEnabled !== true) {
    const scopeList = opts.commandAccess.scopes?.length
      ? opts.commandAccess.scopes.join(", ")
      : "none";
    throw new McpApiError(
      "disabled",
      `Command tool ${command} blocked locally because the verified token does not include write:agent scope (auth_path=${opts.commandAccess.authPath ?? "unknown"}, scopes=${scopeList}).`
    );
  }
  const requiredConfirmation = opts.commandConfirmation?.required?.trim();
  const providedConfirmation = opts.commandConfirmation?.provided?.trim();
  if (!requiredConfirmation) {
    throw new McpApiError(
      "disabled",
      `Command tool ${command} blocked locally because BULLSPOT_MCP_COMMAND_CONFIRMATION is not set. Set a local confirmation phrase and include confirmation_code in the command call.`
    );
  }
  if (providedConfirmation !== requiredConfirmation) {
    throw new McpApiError(
      "disabled",
      `Command tool ${command} blocked locally because confirmation_code did not match BULLSPOT_MCP_COMMAND_CONFIRMATION.`
    );
  }

  return performCommandPost(baseUrl, headers, command, params, opts);
}

// Network half of a command POST — everything after the local gates. Extracted
// so apiPostAdvisory can share the exact fetch/timeout/error-mapping behavior
// without inheriting the trading-command gates.
async function performCommandPost(
  baseUrl: string,
  headers: Record<string, string>,
  command: string,
  params: Record<string, unknown> | undefined,
  opts: ApiOptions
): Promise<unknown> {
  const url = `${baseUrl}/api/openclaw`;
  const signal = buildSignal(opts);
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ command, params }),
      signal,
    });
  } catch (err) {
    return mapFetchError(err, url, opts.timeoutMs);
  }
  if (!res.ok) return mapStatusError(res);
  return res.json();
}

/**
 * Advisory command post (recommend_setup / report_issue). These record shadow
 * data only — no trading state changes — so they skip the confirmation-code and
 * command-scope local gates (the SERVER still enforces write:advisory). They
 * still respect BULLSPOT_MCP_READ_ONLY (a read-only client must stay read-only).
 */
export async function apiPostAdvisory(
  baseUrl: string,
  headers: Record<string, string>,
  command: string,
  params: Record<string, unknown> | undefined,
  opts: ApiOptions
): Promise<unknown> {
  // Dry-run interception mirrors apiPost's (evaluated before the gate) so
  // advisory calls can also be rehearsed offline. Advisory writes skip the
  // scope and confirmation gates locally, so only the read-only gate is
  // reflected in gate_decisions.
  if (DRY_RUN_ENABLED) {
    const envelope: DryRunEnvelope = {
      dry_run: true,
      command,
      params,
      gate_decisions: {
        read_only_blocked: opts.readOnlyMode === true,
        scope_blocked: false,
        confirmation_blocked: false,
      },
      confirmation_code_provided: false,
      api_base_url: baseUrl,
      note:
        "BULLSPOT_DRY_RUN=1 — no network call was made. Advisory commands are shadow-only: " +
        "they skip the local scope and confirmation gates (the server still enforces " +
        "write:advisory), so only the read-only gate applies. Set BULLSPOT_DRY_RUN=0 (or " +
        "unset) to actually record the advisory.",
    };
    return envelope;
  }
  if (opts.readOnlyMode) {
    throw new McpApiError(
      "disabled",
      `Advisory tool ${command} blocked locally because BULLSPOT_MCP_READ_ONLY is enabled.`
    );
  }
  return performCommandPost(baseUrl, headers, command, params, opts);
}
