import { describe, it, expect, vi, afterAll } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import {
  formatTimestamp,
  rewriteRelativeUrls,
  slugifyHost,
  stripAnsi,
  summarizePlaywrightReport,
  validateSpecFilename,
  TestWriterTools,
} from "./testWriterTools.js";
import { OUTPUT_DIR } from "../config.js";
import type { AgentEvent } from "../types/agentEvents.js";

// TestWriterTools resolves every path against config.js's OUTPUT_DIR at call
// time, so redirecting that to a throwaway temp directory is what keeps these
// tests from writing into the real repo-root generated/. TARGET_APP_URL is
// pinned to undefined so a developer's own .env can't change what these
// assertions see. Everything else is passed through, so adding a new config
// export can't silently break this mock.
vi.mock("../config.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../config.js")>();
  const os = await import("node:os");
  const nodePath = await import("node:path");
  const nodeFs = await import("node:fs/promises");
  const dir = await nodeFs.mkdtemp(nodePath.join(os.tmpdir(), "nl-webt-test-writer-"));
  return { ...original, OUTPUT_DIR: dir, TARGET_APP_URL: undefined };
});

// OUTPUT_DIR is the temp directory the mock above created, so this removes
// everything these tests wrote rather than leaving a directory per run behind
// in the system temp folder.
afterAll(async () => {
  await fs.rm(OUTPUT_DIR, { recursive: true, force: true });
});

function fakeBrowserSession(base64 = Buffer.from("fake-png-bytes").toString("base64")) {
  return { captureScreenshotBase64: vi.fn(async () => base64) };
}

function collectEvents() {
  const events: AgentEvent[] = [];
  return { events, onEvent: (e: AgentEvent) => events.push(e) };
}

function getTool(tools: ReturnType<TestWriterTools["getTools"]>, name: string) {
  const t = tools.find((t) => t.name === name);
  if (!t) throw new Error(`tool "${name}" not found`);
  return t;
}

// Pulls the relative path out of a "Wrote <path>. <trailing guidance>" reply.
// Non-greedy so it stops at the sentence-ending period, not one inside the
// path itself (e.g. "flow.spec.ts").
function extractWrittenPath(text: string): string {
  const match = text.match(/Wrote (.+?)\.(?: |$)/);
  if (!match) throw new Error(`could not find a written path in: ${text}`);
  return match[1];
}

describe("stripAnsi", () => {
  it("removes ANSI escape codes", () => {
    expect(stripAnsi("\x1b[31mred text\x1b[0m")).toBe("red text");
  });
  it("leaves plain text untouched", () => {
    expect(stripAnsi("plain text")).toBe("plain text");
  });
});

describe("formatTimestamp", () => {
  it("formats as year-month-day-hour-minute, zero-padded", () => {
    const date = new Date(2026, 6, 16, 9, 5); // months are 0-indexed: July
    expect(formatTimestamp(date)).toBe("2026-07-16-09-05");
  });
});

describe("slugifyHost", () => {
  it("slugifies a host with a port", () => {
    expect(slugifyHost("http://localhost:5173")).toBe("localhost-5173");
  });
  it("slugifies a host with no port", () => {
    expect(slugifyHost("https://staging.example.com")).toBe("staging-example-com");
  });
  it("falls back to unknown-host for undefined input", () => {
    expect(slugifyHost(undefined)).toBe("unknown-host");
  });
  it("falls back to slugifying the raw string when it isn't a valid URL", () => {
    expect(slugifyHost("not a url")).toBe("not-a-url");
  });
  it("falls back to unknown-host when nothing slug-safe survives", () => {
    expect(slugifyHost("///")).toBe("unknown-host");
  });
});

describe("validateSpecFilename", () => {
  it("accepts a plain .spec.ts filename and derives its slug", () => {
    expect(validateSpecFilename("login-with-valid-credentials.spec.ts")).toEqual({
      ok: true,
      basename: "login-with-valid-credentials.spec.ts",
      slug: "login-with-valid-credentials",
    });
  });
  it("rejects a filename containing path segments", () => {
    expect(validateSpecFilename("../escape.spec.ts").ok).toBe(false);
  });
  it("rejects a filename not ending in .spec.ts", () => {
    expect(validateSpecFilename("login.ts").ok).toBe(false);
  });
  it("slugifies unusual characters in the stem", () => {
    const result = validateSpecFilename("Login Flow!!.spec.ts");
    expect(result.ok && result.slug).toBe("login-flow");
  });
  it("falls back to the slug 'flow' when the stem has nothing slug-safe", () => {
    const result = validateSpecFilename("!!.spec.ts");
    expect(result.ok && result.slug).toBe("flow");
  });
});

describe("rewriteRelativeUrls", () => {
  const base = "http://localhost:5173";

  it("rewrites a relative goto() argument to an absolute URL", () => {
    expect(rewriteRelativeUrls(`await page.goto('/signup');`, base)).toBe(
      `await page.goto('http://localhost:5173/signup');`
    );
  });
  it("rewrites waitForURL and toHaveURL the same way", () => {
    const rewritten = rewriteRelativeUrls(
      `await page.waitForURL('/done'); await expect(page).toHaveURL("/done");`,
      base
    );
    expect(rewritten).toContain(`page.waitForURL('http://localhost:5173/done')`);
    expect(rewritten).toContain(`toHaveURL("http://localhost:5173/done")`);
  });
  it("does not touch an already-absolute URL", () => {
    const code = `await page.goto('http://localhost:5173/signup');`;
    expect(rewriteRelativeUrls(code, base)).toBe(code);
  });
  it("strips a trailing slash from baseUrl before joining", () => {
    expect(rewriteRelativeUrls(`await page.goto('/x');`, "http://localhost:5173/")).toBe(
      `await page.goto('http://localhost:5173/x');`
    );
  });
  // The rewrite is deliberately narrow (see its comment): it must only touch
  // plain quoted literals, never anything it could corrupt.
  it("leaves a template literal alone rather than mangling it", () => {
    const code = "await page.goto(`${base}/signup`);";
    expect(rewriteRelativeUrls(code, base)).toBe(code);
  });
  it("leaves an unrelated method with a relative-looking string alone", () => {
    const code = `await page.click('/not-a-url');`;
    expect(rewriteRelativeUrls(code, base)).toBe(code);
  });
});

describe("summarizePlaywrightReport", () => {
  it("summarizes a fully-passing report", () => {
    const raw = JSON.stringify({ suites: [], stats: { expected: 1, unexpected: 0, skipped: 0, flaky: 0 } });
    const { passed, summary } = summarizePlaywrightReport(raw, "a.spec.ts");
    expect(passed).toBe(true);
    expect(summary).toContain("PASSED");
    expect(summary).toContain("1 passed");
  });

  it("summarizes a failing report with the failing spec's error, ANSI stripped", () => {
    const raw = JSON.stringify({
      suites: [
        {
          specs: [
            {
              title: "shows an error",
              ok: false,
              tests: [{ results: [{ status: "failed", error: { message: "\x1b[31mExpected true\x1b[0m" } }] }],
            },
          ],
        },
      ],
      stats: { expected: 0, unexpected: 1, skipped: 0, flaky: 0 },
    });
    const { passed, summary } = summarizePlaywrightReport(raw, "a.spec.ts");
    expect(passed).toBe(false);
    expect(summary).toContain("FAILED");
    expect(summary).toContain("shows an error");
    expect(summary).toContain("Expected true");
    expect(summary).not.toContain("\x1b");
  });

  // The guard that stops "nothing actually ran" from being reported as a pass
  // — which would let the agent report a scenario finished with no coverage.
  it("does not report a pass when zero tests ran", () => {
    const raw = JSON.stringify({ suites: [], stats: { expected: 0, unexpected: 0, skipped: 0, flaky: 0 } });
    expect(summarizePlaywrightReport(raw, "a.spec.ts").passed).toBe(false);
  });

  it("does not report a pass when a top-level error is present, and surfaces it", () => {
    const raw = JSON.stringify({
      suites: [],
      errors: [{ message: "\x1b[31mNo tests found\x1b[0m" }],
      stats: { expected: 1, unexpected: 0, skipped: 0, flaky: 0 },
    });
    const { passed, summary } = summarizePlaywrightReport(raw, "a.spec.ts");
    expect(passed).toBe(false);
    expect(summary).toContain("No tests found");
    expect(summary).not.toContain("\x1b");
  });

  it("finds failing specs nested inside child suites", () => {
    const raw = JSON.stringify({
      suites: [{ suites: [{ specs: [{ title: "deeply nested failure", ok: false }] }] }],
      stats: { expected: 0, unexpected: 1, skipped: 0, flaky: 0 },
    });
    const { passed, summary } = summarizePlaywrightReport(raw, "a.spec.ts");
    expect(passed).toBe(false);
    expect(summary).toContain("deeply nested failure");
  });

  it("falls back to raw output when the JSON can't be parsed", () => {
    const { passed, summary } = summarizePlaywrightReport("not json", "a.spec.ts");
    expect(passed).toBe(false);
    expect(summary).toMatch(/Could not parse/);
  });
});

describe("TestWriterTools", () => {
  describe("write_test_file", () => {
    it("writes under <session>/<flow-slug>/, emits file_written, and absolutizes relative URLs", async () => {
      const { events, onEvent } = collectEvents();
      const tools = new TestWriterTools(onEvent, "http://localhost:5174").getTools();
      const result = await getTool(tools, "write_test_file").handler(
        { filename: "signup.spec.ts", code: `await page.goto('/signup');` },
        undefined
      );
      expect(result.isError).toBeUndefined();
      const written = events.find((e) => e.type === "file_written");
      if (written?.type !== "file_written") throw new Error("expected a file_written event");
      expect(written.filename).toBe("signup.spec.ts");
      const onDisk = await fs.readFile(path.join(OUTPUT_DIR, written.relativePath), "utf-8");
      expect(onDisk).toContain("http://localhost:5174/signup");
    });

    it("rejects a filename with path segments", async () => {
      const tools = new TestWriterTools(() => {}).getTools();
      const result = await getTool(tools, "write_test_file").handler(
        { filename: "../escape.spec.ts", code: "x" },
        undefined
      );
      expect(result.isError).toBe(true);
    });

    it("reuses the same flow folder when the same filename is written again (fix-up retry)", async () => {
      const tools = new TestWriterTools(() => {}).getTools();
      const first = await getTool(tools, "write_test_file").handler({ filename: "flow.spec.ts", code: "v1" }, undefined);
      const second = await getTool(tools, "write_test_file").handler({ filename: "flow.spec.ts", code: "v2" }, undefined);
      const relFirst = extractWrittenPath(first.content[0].text as string);
      const relSecond = extractWrittenPath(second.content[0].text as string);
      expect(relSecond).toBe(relFirst);
      // Updated in place, not left behind as a second "flow-2" directory.
      expect(await fs.readFile(path.join(OUTPUT_DIR, relSecond), "utf-8")).toBe("v2");
    });

    it("disambiguates two different filenames that slugify to the same flow name", async () => {
      const tools = new TestWriterTools(() => {}).getTools();
      const a = await getTool(tools, "write_test_file").handler({ filename: "login-flow.spec.ts", code: "a" }, undefined);
      const b = await getTool(tools, "write_test_file").handler({ filename: "Login Flow!!.spec.ts", code: "b" }, undefined);
      const relA = extractWrittenPath(a.content[0].text as string);
      const relB = extractWrittenPath(b.content[0].text as string);
      expect(path.dirname(relA)).not.toBe(path.dirname(relB));
      // Neither clobbered the other.
      expect(await fs.readFile(path.join(OUTPUT_DIR, relA), "utf-8")).toBe("a");
      expect(await fs.readFile(path.join(OUTPUT_DIR, relB), "utf-8")).toBe("b");
    });
  });

  describe("getCurrentFlow", () => {
    it("is undefined before any flow has been written", () => {
      const writer = new TestWriterTools(() => {});
      expect(writer.getCurrentFlow()).toBeUndefined();
    });

    it("resolves to the most recently written spec's path and flow folder", async () => {
      const writer = new TestWriterTools(() => {});
      const tools = writer.getTools();
      const result = await getTool(tools, "write_test_file").handler({ filename: "login.spec.ts", code: "x" }, undefined);
      const specRelativePath = extractWrittenPath(result.content[0].text as string);
      const flow = writer.getCurrentFlow();
      expect(flow?.specRelativePath).toBe(specRelativePath);
      expect(flow?.flowDirRelative).toBe(path.dirname(specRelativePath));
    });

    it("goes back to undefined once report_status(\"exploring\") resets for the next scenario", async () => {
      const writer = new TestWriterTools(() => {});
      const tools = writer.getTools();
      await getTool(tools, "write_test_file").handler({ filename: "login.spec.ts", code: "x" }, undefined);
      expect(writer.getCurrentFlow()).toBeDefined();
      await getTool(tools, "report_status").handler({ title: "Next scenario", status: "exploring" }, undefined);
      expect(writer.getCurrentFlow()).toBeUndefined();
    });
  });

  describe("write_report_file", () => {
    it("requires write_test_file to have run first", async () => {
      const tools = new TestWriterTools(() => {}).getTools();
      const result = await getTool(tools, "write_report_file").handler(
        { filename: "summary.md", content: "# report" },
        undefined
      );
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/call write_test_file first/);
    });

    it("rejects a filename with path segments", async () => {
      const tools = new TestWriterTools(() => {}).getTools();
      await getTool(tools, "write_test_file").handler({ filename: "flow.spec.ts", code: "x" }, undefined);
      const result = await getTool(tools, "write_report_file").handler(
        { filename: "../summary.md", content: "x" },
        undefined
      );
      expect(result.isError).toBe(true);
    });

    it("writes alongside the most recently written flow's spec", async () => {
      const tools = new TestWriterTools(() => {}).getTools();
      const spec = await getTool(tools, "write_test_file").handler({ filename: "flow.spec.ts", code: "x" }, undefined);
      const report = await getTool(tools, "write_report_file").handler(
        { filename: "summary.md", content: "# report" },
        undefined
      );
      expect(report.isError).toBeUndefined();
      const specRel = extractWrittenPath(spec.content[0].text as string);
      const reportRel = extractWrittenPath(report.content[0].text as string);
      expect(path.dirname(reportRel)).toBe(path.dirname(specRel));
      expect(await fs.readFile(path.join(OUTPUT_DIR, reportRel), "utf-8")).toBe("# report");
    });
  });

  describe("write_screenshot", () => {
    it("errors when no browser session is configured", async () => {
      const tools = new TestWriterTools(() => {}).getTools(); // no browserSession passed
      await getTool(tools, "write_test_file").handler({ filename: "flow.spec.ts", code: "x" }, undefined);
      const result = await getTool(tools, "write_screenshot").handler({ filename: "shot.png" }, undefined);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/no browser session/i);
    });

    it("errors when no flow folder exists yet", async () => {
      const tools = new TestWriterTools(() => {}, undefined, fakeBrowserSession() as any).getTools();
      const result = await getTool(tools, "write_screenshot").handler({ filename: "shot.png" }, undefined);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/call write_test_file first/);
    });

    it("rejects a filename with path segments, and one that isn't a .png", async () => {
      const tools = new TestWriterTools(() => {}, undefined, fakeBrowserSession() as any).getTools();
      await getTool(tools, "write_test_file").handler({ filename: "flow.spec.ts", code: "x" }, undefined);
      expect((await getTool(tools, "write_screenshot").handler({ filename: "../shot.png" }, undefined)).isError).toBe(true);
      expect((await getTool(tools, "write_screenshot").handler({ filename: "shot.jpg" }, undefined)).isError).toBe(true);
    });

    it("writes the captured PNG bytes alongside the flow's spec and suggests a Markdown reference", async () => {
      const pngBytes = Buffer.from("fake-png-bytes");
      const session = fakeBrowserSession(pngBytes.toString("base64"));
      const tools = new TestWriterTools(() => {}, undefined, session as any).getTools();
      const spec = await getTool(tools, "write_test_file").handler({ filename: "checkout.spec.ts", code: "x" }, undefined);
      const shot = await getTool(tools, "write_screenshot").handler(
        { filename: "confirmation.png", fullPage: true },
        undefined
      );
      expect(shot.isError).toBeUndefined();
      expect(shot.content[0].text).toContain("![alt text](confirmation.png)");
      const specRel = extractWrittenPath(spec.content[0].text as string);
      const shotRel = extractWrittenPath(shot.content[0].text as string);
      expect(path.dirname(shotRel)).toBe(path.dirname(specRel));
      expect((await fs.readFile(path.join(OUTPUT_DIR, shotRel))).equals(pngBytes)).toBe(true);
    });

    it("forwards selector and fullPage to the browser session unchanged", async () => {
      const session = fakeBrowserSession();
      const tools = new TestWriterTools(() => {}, undefined, session as any).getTools();
      await getTool(tools, "write_test_file").handler({ filename: "flow.spec.ts", code: "x" }, undefined);
      await getTool(tools, "write_screenshot").handler(
        { filename: "card.png", selector: "[data-testid=\"card\"]", fullPage: true },
        undefined
      );
      expect(session.captureScreenshotBase64).toHaveBeenCalledWith({
        selector: '[data-testid="card"]',
        fullPage: true,
      });
    });

    // Regression test: emitting file_written here overwrote the frontend's
    // single pendingFileWritten, so report_status "finished" announced the
    // screenshot — not the spec — as the file that passed verification.
    it("does not emit file_written, which would hijack the spec's 'passed verification' notice", async () => {
      const { events, onEvent } = collectEvents();
      const tools = new TestWriterTools(onEvent, undefined, fakeBrowserSession() as any).getTools();
      await getTool(tools, "write_test_file").handler({ filename: "flow.spec.ts", code: "x" }, undefined);
      await getTool(tools, "write_screenshot").handler({ filename: "shot.png" }, undefined);
      const written = events.filter((e) => e.type === "file_written");
      expect(written).toHaveLength(1);
      if (written[0].type !== "file_written") throw new Error("unreachable");
      expect(written[0].filename).toBe("flow.spec.ts");
    });

    it("reports a capture failure as an error result rather than throwing", async () => {
      const session = {
        captureScreenshotBase64: vi.fn(async () => {
          throw new Error("page closed");
        }),
      };
      const tools = new TestWriterTools(() => {}, undefined, session as any).getTools();
      await getTool(tools, "write_test_file").handler({ filename: "flow.spec.ts", code: "x" }, undefined);
      const result = await getTool(tools, "write_screenshot").handler({ filename: "shot.png" }, undefined);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("page closed");
    });
  });

  describe("report_status", () => {
    it("emits a status event", async () => {
      const { events, onEvent } = collectEvents();
      const tools = new TestWriterTools(onEvent).getTools();
      await getTool(tools, "report_status").handler({ title: "Sign in", status: "exploring" }, undefined);
      expect(events).toEqual([{ type: "status", title: "Sign in", status: "exploring" }]);
    });

    // Regression test: lastFlowSlug was only undefined-checked, never
    // scenario-scoped, so a screenshot or report written before the NEW
    // scenario's own write_test_file silently landed in the PREVIOUS
    // scenario's folder instead of erroring.
    it("resets the current flow on a new scenario, so a stale flow can't be reused", async () => {
      const tools = new TestWriterTools(() => {}, undefined, fakeBrowserSession() as any).getTools();
      await getTool(tools, "write_test_file").handler({ filename: "scenario-one.spec.ts", code: "x" }, undefined);
      await getTool(tools, "report_status").handler({ title: "Scenario two", status: "exploring" }, undefined);

      const shot = await getTool(tools, "write_screenshot").handler({ filename: "shot.png" }, undefined);
      expect(shot.isError).toBe(true);
      expect(shot.content[0].text).toMatch(/call write_test_file first/);

      const report = await getTool(tools, "write_report_file").handler({ filename: "summary.md", content: "x" }, undefined);
      expect(report.isError).toBe(true);
      expect(report.content[0].text).toMatch(/call write_test_file first/);
    });

    it("does not reset the flow on the mid-scenario verifying/finished statuses", async () => {
      const tools = new TestWriterTools(() => {}).getTools();
      await getTool(tools, "write_test_file").handler({ filename: "flow.spec.ts", code: "x" }, undefined);
      await getTool(tools, "report_status").handler({ title: "Flow", status: "verifying" }, undefined);
      const report = await getTool(tools, "write_report_file").handler({ filename: "summary.md", content: "x" }, undefined);
      expect(report.isError).toBeUndefined();
    });
  });

  describe("run_test_file", () => {
    it("rejects a relativePath that escapes the output directory, without running Playwright", async () => {
      const tools = new TestWriterTools(() => {}).getTools();
      const result = await getTool(tools, "run_test_file").handler({ relativePath: "../../etc/passwd" }, undefined);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/must stay inside the output directory/);
    });
  });
});
