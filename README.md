# BullSpot MCP Server

mcp-name: io.github.magicman89/bullspot

The official MCP server for [BullSpot](https://bullspot.app), the autonomous AI trading agent for Hyperliquid perps. A BullSpot account is required: [sign up free](https://bullspot.app/signup) (paper mode); AI client access is part of BullSpot Pro. Create a token under Agent > Integrations > AI Client Access, where the app also shows a ready-to-paste config for your client.

**Docs and install guide:** [bullspot.app/crypto-trading-mcp-server](https://bullspot.app/crypto-trading-mcp-server). Using it with Claude or ChatGPT: [setup guide](https://bullspot.app/crypto-trading-with-claude-and-chatgpt). ChatGPT works through the ChatGPT desktop app and Codex (`~/.codex/config.toml`); ChatGPT on the web only reaches remote MCP servers, and this server runs locally over stdio.

Connect BullSpot to MCP-compatible AI clients such as OpenClaw, Hermes, Claude Desktop,
Claude Code, Cursor, Windsurf, and custom agents.

This package exposes 24 tools for a BullSpot Pro account:

- 15 read tools for server info, credential testing, agent status, positions, signals, consensus,
  performance, trending coins, airdrops, specialist state, the analyst panel, the advisory
  scoreboard, the decision funnel, and single-decision replay.
- 6 command tools for analysis requests, agent start/stop, strategy mode changes, specialist
  toggling, degen queueing, and airdrop tracking.
- 3 advisory tools for shadow-only trade-setup recommendations, issue reports (v1.5.0), and
  narrative market reads (`bullspot_submit_market_read`: unscored context only, never a signal). They
  never change trading state, need no `confirmation_code` locally, and require a token with
  `write:advisory` (or `write:agent`) scope server-side. `BULLSPOT_MCP_READ_ONLY=true` still
  blocks them.
- 4 prompt templates for read-only health checks, position risk reviews, degen research briefs, and
  command preflight.

## Safety Model

Start with read-only mode:

```bash
BULLSPOT_MCP_READ_ONLY=true
```

Read tools do not change agent runtime state or positions, though authenticated calls may update
token usage and access audit logs. Command tools are blocked locally when
`BULLSPOT_MCP_READ_ONLY=true`.

Command tools are also blocked locally until `bullspot_test_connection` confirms that the current
token has `command_tools_enabled=true`. Tokens generated with read-only access can inspect status
and data, but command tools require a **Read + Commands** token with `write:agent` scope.

Command-capable sessions require one more local gate: set `BULLSPOT_MCP_COMMAND_CONFIRMATION` to
an operator-chosen phrase and include the same value as `confirmation_code` on each command tool
call. The server never returns the phrase from any read tool.

A fourth local switch enables **dry-run** for command tools: set `BULLSPOT_DRY_RUN=1` and every
command call returns a synthetic envelope echoing the call shape and which local gates would block
a real call. No network call is made. Read tools are unaffected (except
`bullspot_get_analyst_panel`, which returns a no-network preview envelope). Use dry-run to preview
agent intent before supplying a real `confirmation_code`.

## Specialist Management

The BullSpot trading agent runs a panel of internal reasoning stages called **specialists**
(executor, strategist, skeptic, archivist, meta-critic). The MCP exposes two tools for managing
the panel without going through the BullSpot web app:

- `bullspot_get_specialist_state` (read) — returns the current panel with `active` flags, model
  per specialist, and the rationale string explaining why each is on or off. Use this to audit
  the panel before issuing command tools that change configuration.
- `bullspot_toggle_specialist` (command) — turns a specialist on or off by `id` + `active: bool`.
  State-changing; subject to the same dry-run, read-only, scope, and confirmation gates as the
  other command tools. Always call `bullspot_get_specialist_state` first.
- `bullspot_get_analyst_panel` (read, v1.4.0) — the richer panel view: per-specialist purpose and
  external toggleability plus `cognitive_core_enabled` context and active/inactive counts.
  Requires the backend flag `ENABLE_BULLSPOT_ANALYST_PANEL`; when the backend has it off the tool
  reports `available: false`. Honors `BULLSPOT_DRY_RUN=1` with a no-network preview envelope.

> **Companion to the multi-persona analyst panel plan.** These tools were added in v1.3.0
> alongside `docs/plans/2026-06-30-bullspot-mcp-multi-persona-analyst-panel.md` so external
> agents (the persona panel) can flip a specialist on without operator intervention through
> the web UI.

Always check `PAPER` versus `LIVE` before command tools:

1. `bullspot_get_server_info`
2. `bullspot_test_connection`
3. `bullspot_get_status`

## Environment

| Variable                            | Required      | Notes                                                                                             |
| ----------------------------------- | ------------- | ------------------------------------------------------------------------------------------------- |
| `BULLSPOT_API_URL`                  | Recommended   | Defaults to `https://www.bullspot.app` when omitted. Set it explicitly for staging/local targets. |
| `BULLSPOT_USER_ID`                  | Yes           | Your BullSpot user ID from Agent -> Integrations -> AI Client Access.                             |
| `BULLSPOT_API_KEY`                  | Yes           | The one-time AI client token secret. BullSpot stores only its hash.                               |
| `BULLSPOT_MCP_READ_ONLY`            | Recommended   | Set `true` for first-time OpenClaw/Hermes setup.                                                  |
| `BULLSPOT_MCP_COMMAND_CONFIRMATION` | Commands only | Required when command tools are enabled. Pass the same value as `confirmation_code` per call.     |
| `BULLSPOT_DRY_RUN`                  | No            | `1`/`true`/`yes` short-circuits command tools with a dry-run envelope. No network call. Read tools unaffected. |
| `BULLSPOT_MCP_READ_TIMEOUT_MS`      | No            | Default `30000`.                                                                                  |
| `BULLSPOT_MCP_COMMAND_TIMEOUT_MS`   | No            | Default `15000`.                                                                                  |

## Preflight Doctor

Before registering the server in OpenClaw, Hermes, or another MCP client, run the local preflight:

```bash
bullspot-mcp doctor --json
```

The doctor reports the resolved API URL, credential-safe user prefix, read-only mode, timeout
settings, command confirmation status, and next steps without starting stdio. It never prints the
raw User ID, API key, or command confirmation phrase.

After `BULLSPOT_API_KEY` is available in your shell or secret-backed local environment, run the
read-only credential self-test:

```bash
bullspot-mcp doctor --json --connect
```

`--connect` performs the same read-only status call used by `bullspot_test_connection`; it does not
call command tools. It grades the result into named checks for connection, `exchange_mode`, auth
path, and command scope so OpenClaw/Hermes setup fails before an unsafe agent run.

## Local Stdio Setup

```bash
git clone https://github.com/magicman89/bullspot-mcp.git
cd bullspot-mcp
npm install
npm run build
node dist/index.js doctor --json
```

Use the built entrypoint in your MCP client:

```json
{
  "mcpServers": {
    "bullspot": {
      "command": "node",
      "args": ["/absolute/path/to/bullspot-mcp/dist/index.js"],
      "env": {
        "BULLSPOT_API_URL": "https://www.bullspot.app",
        "BULLSPOT_USER_ID": "your-user-id",
        "BULLSPOT_MCP_READ_ONLY": "true"
      }
    }
  }
}
```

Add `BULLSPOT_API_KEY` through your MCP client's secret or environment-variable UI.

For a command-capable session, keep `BULLSPOT_MCP_READ_ONLY` unset or false, use a **Read +
Commands** token, set `BULLSPOT_MCP_COMMAND_CONFIRMATION` in the local client environment, run
`bullspot-mcp doctor --json --connect`, and provide the matching `confirmation_code` only when the
operator approves a command.

## npx Setup

After verifying the published package source, MCP clients can run:

```json
{
  "mcpServers": {
    "bullspot": {
      "command": "npx",
      "args": ["-y", "@bullspot/mcp-server"],
      "env": {
        "BULLSPOT_API_URL": "https://www.bullspot.app",
        "BULLSPOT_USER_ID": "your-user-id",
        "BULLSPOT_MCP_READ_ONLY": "true"
      }
    }
  }
}
```

Add `BULLSPOT_API_KEY` through your MCP client's secret or environment-variable UI.

## OpenClaw

Register the same stdio server definition through OpenClaw's MCP config flow. If your OpenClaw
install supports CLI registry commands:

```bash
openclaw mcp set bullspot '{"command":"node","args":["/absolute/path/to/bullspot-mcp/dist/index.js"],"env":{"BULLSPOT_API_URL":"https://www.bullspot.app","BULLSPOT_USER_ID":"your-user-id","BULLSPOT_MCP_READ_ONLY":"true"}}'
openclaw mcp doctor bullspot --probe
```

Add `BULLSPOT_API_KEY` through OpenClaw's secret or environment-variable UI. Then ask OpenClaw
to call `bullspot_get_server_info`, `bullspot_test_connection`, and `bullspot_get_status` before
using command tools.

## Hermes

For Hermes local stdio MCP config:

```yaml
mcp_servers:
  bullspot:
    command: "node"
    args:
      - "/absolute/path/to/bullspot-mcp/dist/index.js"
    env:
      BULLSPOT_API_URL: "https://www.bullspot.app"
      BULLSPOT_USER_ID: "your-user-id"
      BULLSPOT_MCP_READ_ONLY: "true"
```

Add `BULLSPOT_API_KEY` through Hermes' secret or environment-variable UI. Use the Hermes dashboard
or CLI test action to connect, list tools, run `bullspot_test_connection`, and disconnect before an
agent run.

## Troubleshooting

- `Error [auth 401]`: regenerate the AI client token in BullSpot and update the MCP client config.
- `Error [premium 403]`: AI Client Access requires a Pro account.
- `Error [disabled]`: run `bullspot_test_connection` and confirm
  `auth.command_tools_enabled=true`, generate a **Read + Commands** token, and provide the matching
  `confirmation_code` when `BULLSPOT_MCP_COMMAND_CONFIRMATION` is set.
- Startup warning says production default: set `BULLSPOT_API_URL` explicitly.

See the [docs page](https://bullspot.app/crypto-trading-mcp-server) for the tool overview, safety model and example prompts.
