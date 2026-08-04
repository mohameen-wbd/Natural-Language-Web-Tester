import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";
import type { AgentEvent } from "../types/agentEvents.js";

// The agent loop is the part of the Ollama runner the Claude SDK would
// otherwise provide: turn sequencing, tool dispatch, the mid-turn message
// queue, and the runaway backstop. Everything it touches outside itself (the
// Ollama HTTP client, a real browser, the filesystem) is mocked, so what's
// under test is only that loop's own behavior.
const chat = vi.hoisted(() => vi.fn());
const dispose = vi.hoisted(() => vi.fn(async () => {}));
const agentToolHandler = vi.hoisted(() => vi.fn());
// The runner wraps its own onEvent before handing it to TestWriterTools (to
// auto-close a headed browser when a scenario ends); capturing that wrapper
// is how the tests below reach it.
const wrappedOnEvent = vi.hoisted(() => ({ current: (_e: any) => {} }));
// undefined by default (no flow written yet this session); pipeline tests
// below set it to a fixed flow to exercise runPipelinePhases.
const getCurrentFlowMock = vi.hoisted(() => vi.fn((): any => undefined));

vi.mock("ollama", () => ({ Ollama: class { chat = chat; } }));
vi.mock("./browserTools.js", () => ({
  BrowserSession: class {
    getTools() {
      return [];
    }
    dispose = dispose;
  },
}));
vi.mock("./filesystemTools.js", () => ({
  FilesystemTools: class {
    getTools() {
      return [];
    }
  },
}));
vi.mock("./testWriterTools.js", () => ({
  TestWriterTools: class {
    constructor(onEvent: (e: any) => void) {
      wrappedOnEvent.current = onEvent;
    }
    getTools() {
      return [
        {
          name: "report_status",
          description: "d",
          inputSchema: { status: z.string() },
          handler: agentToolHandler,
        },
      ];
    }
    getCurrentFlow = getCurrentFlowMock;
  },
}));
// The runner reads agents/tests-author.md (and each agents/*.md phase
// persona) off disk — a fixed stand-in works for all of them here, since
// what's under test is control flow (which phases run, in what order, with
// what message history), not any particular persona's actual content.
vi.mock("node:fs/promises", () => ({ default: { readFile: vi.fn(async () => "# system prompt") } }));

import { TestsAuthorAgent_ollama } from "./testsAuthorAgent_ollama.js";

// Ollama's chat(stream: true) resolves to an async iterable of partial
// messages; this builds one turn's worth of chunks.
function streamOf(chunks: Array<{ content?: string; toolCalls?: Array<{ name: string; args?: any }> }>) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) {
        yield {
          message: {
            content: chunk.content ?? "",
            tool_calls: chunk.toolCalls?.map((c) => ({
              function: { name: c.name, arguments: c.args ?? {} },
            })),
          },
        };
      }
    },
  };
}

const textTurn = (text: string) => streamOf([{ content: text }]);
const toolTurn = (name: string, args: any = {}) => streamOf([{ toolCalls: [{ name, args }] }]);

// The runner mutates one `messages` array in place, so reading it back off
// chat.mock.calls would show the final state rather than the state at that
// call. Each request's messages are copied here as it happens instead.
let sentMessages: any[][] = [];

// Queues one reply per model round trip, in order, optionally running a side
// effect (e.g. a mid-turn send) when that round trip starts.
function queueReplies(...replies: Array<{ stream: any; onCall?: () => void }>) {
  for (const reply of replies) {
    chat.mockImplementationOnce(async (request: any) => {
      sentMessages.push(request.messages.map((m: any) => ({ ...m })));
      reply.onCall?.();
      return reply.stream;
    });
  }
}

// Same, but for every remaining round trip — for the never-settles case.
function alwaysReply(stream: any) {
  chat.mockImplementation(async (request: any) => {
    sentMessages.push(request.messages.map((m: any) => ({ ...m })));
    return stream;
  });
}

function makeAgent({
  headless = true,
  pipeline,
}: { headless?: boolean; pipeline?: { review: boolean; report: boolean; recommend: boolean } } = {}) {
  const events: AgentEvent[] = [];
  const agent = new TestsAuthorAgent_ollama(
    (e) => events.push(e),
    "http://localhost:5174",
    undefined,
    [],
    undefined,
    false,
    "qwen3:4b",
    headless,
    "off",
    undefined,
    pipeline
  );
  return { agent, events };
}

// send() is deliberately fire-and-forget, so tests wait on the loop's own
// turn_done rather than guessing with timers.
function waitForTurnDone(events: AgentEvent[], count = 1) {
  return vi.waitFor(() => {
    const done = events.filter((e) => e.type === "turn_done").length;
    if (done < count) throw new Error(`waiting for ${count} turn_done, saw ${done}`);
  });
}

const lastMessageOf = (callIndex: number) => sentMessages[callIndex].at(-1);

beforeEach(() => {
  chat.mockReset();
  dispose.mockReset();
  agentToolHandler.mockReset();
  agentToolHandler.mockResolvedValue({ content: [{ type: "text", text: "tool ok" }] });
  getCurrentFlowMock.mockReset();
  getCurrentFlowMock.mockReturnValue(undefined);
  sentMessages = [];
});

describe("TestsAuthorAgent_ollama loop", () => {
  it("start() is idempotent — a second call must not stack another system prompt", async () => {
    const { agent, events } = makeAgent();
    await agent.start();
    await agent.start();
    queueReplies({ stream: textTurn("hi") });
    agent.send("hello");
    await waitForTurnDone(events);
    expect(sentMessages[0].filter((m) => m.role === "system")).toHaveLength(1);
  });

  it("emits assistant_text then turn_done for a plain text reply", async () => {
    const { agent, events } = makeAgent();
    await agent.start();
    queueReplies({ stream: textTurn("Here is my answer.") });
    agent.send("what can you do?");
    await waitForTurnDone(events);
    expect(events.map((e) => e.type)).toEqual(["assistant_text", "turn_done"]);
    expect(events[0]).toMatchObject({ text: "Here is my answer." });
  });

  it("does not emit assistant_text for a whitespace-only reply", async () => {
    const { agent, events } = makeAgent();
    await agent.start();
    queueReplies({ stream: textTurn("   \n  ") });
    agent.send("hi");
    await waitForTurnDone(events);
    expect(events.some((e) => e.type === "assistant_text")).toBe(false);
  });

  it("accumulates content streamed across multiple chunks", async () => {
    const { agent, events } = makeAgent();
    await agent.start();
    queueReplies({ stream: streamOf([{ content: "Hello " }, { content: "world" }]) });
    agent.send("hi");
    await waitForTurnDone(events);
    expect(events[0]).toMatchObject({ type: "assistant_text", text: "Hello world" });
  });

  it("runs a tool call, feeds its result back, and finishes on the next text reply", async () => {
    const { agent, events } = makeAgent();
    await agent.start();
    queueReplies({ stream: toolTurn("report_status", { status: "exploring" }) }, { stream: textTurn("done") });
    agent.send("test the login flow");
    await waitForTurnDone(events);

    expect(agentToolHandler).toHaveBeenCalledWith({ status: "exploring" }, undefined);
    expect(events.find((e) => e.type === "tool_call")).toMatchObject({ name: "report_status" });
    // The tool's output must reach the model as a tool-role message.
    expect(lastMessageOf(1)).toEqual({
      role: "tool",
      tool_name: "report_status",
      content: "tool ok",
    });
  });

  it("reports an unknown tool back to the model instead of throwing", async () => {
    const { agent, events } = makeAgent();
    await agent.start();
    queueReplies({ stream: toolTurn("no_such_tool") }, { stream: textTurn("ok") });
    agent.send("go");
    await waitForTurnDone(events);
    expect(lastMessageOf(1).content).toMatch(/unknown tool "no_such_tool"/);
  });

  it("reports a throwing tool back to the model instead of failing the turn", async () => {
    const { agent, events } = makeAgent();
    await agent.start();
    agentToolHandler.mockRejectedValueOnce(new Error("browser exploded"));
    queueReplies({ stream: toolTurn("report_status") }, { stream: textTurn("recovered") });
    agent.send("go");
    await waitForTurnDone(events);
    expect(lastMessageOf(1).content).toMatch(/browser exploded/);
    expect(events.some((e) => e.type === "error")).toBe(false);
  });

  it("replaces an image tool result with a note, since the text model can't read it", async () => {
    const { agent, events } = makeAgent();
    await agent.start();
    agentToolHandler.mockResolvedValueOnce({ content: [{ type: "image", data: "b64" }] });
    queueReplies({ stream: toolTurn("report_status") }, { stream: textTurn("ok") });
    agent.send("go");
    await waitForTurnDone(events);
    expect(lastMessageOf(1).content).toMatch(/image content omitted/);
  });

  it("surfaces a connection failure as a friendly error and still ends the turn", async () => {
    const { agent, events } = makeAgent();
    await agent.start();
    chat.mockRejectedValueOnce(new Error("connect ECONNREFUSED 127.0.0.1:11434"));
    agent.send("go");
    await waitForTurnDone(events);
    const error = events.find((e) => e.type === "error");
    if (error?.type !== "error") throw new Error("expected an error event");
    expect(error.message).toMatch(/ollama serve/i);
    // turn_done must still fire, or the chat UI leaves the composer disabled.
    expect(events.at(-1)?.type).toBe("turn_done");
  });

  it("surfaces a mid-stream failure the same way", async () => {
    const { agent, events } = makeAgent();
    await agent.start();
    chat.mockImplementationOnce(async () => ({
      async *[Symbol.asyncIterator]() {
        yield { message: { content: "partial" } };
        throw new Error("fetch failed");
      },
    }));
    agent.send("go");
    await waitForTurnDone(events);
    expect(events.some((e) => e.type === "error")).toBe(true);
    expect(events.at(-1)?.type).toBe("turn_done");
  });

  it("drains a message that arrived mid-turn instead of dropping it", async () => {
    const { agent, events } = makeAgent();
    await agent.start();
    // The first reply has no tool calls, but a second user message lands while
    // it is in flight — the loop must keep going rather than call it a turn.
    queueReplies(
      { stream: textTurn("first answer"), onCall: () => agent.send("and also check the cart") },
      { stream: textTurn("second answer") }
    );
    agent.send("check the login flow");
    await waitForTurnDone(events);

    expect(chat).toHaveBeenCalledTimes(2);
    expect(sentMessages[1].filter((m) => m.role === "user").map((m) => m.content)).toEqual([
      "check the login flow",
      "and also check the cart",
    ]);
    // Both messages were answered within a single turn.
    expect(events.filter((e) => e.type === "turn_done")).toHaveLength(1);
  });

  it("does not start a second concurrent loop while one is already running", async () => {
    const { agent, events } = makeAgent();
    await agent.start();
    queueReplies(
      {
        stream: textTurn("answer"),
        onCall: () => {
          agent.send("second");
          agent.send("third");
        },
      },
      { stream: textTurn("final") }
    );
    agent.send("first");
    await waitForTurnDone(events);
    // One loop, one turn_done — not one per send().
    expect(events.filter((e) => e.type === "turn_done")).toHaveLength(1);
  });

  it("stops with an explanatory error once the runaway backstop is hit", async () => {
    const { agent, events } = makeAgent();
    await agent.start();
    // Always asks for another tool call, never settling — exactly the
    // local-model loop this backstop exists for.
    alwaysReply(toolTurn("report_status"));
    agent.send("go");
    await waitForTurnDone(events);
    const error = events.find((e) => e.type === "error");
    if (error?.type !== "error") throw new Error("expected an error event");
    expect(error.message).toMatch(/Stopped after 60/);
    expect(chat).toHaveBeenCalledTimes(60);
  });

  it("dispose tears down the browser session", async () => {
    const { agent } = makeAgent();
    await agent.start();
    agent.dispose();
    expect(dispose).toHaveBeenCalled();
  });

  // A headed run leaves a visible window behind, so it's closed once the
  // scenario concludes; a headless one has nothing to clean up and must not
  // pay for a teardown/relaunch cycle between scenarios.
  describe("headed browser cleanup on scenario end", () => {
    it("closes the browser when a headed scenario finishes or fails", async () => {
      const { agent, events } = makeAgent({ headless: false });
      await agent.start();
      wrappedOnEvent.current({ type: "status", title: "Flow", status: "finished" });
      expect(dispose).toHaveBeenCalledTimes(1);
      wrappedOnEvent.current({ type: "status", title: "Flow", status: "failed" });
      expect(dispose).toHaveBeenCalledTimes(2);
      // The event still reaches the caller either way.
      expect(events.filter((e) => e.type === "status")).toHaveLength(2);
    });

    it("leaves the browser alone mid-scenario, and entirely alone when headless", async () => {
      const { agent } = makeAgent({ headless: false });
      await agent.start();
      wrappedOnEvent.current({ type: "status", title: "Flow", status: "exploring" });
      wrappedOnEvent.current({ type: "status", title: "Flow", status: "verifying" });
      expect(dispose).not.toHaveBeenCalled();

      const headless = makeAgent({ headless: true });
      await headless.agent.start();
      wrappedOnEvent.current({ type: "status", title: "Flow", status: "finished" });
      expect(dispose).not.toHaveBeenCalled();
    });
  });

  // Pipeline phases are triggered from inside the tool-dispatch loop itself
  // (not the onEvent wrapper above, which the browser-cleanup tests call
  // directly) — only a genuine report_status("finished") *tool call* reaches
  // this code path, which is why those tests above don't also start a phase.
  describe("pipeline phases", () => {
    const flow = { specRelativePath: "host-ts/login/login.spec.ts", flowDirRelative: "host-ts/login" };

    it("runs the enabled phase after report_status(\"finished\"), with a fresh message history and narrowed tools", async () => {
      const { agent, events } = makeAgent({ pipeline: { review: true, report: false, recommend: false } });
      await agent.start();
      getCurrentFlowMock.mockReturnValue(flow);
      queueReplies(
        { stream: toolTurn("report_status", { status: "finished" }) },
        { stream: textTurn("looks good") }, // the review phase's own turn
        { stream: textTurn("done") } // the scenario resuming after the phase
      );
      agent.send("test the login flow");
      await waitForTurnDone(events);

      expect(chat).toHaveBeenCalledTimes(3);
      // The phase's own call gets a fresh history — its system prompt plus
      // exactly one task message, none of the scenario's own conversation.
      expect(sentMessages[1]).toHaveLength(2);
      expect(sentMessages[1][0]).toMatchObject({ role: "system" });
      expect(sentMessages[1][1]).toMatchObject({ role: "user" });
      expect((sentMessages[1][1].content as string)).toContain(flow.specRelativePath);
      // Narration announces which phase is running.
      expect(events.some((e) => e.type === "assistant_text" && e.text.includes("tests-reviewer"))).toBe(true);
    });

    it("runs multiple enabled phases in order: review, then report, then recommend", async () => {
      const { agent, events } = makeAgent({ pipeline: { review: true, report: true, recommend: true } });
      await agent.start();
      getCurrentFlowMock.mockReturnValue(flow);
      queueReplies(
        { stream: toolTurn("report_status", { status: "finished" }) },
        { stream: textTurn("review done") },
        { stream: textTurn("report done") },
        { stream: textTurn("recommend done") },
        { stream: textTurn("scenario resumes") }
      );
      agent.send("go");
      await waitForTurnDone(events);

      expect(chat).toHaveBeenCalledTimes(5);
      const narration = events
        .filter((e) => e.type === "assistant_text" && e.text.startsWith("— starting"))
        .map((e) => (e as { text: string }).text);
      expect(narration).toEqual([
        "— starting tests-reviewer phase —",
        "— starting test-reporter phase —",
        "— starting test-recommender phase —",
      ]);
    });

    it("skips pipeline phases entirely when none are enabled", async () => {
      const { agent, events } = makeAgent({ pipeline: { review: false, report: false, recommend: false } });
      await agent.start();
      getCurrentFlowMock.mockReturnValue(flow);
      queueReplies({ stream: toolTurn("report_status", { status: "finished" }) }, { stream: textTurn("done") });
      agent.send("go");
      await waitForTurnDone(events);
      expect(chat).toHaveBeenCalledTimes(2);
    });

    it("skips pipeline phases when no flow has been written yet this scenario", async () => {
      const { agent, events } = makeAgent({ pipeline: { review: true, report: false, recommend: false } });
      await agent.start();
      getCurrentFlowMock.mockReturnValue(undefined);
      queueReplies({ stream: toolTurn("report_status", { status: "finished" }) }, { stream: textTurn("done") });
      agent.send("go");
      await waitForTurnDone(events);
      expect(chat).toHaveBeenCalledTimes(2);
    });

    it("does not run pipeline phases for a status other than \"finished\"", async () => {
      const { agent, events } = makeAgent({ pipeline: { review: true, report: false, recommend: false } });
      await agent.start();
      getCurrentFlowMock.mockReturnValue(flow);
      queueReplies({ stream: toolTurn("report_status", { status: "failed" }) }, { stream: textTurn("done") });
      agent.send("go");
      await waitForTurnDone(events);
      expect(chat).toHaveBeenCalledTimes(2);
    });
  });
});
