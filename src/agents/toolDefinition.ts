import { z } from "zod";

/**
 * A local stand-in for `@anthropic-ai/claude-agent-sdk`'s `tool()` helper and
 * `SdkMcpToolDefinition` type — structurally identical (verified against
 * that package's own implementation), but with no dependency on the SDK
 * itself. `browserTools.ts`, `testWriterTools.ts`, `filesystemTools.ts`, and
 * `visionTools.ts` all build their tools with this, and both runners
 * consume the result:
 *   - The Claude runner still passes these into the real SDK's
 *     `createSdkMcpServer()` (see each `buildMcpServer()`), which only
 *     cares that each entry has this shape — a plain object, not a branded
 *     class instance — so this is a drop-in.
 *   - The Ollama runner (`testsAuthorAgent_ollama.ts`) converts these
 *     straight into Ollama's own tool format via `toOllamaTool()` and never
 *     touches the SDK at all.
 * Keeping this local means only `testsAuthorAgent_claude.ts` (which calls
 * the SDK's `query()`) and `chat/server.ts` (which uses `query()` to fetch
 * the supported Claude model list) actually need
 * `@anthropic-ai/claude-agent-sdk` installed — genuinely Claude-only, unlike
 * this file.
 */

export type ToolAnnotations = {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

// The only content block shapes any tool in this codebase actually returns —
// text everywhere, plus the image block from browser's `screenshot` tool.
export type ToolContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type ToolCallResult = {
  content: ToolContentBlock[];
  isError?: boolean;
};

// Every tool module in this codebase returns results in exactly these three
// shapes, so they live here rather than being redefined per file.
export function ok(text: string): ToolCallResult {
  return { content: [{ type: "text", text }] };
}

// `Error: ` prefixed and flagged isError so both runners surface it as a
// failed call: the SDK renders it as a tool error, and the Ollama runner
// feeds the text straight back to the model (see resultToText).
export function errText(message: string): ToolCallResult {
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

export function err(e: unknown): ToolCallResult {
  return errText(e instanceof Error ? e.message : String(e));
}

// Tool output flows straight into the model's context, so anything that reads
// from a page (a DOM dump, an accessibility tree, a storage snapshot) needs a
// ceiling — one `document.body.innerHTML` on a large page can otherwise
// consume the whole window. Truncation is announced so the model knows to
// narrow its query rather than treating the cut-off text as complete.
export function truncated(text: string, maxChars: number, narrowHint: string): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n...[truncated at ${maxChars} characters — ${narrowHint}]`;
}

type InferShape<Shape extends z.ZodRawShape> = z.infer<z.ZodObject<Shape>>;

export type ToolDefinition<Shape extends z.ZodRawShape = z.ZodRawShape> = {
  name: string;
  description: string;
  inputSchema: Shape;
  annotations?: ToolAnnotations;
  _meta?: Record<string, unknown>;
  handler: (args: InferShape<Shape>, extra: unknown) => Promise<ToolCallResult>;
};

export function tool<Shape extends z.ZodRawShape>(
  name: string,
  description: string,
  inputSchema: Shape,
  handler: (args: InferShape<Shape>, extra: unknown) => Promise<ToolCallResult>,
  extras?: { annotations?: ToolAnnotations; searchHint?: string; alwaysLoad?: boolean }
): ToolDefinition<Shape> {
  // Mirrors the real tool()'s _meta encoding exactly, so a tool built here
  // behaves the same way once handed to the real createSdkMcpServer (e.g.
  // alwaysLoad's tool-search-bypass semantics).
  const meta: Record<string, unknown> = {};
  if (extras?.searchHint) meta["anthropic/searchHint"] = extras.searchHint;
  if (extras?.alwaysLoad) meta["anthropic/alwaysLoad"] = true;
  return {
    name,
    description,
    inputSchema,
    handler,
    annotations: extras?.annotations,
    _meta: Object.keys(meta).length > 0 ? meta : undefined,
  };
}
