// `npm run eval` — drives the tests-author agent through this app's
// documented user stories (sample_target_app/README.md's "User stories this
// app supports") against a live target app, once per runner, and reports a
// pass rate. Unlike the unit suite (mocks everywhere) and the E2E quality
// test (one scenario, deep assertions on the spec's content), this is
// breadth-first: did the agent actually reach a passing "finished" for each
// story at all. Run this after any prompt change (agents/tests-author.md
// especially) to catch a regression a unit test can't see.
import { TestsAuthorAgent_claude } from "../agents/testsAuthorAgent_claude.js";
import { TestsAuthorAgent_ollama } from "../agents/testsAuthorAgent_ollama.js";
import {
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  DEFAULT_OLLAMA_MODEL,
  isValidAiRunner,
  TARGET_APP_URL,
  type AiRunner,
} from "../config.js";
import type { AgentEvent } from "../types/agentEvents.js";

interface Scenario {
  name: string;
  text: string;
}

// One per bullet in sample_target_app/README.md's "User stories this app
// supports" — kept here rather than parsed from that file so a wording tweak
// there (for readability) can't silently change what this harness drives.
const SCENARIOS: Scenario[] = [
  {
    name: "signup-and-shop",
    text: "A new visitor signs up with a unique email, is logged in immediately, and can shop right away.",
  },
  {
    name: "login-view-orders",
    text: "A returning customer logs in with customer@northwind.test / customer123 and sees their past orders.",
  },
  {
    name: "add-to-cart-checkout",
    text:
      "A customer logs in with customer@northwind.test / customer123, adds an item to their cart, " +
      "checks out with the quick Checkout button, and sees the new order show up in My Orders as pending.",
  },
  {
    name: "employee-ships-order",
    text:
      "An employee logs in with employee@northwind.test / employee123 and marks a pending order " +
      "as shipped, then as delivered.",
  },
  {
    name: "employee-updates-stock",
    text:
      "An employee logs in with employee@northwind.test / employee123, updates a product's stock " +
      "count on the inventory page, and sees the storefront reflect it immediately.",
  },
  {
    name: "employee-blocked-from-admin",
    text:
      "An employee logs in with employee@northwind.test / employee123 and tries to reach the sales " +
      "dashboard at /admin/dashboard, and is redirected away instead of seeing an error.",
  },
  {
    name: "wrong-password-inline-error",
    text: "Someone tries to log in with the wrong password and sees an inline error without losing what they typed.",
  },
  {
    name: "cart-remove-confirm-dialog",
    text:
      "A customer logs in with customer@northwind.test / customer123, adds an item to their cart, " +
      "then removes it — a native confirm dialog appears first, and the item is only removed if it's accepted.",
  },
];

type Outcome = "finished" | "failed" | "timeout" | "error";

const SCENARIO_TIMEOUT_MS = 8 * 60_000;

function parseRunnerArg(): AiRunner[] {
  const flagIndex = process.argv.indexOf("--runner");
  if (flagIndex === -1) return ["claude", "ollama"];
  const value = process.argv[flagIndex + 1];
  if (!value || !isValidAiRunner(value)) {
    throw new Error(`--runner must be "claude" or "ollama", got "${value}"`);
  }
  return [value];
}

function waitForOutcome(events: AgentEvent[], timeoutMs: number): Promise<Outcome> {
  return new Promise((resolve) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const status = events.find(
        (e): e is Extract<AgentEvent, { type: "status" }> =>
          e.type === "status" && (e.status === "finished" || e.status === "failed")
      );
      if (status) {
        clearInterval(timer);
        resolve(status.status as Outcome);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        resolve("timeout");
      }
    }, 1000);
  });
}

async function runScenario(runner: AiRunner, scenario: Scenario, targetAppUrl: string): Promise<Outcome> {
  const events: AgentEvent[] = [];
  const onEvent = (e: AgentEvent) => events.push(e);
  // No pipeline phases here — this harness measures the author's own
  // pass rate, not the review/report/recommend passes, which are a separate
  // concern with their own cost.
  const agent =
    runner === "claude"
      ? new TestsAuthorAgent_claude(
          onEvent, targetAppUrl, undefined, [], undefined, false,
          DEFAULT_MODEL, DEFAULT_EFFORT, true, { review: false, report: false, recommend: false }
        )
      : new TestsAuthorAgent_ollama(
          onEvent, targetAppUrl, undefined, [], undefined, false,
          DEFAULT_OLLAMA_MODEL, true, "off", undefined, { review: false, report: false, recommend: false }
        );
  try {
    await agent.start();
    agent.send(scenario.text);
    return await waitForOutcome(events, SCENARIO_TIMEOUT_MS);
  } catch {
    return "error";
  } finally {
    await agent.dispose();
  }
}

async function main() {
  if (!TARGET_APP_URL) {
    console.error(
      "No target app URL configured. Set NL_WEBT_TARGET_APP_URL in .env, or start " +
        "sample_target_app and point it there — this harness is designed to run against it."
    );
    process.exit(1);
  }
  const reachable = await fetch(TARGET_APP_URL, { signal: AbortSignal.timeout(3000) })
    .then(() => true)
    .catch(() => false);
  if (!reachable) {
    console.error(`Target app at ${TARGET_APP_URL} is not reachable. Start it first.`);
    process.exit(1);
  }

  const runners = parseRunnerArg();
  const results: { runner: AiRunner; scenario: string; outcome: Outcome }[] = [];

  for (const runner of runners) {
    for (const scenario of SCENARIOS) {
      process.stdout.write(`[${runner}] ${scenario.name}... `);
      const outcome = await runScenario(runner, scenario, TARGET_APP_URL);
      console.log(outcome);
      results.push({ runner, scenario: scenario.name, outcome });
    }
  }

  console.log("\n=== Eval summary ===");
  let anyFailed = false;
  for (const runner of runners) {
    const forRunner = results.filter((r) => r.runner === runner);
    const passed = forRunner.filter((r) => r.outcome === "finished").length;
    console.log(`\n${runner}: ${passed}/${forRunner.length} passed`);
    for (const r of forRunner) {
      console.log(`  ${r.outcome === "finished" ? "✓" : "✗"} ${r.scenario} — ${r.outcome}`);
      if (r.outcome !== "finished") anyFailed = true;
    }
  }

  process.exit(anyFailed ? 1 : 0);
}

void main();
