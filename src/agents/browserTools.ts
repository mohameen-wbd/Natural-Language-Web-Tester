import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { tool, type ToolDefinition } from "./toolDefinition.js";
import { z } from "zod";

const ACTION_TIMEOUT_MS = 15_000;

function ok(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function err(e: unknown) {
  const message = e instanceof Error ? e.message : String(e);
  return {
    content: [{ type: "text" as const, text: `Error: ${message}` }],
    isError: true,
  };
}

// Playwright only auto-invokes evaluate() arguments that are actual Function
// values — a string is evaluated as a bare expression, so passing the
// source of an arrow function as a string just yields the function object
// itself (and `undefined` once serialized), never calls it. Building a real
// function from the model-supplied source fixes that.
export function scriptToFunction(script: string): (...args: unknown[]) => unknown {
  return new Function(`"use strict"; return (${script});`)() as (
    ...args: unknown[]
  ) => unknown;
}

const selectorDescription =
  "A Playwright selector: a CSS selector, text=... , role=button[name=\"Submit\"], " +
  "or an attribute selector like [data-testid=\"submit\"]. Matches the first " +
  "matching element; the action fails if the selector matches nothing.";

// Many apps block requests by geography or network reputation (VPN, datacenter,
// or CI-runner IP ranges) rather than actually being down, and often render that
// as a normal HTTP 200 page rather than a real 403 — so status code alone isn't
// reliable. Phrase-matching the rendered page text catches those too. Kept
// short and specific to avoid flagging unrelated "access denied" auth screens.
const ACCESS_RESTRICTION_PHRASES = [
  "not allowed from this location",
  "not available in your country",
  "not available in your region",
  "not available in your area",
  "not accessible from your location",
  "access from your region is not allowed",
  "geo-blocked",
  "geographic restriction",
  "geographical restriction",
  "restricted in your region",
  "restricted in your country",
  "blocked in your country",
  "vpn or proxy detected",
];

export async function detectAccessRestriction(page: Page, status: number | undefined): Promise<string | null> {
  let bodyText = "";
  try {
    bodyText = String(await page.evaluate(() => document.body?.innerText ?? "")).slice(0, 4000);
  } catch {
    return null;
  }
  const haystack = bodyText.toLowerCase();
  const matchedPhrase = ACCESS_RESTRICTION_PHRASES.find((phrase) => haystack.includes(phrase));
  if (!matchedPhrase && status !== 403 && status !== 451) return null;
  return (
    `Possible access restriction detected (HTTP ${status ?? "unknown"}` +
    (matchedPhrase ? `, page text matched "${matchedPhrase}"` : "") +
    "). This looks like the app is blocking this request by geographic location or " +
    "network/IP reputation (VPN, datacenter, or CI-runner ranges are common triggers) " +
    "rather than actually being unreachable or down. Do not try to explore or interact " +
    "with this page — stop, report status \"failed\", and tell the user: this network's " +
    "location may be disallowed by the target app; suggest testing from an allowed " +
    "region/VPN, asking the app team to allow-list this network for testing, or " +
    "pointing this session at a local/self-hosted instance instead."
  );
}

// Playwright throws (rather than resolving with a response) on TLS/certificate
// failures, so unlike the access-restriction check above, this has to be
// pattern-matched off the thrown error's message.
const CERTIFICATE_ERROR_PATTERNS = [
  "cert_authority_invalid",
  "cert_common_name_invalid",
  "cert_date_invalid",
  "cert_invalid",
  "cert_revoked",
  "cert_weak_signature_algorithm",
  "self signed certificate",
  "self-signed certificate",
  "unable to verify the first certificate",
  "unable to get local issuer certificate",
  "err_ssl",
  "ssl_protocol_error",
];

export function isCertificateError(message: string): boolean {
  const lower = message.toLowerCase();
  return CERTIFICATE_ERROR_PATTERNS.some((pattern) => lower.includes(pattern));
}

// Chromium's net-error codes distinguish "nothing is listening here" from
// "something answered the connection but this exact request got no valid
// response" — a distinction goto's raw error message doesn't spell out, and
// that models otherwise misread as "the dev server isn't running" even when
// it plainly is (just not serving anything useful at this specific path).
const UNREACHABLE_ERROR_PATTERNS = [
  "err_connection_refused",
  "err_connection_timed_out",
  "err_name_not_resolved",
  "err_address_unreachable",
  "err_internet_disconnected",
];
const RESPONSE_FAILED_ERROR_PATTERNS = [
  "err_empty_response",
  "err_connection_reset",
  "err_connection_closed",
  "err_http2_protocol_error",
];

export function connectionErrorHint(message: string): string | null {
  const lower = message.toLowerCase();
  if (UNREACHABLE_ERROR_PATTERNS.some((p) => lower.includes(p))) {
    return "This means nothing is listening at this address at all — the server genuinely isn't reachable.";
  }
  if (RESPONSE_FAILED_ERROR_PATTERNS.some((p) => lower.includes(p))) {
    return (
      "This means a connection to the server DID succeed — something is listening — but no valid " +
      "response came back for this exact path. Don't conclude the app isn't running from this alone. " +
      "If a source directory is configured, look there for the app's actual defined routes (router " +
      "config, route constants/enums, page components) and retry goto on one of those before asking " +
      "the user to start anything."
    );
  }
  return null;
}

/**
 * Owns a single browser/page for one agent session (in place of the
 * Playwright MCP server, which requires an external process our
 * organization's MCP allowlist policy blocks) and exposes the page as an
 * in-process SDK MCP server of granular Playwright actions.
 */
export class BrowserSession {
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private headless: boolean;
  // Off by default: silently accepting any certificate is a real security
  // relaxation, so it's only turned on in-session via trust_self_signed_certificates,
  // after the agent actually hits a certificate error — never by default.
  private ignoreHttpsErrors = false;

  // headless=false is useful while iterating on a scenario, so you can watch
  // the agent explore the app live; headless=true (the default) is quieter
  // and required in CI-like environments with no display.
  constructor(headless = true) {
    this.headless = headless;
  }

  private async ensurePage(): Promise<Page> {
    if (this.page) return this.page;
    if (!this.browser) {
      this.browser = await chromium.launch({ headless: this.headless });
    }
    this.context = await this.browser.newContext({ ignoreHTTPSErrors: this.ignoreHttpsErrors });
    this.page = await this.context.newPage();
    return this.page;
  }

  // Tears down and rebuilds the context (the browser process itself, and
  // thus headless/headed, is untouched). A brand-new context has zero
  // cookies, storage, or cache — exactly like a first-time visitor's
  // browser — so this doubles as both "apply the ignoreHTTPSErrors flag"
  // and "reset browser state" (resetBrowserState tool below).
  private async recreateContext(): Promise<void> {
    await this.page?.close().catch(() => {});
    await this.context?.close().catch(() => {});
    this.page = undefined;
    this.context = undefined;
    await this.ensurePage();
  }

  // ignoreHTTPSErrors is fixed at newContext() time, so turning it on for an
  // already-running session means recreating the context.
  private async recreateContextIgnoringCertificateErrors(): Promise<void> {
    this.ignoreHttpsErrors = true;
    await this.recreateContext();
  }

  // Shared by the screenshot tool below and the Ollama-only vision fallback
  // tool (visionTools.ts), which needs the raw base64 PNG rather than an
  // SDK image content block.
  async captureScreenshotBase64(opts: { selector?: string; fullPage?: boolean } = {}): Promise<string> {
    const page = await this.ensurePage();
    const buffer = opts.selector
      ? await page.locator(opts.selector).first().screenshot({ timeout: ACTION_TIMEOUT_MS })
      : await page.screenshot({ fullPage: opts.fullPage ?? false, type: "png" });
    return buffer.toString("base64");
  }

  async dispose() {
    await this.page?.close().catch(() => {});
    await this.context?.close().catch(() => {});
    await this.browser?.close().catch(() => {});
    this.page = undefined;
    this.context = undefined;
    this.browser = undefined;
  }

  // The explicit return type (rather than a narrower inferred union) is what
  // lets createSdkMcpServer() below accept this array — see the comment on
  // ToolDefinition in toolDefinition.ts.
  getTools(): ToolDefinition<any>[] {
    const goto = tool(
      "goto",
      "Navigate the current page to a URL and wait for the load event.",
      { url: z.string().describe("Absolute URL, or a path relative to the current page") },
      async ({ url }) => {
        try {
          const page = await this.ensurePage();
          const response = await page.goto(url, {
            waitUntil: "load",
            timeout: ACTION_TIMEOUT_MS,
          });
          const status = response?.status();
          let message = `Navigated to ${page.url()} (status ${status ?? "unknown"})`;
          const restrictionNote = await detectAccessRestriction(page, status);
          if (restrictionNote) message += `\n\n⚠️ ${restrictionNote}`;
          return ok(message);
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          if (isCertificateError(message)) {
            return {
              content: [
                {
                  type: "text" as const,
                  text:
                    `Error: ${message}\n\nThis looks like a TLS/certificate error (self-signed, ` +
                    "expired, hostname-mismatch, or untrusted-CA cert). If that's expected for this " +
                    "target (e.g. a local or staging environment), call trust_self_signed_certificates " +
                    "and then retry goto. Do not do this for a target where a real certificate problem " +
                    "would be a genuine bug.",
                },
              ],
              isError: true,
            };
          }
          const hint = connectionErrorHint(message);
          if (hint) {
            return {
              content: [{ type: "text" as const, text: `Error: ${message}\n\n${hint}` }],
              isError: true,
            };
          }
          return err(e);
        }
      }
    );

    const trustSelfSignedCertificates = tool(
      "trust_self_signed_certificates",
      "Make the browser accept ANY TLS certificate (self-signed, expired, hostname-mismatch, or " +
        "untrusted-CA) for the rest of this session, instead of rejecting the connection. Only call " +
        "this after goto has actually failed with a certificate error, and only when that's expected " +
        "for this target (e.g. a local or staging environment with a self-signed cert) — never as a " +
        "default, and never to paper over a certificate problem on a real production target, since " +
        "that would hide a genuine security bug. Recreates the browser context, so the current page " +
        "is lost — call goto again afterwards to navigate.",
      {},
      async () => {
        try {
          await this.recreateContextIgnoringCertificateErrors();
          return ok(
            "Certificate errors will now be ignored for the rest of this session. Call goto again to navigate."
          );
        } catch (e) {
          return err(e);
        }
      }
    );

    const getBrowserState = tool(
      "getBrowserState",
      "Inspect this session's current cookies, localStorage, and sessionStorage for the current " +
        "page's origin. The exploration browser is one continuous context for the whole chat " +
        "session — cookies and storage set by an earlier scenario (a login, a dismissed banner, " +
        "a feature flag) are still there for this one unless resetBrowserState was called. Use " +
        "this to check whether leftover state — not a real app bug — explains unexpected " +
        "behavior (already logged in, a first-visit banner missing, etc.) before concluding the " +
        "app is broken.",
      {},
      async () => {
        try {
          const page = await this.ensurePage();
          const cookies = await page.context().cookies();
          const storage = await page.evaluate(() => ({
            localStorage: { ...localStorage },
            sessionStorage: { ...sessionStorage },
          }));
          return ok(JSON.stringify({ cookies, ...storage }, null, 2));
        } catch (e) {
          return err(e);
        }
      }
    );

    const resetBrowserState = tool(
      "resetBrowserState",
      "Wipe all cookies, localStorage, sessionStorage, and cache by recreating the browser " +
        "context — leaving a genuinely clean slate, like a brand-new visitor who has never been " +
        "to the site before. Call this before exploring a scenario that assumes a first-time or " +
        "logged-out visitor, if an earlier scenario in this session may have left cookies or " +
        "storage behind (check getBrowserState first if unsure). Recreates the browser context, " +
        "so the current page is lost — call goto again afterwards to navigate. Certificate trust " +
        "from trust_self_signed_certificates, if set, is preserved.",
      {},
      async () => {
        try {
          await this.recreateContext();
          return ok(
            "Browser state reset — no cookies, storage, or cache remain. Call goto again to navigate."
          );
        } catch (e) {
          return err(e);
        }
      }
    );

    const click = tool(
      "click",
      "Click the first element matching a selector. Auto-waits for it to be visible and enabled.",
      { selector: z.string().describe(selectorDescription) },
      async ({ selector }) => {
        try {
          const page = await this.ensurePage();
          await page.locator(selector).first().click({ timeout: ACTION_TIMEOUT_MS });
          return ok(`Clicked ${selector}`);
        } catch (e) {
          return err(e);
        }
      }
    );

    const type_ = tool(
      "type",
      "Fill a text input, textarea, or contenteditable matched by selector, replacing its current value.",
      {
        selector: z.string().describe(selectorDescription),
        text: z.string(),
      },
      async ({ selector, text }) => {
        try {
          const page = await this.ensurePage();
          await page.locator(selector).first().fill(text, { timeout: ACTION_TIMEOUT_MS });
          return ok(`Typed into ${selector}`);
        } catch (e) {
          return err(e);
        }
      }
    );

    const press = tool(
      "press",
      "Press a keyboard key (e.g. \"Enter\", \"Tab\", \"Escape\") on the element matched by selector.",
      {
        selector: z.string().describe(selectorDescription),
        key: z.string(),
      },
      async ({ selector, key }) => {
        try {
          const page = await this.ensurePage();
          await page.locator(selector).first().press(key, { timeout: ACTION_TIMEOUT_MS });
          return ok(`Pressed "${key}" on ${selector}`);
        } catch (e) {
          return err(e);
        }
      }
    );

    const hover = tool(
      "hover",
      "Move the mouse over the first element matching a selector, e.g. to reveal a hidden menu.",
      { selector: z.string().describe(selectorDescription) },
      async ({ selector }) => {
        try {
          const page = await this.ensurePage();
          await page.locator(selector).first().hover({ timeout: ACTION_TIMEOUT_MS });
          return ok(`Hovered ${selector}`);
        } catch (e) {
          return err(e);
        }
      }
    );

    const selectOption = tool(
      "selectOption",
      "Choose one or more options in a <select> element matched by selector, by value or visible label.",
      {
        selector: z.string().describe(selectorDescription),
        values: z.array(z.string()).describe("Option value(s) or visible label(s) to select"),
      },
      async ({ selector, values }) => {
        try {
          const page = await this.ensurePage();
          await page.locator(selector).first().selectOption(values, { timeout: ACTION_TIMEOUT_MS });
          return ok(`Selected [${values.join(", ")}] in ${selector}`);
        } catch (e) {
          return err(e);
        }
      }
    );

    const setChecked = tool(
      "setChecked",
      "Check or uncheck a checkbox or radio button matched by selector.",
      {
        selector: z.string().describe(selectorDescription),
        checked: z.boolean(),
      },
      async ({ selector, checked }) => {
        try {
          const page = await this.ensurePage();
          await page.locator(selector).first().setChecked(checked, { timeout: ACTION_TIMEOUT_MS });
          return ok(`Set checked=${checked} on ${selector}`);
        } catch (e) {
          return err(e);
        }
      }
    );

    const screenshot = tool(
      "screenshot",
      "Take a PNG screenshot of the current page. Prefer accessibilitySnapshot for exploring " +
        "structure; use this only when you need to visually inspect layout or rendering.",
      {
        fullPage: z
          .boolean()
          .optional()
          .describe("Capture the full scrollable page instead of just the viewport. Default false."),
      },
      async ({ fullPage }) => {
        try {
          const data = await this.captureScreenshotBase64({ fullPage });
          return { content: [{ type: "image" as const, data, mimeType: "image/png" }] };
        } catch (e) {
          return err(e);
        }
      }
    );

    const accessibilitySnapshot = tool(
      "accessibilitySnapshot",
      "Return a compact, YAML-like accessibility tree (roles, accessible names, states) of the " +
        "page or of one element. This is the primary way to explore the page — prefer it over " +
        "screenshot since it's cheaper and maps directly to Playwright locators.",
      {
        selector: z
          .string()
          .optional()
          .describe(`${selectorDescription} Omit to snapshot the whole page.`),
      },
      async ({ selector }) => {
        try {
          const page = await this.ensurePage();
          const locator = selector ? page.locator(selector).first() : page.locator("body");
          const snapshot = await locator.ariaSnapshot({ timeout: ACTION_TIMEOUT_MS });
          return ok(snapshot);
        } catch (e) {
          return err(e);
        }
      }
    );

    const evaluate = tool(
      "evaluate",
      "Run JavaScript in the page and return the JSON-serializable result. `script` must be a JS " +
        "function, e.g. \"() => document.title\". If `selector` is given, the matched element is " +
        "passed as the function's first argument, e.g. \"(el) => el.getAttribute('data-testid')\" " +
        "— handy for checking data-testid on a specific node found via accessibilitySnapshot.",
      {
        script: z.string(),
        selector: z.string().optional().describe(selectorDescription),
      },
      async ({ script, selector }) => {
        try {
          const page = await this.ensurePage();
          const fn = scriptToFunction(script);
          const result = selector
            ? await page.locator(selector).first().evaluate(fn)
            : await page.evaluate(fn);
          return ok(JSON.stringify(result ?? null, null, 2));
        } catch (e) {
          return err(e);
        }
      }
    );

    const waitFor = tool(
      "waitFor",
      "Wait for an element matched by selector to reach a given state before continuing. Use " +
        "this instead of arbitrary sleeps to let animations, network requests, or transitions settle.",
      {
        selector: z.string().describe(selectorDescription),
        state: z
          .enum(["visible", "hidden", "attached", "detached"])
          .optional()
          .describe("Defaults to \"visible\""),
        timeoutMs: z.number().optional().describe(`Defaults to ${ACTION_TIMEOUT_MS}`),
      },
      async ({ selector, state, timeoutMs }) => {
        try {
          const page = await this.ensurePage();
          await page
            .locator(selector)
            .first()
            .waitFor({ state: state ?? "visible", timeout: timeoutMs ?? ACTION_TIMEOUT_MS });
          return ok(`${selector} reached state "${state ?? "visible"}"`);
        } catch (e) {
          return err(e);
        }
      }
    );

    const goBack = tool(
      "goBack",
      "Navigate back to the previous page in browser history.",
      {},
      async () => {
        try {
          const page = await this.ensurePage();
          await page.goBack({ waitUntil: "load", timeout: ACTION_TIMEOUT_MS });
          return ok(`Went back to ${page.url()}`);
        } catch (e) {
          return err(e);
        }
      }
    );

    const getUrl = tool("getUrl", "Return the current page URL.", {}, async () => {
      try {
        const page = await this.ensurePage();
        return ok(page.url());
      } catch (e) {
        return err(e);
      }
    });

    return [
      goto,
      trustSelfSignedCertificates,
      getBrowserState,
      resetBrowserState,
      click,
      type_,
      press,
      hover,
      selectOption,
      setChecked,
      screenshot,
      accessibilitySnapshot,
      evaluate,
      waitFor,
      goBack,
      getUrl,
    ];
  }

  buildMcpServer() {
    return createSdkMcpServer({
      name: "browser",
      version: "0.1.0",
      tools: this.getTools(),
      // These are the core tools this agent exists to use, on nearly every
      // turn — deferring them behind on-demand tool search (the default)
      // costs an extra model round trip just to "find" a tool it already
      // needs, before it can act. Keeping them always in the prompt trades
      // a little prompt size for materially lower latency per step.
      alwaysLoad: true,
    });
  }
}
