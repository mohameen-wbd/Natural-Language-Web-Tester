# Natural-Language-Web-Tester (NL-WebT)
An End-to-End testing framework built on top of Playwright. It uses natural language  and LLMs to author tests that are resilant, maintainable and flake-free.



## How does NL-WebT work?
You describe the test you want to write in the chat interface, and then the LLM agent will navigate your app to write the test files. You can test it with the sample app provided in `./sample_target_app` just run that app and give the test runner its URI and if you want the source directory.

There's also a "direct mode" for using the same tools straight from Cursor or Claude Code CLI, with no chat UI at all — see [`direct-mode/README.md`](direct-mode/README.md).


## Sample tests and video of usage
- sample generated test `sample_target_app/generated_sample/claude/localhost-5173-2026-07-21-18-18/employee-sets-keyboard-stock-to-zero/employee-sets-keyboard-stock-to-zero.spec.ts`
- sample of the app running trying to test signup flow ![video](./images/usage.webm)


## Which AI runners are supported?
- Claude CLI is 100% supported and produces usable tests
- Ollama is supported, but doesn't always produce reliable tests always. You need to choose a bigger model. More details are in the this Readme. 

For the full benchmark behind these claims — which local models can even call a tool, why `qwen3:4b` is the default, and where it and `qwen3:8b` both still fall short of Claude — see [`ollama-vs-claude-benchmark.md`](ollama-vs-claude-benchmark.md).

## Get Started
1. Make sure you have Node installed:

``` bash
node --version   # need 18+
```

2. Install dependencies. The chat server is one process that can drive either runner (Claude or Ollama), so the
   packages below (plus Playwright's browser binary) are needed **no matter which one you
   pick** — the two blocks after that are each only needed if you actually plan to use that
   runner:

``` bash
# Common — the chat server itself, and the tool definitions both runners share
# (src/agents/toolDefinition.ts, a small local helper — not an SDK dependency).
npm install @modelcontextprotocol/sdk @playwright/test \
  dotenv express ws zod marked dompurify ollama --save
npm install -D typescript tsx @types/node @types/express @types/ws

# Also needed either way: the actual browser Playwright drives/verifies tests with.
npx playwright install --with-deps chromium
```

``` bash
# + only if you're using the Claude runner (NL_WEBT_AI_RUNNER=claude): the agent SDK, which the
# Claude runner (and only the Claude runner) calls query() on, plus the `claude` CLI it shells out to.
npm install @anthropic-ai/claude-agent-sdk @anthropic-ai/claude-code --save
claude --version
claude login
```

``` bash
# + only if you're using the Ollama runner (NL_WEBT_AI_RUNNER=ollama): nothing further to
# `npm install` — the `ollama` JS client is already in the common block above. What's actually
# runner-specific is installing Ollama itself, then pulling the default text and (optional)
# vision models — see "Choosing an AI runner" below for why these two.
curl -fsSL https://ollama.com/install.sh | sh   # macOS/Linux; see https://ollama.com/download on Windows
ollama serve                                     # leave running in its own terminal
ollama pull qwen3:4b       # default text model, ~2.5GB
ollama pull qwen2.5vl:3b   # default vision model, ~3.2GB — optional, only for the vision fallback
```

3. Configure the target application in `.env` (already present with sensible defaults, edit as needed):

- `NL_WEBT_TARGET_APP_URL` is the address of the running application to test — anything you'd type into a browser to reach it: a full URL (`https://staging.example.com`), a bare host and port (`localhost:5173`, `192.168.1.10:8080`), or a domain name. One of the two must be set; the chat server warns on startup if `.env` is empty, and refuses to start a session with neither.
- `NL_WEBT_TARGET_APP_SOURCE_CODE_DIRECTORY` optionally points to its source repository.
- `NL_WEBT_AI_RUNNER` picks which backend drives the agent: `claude` (hosted, default) or `ollama` (fully local) — see [Choosing an AI runner](#choosing-an-ai-runner-claude-or-ollama) below.
- `NL_WEBT_MODEL` and `NL_WEBT_EFFORT` pick the Claude model (e.g. `claude-sonnet-5`) and reasoning-effort level (`low` / `medium` / `high` / `xhigh` / `max`) the tests author agent runs with. Only used when `NL_WEBT_AI_RUNNER=claude`.
- `NL_WEBT_OLLAMA_MODEL`, `NL_WEBT_OLLAMA_HOST`, and `NL_WEBT_OLLAMA_NUM_CTX` configure the local runner. Only used when `NL_WEBT_AI_RUNNER=ollama`.
- `NL_WEBT_OLLAMA_VISION_MODE` (`off` / `parallel` / `one-at-a-time`) and `NL_WEBT_OLLAMA_VISION_MODEL` configure the optional vision fallback — see [Vision fallback](#vision-fallback-ollama-only) below. Also Ollama-only.
- `NL_WEBT_SERVER_PORT` controls the port the chat test-authoring server itself listens on (defaults to `4000`). This is a different server from the app under test, so keep it different from the port in `NL_WEBT_TARGET_APP_URL` — the server warns on startup if they collide.

All of the above can be set directly in the chat UI's setup form before pressing Load Configs to Chat, alongside a few settings that only exist there:

- A headless/headed toggle for the exploration browser. Verification via `run_test_file` always runs headless regardless of this toggle, since it needs to be reliable in environments with no display.
- A free-text field for app-specific instructions (quirks, test credentials, or anything else the agent should know going in).
- A toggle for whether the agent may ask you questions mid-task, vs. assuming an answer, documenting it, and staying fully autonomous.
- Three checkboxes for the optional review/report/recommend pipeline phases (see [Agents](#agents)) — review is checked by default, report and recommend aren't.

Press "Save as default" there to persist the form's current values to `chat-ui-defaults.config.json` — a local, gitignored file (never committed) — so they're pre-filled next time; a value saved there wins over `.env`. "Reset defaults" deletes that file, falling back to `.env`/built-in defaults again.

If those special instructions mention another real directory on disk (e.g. "check `/path/to/other-repo/e2e` for conventions"), Load Configs to Chat automatically grants the agent read access to it too — not just the configured source directory — and warns you immediately if a mentioned path doesn't exist or isn't readable, instead of the agent only discovering that mid-conversation. Both the source directory and the output directory (`generated/`, see below) are also permission-checked up front, before a session starts: a missing/unreadable source directory or an unwritable output directory fails Load Configs to Chat with an actionable message rather than hanging or failing deep into a session.

Generated test files always go under `generated/` — this is fixed, not configurable. Layout is `generated/<host>-<year>-<month>-<day>-<hour>-<minute>/<flow-slug>/`: one folder per session (the target host, and when that session started), with one subfolder per explored flow inside it, containing that flow's `.spec.ts` file alongside its report(s). Move finished tests into your real suite yourself if you want them somewhere else. `playwright.config.ts` at the repo root exists mainly to make this work: Playwright silently skips gitignored files during test discovery unless a config sets an explicit `testDir`, and `generated/` is gitignored by design.

4. If you need API keys instead of `claude login`, put them in `.secret.env` (already present as a template). This file is **not committed** — it's excluded via `.gitignore` — so it's safe for secrets.

## Choosing an AI runner: Claude or Ollama

Pick one backend per session, either Claude, or a fully local Ollama model, either via `NL_WEBT_AI_RUNNER`, or the chat UI's runner dropdown. The UI only shows the config for whichever is selected. Ollama gets a model dropdown (populated live from `ollama list`).

To use Ollama: install it and pull the default model (see "Get Started" above), then pick "Ollama" in the chat UI.

**Not every model supports tool calling, and popularity doesn't predict it.** A model has to be both instruction-tuned and trained with tool-call tokens; some popular families and third-party quantized imports lack that entirely and will never emit a tool call, regardless of how they're prompted. `qwen3:4b` is the default because, it was the smallest that reliably called the right tools with real arguments and produced a genuinely passing test at the time of writting this — see [Benchmarking different local models](#benchmarking-different-local-models) at the bottom for the full comparison.

Using Qwen we produced thinner testing suite than Claude, fewer real `expect()` assertions, narrower scope, more `NL-WEBT-TODO` placeholders, so treat local output as a first draft, not a polished spec.

**Context window matters more than it looks.** This app's system prompt plus all its tool schemas already measure ~7.8k tokens before any real conversation starts. For Ollama with too small a `NL_WEBT_OLLAMA_NUM_CTX`, the model runs out of room mid-session and starts losing track of the scenario entirely (e.g. claiming it was never given one). The default (`32768`) leaves headroom for a typical session; raise it in `.env` if you have the RAM/VRAM for longer ones — it drives this model's actual memory use far more than its on-disk size does.

**Why no Cursor runner:** the Cursor Agent SDK was evaluated too, but dropped — unlike Claude Code's `claude login`, its SDK has no local-login auth path (its own docs say so explicitly: "doesn't auto-discover credentials from a local Cursor app installation") and always requires a `CURSOR_API_KEY`, and its local execution mode requires Node.js 22.13+. Neither fits this app's "no separate API key" model alongside Claude/Ollama.

### Vision fallback (Ollama only)

Claude has visin capability built in, but ollama needs a vision model running to read screenshots.
`qwen3:4b` isn't a vision model, so on its own it can't read a `screenshot` — exploration relies entirely on `accessibilitySnapshot`, which misses things with no accessible name (icon-only buttons, canvases, custom widgets). To close that gap, Ollama can also run a second, vision-capable model alongside it, exposed to the agent as a `describe_screenshot` tool.

Set `NL_WEBT_OLLAMA_VISION_MODE` (or the chat UI's dropdown) to:

- `off` (default) — no vision fallback; `describe_screenshot` isn't even offered to the agent.
- `parallel` — both models stay loaded at once. Fastest, needs more GPU/RAM.
- `one-at-a-time` — whichever model isn't actively being used gets unloaded first. Slower (a reload each time the agent switches between them), but works on weaker GPUs or with less RAM.

`NL_WEBT_OLLAMA_VISION_MODEL` picks the model (default `qwen2.5vl:3b`, ~3.2GB) — see [Vision model benchmark](#vision-model-benchmark) for why.



## Architecture

NL-WebT is a chat server that keeps one long-lived AI agent session per browser tab, rather than spinning up a new one per message:

- **Frontend** — a static page that opens a single WebSocket connection and renders whatever events stream back (assistant messages, tool calls, files written, errors). Assistant/file/error/user text is rendered as Markdown (via `marked`, sanitized with `DOMPurify`, both served locally with no CDN dependency); raw tool-call traces stay plain text, since they're JSON dumps prone to misrendering stray underscores/asterisks as formatting.
- **Chat server** (Express + `ws`) — accepts that WebSocket connection, creates one agent instance per connection, and simply relays events between the two: browser messages go into the agent, agent events go back out to the browser.
- **Tests author agent** — one of two interchangeable implementations, chosen per session by `aiRunner` (see [Choosing an AI runner](#choosing-an-ai-runner-claude-or-ollama)), both emitting the same `AgentEvent` stream so the frontend and chat server don't need to know which is active:
  - `TestsAuthorAgent_claude` (`src/agents/testsAuthorAgent_claude.ts`) wraps a single Claude Agent SDK session (`query()`) per connection. Chat messages are pushed into an async queue that feeds the model's input stream, so the same conversation, browser, and Playwright session persist across the whole chat rather than restarting per message.
  - `TestsAuthorAgent_ollama` (`src/agents/testsAuthorAgent_ollama.ts`) hand-rolls the equivalent chat/tool-call loop against a local Ollama server (`/api/chat`, streamed), since that API is stateless per request and has no built-in tools, subagents, or session management the way the Claude Agent SDK does.
    It reuses the exact same `browser`/`test-writer` tool definitions as the Claude runner — zod's `z.toJSONSchema` converts their existing Zod input schemas into the JSON Schema Ollama's tool-calling API expects, so there's no separate tool implementation to maintain — plus its own `read_file`/`list_files`/`search_files` tools in place of Claude Code's built-in Read/Grep/Glob.
    When the [vision fallback](#vision-fallback-ollama-only) is enabled, it also registers a `describe_screenshot` tool (`src/agents/visionTools.ts`) backed by a second Ollama model.
    Its own hand-rolled loop is also what drives the optional review/report/recommend pipeline phases (see [Agents](#agents)): each phase reuses the same already-loaded model with a fresh message history, one phase at a time, since there's no subagent concept to delegate to the way the Claude runner's `Task` tool provides.
  - Either way, pressing Stop disposes the session (and its browser) so you can tweak settings and press Load Configs to Chat to start a fresh one; there's no cross-session resume.
- **MCP tools** — the agent explores the target app through an in-process `browser` MCP server and a `test-writer` MCP server.
  - `browser` (`src/agents/browserTools.ts`) exposes granular Playwright actions over one Chromium instance per session (headed or headless per the UI toggle): navigation and element actions (`goto`, `click`, `type`, `press`, `hover`, `selectOption`, `setChecked`, `upload_file`), observation (`accessibilitySnapshot`, `screenshot`, `evaluate`, `getConsoleMessages`), native dialogs (`set_dialog_handler`, `getDialogs`), tabs/popups (`list_tabs`, `switch_tab`, `close_tab`), state (`getBrowserState`, `resetBrowserState`, `trust_self_signed_certificates`), and waiting (`waitFor`, `wait_for_response`, `set_viewport`, `goBack`, `getUrl`). Most of these also take an `iframe` selector, for embedded widgets.
  - `test-writer` (`src/agents/testWriterTools.ts`) has five tools: `write_test_file` (saves the spec under `<host>-<timestamp>/<flow-slug>/`, reusing the same flow folder across retries of the same filename), `write_report_file` (saves Markdown or other non-spec reports alongside that flow's spec file), `write_screenshot` (captures a PNG of the current page, or one element, alongside that same flow's spec file, for embedding into a report via Markdown image syntax), `run_test_file` (actually executes the spec with the real, always-headless Playwright runner and reports pass/fail), and `report_status` (tells the UI what scenario is being worked on and its phase — exploring, verifying, finished, or failed).
  - Both are genuine MCP servers (`createSdkMcpServer`) under the Claude runner, running inside this same server process rather than as external MCP servers; the Ollama runner calls the same underlying tool definitions directly, without MCP framing, since Ollama's tool-calling API doesn't involve MCP at all. Both set `alwaysLoad: true` so their tools stay in the prompt rather than deferred behind on-demand tool search — these are core to nearly every step, and paying a round trip just to "find" one before using it would add latency for no benefit.
- **Pipeline agents** (reviewer, reporter, recommender) — separate personas invoked automatically once a scenario's spec passes verification, if enabled (see [Agents](#agents) below). Each writes its report beside that scenario's own spec file, under `generated/`, not to any separate reports directory.

Connection lifecycle is 1:1: closing the tab disposes the agent, which tears down the SDK subprocess and its browser session.

The same `browser` and `test-writer` tool implementations are also reachable outside this chat server: `src/mcpServer.ts` serves them over stdio as one combined MCP server, for driving them from Cursor or Claude Code CLI directly — see [`direct-mode/README.md`](direct-mode/README.md).

## Agents

- **Tests author:** explores the app from a natural-language scenario, creates Playwright test files, and verifies them with the real Playwright runner before reporting a scenario `finished`.

Three further phases are optional, each a separate persona (`agents/tests-reviewer.md`, `reporter.md`, `recommender.md`) with its own narrowed toolset, independently toggled via `pipeline.review`/`report`/`recommend.enabled` in `nl-webt.config.json` (or the chat UI's checkboxes) — review is on by default, report and recommend are off. Whichever are enabled run automatically, in order, right after a scenario's spec passes verification: the Claude runner delegates to them as real subagents via the `Task` tool; the Ollama runner has no subagent concept of its own, so it reuses the same already-loaded model with a fresh context per phase instead.

- **Tests reviewer:** reviews the tests author's code for correctness, robustness, and efficiency, exchanging findings with the author for up to `pipeline.review.maxCyclesPerIssue` cycles per issue before the author's decision wins. Its final report is human-readable.
- **Test reporter:** reads test results, reruns eligible failures, classifies tests as passed, flaky, consistently failing, skipped, or inconclusive, and produces reports.
- **Test recommender:** reads the test files and reporter output, then recommends testing improvements and produces JSON that a future pull-request agent can consume.

All three write their reports beside the scenario's own spec file (`generated/<host>-<timestamp>/<flow-slug>/`, via `write_report_file`) — there is no separate reports directory. Filenames come from `reports.*` in `nl-webt.config.json` (e.g. `reports.testsReviewerReport`, `reports.testReportMarkdown`, `reports.testRecommendationsJson`).

## Configs

- `.env` contains user-specific paths and the target application URL, tracked with sensible defaults that you're free to change.
- `.secret.env` contains API keys and other secrets, gitignored and never committed.
- `chat-ui-defaults.config.json` holds whatever you've saved via the chat UI's "Save as default" button (target URL, source directory, AI runner, Claude model/effort, Ollama model, headless/headed, allow-questions, special instructions). Gitignored — it doesn't exist until you save something, and "Reset defaults" in the UI deletes it. A value here wins over `.env`.
- `nl-webt.config.json` contains shared test commands, timeouts, locator rules, review-cycle limits, rerun behavior, and generated report settings.

## Inside NL-WebT
An "LLM-based tester" can mean two very different things with very different maintainability tradeoffs:
1. LLM as test author — you chat with it, it drives the browser via its own Playwright-backed tools, and it writes a normal .spec.ts file that gets committed and reviewed like any other code.
2. LLM as test runner — at CI time, an agent interprets natural-language steps and drives the browser live, deciding what to click and whether it passed.

Option 2 looks more "shiny" but is a maintenance and reliability trap: nondeterministic runs (AI is inherently non-deterministic), slow, expensive (LLM call per test per run), and flaky in a new way (the model misinterprets a step).

The repo adopts Option 1, where the LLM authors the `.spec.ts` files, and those test files get run in CI like any standard test.

One important consideration is that e2e tests are inherently flaky. Current e2e tests, regardless of framework or library, suffer from flakiness where the same test can pass or fail randomly. This is especially bothersome in CI where it can block a PR for something that has nothing to do with the code changes.
NL-WebT remedies the flakiness problem by trying to determine whether the test failure was a flake or a real failure. Test failures that are deemed as flakes will be automatically re-run for re-assessment, and will only be reported as failures if they reliably fail. Nonetheless, a test that is flaky will be labelled as "flaky" in the testing report.

### How the LLM agent explores the app via its browser tools

![MCP exploration loop diagram](images/mcp_exploration_loop.svg)

NL-WebT leverages the accessibility tree to reason about the app's interface, it doesn't take screenshots so it doesn't use an image recognition model, it just takes a snapshot of the accessibility tree which it feeds directly to the LLM. This is faster and more reliable that using image recognition. It's good practice to have good accessibility in our websites and NL-WebT encourges and emphsies that, another reason to make the world more accessible!

The browser itself is driven through the in-process `browser` MCP server described under [MCP tools](#architecture) above, instead of an external Playwright MCP server — everything stays in this same process (simpler to run, no extra subprocess to authorize) while giving the agent the same fine-grained control.

The exploration browser is one continuous context for the whole chat session, so cookies/localStorage/sessionStorage from one scenario are still there for the next unless explicitly cleared. `getBrowserState` lets the agent inspect what's currently set, to tell leftover session state apart from a real app bug, and `resetBrowserState` recreates the context for a genuinely clean, first-time-visitor slate.

`run_test_file`, by contrast, always runs each spec in a brand-new, empty context regardless of what exploration left behind. A spec that needs pre-existing state (a logged-in session, a dismissed banner) has to set it up explicitly rather than relying on exploration's state carrying over — the behavior `agents/tests-author.md`'s "Browser state" section directs the agent to follow, for production-level reliability.

`goto` also flags likely certificate, geographic/network-restriction, and connection problems inline (`src/agents/browserTools.ts`):

- A TLS failure surfaces a hint to call `trust_self_signed_certificates` if that's expected for the target.
- A page that looks blocked by location or IP reputation (matching common block phrases, or a real 403/451) surfaces a warning instead of letting the agent explore or write a test against an error page.
- A failed navigation is annotated with whether the connection itself failed (nothing listening — genuinely down) or whether it succeeded but got no valid response for that exact path (`ERR_EMPTY_RESPONSE`/`ERR_CONNECTION_RESET` — the server is up, just not serving that path), so the agent checks the source directory for the app's real routes instead of assuming the dev server needs starting.

Step 1: Snapshot — The `accessibilitySnapshot` tool returns the page's accessible tree (roles, names, states).
Step 2: Decide — The agent reads that tree against the scenario and figures out the next concrete action to take.
Step 3: Act — It calls the matching tool (`click`, `type`, `goto`, `selectOption`, etc.).
Step 4: Observe — It re-snapshots or checks the tool's return value to confirm the action worked as expected, catching silent failures before they become broken tests.
Step 5: Repeat — This snapshot → decide → act → observe loop continues through the full scenario.
Step 6: Write the spec — Once the flow is verified live, the agent converts the confirmed action sequence into a Playwright test using `write_test_file`.
Step 7: Verify for real — The agent runs that exact file through the real (always-headless) Playwright test runner via `run_test_file` and only reports the scenario `finished` once it actually passes and its handoff report has been written.

Retries of a failed `run_test_file` overwrite the same draft file in place rather than piling up new attempts. The chat UI shows each `write_test_file` call right away, but explicitly labeled as a draft (not the finished result) — and holds back `run_test_file`'s pass/fail entirely, since a bare verdict on a mid-loop attempt would read as final when it isn't. Only once the scenario is actually reported `finished` does the UI show the unambiguous final confirmation (or the last failed run's summary, if reported `failed`).


#### Locator Priority
The accessibility tree works well for exploring live behavior, but it has two weaknesses that affect maintainability of the produced test files:

1. Ambiguity — if a page has duplicate elements (like several "Delete" buttons in a list) or dynamically generated rows, a role-based locator can't reliably tell them apart.
2. Churn — if a designer simply rewords a button's label, every locator that referenced that text breaks, even though nothing about the underlying functionality changed.

A `data-testid` attribute, by contrast, only breaks when someone deliberately changes it. That stability is exactly what we want in a test suite.

Thus the locator priority when writing the final spec is the following:
1. If the element, or an ancestor in the same DOM-node has data-testid, use `getByTestId`.
2. Otherwise use `getByRole` with the accessible name from the snapshot.
3. Otherwise `getByLabel` / `getByPlaceholder` for form fields.
4. Only use CSS selectors or nth-child unless nothing above applies. We flag it with a TODO comment if we use it.

`accessibilitySnapshot` returns the accessibility tree. It does not surface `data-testid` so we call `evaluate` scoped to the exact DOM node (via its `selector` argument) to run a small JS snippet that reads `data-testid` off the elements it's about to interact with. Then we have 4 possible cases:
1. testid is on the element itself, this is the best outcome and we can use `getByTestId` directly.
2. testid is on an ancestor, in this case we will have use a chain locator chain `getByTestId(id).getByRole(...)` This is less ideal than Case 1 but is acceptably robust. This is common for when the interactive element is inside an `<li>` for example.
3. testid is on a descendant, this is a bad position to put a testid. This is a design smell and should be fixed. The agent will flag it.
4. there is no testid, so we will falldown the locator priority chain. The recommender agent might suggest adding a testId to improve maintainability


One efficiency Note. Doing a separate `evaluate` call per candidate element during exploration adds a round trip each time. If a scenario touches a dozen elements, that's a dozen extra tool calls. A cheaper pattern is to run one evaluate early that walks the whole page once and returns a lookup table (rough role/name/DOM-path → nearest testid in each direction), so the agent cross-references locally instead of round-tripping per element. Doesn't matter much for cost/latency during actual test runs since this is authoring-time only, but it's a nice quality-of-life speedup during when authoring tests.

## Benchmarking different local models

To pick the default Ollama model, every candidate below was run end-to-end against this app's real tool set (explore → write a spec → run it → fix → report) rather than judged on a single trivial tool call. Models were pulled, tested and the clear winner was `qwen3:4b`.

**Models that never produced a usable tool call:**

| Model | Failure mode |
| --- | --- |
| Gemma (any version) | No tool-call template at all |
| DeepSeek-R1 (7b) | Reasons in prose about the tool instead of calling it |
| Phi-4-mini, Hermes 3, Granite 3.1 Dense | Emits the right tool name and arguments, but as plain text or wrapped in its own tags — never lands in the structured field the app reads, so it's indistinguishable from not calling a tool at all |
| Command R7B | Ignores the tool and claims it has no way to answer |
| Community GGUF imports (e.g. a Mistral 7B import) | Same underlying model as an official tag that does work, but the import dropped the tool-call template — official library tags are markedly more reliable than third-party GGUF conversions |

**Models that called tools but failed the real workflow:**

| Model | What went wrong |
| --- | --- |
| Qwen2.5 3B, Llama 3.2 3B | Narrates the next step instead of acting, or hallucinates an unrelated URL/scenario, then stalls |
| Qwen3 1.7B | Invents form fields and IDs that don't exist on the page, then reports the scenario finished despite its own test run failing |
| SmolLM2 1.7B | Loops forever re-running a test file it never actually wrote |
| Mistral 7B (official tag) | Ignores the task entirely and recites its own instructions back as an answer |
| Qwen2.5 7B, Llama 3.1 8B | Inconsistent — sometimes drives the workflow, other times invents a selector/attribute that isn't on the page, confuses one tool for another (e.g. calling the browser's "type" action when it means "write the test file"), or retries the same failing action a dozen times instead of reconsidering its approach |

**The one model that reliably worked:** `qwen3:4b` (2.5GB) was the only one that consistently called the right tools with real arguments and produced a genuinely passing test, run after run. Its own failure mode is real but far milder than everything above: it tends to under-scope the test, verifying less of the flow than asked rather than inventing things that aren't there.

**Does more parameters help? A closer look at `qwen3:8b` (5.2GB).** Mixed.

Run end-to-end against this repo's own [sample app](sample_target_app/), a single-field login flow passed on the first try in ~4 minutes with a correct role-based selector and a real assertion on the redirect — noticeably cleaner and faster than `qwen3:4b`'s pass at the same scenario.

But a multi-field signup flow hit the exact same wall `qwen3:4b` hit: it submitted the form with a field still empty, then — instead of re-taking a snapshot to find the actual missing field — cycled through four different selector guesses (XPath by placeholder, label-adjacent CSS, invented `data-testid`s, CSS by placeholder) against the same never-filled field, rewriting the spec each time without ever re-running it.

More parameters bought speed and cleaner output on simple, single-step scenarios, not the missing habit of re-checking real page state before retrying. See [`generated_sample/ollama/`](sample_target_app/generated_sample/ollama/) for both models' output side by side.

### Vision model benchmark

Same approach as above, but for the `describe_screenshot` fallback: each candidate got the same screenshot of a form with two unlabeled inputs and two icon-only buttons (no accessible names on any of them) and was asked to describe what's visible.

| Model | Size | Result |
| --- | --- | --- |
| `moondream` | 1.7GB | Missed both icon buttons; invented fields that aren't there |
| `llava-phi3` | 2.9GB | Missed both text inputs entirely; misread the page heading as a text box |
| `llava:7b` | 4.7GB | Hallucinated text that isn't on the page at all |
| `qwen2.5vl:3b` | 3.2GB | Correctly found both inputs and both icon buttons, with color and position |
| `qwen2.5vl:7b` | 6GB | Same correct result as the 3B version, just slower |

I chose `qwen2.5vl:3b` because it was the smallest model that actually got the screenshot right, and scaling up to `qwen2.5vl:7b` didn't improve on it — same pattern as the tool-calling model above.