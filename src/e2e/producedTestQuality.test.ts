import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { TestsAuthorAgent_claude } from "../agents/testsAuthorAgent_claude.js";
import { OUTPUT_DIR } from "../config.js";
import type { AgentEvent } from "../types/agentEvents.js";

// Real, token-costing run against a live target app and the actual Claude
// Agent SDK — unlike every other test in this suite (pure unit tests over
// mocks), so it's opt-in only. Set NL_WEBT_E2E=1 to run it, and start
// sample_target_app first (`cd sample_target_app && npm run dev`).
const RUN_E2E = process.env.NL_WEBT_E2E === "1";
const TARGET_APP_URL = process.env.NL_WEBT_E2E_TARGET_URL ?? "http://localhost:5173";
const TEST_TIMEOUT_MS = 8 * 60_000;

const SCENARIO =
  "A returning customer logs in with customer@northwind.test / customer123, adds the first " +
  "available product to their cart, and sees it reflected on the cart page with the right " +
  "product name.";

function waitForOutcome(
  events: AgentEvent[],
  timeoutMs: number
): Promise<Extract<AgentEvent, { type: "status" }>> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const status = events.find(
        (e): e is Extract<AgentEvent, { type: "status" }> =>
          e.type === "status" && (e.status === "finished" || e.status === "failed")
      );
      if (status) {
        clearInterval(timer);
        resolve(status);
        return;
      }
      const error = events.find((e) => e.type === "error");
      if (error) {
        clearInterval(timer);
        reject(new Error(`agent reported an error: ${(error as { message: string }).message}`));
        return;
      }
      if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`timed out after ${timeoutMs}ms waiting for a finished/failed status`));
      }
    }, 250);
  });
}

describe.skipIf(!RUN_E2E)("produced test quality (E2E, opt-in via NL_WEBT_E2E=1)", () => {
  it(
    "writes a spec that passes real Playwright, using stable locators and no arbitrary sleeps",
    async () => {
      const reachable = await fetch(TARGET_APP_URL, { signal: AbortSignal.timeout(3000) })
        .then(() => true)
        .catch(() => false);
      if (!reachable) {
        throw new Error(
          `Target app at ${TARGET_APP_URL} is not reachable. Start it first ` +
            "(cd sample_target_app && npm run dev), or set NL_WEBT_E2E_TARGET_URL to its actual port."
        );
      }

      const events: AgentEvent[] = [];
      const agent = new TestsAuthorAgent_claude(
        (e) => events.push(e),
        TARGET_APP_URL,
        undefined,
        [],
        undefined,
        false, // allowQuestions: force autonomy — nothing here can answer a pause-to-ask
        "claude-sonnet-5",
        "high",
        true, // headless
        { review: false, report: false, recommend: false } // isolate the author's own output quality
      );
      await agent.start();
      agent.send(SCENARIO);

      const outcome = await waitForOutcome(events, TEST_TIMEOUT_MS);
      await agent.dispose();

      expect(outcome.status).toBe("finished");

      const fileWritten = events.find((e) => e.type === "file_written");
      if (fileWritten?.type !== "file_written") throw new Error("expected a file_written event");
      const specAbsolutePath = path.resolve(OUTPUT_DIR, fileWritten.relativePath);
      const code = await fs.readFile(specAbsolutePath, "utf-8");

      expect(code).toMatch(/from\s+["']@playwright\/test["']/);
      expect(code).toMatch(/expect\(/);
      expect(code).toMatch(/data-testid|getByTestId/);
      expect(code).not.toMatch(/waitForTimeout/);
      expect(code).toMatch(/\.goto\(\s*["'`]https?:\/\//);

      // Independent re-verification: don't just trust the agent's own
      // run_test_file result — actually run the exact command a user would.
      const cliPath = createRequire(import.meta.url).resolve("@playwright/test/cli");
      const stdout = await new Promise<string>((resolve, reject) => {
        execFile(
          process.execPath,
          [cliPath, "test", specAbsolutePath, "--reporter=list"],
          { cwd: process.cwd(), timeout: 60_000 },
          (error, out) => (error ? reject(error) : resolve(out))
        );
      });
      expect(stdout).toMatch(/1 passed/);
    },
    TEST_TIMEOUT_MS + 30_000
  );
});
