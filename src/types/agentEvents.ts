export type ScenarioStatus = "exploring" | "verifying" | "finished" | "failed";

export type AgentEvent =
  | { type: "assistant_text"; text: string }
  | { type: "tool_call"; name: string; input: unknown }
  // relativePath is the file's location under the output directory, e.g.
  // "login-2026-07-16-12-05/login.spec.ts" — each generated test gets its
  // own dated flow subfolder rather than living flat in the output dir.
  | { type: "file_written"; filename: string; relativePath: string }
  // Reported by the agent's report_status tool, driving the "exploring X"
  // banner in the UI. "finished" is only trustworthy once run_test_file has
  // actually passed — see agents/tests-author.md.
  | { type: "status"; title: string; status: ScenarioStatus }
  // Result of the agent actually executing a written spec with the real
  // Playwright runner via run_test_file (always headless).
  | { type: "test_run"; relativePath: string; passed: boolean; summary: string }
  | { type: "error"; message: string }
  | { type: "turn_done" };
