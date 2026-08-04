import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/*.test.ts",
        "src/types/**",
        // Thin process/server entrypoints — wiring, not logic; exercised by
        // direct-mode and the chat UI themselves rather than unit tests.
        "src/mcpServer.ts",
        "src/chat/server.ts",
        // A standalone script (`npm run eval`), not a module anything imports
        // — it drives real agents against a live target app over real
        // network/API calls, which is the whole point of it and not
        // something to mock out for a unit test. Validated by actually
        // running it.
        "src/eval/runEval.ts",
        // Pure glue over an external SDK, with no logic of its own worth
        // pinning: the Claude runner hands everything to the Agent SDK's
        // query(), and visionTools forwards a screenshot to an Ollama vision
        // model. Both are validated by actually running the agents against
        // sample_target_app instead (see sample_target_app/generated_sample/).
        // The Ollama runner is NOT excluded — its hand-rolled agent loop is
        // real logic, and is covered by testsAuthorAgentOllamaLoop.test.ts.
        "src/agents/testsAuthorAgent_claude.ts",
        "src/agents/visionTools.ts",
      ],
      // Set a little under what the suite currently achieves, so genuine
      // regressions in coverage fail the run while ordinary refactors don't
      // trip on noise. Raise these as coverage improves.
      thresholds: {
        statements: 88,
        branches: 80,
        functions: 85,
        lines: 89,
      },
    },
  },
});
