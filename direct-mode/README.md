# Direct mode: use NL-WebT from Cursor or Claude Code, without the chat UI

The chat web UI (`npm run dev`) is one way to drive NL-WebT. This is the other: your own coding
assistant — Cursor's agent, or the `claude` CLI — calls NL-WebT's browser and test-writer tools
directly, no separate server window needed.

`src/mcpServer.ts` exposes the same tools the chat server uses (`goto`, `click`, `write_test_file`,
`run_test_file`, etc.) as a standalone MCP server over stdio, which Cursor and Claude Code CLI can
both call like any other MCP tool.

## 1. Register the tool server

### Claude Code CLI

Create (or edit) `.mcp.json` at the repo root:

```json
{
  "mcpServers": {
    "nl-webt": {
      "command": "npx",
      "args": ["tsx", "src/mcpServer.ts"],
      "cwd": "/absolute/path/to/Natural-Language-Web-Tester",
      "env": { "NL_WEBT_HEADLESS": "true" }
    }
  }
}
```

Run `claude` from the repo root. Tools appear as `mcp__nl-webt__goto`, `mcp__nl-webt__write_test_file`, etc.

### Cursor

Add the same server under **Settings → MCP** (or `.cursor/mcp.json`), with the same
`command`/`args`/`cwd`/`env`. Cursor's agent then has these tools alongside its usual file and
terminal tools.

Set `NL_WEBT_HEADLESS` to `"false"` to watch the browser live instead of running headless.

(`npm run mcp-server` runs the same script directly for a manual check — but don't use `npm run` in
`.mcp.json` itself, since npm's own output can land on stdout and corrupt the JSON-RPC stream. Point
the config straight at `npx tsx src/mcpServer.ts`.)

## 2. Point the agent at the prompt and config

Fill in `direct-mode/config.md` and `direct-mode/special-instructions.md` for the app under test,
then start your session with:

> Read `direct-mode/prompt.md` and follow it.

That file also tells the assistant to read `agents/tests-author.md` and the two config files above.

## 3. Everything else matches the chat UI

Generated tests land in `generated/<host>-<year>-<month>-<day>-<hour>-<minute>/<flow-slug>/`,
report(s) alongside the spec file — same layout as the chat UI, using `NL_WEBT_TARGET_APP_URL`
as the host since there's no per-session override here. `run_test_file` still runs the real,
always-headless Playwright runner for verification, regardless of `NL_WEBT_HEADLESS`.

