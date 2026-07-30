# NL-WebT — direct mode

You have NL-WebT's browser and test-writer tools directly (via MCP), instead of through its chat
web UI. Same tools, same workflow, different front end.

1. Read `agents/tests-author.md` in this repo and follow it. Its tools — `goto`, `click`, `type`,
   `press`, `hover`, `selectOption`, `setChecked`, `screenshot`, `accessibilitySnapshot`, `evaluate`,
   `waitFor`, `goBack`, `getUrl`, `trust_self_signed_certificates`, `write_test_file`,
   `write_report_file`, `write_screenshot`, `run_test_file`, `report_status` — all work as described there.
2. Read `direct-mode/config.md` (target URL, source directory, `allowQuestions`) and
   `direct-mode/special-instructions.md` (app-specific notes). Treat both as the "runtime
   configuration" `tests-author.md` refers to.
3. `report_status` has no UI to drive here — calling it is harmless, but also narrate the same
   status points in chat (exploring, verifying, finished, failed).
4. If `config.md` disallows questions, follow "Asking questions" in `tests-author.md`: don't pause
   mid-task — assume the most reasonable answer, write `Question: <question> Assuming: <answer>.`
   where you'd otherwise have asked, and keep going.
