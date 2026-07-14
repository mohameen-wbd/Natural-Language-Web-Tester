# Generated sample output

Real output from actually running NL-WebT's tests-author agent against this app's dev server
(`npm run dev`, `http://localhost:5173`) — once with the Claude runner, and twice with the Ollama
runner (`qwen3:4b` and `qwen3:8b`, no vision fallback). Nothing here is hand-written; every spec
is a file the agent wrote and then verified itself with `run_test_file` before it reported
"finished" (or, for the one exception noted below, never did).

Layout matches exactly what a real session produces: `<host>-<timestamp>/<flow-slug>/`, with
the `.spec.ts` file and its `tests-author-summary.md` report side by side.

## `claude/` — two flows, one session

- `signup-add-to-cart-checkout/` — a brand-new customer signs up, adds a product to their
  cart, checks out, and the new order shows up in "My Orders" as `pending`.
- `employee-sets-keyboard-stock-to-zero/` — an employee zeroes out a product's stock from
  Admin > Inventory and confirms the Shop page now shows it "Out of stock" with the "Add to
  cart" button disabled.

Both passed on the first `run_test_file` run. The agent consistently found and reused this
app's `data-testid` attributes, asserted on real computed state (order totals, status text),
and used relative `page.goto()` paths.

## `ollama/` — two models

### `qwen3:4b`

- `login-with-demo-credentials/` — logs in with the demo customer account and confirms the
  redirect to the homepage.

This passed first try, but it's a noticeably smaller ask than what Claude was given —
worth being upfront about why. The same two-flow, multi-step prompt given to Claude above sent
`qwen3:4b` off the rails: it invented an unrelated scenario, wrote a syntactically broken spec,
called `run_test_file` with the wrong path, and then gave up with a hallucinated explanation
instead of retrying. Cut down to one explicit, single-step-at-a-time flow, it completed
correctly — but it reached for placeholder- and tag-based selectors (`[placeholder="..."]`,
`button`) instead of this app's `data-testid`s, and only checked the login redirect, not the
rest of the scenario it was asked for.

### `qwen3:8b`

- `login-with-demo-account/` — same login scenario as above. Passed first try in ~4 minutes,
  visibly faster and cleaner than the 4B run: a correct `role=button[name="Log in"]` selector,
  a real assertion on the post-login URL and storefront content, and a written report — no
  retries needed.
- A second run on a harder scenario ("test the signup flow, then confirm the user stays logged
  in") is **not** included here because it never produced a passing test: the model submitted
  the signup form with the password field still empty, then spent 10+ minutes rewriting the
  same spec with four different selector guesses for that field, never once re-taking a
  snapshot to notice the field it needed was still blank. `qwen3:4b` failed the identical
  scenario the same underlying way.

None of this is a bug in NL-WebT — it's the real, current gap between a hosted frontier model
and small local ones driving the same agent loop and tools. Ollama is genuinely usable here for
small, explicit, single-step scenarios (8B is noticeably faster and cleaner than 4B at that
size); Claude is who you want for anything with several real steps, multi-field forms, or
where locator quality matters — extra parameters didn't fix that gap here, they just made the
easy case faster.
