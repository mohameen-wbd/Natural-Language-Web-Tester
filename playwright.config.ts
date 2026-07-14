import { defineConfig } from "@playwright/test";
import nlWebtConfig from "./nl-webt.config.json" with { type: "json" };
import { TARGET_APP_URL } from "./src/config.js";

export default defineConfig({
  testDir: ".",
  // Playwright's default file discovery walks the tree, skips node_modules,
  // and (when no explicit testDir is set) also silently skips anything
  // matched by a .gitignore rule. Generated flows live under generated/,
  // which .gitignore excludes from commits by design — but run_test_file
  // (testsAuthorAgent_claude.ts) still needs to find and execute those
  // files, so gitignore rules must not affect test discovery here.
  respectGitIgnore: false,
  use: {
    navigationTimeout: nlWebtConfig.application.navigationTimeoutMs,
    actionTimeout: nlWebtConfig.application.actionTimeoutMs,
    // Generated specs are written with the full, absolute target URL baked
    // into every page.goto() (see agents/tests-author.md and
    // rewriteRelativeGotos() in testWriterTools.ts) precisely so they don't
    // depend on this — or on .env, or on chat-ui-defaults.config.json — ever
    // being in sync with whatever session wrote them. This is just a
    // fallback for any older spec (or a genuinely relative goto() that
    // slipped past the rewrite) and for direct mode's own hand-written tests.
    baseURL: TARGET_APP_URL,
  },
  reporter: "list",
});
