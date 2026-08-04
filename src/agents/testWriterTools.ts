import { AgentEvent } from "../types/agentEvents.js";
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { tool, type ToolDefinition } from "./toolDefinition.js";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { NL_WEBT_CONFIG, OUTPUT_DIR, OUTPUT_PATH, TARGET_APP_URL } from "../config.js";
import type { BrowserSession } from "./browserTools.js";

const TEST_RUN_TIMEOUT_MS = 120_000;

function errText(message: string) {
  return {
    content: [{ type: "text" as const, text: `Error: ${message}` }],
    isError: true,
  };
}

function err(e: unknown) {
  return errText(e instanceof Error ? e.message : String(e));
}

export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;]*m/g, "");
}

// Resolves @playwright/test's CLI script and runs it directly with `node`,
// rather than shelling out to `npx playwright` — that depends on npx/PATH
// and on node_modules/.bin symlinks existing, neither of which is
// guaranteed in every environment this runs in.
function runPlaywrightCli(args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const cliPath = createRequire(import.meta.url).resolve("@playwright/test/cli");
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [cliPath, ...args],
      { cwd: process.cwd(), timeout: TEST_RUN_TIMEOUT_MS, maxBuffer: 20 * 1024 * 1024, env },
      (error, stdout) => {
        // Playwright's CLI exits non-zero when tests fail, which is a
        // normal, expected outcome carried in the JSON on stdout — not a
        // process-launch failure. Only reject when there's truly no JSON to
        // parse (spawn error, or the timeout killed it before it wrote anything).
        if (error && !stdout?.trim()) {
          reject(error);
          return;
        }
        resolve(stdout);
      }
    );
  });
}

interface PlaywrightJsonResult {
  status: string;
  error?: { message?: string };
}
interface PlaywrightJsonTest {
  results?: PlaywrightJsonResult[];
}
interface PlaywrightJsonSpec {
  title: string;
  ok: boolean;
  tests?: PlaywrightJsonTest[];
}
interface PlaywrightJsonSuite {
  specs?: PlaywrightJsonSpec[];
  suites?: PlaywrightJsonSuite[];
}
interface PlaywrightJsonReport {
  suites?: PlaywrightJsonSuite[];
  errors?: { message?: string }[];
  stats?: { expected?: number; unexpected?: number; skipped?: number; flaky?: number };
}

export function summarizePlaywrightReport(
  raw: string,
  relativePath: string
): { passed: boolean; summary: string } {
  let report: PlaywrightJsonReport;
  try {
    report = JSON.parse(raw);
  } catch {
    return {
      passed: false,
      summary: `Could not parse Playwright's output for ${relativePath}. Raw output:\n${raw.slice(0, 2000)}`,
    };
  }

  const failingSpecs: { title: string; error?: string }[] = [];
  const walk = (suites: PlaywrightJsonSuite[] | undefined) => {
    for (const suite of suites ?? []) {
      for (const spec of suite.specs ?? []) {
        if (!spec.ok) {
          const firstError = spec.tests
            ?.flatMap((t) => t.results ?? [])
            .find((r) => r.error?.message)?.error?.message;
          failingSpecs.push({
            title: spec.title,
            error: firstError ? stripAnsi(firstError) : undefined,
          });
        }
      }
      walk(suite.suites);
    }
  };
  walk(report.suites);

  const { expected = 0, unexpected = 0, skipped = 0, flaky = 0 } = report.stats ?? {};
  const topErrors = (report.errors ?? [])
    .map((e) => e.message)
    .filter((m): m is string => Boolean(m));
  const passed = expected > 0 && unexpected === 0 && topErrors.length === 0;

  const lines = [
    `${relativePath}: ${passed ? "PASSED" : "FAILED"} ` +
      `(${expected} passed, ${unexpected} failed, ${flaky} flaky, ${skipped} skipped)`,
  ];
  for (const spec of failingSpecs) {
    lines.push(`  ✗ ${spec.title}${spec.error ? `: ${spec.error}` : ""}`);
  }
  for (const topError of topErrors) {
    lines.push(`  ${stripAnsi(topError)}`);
  }
  return { passed, summary: lines.join("\n") };
}

// "<year>-<month>-<day>-<hour>-<minute>", e.g. "2026-07-16-12-05". Local
// time, human-readable rather than an ISO/epoch stamp, since this is meant
// to be skimmed in a file listing.
export function formatTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
  ].join("-");
}

// Turns a target app URL into a filesystem-safe slug for the session
// folder, e.g. "http://localhost:5173" -> "localhost-5173",
// "https://staging.example.com" -> "staging-example-com". Falls back to
// "unknown-host" when there's no URL at all (direct mode with no
// NL_WEBT_TARGET_APP_URL set) rather than erroring — the folder is still
// useful without it, just less specific.
export function slugifyHost(url: string | undefined): string {
  if (!url) return "unknown-host";
  let host: string;
  try {
    const parsed = new URL(url);
    host = parsed.port ? `${parsed.hostname}-${parsed.port}` : parsed.hostname;
  } catch {
    host = url;
  }
  return (
    host
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "unknown-host"
  );
}

type FilenameValidation =
  | { ok: true; basename: string; slug: string }
  | { ok: false; error: string };

// Written specs are meant to be self-contained: runnable standalone with a
// bare `npx playwright test <file>`, forever, regardless of what's later in
// .env, chat-ui-defaults.config.json, or playwright.config.ts's baseURL —
// none of which are guaranteed to still match (or even exist) whenever this
// file is next run. The agent is instructed to write the absolute URL
// itself (see agents/tests-author.md), but this is a safety net for the
// obvious case it doesn't: a bare relative ("/...") string literal passed to
// one of the few Playwright APIs that silently resolve it against baseURL —
// page.goto(), page.waitForURL(), and expect(page).toHaveURL() all do this,
// and all fail the exact same way goto() does once baseURL isn't set.
// Deliberately narrow — it only rewrites a plain quoted string literal, so
// it can't mangle template literals, extra args, or other option objects.
export function rewriteRelativeUrls(code: string, baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return code.replace(
    /\.(goto|waitForURL|toHaveURL)\(\s*(['"])\/([^'"]*)\2/g,
    (_match, method: string, quote: string, restOfPath: string) =>
      `.${method}(${quote}${base}/${restOfPath}${quote}`
  );
}

// Rejects path segments (no escaping OUTPUT_DIR) and enforces the .spec.ts
// convention; derives a filesystem-safe slug from the stem for the flow's
// dated subfolder name.
export function validateSpecFilename(filename: string): FilenameValidation {
  const basename = path.basename(filename);
  if (basename !== filename) {
    return { ok: false, error: `"${filename}" must be a plain filename with no path segments.` };
  }
  if (!basename.endsWith(".spec.ts")) {
    return { ok: false, error: `"${filename}" must end in ".spec.ts".` };
  }
  const stem = basename.slice(0, -".spec.ts".length);
  const slug =
    stem
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "flow";
  return { ok: true, basename, slug };
}

/**
 * The `write_test_file` / `write_report_file` / `write_screenshot` /
 * `report_status` / `run_test_file` tools, independent of any particular MCP
 * transport. `getTools()` returns the raw tool list so callers can register
 * them under any `createSdkMcpServer` (the chat server keeps them as their
 * own named "test-writer" server via `buildMcpServer()`; the standalone
 * stdio server in `src/mcpServer.ts` merges them into one combined server
 * alongside the browser tools instead).
 */
export class TestWriterTools {
  private onEvent: (e: AgentEvent) => void;
  // Only set by the chat server (a session can override the target app URL
  // beyond whatever's in .env); left undefined in direct mode, where
  // run_test_file's spawned CLI process just inherits the ambient
  // NL_WEBT_TARGET_APP_URL from .env as-is.
  private targetAppUrl?: string;
  // Shared with the caller's own `browser` tool server — write_screenshot
  // reuses its existing page/context rather than owning a second browser,
  // so a screenshot always reflects whatever state exploration left the
  // page in.
  private browserSession?: BrowserSession;
  // One folder per session — "<host>-<year>-<month>-<day>-<hour>-<minute>"
  // — computed once so every flow tested against the same target in this
  // session lands together, instead of each flow getting its own
  // separately-timestamped top-level folder.
  private readonly sessionDirName: string;
  // Keyed by spec basename so retries of the same scenario reuse their flow
  // subfolder (named after the slug) instead of minting a new one per
  // write_test_file call; lastFlowSlug also tells write_report_file where
  // to put non-.spec.ts files. usedFlowSlugs disambiguates two genuinely
  // different scenarios that happen to slugify to the same name within one
  // session (retries of the *same* filename intentionally reuse theirs).
  private flowDirsByFilename = new Map<string, string>();
  private usedFlowSlugs = new Set<string>();
  private lastFlowSlug?: string;
  // The spec most recently written, so the post-authoring pipeline phases
  // (review/report/recommend) can be told exactly which file to look at
  // without the model having to restate a path it might get wrong.
  private lastSpecRelativePath?: string;

  constructor(onEvent: (e: AgentEvent) => void, targetAppUrl?: string, browserSession?: BrowserSession) {
    this.onEvent = onEvent;
    this.targetAppUrl = targetAppUrl;
    this.browserSession = browserSession;
    // Falls back to the ambient NL_WEBT_TARGET_APP_URL from .env in direct
    // mode, where no per-session targetAppUrl is passed in at all.
    this.sessionDirName = `${slugifyHost(targetAppUrl ?? TARGET_APP_URL)}-${formatTimestamp(new Date())}`;
  }

  // Lets the pipeline phases (review/report/recommend) address the exact
  // file write_test_file just produced, instead of the calling agent (or, for
  // the Claude runner, a Task-delegated subagent) having to restate a path it
  // could get wrong. undefined before any flow has been written this session,
  // or once report_status("exploring") has reset lastFlowSlug for a new one.
  getCurrentFlow(): { specRelativePath: string; flowDirRelative: string } | undefined {
    if (!this.lastFlowSlug || !this.lastSpecRelativePath) return undefined;
    return {
      specRelativePath: this.lastSpecRelativePath,
      flowDirRelative: path.join(this.sessionDirName, this.lastFlowSlug),
    };
  }

  // Shared by write_report_file and write_screenshot: both write a supporting
  // artifact into the current flow's folder, so both need the same "does a
  // flow exist yet" and "is this a plain filename" checks and the same path
  // construction. Returns the resolved paths, or the message to hand back to
  // the model.
  private resolveFlowArtifact(
    filename: string
  ):
    | { ok: true; basename: string; flowDir: string; relativePath: string }
    | { ok: false; error: string } {
    if (!this.lastFlowSlug) {
      return { ok: false, error: "call write_test_file first — no flow folder exists yet." };
    }
    const basename = path.basename(filename);
    if (basename !== filename) {
      return { ok: false, error: `"${filename}" must be a plain filename with no path segments.` };
    }
    return {
      ok: true,
      basename,
      flowDir: path.join(OUTPUT_DIR, this.sessionDirName, this.lastFlowSlug),
      relativePath: path.join(this.sessionDirName, this.lastFlowSlug, basename),
    };
  }

  // Writes Playwright's raw JSON report beside the spec it came from. Best
  // effort: a spec that ran is a real result, and failing the whole tool call
  // because this one extra artifact couldn't be written would be worse than
  // going without it.
  private async persistRunResults(specRelativePath: string, raw: string): Promise<string | null> {
    try {
      JSON.parse(raw); // don't persist a non-JSON crash dump as if it were a report
      const dir = path.dirname(path.resolve(OUTPUT_DIR, specRelativePath));
      const filename = NL_WEBT_CONFIG.reports.playwrightResultsJson;
      await fs.writeFile(path.join(dir, filename), raw, "utf-8");
      return path.join(path.dirname(specRelativePath), filename);
    } catch {
      return null;
    }
  }

  // The explicit return type (rather than a narrower inferred union) is what
  // lets createSdkMcpServer() below accept this array — see the comment on
  // ToolDefinition in toolDefinition.ts.
  getTools(): ToolDefinition<any>[] {
    const writeTestFile = tool(
      "write_test_file",
      "Write a Playwright test file to disk, after the scenario has been fully explored and " +
        "verified live in the browser. Files land under " +
        "<output directory>/<host>-<timestamp>/<flow-slug>/ — one folder per session (this " +
        "target + when it started), with one subfolder per flow. The first write for a " +
        "scenario creates that flow subfolder; writing the same filename again updates that " +
        "same file in place — use this for fix-up retries instead of picking a new filename. " +
        "Do not include any path segments in filename.",
      {
        filename: z
          .string()
          .describe("e.g login-with-username-and-password.spec.ts"),
        code: z.string().describe("Full file contents"),
      },
      async ({ filename, code }) => {
        const validated = validateSpecFilename(filename);
        if (!validated.ok) return errText(validated.error);
        let flowSlug = this.flowDirsByFilename.get(validated.basename);
        if (!flowSlug) {
          // Retries of this same filename reuse it (the map lookup above);
          // a genuinely different scenario that happens to slugify to the
          // same name gets disambiguated instead of silently colliding into
          // the first one's folder.
          flowSlug = validated.slug;
          for (let n = 2; this.usedFlowSlugs.has(flowSlug); n++) {
            flowSlug = `${validated.slug}-${n}`;
          }
          this.usedFlowSlugs.add(flowSlug);
          this.flowDirsByFilename.set(validated.basename, flowSlug);
        }
        this.lastFlowSlug = flowSlug;
        const flowDir = path.join(OUTPUT_DIR, this.sessionDirName, flowSlug);
        await fs.mkdir(flowDir, { recursive: true });
        // Same URL resolution as sessionDirName below: this session's actual
        // target (chat UI), falling back to the ambient .env value only in
        // direct mode where no per-session URL exists at all.
        const baseUrl = this.targetAppUrl ?? TARGET_APP_URL;
        const finalCode = baseUrl ? rewriteRelativeUrls(code, baseUrl) : code;
        await fs.writeFile(path.join(flowDir, validated.basename), finalCode, "utf-8");
        const relativePath = path.join(this.sessionDirName, flowSlug, validated.basename);
        this.lastSpecRelativePath = relativePath;
        this.onEvent({ type: "file_written", filename: validated.basename, relativePath });
        return {
          content: [
            {
              type: "text" as const,
              text: `Wrote ${relativePath}. Use write_report_file for any reports for this flow.`,
            },
          ],
        };
      }
    );

    const writeReportFile = tool(
      "write_report_file",
      "Write a Markdown (or other non-.spec.ts) report file alongside the most recently " +
        "written test flow's spec file — for the tests-author summary and similar handoff " +
        "docs, since write_test_file only accepts .spec.ts files. Call write_test_file at least " +
        "once first. Do not include any path segments in filename.",
      {
        filename: z.string().describe("e.g. tests-author-summary.md"),
        content: z.string(),
      },
      async ({ filename, content }) => {
        const resolved = this.resolveFlowArtifact(filename);
        if (!resolved.ok) return errText(resolved.error);
        await fs.mkdir(resolved.flowDir, { recursive: true });
        await fs.writeFile(path.join(resolved.flowDir, resolved.basename), content, "utf-8");
        return { content: [{ type: "text" as const, text: `Wrote ${resolved.relativePath}.` }] };
      }
    );

    const writeScreenshot = tool(
      "write_screenshot",
      "Capture a PNG screenshot of the current page (or one element) and save it as a file " +
        "alongside the most recently written test flow's spec file, next to any write_report_file " +
        "report. Call write_test_file at least once first. Reference the saved file from a " +
        "write_report_file report with Markdown image syntax, e.g. ![alt text](filename.png), so " +
        "it renders as an attachment in the handoff report. Do not include any path segments in " +
        "filename.",
      {
        filename: z.string().describe("e.g. checkout-confirmation.png — must end in \".png\""),
        selector: z
          .string()
          .optional()
          .describe("Limit the screenshot to one element instead of the whole viewport."),
        fullPage: z
          .boolean()
          .optional()
          .describe("Capture the full scrollable page instead of just the viewport. Ignored if selector is set. Default false."),
      },
      async ({ filename, selector, fullPage }) => {
        if (!this.browserSession) {
          return errText("no browser session is available to capture a screenshot from.");
        }
        const resolved = this.resolveFlowArtifact(filename);
        if (!resolved.ok) return errText(resolved.error);
        if (!resolved.basename.toLowerCase().endsWith(".png")) {
          return errText(`"${filename}" must end in ".png".`);
        }
        try {
          const imageBase64 = await this.browserSession.captureScreenshotBase64({ selector, fullPage });
          await fs.mkdir(resolved.flowDir, { recursive: true });
          await fs.writeFile(path.join(resolved.flowDir, resolved.basename), Buffer.from(imageBase64, "base64"));
          // Deliberately no "file_written" event, matching write_report_file:
          // the frontend keeps only the LAST file_written and, on
          // report_status "finished", announces it as the file that passed
          // verification. Emitting one here would overwrite the spec's event
          // and credit a screenshot with the passing test run.
          return {
            content: [
              {
                type: "text" as const,
                text:
                  `Wrote ${resolved.relativePath}. Reference it from a report with ` +
                  `![alt text](${resolved.basename}).`,
              },
            ],
          };
        } catch (e) {
          return err(e);
        }
      }
    );

    const reportStatus = tool(
      "report_status",
      "Report what scenario you're working on and its current phase. This is the only reliable " +
        "way the user sees progress, so call it at the start (exploring), before your first " +
        "run_test_file call (verifying), and once that passes (finished) — or (failed) if you " +
        "exhaust your fix attempts. See agents/tests-author.md for the exact sequencing.",
      {
        title: z.string().describe("Brief, 3-6 words, e.g. \"Sign in with valid credentials\""),
        status: z.enum(["exploring", "verifying", "finished", "failed"]),
      },
      async ({ title, status }) => {
        // "exploring" marks the start of a new scenario (see the workflow in
        // agents/tests-author.md — it's always the first tool call for one).
        // Clearing lastFlowSlug here closes a real gap: without it, calling
        // write_screenshot or write_report_file before this scenario's own
        // write_test_file wouldn't error at all — it would silently succeed
        // into the PREVIOUS scenario's still-set flow folder instead of this
        // one's, since the "call write_test_file first" guard only checks
        // for undefined, not staleness.
        if (status === "exploring") this.lastFlowSlug = undefined;
        this.onEvent({ type: "status", title, status });
        return { content: [{ type: "text" as const, text: `Status set to ${status}: ${title}` }] };
      }
    );

    const runTestFile = tool(
      "run_test_file",
      "Actually execute a file written by write_test_file with the real Playwright test runner " +
        "(always headless, regardless of the exploration browser's headed/headless setting) and " +
        "report whether it passed. Call this before ever reporting status \"finished\" — writing " +
        "the file is not sufficient on its own.",
      {
        relativePath: z
          .string()
          .describe(
            "The relativePath returned by write_test_file, e.g. " +
              "localhost-5173-2026-07-16-12-05/login/login.spec.ts"
          ),
      },
      async ({ relativePath }) => {
        const absolutePath = path.resolve(OUTPUT_DIR, relativePath);
        if (absolutePath !== OUTPUT_DIR && !absolutePath.startsWith(OUTPUT_DIR + path.sep)) {
          return errText("relativePath must stay inside the output directory.");
        }
        const rootRelativePath = path.join(OUTPUT_PATH, relativePath);
        // Overrides just this one env var for the spawned CLI process so
        // playwright.config.ts's baseURL matches this session's actual
        // target (which can differ from .env — a chat UI override) —
        // undefined leaves the whole env untouched, inheriting .env as-is.
        const env = this.targetAppUrl
          ? { ...process.env, NL_WEBT_TARGET_APP_URL: this.targetAppUrl }
          : undefined;
        try {
          const raw = await runPlaywrightCli(["test", rootRelativePath, "--reporter=json"], env);
          const { passed, summary } = summarizePlaywrightReport(raw, relativePath);
          // The raw JSON is the only structured record of the run — per-attempt
          // statuses, durations, full stack traces — and the summary above
          // deliberately throws most of it away to keep the model's context
          // small. Persisting it next to the spec is what gives the reporter
          // phase something to classify (and the user a CI-consumable
          // artifact) instead of re-running the suite to rebuild it.
          const resultsPath = await this.persistRunResults(relativePath, raw);
          this.onEvent({ type: "test_run", relativePath, passed, summary });
          return {
            content: [
              {
                type: "text" as const,
                text: resultsPath ? `${summary}\n\nStructured results: ${resultsPath}` : summary,
              },
            ],
            isError: !passed,
          };
        } catch (e) {
          return err(e);
        }
      }
    );

    return [writeTestFile, writeReportFile, writeScreenshot, reportStatus, runTestFile];
  }

  buildMcpServer() {
    return createSdkMcpServer({
      name: "test-writer",
      version: "0.1.0",
      tools: this.getTools(),
      // See the matching comment on browser's buildMcpServer() — same
      // reasoning: these tools are core to the workflow, not occasional.
      alwaysLoad: true,
    });
  }
}
