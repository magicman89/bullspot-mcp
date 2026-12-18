import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("MCP package readiness", () => {
  it("ships a package README that explains OpenClaw/Hermes setup and safety checks", () => {
    expect(existsSync("README.md")).toBe(true);

    const readme = read("README.md");
    for (const requiredCopy of [
      "OpenClaw",
      "Hermes",
      // 18 + 4 = 22 tools as of v1.5.0 (added advisory lane: recommend_setup,
      // report_issue, advisory scoreboard, decision funnel); 24 with get_decision and
      // submit_market_read. Update this when adding tools.
      "24 tools",
      "4 prompt templates",
      "bullspot_test_connection",
      "command_tools_enabled",
      "BULLSPOT_MCP_READ_ONLY",
      "BULLSPOT_MCP_COMMAND_CONFIRMATION",
      "confirmation_code",
      "Read + Commands",
      "PAPER",
      "LIVE",
      "bullspot-mcp doctor",
      "--connect",
      "--json",
    ]) {
      expect(readme).toContain(requiredCopy);
    }
  });

  it("uses a constrained npm publish manifest and builds before packing", () => {
    const pkg = JSON.parse(read("package.json")) as {
      version?: string;
      files?: string[];
      scripts?: Record<string, string>;
      main?: string;
      bin?: Record<string, string>;
    };

    expect(pkg.main).toBe("dist/index.js");
    expect(pkg.bin?.["bullspot-mcp"]).toBe("dist/index.js");
    expect(pkg.files).toEqual(["dist", "README.md"]);
    expect(pkg.files).not.toContain("src");
    expect(pkg.files).not.toContain("tests");
    expect(pkg.scripts?.prepack).toBe("npm run build");
  });

  it("publishes with aligned server metadata (version-locked across package.json, index, fixture)", () => {
    const pkg = JSON.parse(read("package.json")) as { version?: string };
    const index = read("src/index.ts");
    const fixtures = read("tests/fixtures/mock-openclaw-responses.ts");
    const serverInfo = read("tests/fixtures/mock-openclaw-responses.ts");

    const version = pkg.version;
    expect(version).toBeDefined();
    // The single source of truth for the version is package.json. All three
    // artifacts (server metadata, package metadata, fixture) must agree.
    // This replaces the previous "1.2.0" hard-lock so adding tools does not
    // require editing three files in lockstep.
    expect(index).toContain(`const PACKAGE_VERSION = "${version}"`);
    expect(index).toContain(`version: "${version}"`);
    expect(fixtures).toContain(`package_version: "${version}"`);
    // Server-info fixture (the bullspot_get_server_info tool response) must
    // also reflect the same version. Guard against drift.
    expect(serverInfo).toContain(`"${version}"`);
  });
});
