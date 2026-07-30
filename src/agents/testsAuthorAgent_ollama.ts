import { AgentEvent } from "../types/agentEvents.js";
import { Ollama, type Message as OllamaMessage, type Tool as OllamaTool, type ToolCall as OllamaToolCall } from "ollama";
import { type ToolDefinition } from "./toolDefinition.js";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { NL_WEBT_CONFIG, OLLAMA_HOST, OLLAMA_NUM_CTX, OUTPUT_DIR, type OllamaVisionMode } from "../config.js";
import { BrowserSession } from "./browserTools.js";
import { TestWriterTools } from "./testWriterTools.js";
import { FilesystemTools } from "./filesystemTools.js";
import { createDescribeScreenshotTool } from "./visionTools.js";

// A local model can loop far longer than a hosted one before it decides
// it's done (or never does) — this is the runaway-loop backstop Claude's
// SDK handles for us via its own maxTurns.
const MAX_TOOL_CALLS_PER_TURN = 60;

export function toOllamaTool(t: ToolDefinition<any>): OllamaTool {
  return {
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      // z.toJSONSchema needs a full object schema, not the bare shape
      // tool() stores — Ollama's Tool.function.parameters shape happens to
      // line up with a standard JSON Schema object closely enough to reuse
      // directly.
      parameters: z.toJSONSchema(z.object(t.inputSchema)) as OllamaTool["function"]["parameters"],
    },
  };
}

// Tool results can contain non-text content (screenshot returns a base64
// PNG image block) that Ollama's tool-result message only accepts as a
// plain string — most local models this app targets aren't vision models
// anyway, so a short note in place of the image keeps the loop going
// instead of erroring.
export function resultToText(result: { content: Array<{ type: string; text?: string }>; isError?: boolean }): string {
  const parts = result.content.map((block) =>
    block.type === "text"
      ? (block.text ?? "")
      : `[${block.type} content omitted — this model can't read images directly; use ` +
        "accessibilitySnapshot, or describe_screenshot if it's available this session, instead]"
  );
  return parts.join("\n") || (result.isError ? "Error (no message)" : "(no output)");
}

/**
 * Ollama-backed equivalent of TestsAuthorAgent_claude, hand-rolling the
 * chat/tool-call agent loop that the Claude Agent SDK provides for the
 * other runner — Ollama's /api/chat is stateless per request, has no
 * built-in tools (Read/Grep/Glob), and no subagents, so all of that has
 * to be reimplemented here rather than just swapped in. The same
 * agents/tests-author.md system prompt and browser/test-writer tools are
 * reused as-is; only the loop and the file-reading tools differ.
 */
export class TestsAuthorAgent_ollama {
  private onEvent: (e: AgentEvent) => void;
  private targetAppUrl: string;
  private sourceDirectory?: string;
  private specialInstructionsDirectories: string[];
  private specialInstructions?: string;
  private allowQuestions: boolean;
  private model: string;
  private visionModel: string | undefined;
  private visionMode: OllamaVisionMode;
  private running = false;
  // A message sent while a turn is still in flight (e.g. the frontend's own
  // race, or a future non-UI caller) must not be silently dropped — queued
  // here and drained into the conversation the next time the loop checks,
  // rather than requiring the caller to wait for turn_done first.
  private pendingUserMessages: string[] = [];
  private messages: OllamaMessage[] = [];
  private tools: OllamaTool[] = [];
  private toolHandlers = new Map<string, ToolDefinition<any>>();
  private browserSession: BrowserSession;
  private testWriterTools: TestWriterTools;
  private client: Ollama;
  private started = false;

  constructor(
    onEvent: (e: AgentEvent) => void,
    targetAppUrl: string,
    sourceDirectory: string | undefined,
    specialInstructionsDirectories: string[],
    specialInstructions: string | undefined,
    allowQuestions: boolean,
    model: string,
    headless: boolean,
    visionMode: OllamaVisionMode = "off",
    visionModel?: string
  ) {
    this.onEvent = onEvent;
    this.targetAppUrl = targetAppUrl;
    this.sourceDirectory = sourceDirectory;
    this.specialInstructionsDirectories = specialInstructionsDirectories;
    this.specialInstructions = specialInstructions;
    this.allowQuestions = allowQuestions;
    this.model = model;
    this.visionMode = visionMode;
    this.visionModel = visionModel;
    this.client = new Ollama({ host: OLLAMA_HOST });
    this.browserSession = new BrowserSession(headless);
    // Same headed-browser-auto-close behavior as the Claude runner — see
    // its constructor for the full rationale.
    this.testWriterTools = new TestWriterTools((e) => {
      if (!headless && e.type === "status" && (e.status === "finished" || e.status === "failed")) {
        this.browserSession.dispose().catch(() => {});
      }
      this.onEvent(e);
    }, targetAppUrl, this.browserSession);
  }

  async start() {
    if (this.started) return;
    this.started = true;
    const agentSystemPrompt = await fs.readFile(path.join(process.cwd(), "agents/tests-author.md"), "utf8");
    const additionalDirectories = [
      ...(this.sourceDirectory ? [this.sourceDirectory] : []),
      ...this.specialInstructionsDirectories,
    ];
    const filesystemTools = new FilesystemTools(additionalDirectories);

    const visionEnabled = this.visionMode !== "off" && !!this.visionModel;
    const allTools: ToolDefinition<any>[] = [
      ...this.browserSession.getTools(),
      ...this.testWriterTools.getTools(),
      ...filesystemTools.getTools(),
      ...(visionEnabled
        ? [createDescribeScreenshotTool(this.browserSession, this.client, this.visionModel!, this.model, this.visionMode)]
        : []),
    ];
    for (const t of allTools) this.toolHandlers.set(t.name, t);
    this.tools = allTools.map(toOllamaTool);

    const runtimeConfiguration = [
      "## Runtime configuration",
      `Target application URL: ${this.targetAppUrl}`,
      `Target application source directory: ${this.sourceDirectory ?? "Not configured"}`,
      `Generated test output directory: ${OUTPUT_DIR} (write_test_file creates ` +
        "<host>-<timestamp>/<flow-slug>/ under here — one session folder, one subfolder per " +
        "flow, holding that flow's spec and report(s) — do not write directly into this root " +
        "directory)",
      `Vision fallback: ${
        visionEnabled
          ? `enabled via describe_screenshot (${this.visionModel}, mode: ${this.visionMode})`
          : "disabled — no describe_screenshot tool this session; rely on accessibilitySnapshot"
      }`,
      `Allowed to ask the user questions: ${
        this.allowQuestions
          ? "yes"
          : "no — assume the most reasonable answer, document it, and keep going instead of asking"
      }`,
      ...(this.specialInstructions
        ? [`User-provided special instructions for this app:\n${this.specialInstructions}`]
        : []),
      ...(additionalDirectories.length > 0
        ? [`Directories referenced above that you already have read access to (via read_file/list_files/search_files): ${additionalDirectories.join(", ")}`]
        : []),
      "Remaining settings from nl-webt.config.json:",
      JSON.stringify(NL_WEBT_CONFIG, null, 2),
    ].join("\n");

    // Local models generally aren't tuned to volunteer multi-step tool use
    // the way Claude Code's own system prompt primes Claude to — this
    // one-paragraph nudge (Ollama's own docs recommend it) measurably
    // reduces "gives up/answers in prose after one tool call" behavior.
    // The explicit exception below matters just as much: without it, this
    // same "keep calling tools" bias makes a small model start exploring
    // in response to the server's post-connect readiness message (see
    // chat/server.ts) — which lands in this same message history as a
    // plain user turn — instead of recognizing it isn't a scenario at all.
    const agentLoopNote =
      "You are running in an autonomous agent loop: you can call tools across many turns, " +
      "observe each tool's result, and decide the next tool call yourself, without a human " +
      "in between. Once given an actual scenario to test, keep calling tools until it's fully " +
      "explored, verified, and written to a passing test file — only reply with plain text and " +
      "no tool calls once you truly have nothing further to do this turn. But if the latest " +
      "message is not itself a testing scenario (e.g. just a readiness/connection notice with " +
      "no scenario details), don't call any tool yet — reply in plain text and wait for a real " +
      "one first.";

    this.messages = [
      { role: "system", content: `${agentLoopNote}\n\n${agentSystemPrompt}\n\n${runtimeConfiguration}` },
    ];
  }

  send(text: string) {
    this.pendingUserMessages.push(text);
    void this.runTurn();
  }

  private async runTurn() {
    // Already running: the pushed message above is queued in
    // pendingUserMessages, and the loop below drains it once the in-flight
    // response finishes — no need (or ability) to start a second loop.
    if (this.running) return;
    this.running = true;
    try {
      for (let i = 0; i < MAX_TOOL_CALLS_PER_TURN; i++) {
        for (const queued of this.pendingUserMessages.splice(0)) {
          this.messages.push({ role: "user", content: queued });
        }
        let stream;
        try {
          stream = await this.client.chat({
            model: this.model,
            messages: this.messages,
            tools: this.tools,
            stream: true,
            options: { num_ctx: OLLAMA_NUM_CTX },
          });
        } catch (e) {
          this.onEvent({ type: "error", message: describeOllamaError(e, this.model) });
          return;
        }

        let content = "";
        const toolCalls: OllamaToolCall[] = [];
        try {
          for await (const chunk of stream) {
            if (chunk.message.content) content += chunk.message.content;
            if (chunk.message.tool_calls?.length) toolCalls.push(...chunk.message.tool_calls);
          }
        } catch (e) {
          this.onEvent({ type: "error", message: describeOllamaError(e, this.model) });
          return;
        }

        if (content.trim()) this.onEvent({ type: "assistant_text", text: content });
        this.messages.push({ role: "assistant", content, tool_calls: toolCalls.length ? toolCalls : undefined });

        if (toolCalls.length === 0) {
          // Nothing left to act on for now — but if a message arrived while
          // this response was in flight, there's more to respond to before
          // this is genuinely turn_done.
          if (this.pendingUserMessages.length === 0) return;
          continue;
        }

        for (const call of toolCalls) {
          this.onEvent({ type: "tool_call", name: call.function.name, input: call.function.arguments });
          const resultText = await this.dispatchTool(call);
          this.messages.push({ role: "tool", tool_name: call.function.name, content: resultText });
        }
      }
      this.onEvent({
        type: "error",
        message:
          `Stopped after ${MAX_TOOL_CALLS_PER_TURN} tool calls in one turn without finishing — ` +
          "this local model may be stuck in a loop. Try a smaller scenario, or switch to a " +
          "larger/more capable model.",
      });
    } finally {
      this.running = false;
      this.onEvent({ type: "turn_done" });
    }
  }

  private async dispatchTool(call: OllamaToolCall): Promise<string> {
    const t = this.toolHandlers.get(call.function.name);
    if (!t) return `Error: unknown tool "${call.function.name}".`;
    try {
      const result = await t.handler(call.function.arguments, undefined);
      return resultToText(result as { content: Array<{ type: string; text?: string }>; isError?: boolean });
    } catch (e) {
      return `Error: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  dispose() {
    this.browserSession.dispose();
  }
}

export function describeOllamaError(e: unknown, model: string): string {
  const message = e instanceof Error ? e.message : String(e);
  const lower = message.toLowerCase();
  if (lower.includes("econnrefused") || lower.includes("fetch failed")) {
    return `Could not reach Ollama at ${OLLAMA_HOST} — is it running? Start it with "ollama serve" ` +
      "(or open the Ollama app), then press Load Configs to Chat again.";
  }
  if (lower.includes("not found") && lower.includes(model.toLowerCase())) {
    return `Model "${model}" isn't installed locally. Run "ollama pull ${model}" and try again.`;
  }
  if (lower.includes("does not support tools")) {
    return `"${model}" doesn't support tool calling in Ollama, so it can't drive this app's ` +
      "browser/test-writer tools. Pick a model with native tool-calling support instead " +
      "(e.g. qwen2.5, qwen3, or llama3.1) — see the README for tested recommendations.";
  }
  return `Ollama error: ${message}`;
}
