# Parameters vs. Training: What Actually Matters for LLM-Driven UI Testing

We built a chat-driven Playwright test authoring tool — describe a scenario in plain English, get a passing `.spec.ts` file back — and ran it against a real e-commerce app with a spectrum of local Ollama models alongside Claude. This is what we found.

---

## What the tool does

The agent is given a browser, a filesystem, and a set of tools: `goto`, `accessibilitySnapshot`, `click`, `type`, `evaluate`, `write_test_file`, `run_test_file`, and a handful of others. It explores the target app, writes a Playwright spec, runs it, and iterates until it passes — or reports failure. No human in the loop during a session.

![Chat UI](images/screenshot_chat_ui.png)

The target app for all benchmarks was a locally-hosted React/TypeScript e-commerce app (Northwind Goods) with real role-based flows — customer checkout, employee inventory management, admin dashboards — hardcoded data, and stable `data-testid` attributes throughout.

![Sample app storefront](images/screenshot_storefront.png)

---

## The benchmark protocol

Every model was evaluated end-to-end: explore the app live in a real Playwright browser → write a spec → execute it with `run_test_file` → fix failures if possible → report. Not a single tool call in isolation. Not a toy prompt. The actual agent loop against actual DOM. The only external intervention was a single automated "continue" nudge sent if a model went idle mid-task without finishing — standing in for a human's patience, not the model's own initiative.

Two scenarios formed the test bed:

- **Login flow** — navigate to `/login`, fill two fields, submit, assert redirect to `/`. Single form, unambiguous success signal.
- **Signup flow** — navigate to `/signup`, fill four fields (full name, email, password, confirm password), submit, assert the user is logged in on the resulting page. Multi-field form, HTML5 silent validation on missing `required` fields.

![Signup form](images/screenshot_signup.png)

---

## Models that never produced a usable tool call

The first filter is binary and has nothing to do with parameter count.

| Model | Size | Failure |
|---|---|---|
| Gemma (any version) | various | No tool-call template in the model at all |
| DeepSeek-R1 | 7B | Reasons about the tool in prose; never emits a structured call |
| Phi-4-mini, Hermes 3, Granite 3.1 Dense | various | Emits the correct tool name and arguments, but as plain text in its own tag format — never lands in the structured field the runtime reads |
| Command R7B | 7B | Ignores the tool entirely; claims it has no way to answer |
| Mistral 7B (community GGUF) | 7B | Same base model as an official Ollama tag that does work, but the GGUF conversion dropped the tool-call template |

These models share one thing: they were either not trained with tool-call tokens, or that training was lost in the quantization/conversion process. Prompting cannot fix this — the capability is either in the weights or it isn't.

The last row is worth emphasizing. A community-imported `mistral:7b` GGUF from the Ollama library failed completely, while the official `mistral:7b` library tag from the same base model worked inconsistently. **The conversion and fine-tuning pipeline matters as much as the underlying model.**

---

## Models that called tools but failed the real workflow

| Model | Size | What went wrong |
|---|---|---|
| Qwen2.5 3B, Llama 3.2 3B | 3B | Narrates the next step instead of executing it, or hallucinates an unrelated URL/scenario, then stalls |
| Qwen3 1.7B | 1.7B | Invents form fields and IDs that don't exist, reports the scenario finished despite a failing test run |
| SmolLM2 1.7B | 1.7B | Loops forever re-running a test file it never actually wrote |
| Mistral 7B (official tag) | 7B | Ignores the task and recites its own system instructions back as a response |
| Qwen2.5 7B, Llama 3.1 8B | 7–8B | Inconsistent: sometimes drives the workflow, sometimes calls the wrong tool (e.g. the browser `type` action when it means `write_test_file`), sometimes retries the same failing action a dozen times |

The 7–8B tier is notable. These models are not failing at tool invocation — they call tools with correct syntax. They fail at **loop discipline**: reading a tool result, updating their world model, and deciding what to do differently. When a form submit produces no navigation, a disciplined agent re-snapshots the DOM to find the unfilled field. These models instead retry the same click or switch selector strategies while never confirming the actual page state has changed.

---

## The one model that consistently worked: `qwen3:4b`

`qwen3:4b` (2.5 GB on disk) was the only sub-frontier model that reliably completed the workflow end-to-end across multiple runs. For a single-step login scenario it produced a passing test on the first try. Its failure mode — under-scoping rather than hallucinating — is mild: it tends to verify less of the flow than asked, not invent things that aren't there.

---

## Does more parameters help? The 4B vs. 8B comparison

`qwen3:8b` (5.2 GB) was tested against both scenarios.

**Login flow:** passed on the first attempt in approximately 4 minutes. Selector quality was noticeably better than the 4B run — `role=button[name="Log in"]` instead of a bare `button` tag. Assertions checked both the URL and visible storefront content.

```typescript
// qwen3:8b — login flow (passed, first try)
test('login-with-demo-account', async ({ page }) => {
  await page.goto('http://localhost:5173/login');
  await page.fill('input[type="email"]', 'customer@northwind.test');
  await page.fill('input[type="password"]', 'customer123');
  await page.click('role=button[name="Log in"]');
  await expect(page).toHaveURL('http://localhost:5173');
  await expect(page.locator('text=Casey Customer · customer')).toBeVisible();
  await expect(page.locator('role=button[name="Log out"]')).toBeVisible();
  await expect(page.locator('text=Ceramic Pour-Over Coffee Set')).toBeVisible();
});
```

**Signup flow:** never produced a passing test. The model submitted the form with the password field still empty. The browser silently blocked submission (native HTML5 `required` validation — no DOM change and no accessibility-tree change for a snapshot to catch, so nothing observable to the model's own tools). Instead of re-taking an `accessibilitySnapshot` to check which field was actually still empty, it spent over 10 minutes rewriting the spec with four different selector guesses for that same field (XPath by placeholder, label-adjacent CSS, invented `data-testid` values, CSS by placeholder) — never once re-checking real page state before the next guess. The session was stopped manually at that point; the model never reached its own "finished" or "failed" report.

**`qwen3:4b` failed the signup flow the same way.**

More parameters bought speed and cleaner output on simple, unambiguous scenarios. They did not fix the underlying behavior: re-grounding in observed state before retrying.

---

## Why this failure pattern is a training problem, not a scale problem

The signup failure has a precise structure. The model has a prior — "I filled the fields, so they are filled" — and when that prior is violated by a silent browser behavior, it applies another prior — "if submit failed, the selector was wrong" — rather than observing the actual page. This is a failure of **grounded reasoning**: using observed evidence to update beliefs before acting.

This behavior has to be trained in explicitly. During pretraining, the plausible continuation of "I filled the form and clicked submit" is "the form submitted successfully" — that's how the vast majority of human-written text describing that sequence reads. Overriding that prior requires RLHF or fine-tuning on trajectories where:

- A tool returns an unexpected result
- The rewarded behavior is to re-observe before retrying, not to continue toward the expected outcome
- This is reinforced across many turns, not just one

Claude has been fine-tuned extensively for this pattern. The Qwen3 models, at 4B and 8B, have not — or not to the same degree. The gap isn't capacity, it's the presence or absence of that specific trained habit.

---

## Vision model benchmark

`accessibilitySnapshot` misses elements with no accessible name: icon-only buttons, canvas elements, custom widgets. To close that gap, a second vision-capable model can run alongside the text model and expose a `describe_screenshot` tool. Five candidates were tested against the same screenshot — a form with two unlabeled inputs and two icon-only buttons:

| Model | Size | Result |
|---|---|---|
| `moondream` | 1.7 GB | Missed both icon buttons; invented fields that aren't there |
| `llava-phi3` | 2.9 GB | Missed both text inputs entirely; misread the heading as a text box |
| `llava:7b` | 4.7 GB | Hallucinated text that isn't on the page |
| `qwen2.5vl:3b` | 3.2 GB | Correctly identified both inputs and both icon buttons, with color and position |
| `qwen2.5vl:7b` | 6.0 GB | Same correct result as the 3B version, slower |

`qwen2.5vl:3b` was chosen as the default. Same pattern as the text model benchmark: scaling `qwen2.5vl` from 3B to 7B produced no improvement in accuracy — the 3B version already got everything right.

---

## The context window problem

Before a single user message is sent, this tool's system prompt plus its tool schemas already consume roughly 7,800 tokens (measured with the Ollama runner's full tool set — browser actions, filesystem tools, and the vision fallback's `describe_screenshot` — 24 tools in total). Ollama's own per-model defaults are far smaller (2,048–4,096 tokens on many models unless overridden), so on an unconfigured context window there is close to no room left for the scenario, tool results, or exploration history — the model runs in a context that's already overflowed before the task starts.

The symptom is subtle: the model claims the scenario was never given, or starts exploring the app without any stated goal, because the system prompt and tool definitions that should constrain its behavior have been silently truncated from its effective context. Raising `NL_WEBT_OLLAMA_NUM_CTX` to 32,768 tokens eliminated this class of failure entirely. This parameter drives Ollama's memory consumption far more than the model's on-disk size.

---

## What Claude produced on the same app

For reference: Claude (`claude-sonnet-5`) received a two-flow prompt in one session and produced both specs on the first `run_test_file` run, no retries. Exact output, lightly truncated for length:

**Flow 1:** Sign up as a new customer, add a product to cart, complete checkout, verify the order appears in "My Orders" as `pending`.

```typescript
test('new customer signs up, adds an item to cart, and completes checkout', async ({ page }) => {
  const uniqueSuffix = Date.now();
  const fullName = `Priya Ashworth ${uniqueSuffix}`;
  const email = `priya.ashworth.${uniqueSuffix}@example.com`;
  const password = 'password123';

  await page.goto('/signup');
  await page.getByTestId('signup-name').fill(fullName);
  await page.getByTestId('signup-email').fill(email);
  await page.getByTestId('signup-password').fill(password);
  await page.getByTestId('signup-confirm-password').fill(password);
  await page.getByTestId('signup-submit').click();

  // Signing up logs the new customer in and redirects to the Shop page.
  await expect(page.getByTestId('nav-account')).toHaveText(`${fullName} · customer`);
  // ... adds product to cart, verifies cart contents and total ...

  await page.getByTestId('cart-checkout').click();

  // Checkout redirects to My Orders and shows the new order.
  await expect(page).toHaveURL(/\/orders$/);
  const banner = page.getByTestId('order-success-banner');
  const orderIdMatch = (await banner.innerText()).match(/order-\d+/);
  const orderId = orderIdMatch![0];

  const orderRow = page.getByTestId(`order-row-${orderId}`);
  await expect(orderRow).toContainText('1× Ceramic Pour-Over Coffee Set');
  await expect(page.getByTestId(`order-status-${orderId}`)).toHaveText('pending');
});
```

**Flow 2:** Employee sets a product's stock to zero via Admin > Inventory, verifies the Shop page reflects "Out of stock" and the "Add to cart" button is disabled.

```typescript
test('employee sets product stock to 0 and Shop page reflects out-of-stock state', async ({ page }) => {
  await page.goto('/login');
  await page.getByTestId('login-email').fill('employee@northwind.test');
  await page.getByTestId('login-password').fill('employee123');
  await page.getByTestId('login-submit').click();

  await expect(page.getByTestId('nav-account')).toHaveText('Evan Employee · employee');

  await page.getByTestId('nav-inventory').click();
  const inventoryRow = page.getByTestId('inventory-row-prod-keyboard');
  const stockInput = page.getByTestId('inventory-stock-input-prod-keyboard');
  await stockInput.fill('0');
  await page.getByTestId('inventory-save-prod-keyboard').click();
  await expect(inventoryRow).toContainText('Out of stock');

  await page.getByTestId('nav-shop').click();
  const keyboardCard = page.getByTestId('product-card-prod-keyboard');
  await expect(keyboardCard.getByTestId('product-stock-badge-prod-keyboard')).toHaveText('Out of stock');
  await expect(keyboardCard.getByTestId('product-add-prod-keyboard')).toBeDisabled();
});
```

![Inventory page](images/screenshot_inventory.png)

Differences from local model output are immediate: Claude used `getByTestId` throughout (picking up the app's actual test IDs from the DOM), asserted computed state (order total, order ID extracted from live UI text, status badge), used relative `page.goto()` paths, and covered a multi-step flow across three separate pages in one test.

---

## Summary

| What to look for | Why |
|---|---|
| Official Ollama library tags, not community GGUF imports | The tool-call template is often dropped in third-party conversions |
| A model trained for agentic loops, not just chat | Tool invocation is not the bottleneck — loop discipline is |
| Context window set explicitly and generously | Default Ollama values overflow before the task starts |
| Treat local model output as a first draft | Selector quality, assertion coverage, and multi-step reasoning are all weaker than frontier models |

Parameter count predicted almost nothing in this benchmark. The deciding factors were: (1) whether the tool-call template survived training and packaging, (2) whether the model was fine-tuned to re-observe state before retrying, and (3) whether the context window was large enough to hold the task at all.
