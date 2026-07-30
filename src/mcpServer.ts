#!/usr/bin/env node
// Standalone MCP server exposing NL-WebT's browser + test-writer tools over
// stdio, for use directly from a coding assistant (Claude Code CLI, Cursor,
// etc.) instead of through the chat web UI — see direct-mode/README.md.
//
// createSdkMcpServer()'s returned `instance` is a real @modelcontextprotocol/sdk
// McpServer, so the exact same tool definitions used in-process by the chat
// server (BrowserSession, TestWriterTools) can be connected to a stdio
// transport here with no reimplementation.
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { BrowserSession } from "./agents/browserTools.js";
import { TestWriterTools } from "./agents/testWriterTools.js";
import { AgentEvent } from "./types/agentEvents.js";

// No frontend here to drive, so tool-side notifications (file_written,
// status, test_run) just get logged to stderr — stdout is reserved for the
// MCP JSON-RPC stream and must stay clean.
function logEvent(event: AgentEvent) {
  console.error(`[nl-webt] ${event.type}`, JSON.stringify(event));
}

// Headed/headless has no UI toggle in this mode; set via env var in the
// MCP client's server config instead. Defaults to headless.
const headless = process.env.NL_WEBT_HEADLESS !== "false";

const browserSession = new BrowserSession(headless);
const testWriterTools = new TestWriterTools(logEvent, undefined, browserSession);

const { instance: server } = createSdkMcpServer({
  name: "nl-webt",
  version: "0.1.0",
  tools: [...browserSession.getTools(), ...testWriterTools.getTools()],
  // These are the core tools this server exists to expose — deferring them
  // behind on-demand tool search costs the calling agent an extra round
  // trip just to "find" a tool it already needs before it can act.
  alwaysLoad: true,
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  // A browser left open and idle for a long time can make browser.close()
  // hang well past any reasonable grace period — race it against a timeout
  // instead of awaiting it outright, so this process always exits promptly.
  await Promise.race([
    browserSession.dispose().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 2000)),
  ]);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await server.connect(new StdioServerTransport());
console.error("[nl-webt] MCP server ready on stdio.");
