# NL-WebT direct-mode configuration

Fill in for the app you're testing, then tell your assistant to read this file and
`special-instructions.md` before exploring — nothing here is read automatically.

- **Target application URL:** _(e.g. `http://localhost:5173`)_
- **Target application source directory:** _(optional, e.g. `../my-app`)_
- **Allow the agent to ask me questions during exploration:** yes
  _(if no, it must assume an answer and document `Question: ... Assuming: ...` instead of asking — see "Asking questions" in `agents/tests-author.md`)_

Not set here:

- **Model / effort** — whichever model your coding assistant is running.
- **Headless/headed exploration browser** — set `NL_WEBT_HEADLESS` in the MCP server's `env` in `.mcp.json` (or Cursor's MCP config) instead; defaults to headless.
- **Output directory** — always `generated/<host>-<year>-<month>-<day>-<hour>-<minute>/<flow-slug>/`, same as the chat UI. Not configurable.
