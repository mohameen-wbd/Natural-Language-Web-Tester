import { AgentEvent } from "../types/agentEvents.js";
import { UserMessageQueue } from "../userMessageQueue.js";
import {
  query,
  Query,
  type AgentDefinition,
  type McpServerStatus,
  type EffortLevel,
} from "@anthropic-ai/claude-agent-sdk";
import fs from "node:fs/promises";
import path from "node:path";
import { NL_WEBT_CONFIG, OUTPUT_DIR, PIPELINE_DEFAULTS, PIPELINE_PHASES, type PipelinePhase, type PipelineToggles } from "../config.js";
import { BrowserSession } from "./browserTools.js";
import { TestWriterTools } from "./testWriterTools.js";
import { PHASE_AGENT_NAMES, buildPhaseTask, enabledPhases, loadPhasePrompt } from "./pipeline.js";

// Each phase gets only what its agents/*.md persona actually needs to act:
// read-only source access plus the two test-writer tools relevant to it.
// None get the full test-writer surface (write_test_file, write_screenshot,
// report_status) — those belong to the tests-author persona driving them,
// not to a delegated review/report/recommend pass.
const PHASE_TOOLS: Record<PipelinePhase, string[]> = {
  review: ["Read", "Grep", "Glob", "mcp__test-writer__run_test_file", "mcp__test-writer__write_report_file"],
  report: ["Read", "Grep", "Glob", "mcp__test-writer__run_test_file", "mcp__test-writer__write_report_file"],
  recommend: ["Read", "Grep", "Glob", "mcp__test-writer__write_report_file"],
};

export class TestsAuthorAgent_claude {
  private onEvent: (e: AgentEvent) => void;
  private targetAppUrl: string;
  private sourceDirectory?: string;
  private specialInstructionsDirectories: string[];
  private specialInstructions?: string;
  private allowQuestions: boolean;
  private model: string;
  private effort: EffortLevel;
  private pipeline: PipelineToggles;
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
    headless: boolean,
    pipeline: PipelineToggles = PIPELINE_DEFAULTS
  ) {
    this.onEvent = onEvent;
    this.targetAppUrl = targetAppUrl;
    this.sourceDirectory = sourceDirectory;
    this.specialInstructionsDirectories = specialInstructionsDirectories;
    this.specialInstructions = specialInstructions;
    this.allowQuestions = allowQuestions;
    this.model = model;
    this.effort = effort;
    this.pipeline = pipeline;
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
      // Driven from here (rather than leaving it to tests-author.md to
      // remember) so it happens every time a scenario actually finishes,
      // regardless of what the model does or doesn't recall mid-session.
      if (e.type === "status" && e.status === "finished") {
        this.triggerPipelinePhases();
      }
      this.onEvent(e);
    }, targetAppUrl, this.browserSession);
  }

  // Queues one instruction listing every enabled phase in order, each with
  // its buildPhaseTask() context already resolved — the tests-author model
  // (which still owns the conversation; there's no separate orchestrator)
  // reads this and makes one Task call per phase, waiting for each to return
  // before starting the next. review -> report -> recommend, since report
  // reads the Playwright results run_test_file just persisted and recommend
  // reads report's own output. Fire-and-forget: `send` only pushes onto the
  // input queue, matching how a real chat message is delivered.
  private triggerPipelinePhases(): void {
    const phases = enabledPhases(this.pipeline);
    if (phases.length === 0) return;
    const flow = this.testWriterTools.getCurrentFlow();
    if (!flow) return;
    const steps = phases
      .map((phase, i) => {
        const task = buildPhaseTask(phase, { targetAppUrl: this.targetAppUrl, ...flow });
        return `${i + 1}. Call Task with subagent_type "${PHASE_AGENT_NAMES[phase]}" and this prompt:\n${task}`;
      })
      .join("\n\n");
    this.send(
      "This scenario's spec just passed verification. Before moving on to anything else " +
        "(the next scenario, or ending the conversation), run the following pipeline phase(s) " +
        "in order, waiting for each Task call to return before starting the next:\n\n" +
        `${steps}\n\n` +
        "Respond to each phase's findings as instructed by that phase's own persona (e.g. the " +
        "tests-reviewer's author-review protocol) before proceeding to the next phase."
    );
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
  // Every internal await inside BrowserSession.dispose() already swallows its
  // own failure, but that's an implementation detail of a class this one
  // doesn't own — .catch() here means a future change there can't turn a
  // teardown failure into an unhandled rejection that takes the whole
  // process down (see disposeAgent in chat/server.ts, which this feeds into).
  this.browserSession.dispose().catch(() => {});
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
    const activePhases = enabledPhases(this.pipeline);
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
      `Pipeline phases enabled this session: ${
        activePhases.length > 0
          ? `${activePhases.join(", ")} — you'll be told exactly when and how to run each via Task ` +
            "once a scenario's spec passes verification; skip any phase not listed here entirely."
          : "none — go straight from a passing verification to the next scenario (or done)."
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

    // Registered regardless of which phases are enabled this session (a
    // fixed, cheap set of static definitions) — enabledPhases only gates
    // whether triggerPipelinePhases ever asks the model to invoke one via
    // Task, not whether it CAN be invoked.
    const agents: Record<string, AgentDefinition> = {};
    for (const phase of PIPELINE_PHASES) {
      agents[PHASE_AGENT_NAMES[phase]] = {
        description: `Runs the ${phase} phase of the NL-WebT testing pipeline (see agents/${
          phase === "review" ? "tests-reviewer" : phase === "report" ? "reporter" : "recommender"
        }.md).`,
        prompt: await loadPhasePrompt(phase),
        tools: PHASE_TOOLS[phase],
        mcpServers: ["test-writer"],
      };
    }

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
          "Task",
        ],
        // allowedTools only auto-approves those tools' permission prompts —
        // it does NOT limit which tools exist. Without this, the Claude Code
        // preset's full built-in toolset (Bash, WebFetch, Write, Edit,
        // ToolSearch, ...) stays available too, and the model can (and does)
        // reach for e.g. Bash to grep through source instead of the intended
        // browser/test-writer tools — slow, unbounded, and invisible to this
        // app's event stream. Read/Grep/Glob stay enabled since
        // tests-author.md explicitly directs read-only inspection of
        // sourceDirectory (conventions, routes, components); Task is what
        // lets it delegate to the review/report/recommend subagents
        // registered below (triggerPipelinePhases tells it when); everything
        // else built-in is disabled.
        tools: ["Read", "Grep", "Glob", "Task"],
        agents,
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
