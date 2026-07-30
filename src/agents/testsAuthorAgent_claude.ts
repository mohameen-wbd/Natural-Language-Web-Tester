import { AgentEvent } from "../types/agentEvents.js";
import { UserMessageQueue } from "../userMessageQueue.js";
import {
  query,
  Query,
  type McpServerStatus,
  type EffortLevel,
} from "@anthropic-ai/claude-agent-sdk";
import fs from "node:fs/promises";
import path from "node:path";
import { NL_WEBT_CONFIG, OUTPUT_DIR } from "../config.js";
import { BrowserSession } from "./browserTools.js";
import { TestWriterTools } from "./testWriterTools.js";

export class TestsAuthorAgent_claude {
  private onEvent: (e: AgentEvent) => void;
  private targetAppUrl: string;
  private sourceDirectory?: string;
  private specialInstructionsDirectories: string[];
  private specialInstructions?: string;
  private allowQuestions: boolean;
  private model: string;
  private effort: EffortLevel;
  private inputQueue = new UserMessageQueue();
  private running = false;
  private stream?: Query;
  private browserSession: BrowserSession;
  private testWriterTools: TestWriterTools;

  // targetAppUrl/sourceDirectory/specialInstructions/allowQuestions/model/
  // effort/headless are all resolved by the caller (env defaults or a
  // frontend override) so each connection can use different settings.
  // specialInstructionsDirectories are extra directories the caller found
  // referenced inside specialInstructions (e.g. another repo's test
  // conventions) and already confirmed exist and are readable.
  constructor(
    onEvent: (e: AgentEvent) => void,
    targetAppUrl: string,
    sourceDirectory: string | undefined,
    specialInstructionsDirectories: string[],
    specialInstructions: string | undefined,
    allowQuestions: boolean,
    model: string,
    effort: EffortLevel,
    headless: boolean
  ) {
    this.onEvent = onEvent;
    this.targetAppUrl = targetAppUrl;
    this.sourceDirectory = sourceDirectory;
    this.specialInstructionsDirectories = specialInstructionsDirectories;
    this.specialInstructions = specialInstructions;
    this.allowQuestions = allowQuestions;
    this.model = model;
    this.effort = effort;
    this.browserSession = new BrowserSession(headless);
    // Wrapped in an arrow function rather than passing this.onEvent directly:
    // field initializers run before the constructor body above assigns it.
    // Piggybacks on this same wrapper to close a headed browser window once
    // a scenario concludes (finished or failed) — see report_status in
    // tests-author.md, which always calls this last for a scenario, so no
    // further browser tool calls are expected to race the close. Headless
    // sessions have nothing visible to clean up, so this is skipped there;
    // either way, the next scenario's first browser tool call transparently
    // relaunches one via ensurePage().
    this.testWriterTools = new TestWriterTools((e) => {
      if (!headless && e.type === "status" && (e.status === "finished" || e.status === "failed")) {
        this.browserSession.dispose().catch(() => {});
      }
      this.onEvent(e);
    }, targetAppUrl, this.browserSession);
  }

  async loop() {
    if (!this.stream){
        this.onEvent({ type: "error", message: "FATAL: the stream is undefined"});
        return
    }
    try {
      for await (const message of this.stream) {
        if ((message.type === "assistant")) {
          for (const block of message.message.content) {
            if (block.type === "text" && block.text.trim()) {
              this.onEvent({ type: "assistant_text", text: block.text });
            } else if (block.type === "tool_use") {
              this.onEvent({
                type: "tool_call",
                name: block.name,
                input: block.input,
              });
            }
          }
        } else if (message.type === "result") {
          if (message.subtype !== "success") {
            this.onEvent({
              type: "error",
              message: `Turn ended: ${message.subtype}`,
            });
          }
          this.onEvent({ type: "turn_done" });
        }
      }
    } catch (err) {
      this.onEvent({ type: "error", message: (err as Error).message });
    } finally {
    this.running = false;
    this.stream = undefined;
  }
  }
   send(text: string) {
    this.inputQueue.push(text);
  }
  
dispose() {
  this.inputQueue.close();
  this.stream?.close();
  this.browserSession.dispose();
}

  async start() {
    if (this.running) return;
    this.running = true;
    const testWriter = this.testWriterTools.buildMcpServer();
    const browser = this.browserSession.buildMcpServer();
    const agentSystemPrompt = await fs.readFile(
      path.join(process.cwd(), "agents/tests-author.md"),
      "utf8"
    );
    const additionalDirectories = [
      ...(this.sourceDirectory ? [this.sourceDirectory] : []),
      ...this.specialInstructionsDirectories,
    ];
    const runtimeConfiguration = [
      "## Runtime configuration",
      `Target application URL: ${this.targetAppUrl}`,
      `Target application source directory: ${this.sourceDirectory ?? "Not configured"}`,
      `Generated test output directory: ${OUTPUT_DIR} (write_test_file creates ` +
        "<host>-<timestamp>/<flow-slug>/ under here — one session folder, one subfolder per " +
        "flow, holding that flow's spec and report(s) — do not write directly into this root " +
        "directory)",
      `Allowed to ask the user questions: ${
        this.allowQuestions
          ? "yes"
          : "no — assume the most reasonable answer, document it, and keep going instead of asking"
      }`,
      ...(this.specialInstructions
        ? [`User-provided special instructions for this app:\n${this.specialInstructions}`]
        : []),
      ...(this.specialInstructionsDirectories.length > 0
        ? [
            "Directories referenced above that you already have read access to " +
              `(via Read/Grep/Glob): ${this.specialInstructionsDirectories.join(", ")}`,
          ]
        : []),
      "Remaining settings from nl-webt.config.json:",
      JSON.stringify(NL_WEBT_CONFIG, null, 2),
    ].join("\n");

    this.stream = query({
      prompt: this.inputQueue,
      options: {
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: `${agentSystemPrompt}\n\n${runtimeConfiguration}`,
        },
        mcpServers: {
          browser,
          "test-writer": testWriter,
        },
        allowedTools: [
          "mcp__browser__*",
          "mcp__test-writer__*",
        ],
        // allowedTools only auto-approves those tools' permission prompts —
        // it does NOT limit which tools exist. Without this, the Claude Code
        // preset's full built-in toolset (Bash, Task/subagents, WebFetch,
        // Write, Edit, ToolSearch, ...) stays available too, and the model
        // can (and does) reach for e.g. Bash to grep through source instead
        // of the intended browser/test-writer tools — slow, unbounded, and
        // invisible to this app's event stream. Read/Grep/Glob stay enabled
        // since tests-author.md explicitly directs read-only inspection of
        // sourceDirectory (conventions, routes, components); everything else
        // built-in is disabled.
        tools: ["Read", "Grep", "Glob"],
        // bypassPermissions only skips the interactive "may I run this"
        // prompt — it does not expand which directories are visible. A path
        // outside cwd is denied regardless of permission mode unless it's
        // explicitly listed here, and since nothing in this app answers an
        // interactive permission request, an unlisted directory means a
        // hang (waiting on a decision that never arrives), not a clean deny.
        additionalDirectories: additionalDirectories.length > 0 ? additionalDirectories : undefined,
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
        maxTurns: 200,
        model: this.model,
        effort: this.effort,
        stderr: (data: string) => console.error("[claude-sdk]", data.trim()),
      },
    });

    // fire and forget
    this.loop()
    this.checkMcpServers()
  }

  // Both of our MCP servers are in-process SDK servers (no external
  // subprocess to spawn), so they should connect almost immediately. Poll
  // status briefly anyway and surface any failure to the frontend instead of
  // letting the model silently discover missing tools mid-conversation.
  private async checkMcpServers() {
    const stream = this.stream;
    if (!stream) return;
    // Only the servers we configure ourselves — ignore anything else the
    // CLI's global config might report (e.g. other integrations the user
    // has set up), which aren't this session's concern.
    const ourServers = ["browser", "test-writer"];
    const deadline = Date.now() + 20_000;
    let known: McpServerStatus[] = [];
    while (Date.now() < deadline) {
      let statuses: McpServerStatus[];
      try {
        statuses = await stream.mcpServerStatus();
      } catch {
        return; // stream already closed/disposed
      }
      known = statuses.filter((s) => ourServers.includes(s.name));
      const resolved =
        known.length === ourServers.length &&
        known.every((s) => s.status !== "pending");
      if (resolved) break;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    const foundNames = new Set(known.map((s) => s.name));
    const details = [
      ...known
        .filter((s) => s.status !== "connected")
        .map((s) => `${s.name} (${s.status}${s.error ? `: ${s.error}` : ""})`),
      ...ourServers
        .filter((name) => !foundNames.has(name))
        .map((name) => `${name} (never reported)`),
    ];
    if (details.length === 0) return;
    this.onEvent({
      type: "error",
      message:
        `MCP tool server(s) failed to connect: ${details.join(", ")}. Tools from ` +
        "them may be unavailable this session. Check the server console for the " +
        "cause — this can happen if a Claude Code enterprise/managed policy " +
        "blocks locally-defined MCP servers outright (look for a \"blocked by " +
        "enterprise policy\" line), or from an error thrown while building the " +
        "in-process tool server. Restart the session after fixing the underlying cause.",
    });
  }
}
