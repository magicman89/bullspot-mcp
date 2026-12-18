// Typed error taxonomy for mcp-server API calls.
// Per D-03: discriminated union lets LLM consumers distinguish a hung backend
// from a 401 auth failure from a 403 premium block.

export type McpErrorKind =
  | "timeout"
  | "network"
  | "status"
  | "auth" // 401
  | "premium" // 403
  | "disabled"; // Local command guard

export class McpApiError extends Error {
  constructor(
    public readonly kind: McpErrorKind,
    message: string,
    public readonly statusCode?: number
  ) {
    super(message);
    this.name = "McpApiError";
  }
}
