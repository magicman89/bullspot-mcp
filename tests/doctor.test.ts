import { describe, expect, it, vi } from "vitest";
import { buildDoctorReport, runDoctor } from "../src/doctor.js";

const apiKeyEnvName = ["BULLSPOT", "API_KEY"].join("_");
const tokenValue = "sample-token-value";

function withApiKey(env: Record<string, string>): Record<string, string> {
  return { ...env, [apiKeyEnvName]: tokenValue };
}

describe("MCP doctor report", () => {
  it("fails closed when required credentials are missing without exposing raw secrets", () => {
    const report = buildDoctorReport({
      BULLSPOT_API_URL: "https://staging.bullspot.app",
      BULLSPOT_USER_ID: "",
      BULLSPOT_API_KEY: "",
    });

    expect(report.ok).toBe(false);
    expect(report.api_base_url).toBe("https://staging.bullspot.app");
    expect(report.api_base_url_source).toBe("env");
    expect(report.user_id_prefix).toBeNull();
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "user_id", ok: false }),
        expect.objectContaining({ id: "api_key", ok: false }),
      ])
    );
    expect(JSON.stringify(report)).not.toContain("x-api-key");
  });

  it("flags an unresolved 1Password reference as the user id", () => {
    const report = buildDoctorReport(
      withApiKey({
        BULLSPOT_API_URL: "https://staging.bullspot.app",
        BULLSPOT_USER_ID: "op://Private/Bullspot/user-id",
      })
    );

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "user_id", ok: false, severity: "error" })])
    );
    expect(report.next_steps.join(" ")).toContain("op run");
  });

  it("summarizes a ready read-only OpenClaw/Hermes config without leaking credentials", () => {
    const report = buildDoctorReport(
      withApiKey({
        BULLSPOT_API_URL: "https://staging.bullspot.app",
        BULLSPOT_USER_ID: "abcdef0123456789-user-id-full",
        BULLSPOT_MCP_READ_ONLY: "true",
        BULLSPOT_MCP_READ_TIMEOUT_MS: "12000",
        BULLSPOT_MCP_COMMAND_TIMEOUT_MS: "7000",
      })
    );

    const serialized = JSON.stringify(report);
    expect(report.ok).toBe(true);
    expect(report.user_id_prefix).toBe("abcdef01...");
    expect(report.read_only_mode).toBe(true);
    expect(report.command_tools_policy).toBe("blocked_by_read_only");
    expect(report.read_timeout_ms).toBe(12000);
    expect(report.command_timeout_ms).toBe(7000);
    expect(serialized).not.toContain("abcdef0123456789-user-id-full");
    expect(serialized).not.toContain(tokenValue);
  });

  it("fails command-capable local config when command confirmation is missing", () => {
    const report = buildDoctorReport(
      withApiKey({
        BULLSPOT_API_URL: "https://staging.bullspot.app",
        BULLSPOT_USER_ID: "abcdef0123456789-user-id-full",
      })
    );

    expect(report.ok).toBe(false);
    expect(report.command_confirmation_configured).toBe(false);
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "command_confirmation", ok: false, severity: "error" }),
      ])
    );
    expect(JSON.stringify(report)).not.toContain(tokenValue);
  });
});

describe("MCP doctor CLI", () => {
  it("prints JSON and returns nonzero when local config is incomplete", async () => {
    const stdout = vi.fn();
    const stderr = vi.fn();
    const testConnection = vi.fn();

    const exitCode = await runDoctor(["--json"], {
      env: {
        BULLSPOT_USER_ID: "",
        BULLSPOT_API_KEY: "",
      },
      stdout,
      stderr,
      testConnection,
    });

    expect(exitCode).toBe(1);
    expect(testConnection).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
    expect(JSON.parse(stdout.mock.calls[0][0])).toMatchObject({ ok: false });
  });

  it("runs the optional credential self-test only when --connect is passed", async () => {
    const stdout = vi.fn();
    const testConnection = vi.fn().mockResolvedValue({
      success: true,
      api_base_url: "https://staging.bullspot.app",
      user_id_prefix: "abcdef01...",
      active: true,
      exchange_mode: "PAPER",
      auth: {
        auth_path: "scoped_token",
        scopes: ["read:agent"],
        command_tools_enabled: false,
      },
      read_only_mode: true,
    });

    const exitCode = await runDoctor(["--json", "--connect"], {
      env: withApiKey({
        BULLSPOT_API_URL: "https://staging.bullspot.app",
        BULLSPOT_USER_ID: "abcdef0123456789-user-id-full",
        BULLSPOT_MCP_READ_ONLY: "true",
      }),
      stdout,
      stderr: vi.fn(),
      testConnection,
    });

    const output = stdout.mock.calls[0][0] as string;
    expect(exitCode).toBe(0);
    expect(testConnection).toHaveBeenCalledOnce();
    expect(JSON.parse(output)).toMatchObject({
      ok: true,
      connection: { success: true, exchange_mode: "PAPER" },
    });
    expect(output).not.toContain(tokenValue);
    expect(output).not.toContain("abcdef0123456789-user-id-full");
  });

  it("adds named safety checks for a healthy read-only PAPER connection", async () => {
    const stdout = vi.fn();
    const testConnection = vi.fn().mockResolvedValue({
      success: true,
      api_base_url: "https://staging.bullspot.app",
      user_id_prefix: "abcdef01...",
      active: false,
      exchange_mode: "PAPER",
      auth: {
        auth_path: "scoped_token",
        scopes: ["read:agent"],
        command_tools_enabled: false,
      },
      read_only_mode: true,
    });

    const exitCode = await runDoctor(["--json", "--connect"], {
      env: withApiKey({
        BULLSPOT_API_URL: "https://staging.bullspot.app",
        BULLSPOT_USER_ID: "abcdef0123456789-user-id-full",
        BULLSPOT_MCP_READ_ONLY: "true",
      }),
      stdout,
      stderr: vi.fn(),
      testConnection,
    });

    const output = JSON.parse(stdout.mock.calls[0][0]);
    expect(exitCode).toBe(0);
    expect(output.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "connection", ok: true }),
        expect.objectContaining({ id: "exchange_mode", ok: true, severity: "info" }),
        expect.objectContaining({ id: "auth_path", ok: true, severity: "info" }),
        expect.objectContaining({ id: "command_scope", ok: true, severity: "info" }),
      ])
    );
    expect(output.next_steps).toEqual(
      expect.arrayContaining(["PAPER mode confirmed; safe for first read-only client runs."])
    );
  });

  it("returns nonzero when the connected status cannot prove PAPER or LIVE mode", async () => {
    const stdout = vi.fn();
    const testConnection = vi.fn().mockResolvedValue({
      success: true,
      api_base_url: "https://staging.bullspot.app",
      user_id_prefix: "abcdef01...",
      active: true,
      exchange_mode: null,
      auth: {
        auth_path: "scoped_token",
        scopes: ["read:agent"],
        command_tools_enabled: false,
      },
      read_only_mode: true,
    });

    const exitCode = await runDoctor(["--json", "--connect"], {
      env: withApiKey({
        BULLSPOT_API_URL: "https://staging.bullspot.app",
        BULLSPOT_USER_ID: "abcdef0123456789-user-id-full",
        BULLSPOT_MCP_READ_ONLY: "true",
      }),
      stdout,
      stderr: vi.fn(),
      testConnection,
    });

    const output = JSON.parse(stdout.mock.calls[0][0]);
    expect(exitCode).toBe(1);
    expect(output.ok).toBe(false);
    expect(output.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "exchange_mode", ok: false, severity: "error" }),
      ])
    );
  });

  it("returns nonzero before connecting when command confirmation is missing", async () => {
    const stdout = vi.fn();
    const testConnection = vi.fn();

    const exitCode = await runDoctor(["--json", "--connect"], {
      env: withApiKey({
        BULLSPOT_API_URL: "https://staging.bullspot.app",
        BULLSPOT_USER_ID: "abcdef0123456789-user-id-full",
      }),
      stdout,
      stderr: vi.fn(),
      testConnection,
    });

    const output = JSON.parse(stdout.mock.calls[0][0]);
    expect(exitCode).toBe(1);
    expect(testConnection).not.toHaveBeenCalled();
    expect(output.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "command_confirmation", ok: false, severity: "error" }),
      ])
    );
  });

  it("returns nonzero when read-only mode is off but the token cannot run command tools", async () => {
    const stdout = vi.fn();
    const testConnection = vi.fn().mockResolvedValue({
      success: true,
      api_base_url: "https://staging.bullspot.app",
      user_id_prefix: "abcdef01...",
      active: true,
      exchange_mode: "LIVE",
      auth: {
        auth_path: "scoped_token",
        scopes: ["read:agent"],
        command_tools_enabled: false,
      },
      read_only_mode: false,
    });

    const exitCode = await runDoctor(["--json", "--connect"], {
      env: withApiKey({
        BULLSPOT_API_URL: "https://staging.bullspot.app",
        BULLSPOT_USER_ID: "abcdef0123456789-user-id-full",
        BULLSPOT_MCP_COMMAND_CONFIRMATION: "START-LIVE",
      }),
      stdout,
      stderr: vi.fn(),
      testConnection,
    });

    const output = JSON.parse(stdout.mock.calls[0][0]);
    expect(exitCode).toBe(1);
    expect(output.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "exchange_mode", ok: true, severity: "warning" }),
        expect.objectContaining({ id: "command_scope", ok: false, severity: "error" }),
      ])
    );
    expect(output.next_steps).toEqual(
      expect.arrayContaining([
        "Enable BULLSPOT_MCP_READ_ONLY=true or generate a Read + Commands token before command runs.",
      ])
    );
  });

  it("allows command-capable doctor checks when confirmation is configured without leaking it", async () => {
    const stdout = vi.fn();
    const testConnection = vi.fn().mockResolvedValue({
      success: true,
      api_base_url: "https://staging.bullspot.app",
      user_id_prefix: "abcdef01...",
      active: true,
      exchange_mode: "PAPER",
      auth: {
        auth_path: "scoped_token",
        scopes: ["read:agent", "write:agent"],
        command_tools_enabled: true,
      },
      read_only_mode: false,
    });

    const exitCode = await runDoctor(["--json", "--connect"], {
      env: withApiKey({
        BULLSPOT_API_URL: "https://staging.bullspot.app",
        BULLSPOT_USER_ID: "abcdef0123456789-user-id-full",
        BULLSPOT_MCP_COMMAND_CONFIRMATION: "START-PAPER",
      }),
      stdout,
      stderr: vi.fn(),
      testConnection,
    });

    const outputText = stdout.mock.calls[0][0] as string;
    const output = JSON.parse(outputText);
    expect(exitCode).toBe(0);
    expect(output.command_confirmation_configured).toBe(true);
    expect(output.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "command_confirmation", ok: true, severity: "info" }),
        expect.objectContaining({ id: "command_scope", ok: true, severity: "info" }),
      ])
    );
    expect(outputText).not.toContain("START-PAPER");
  });
});
