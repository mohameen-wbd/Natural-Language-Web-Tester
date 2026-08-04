import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { err, errText, ok, tool, truncated, type ToolDefinition } from "./toolDefinition.js";
import { z } from "zod";
import path from "node:path";

const ACTION_TIMEOUT_MS = 15_000;
// page.evaluate() has no timeout option of its own (unlike locator.evaluate),
// so a page whose main thread is wedged — itself a bug worth finding — would
// otherwise hang the agent forever. Raced against this instead.
const EVALUATE_TIMEOUT_MS = 15_000;
// Ceilings for anything read out of the page and fed into the model's context.
const MAX_SNAPSHOT_CHARS = 40_000;
const MAX_EVALUATE_CHARS = 20_000;
const MAX_STATE_CHARS = 20_000;
// Console output is a ring buffer: a chatty app can emit thousands of lines,
// and the recent ones are what explain the behavior just observed.
const MAX_CONSOLE_ENTRIES = 200;
const MAX_DIALOG_ENTRIES = 25;

// Playwright's default `viewport` for a new context. Pinned explicitly so
// set_viewport can restore it by name rather than the model guessing numbers.
const DEFAULT_VIEWPORT = { width: 1280, height: 720 };
const VIEWPORT_PRESETS = {
  desktop: DEFAULT_VIEWPORT,
  tablet: { width: 768, height: 1024 },
  mobile: { width: 390, height: 844 },
} as const;
type ViewportPreset = keyof typeof VIEWPORT_PRESETS;

const selectorDescription =
  "A Playwright selector: a CSS selector, text=... , role=button[name=\"Submit\"], " +
  "or an attribute selector like [data-testid=\"submit\"]. Acts on the first " +
  "matching element, and warns you when more than one matches.";

const iframeDescription =
  "Optional: a selector for an <iframe> to look inside, e.g. " +
  "'iframe[title=\"Card details\"]'. Needed for embedded third-party widgets " +
  "(payment fields, consent banners, embedded players) — neither a plain CSS " +
  "selector nor accessibilitySnapshot crosses an iframe boundary on its own.";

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

export async function detectAccessRestriction(
  page: Page,
  status: number | undefined
): Promise<string | null> {
  let bodyText = "";
  try {
    bodyText = String(await page.evaluate(() => document.body?.innerText ?? "")).slice(0, 4000);
  } catch {
    return null;
  }
  const haystack = bodyText.toLowerCase();
  const matchedPhrase = ACCESS_RESTRICTION_PHRASES.find((phrase) => haystack.includes(phrase));
  const blockedStatus = status === 403 || status === 451;
  if (!matchedPhrase && !blockedStatus) return null;

  // A bare 403/451 with no block-page wording is ambiguous, and often exactly
  // what a test is asserting ("a non-admin gets 403 on /admin"). Treating that
  // as fatal made those scenarios unwritable, so only a *matched phrase* — real
  // evidence of a network/geo block — tells the agent to stop. Status alone
  // just gets flagged for interpretation.
  if (!matchedPhrase) {
    return (
      `HTTP ${status} for this page. If the scenario is *about* access control (verifying a ` +
      "signed-out or under-privileged user is refused), this is the expected result — assert it " +
      "and carry on. If you expected the page to load, it may instead be a network/location " +
      "block; check whether the body renders a block message before concluding the app is broken."
    );
  }
  return (
    `Possible access restriction detected (HTTP ${status ?? "unknown"}, page text matched ` +
    `"${matchedPhrase}"). This looks like the app blocking this request by geographic location ` +
    "or network/IP reputation (VPN, datacenter, or CI-runner ranges are common triggers) rather " +
    "than actually being unreachable. Do not explore or write a test against this page — stop, " +
    "report status \"failed\", and tell the user: this network's location may be disallowed by " +
    "the target app; suggest testing from an allowed region/VPN, asking the app team to " +
    "allow-list this network, or pointing this session at a local instance instead."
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
  // A relative path is the other common goto failure: no baseURL is set on
  // this context (deliberately — see the comment on goto's `url` parameter),
  // so Chromium rejects "/checkout" as an invalid URL with no further hint.
  if (lower.includes("cannot navigate to invalid url") || lower.includes("invalid url")) {
    return (
      "goto needs an absolute URL — this context has no baseURL, so a bare path like " +
      "\"/checkout\" cannot be resolved. Prepend the target application URL from the runtime " +
      "configuration and retry."
    );
  }
  return null;
}

// What the in-page describe step reports back, so a DOM element or a
// non-serializable value is distinguishable from a genuine null — previously
// all three collapsed to the string "null", and the agent read that as "the
// element isn't there".
interface EvaluateResult {
  kind: "undefined" | "null" | "node" | "json" | "unserializable";
  json?: string;
  description?: string;
}

export interface ConsoleEntry {
  type: string;
  text: string;
  location?: string;
}

export interface DialogEntry {
  type: string;
  message: string;
  handledBy: "accepted" | "dismissed";
  promptText?: string;
}

/**
 * Owns a single browser for one agent session (in place of the Playwright MCP
 * server, which requires an external process our organization's MCP allowlist
 * policy blocks) and exposes it as an in-process SDK MCP server of granular
 * Playwright actions.
 *
 * Beyond wrapping actions, this class exists to make three things *visible* to
 * the model that Playwright otherwise swallows silently, each of which
 * previously caused the agent to confidently misdiagnose an app:
 *   - native dialogs (auto-dismissed by default, so every confirm() read false);
 *   - console errors and uncaught exceptions (the very bugs worth reporting);
 *   - popups/new tabs (invisible, leaving the agent re-clicking a stale page).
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
  private viewport: { width: number; height: number } = { ...DEFAULT_VIEWPORT };

  // Every page in the context, in the order it opened, so a popup is
  // addressable rather than invisible. index 0 is the original page.
  private pages: Page[] = [];
  private activePageIndex = 0;

  private consoleEntries: ConsoleEntry[] = [];
  private dialogEntries: DialogEntry[] = [];
  // Mirrors Playwright's own default (dismiss everything) so behavior is
  // unchanged until the agent opts in — but unlike Playwright, every dialog is
  // recorded, which is what stops a silently-cancelled confirm() from looking
  // like a broken button.
  private dialogAction: "accept" | "dismiss" = "dismiss";
  private dialogPromptText?: string;

  // headless=false is useful while iterating on a scenario, so you can watch
  // the agent explore the app live; headless=true (the default) is quieter
  // and required in CI-like environments with no display.
  constructor(headless = true) {
    this.headless = headless;
  }

  private async ensurePage(): Promise<Page> {
    // A page can die out from under the session (window.close(), a crashed
    // renderer). Without this check every later tool call fails with a bare
    // "Target page, context or browser has been closed" and no way forward,
    // so a dead page is transparently replaced instead.
    if (this.page && !this.page.isClosed()) return this.page;
    if (!this.browser) {
      this.browser = await chromium.launch({ headless: this.headless });
    }
    if (!this.context) {
      await this.openContext();
    } else if (!this.page || this.page.isClosed()) {
      this.attachPage(await this.context.newPage());
    }
    return this.page!;
  }

  private async openContext(): Promise<void> {
    // Closing any previous context before replacing the field is what keeps a
    // recreate from leaking the old one (and its browser processes).
    await this.closeContext();
    this.context = await this.browser!.newContext({
      ignoreHTTPSErrors: this.ignoreHttpsErrors,
      viewport: this.viewport,
    });
    // A popup opens as a brand-new page on the context, not on the opener, so
    // this is the only place it can be noticed at all.
    this.context.on("page", (opened) => {
      if (!this.pages.includes(opened)) this.trackPage(opened);
    });
    this.attachPage(await this.context.newPage());
  }

  private async closeContext(): Promise<void> {
    const context = this.context;
    this.context = undefined;
    this.page = undefined;
    this.pages = [];
    this.activePageIndex = 0;
    await context?.close().catch(() => {});
  }

  private attachPage(page: Page): void {
    this.trackPage(page);
    this.page = page;
    this.activePageIndex = this.pages.indexOf(page);
  }

  // Listeners are per-page, so every page — the first one, a recreated one,
  // and every popup — has to be wired up as it appears or its console output
  // and dialogs are lost.
  private trackPage(page: Page): void {
    this.pages.push(page);
    page.on("console", (message) => {
      this.pushConsole({
        type: message.type(),
        text: message.text(),
        location: formatConsoleLocation(message.location()),
      });
    });
    // Distinct from a console error: this is an uncaught exception, which is
    // almost always a genuine defect in the app under test.
    page.on("pageerror", (error) => {
      this.pushConsole({ type: "pageerror", text: error.message });
    });
    page.on("dialog", async (dialog) => {
      const action = this.dialogAction;
      this.dialogEntries.push({
        type: dialog.type(),
        message: dialog.message(),
        handledBy: action === "accept" ? "accepted" : "dismissed",
        promptText: action === "accept" ? this.dialogPromptText : undefined,
      });
      if (this.dialogEntries.length > MAX_DIALOG_ENTRIES) this.dialogEntries.shift();
      try {
        if (action === "accept") await dialog.accept(this.dialogPromptText ?? "");
        else await dialog.dismiss();
      } catch {
        // The page can navigate away before the dialog is answered; nothing
        // useful to do, and throwing here would surface as an unhandled
        // rejection on the listener rather than on any tool call.
      }
    });
    page.on("close", () => {
      const index = this.pages.indexOf(page);
      if (index !== -1) this.pages.splice(index, 1);
      if (this.page === page) {
        this.page = this.pages[0];
        this.activePageIndex = 0;
      }
    });
  }

  private pushConsole(entry: ConsoleEntry): void {
    this.consoleEntries.push(entry);
    if (this.consoleEntries.length > MAX_CONSOLE_ENTRIES) this.consoleEntries.shift();
  }

  // Tears down and rebuilds the context (the browser process itself, and
  // thus headless/headed, is untouched). A brand-new context has zero
  // cookies, storage, or cache — exactly like a first-time visitor's
  // browser — so this doubles as both "apply the ignoreHTTPSErrors flag"
  // and "reset browser state" (resetBrowserState tool below).
  private async recreateContext(): Promise<void> {
    await this.openContext();
    // Console/dialog history describes a page that no longer exists, so
    // keeping it would let stale errors be attributed to the fresh context.
    this.consoleEntries = [];
    this.dialogEntries = [];
  }

  private async resolveRoot(iframe?: string): Promise<Page | ReturnType<Page["frameLocator"]>> {
    const page = await this.ensurePage();
    return iframe ? page.frameLocator(iframe) : page;
  }

  // Returns the un-narrowed locator alongside the .first() one, so an action
  // can run against a single element while still reporting how many matched.
  private async locate(selector: string, iframe?: string): Promise<{ all: Locator; first: Locator }> {
    const root = await this.resolveRoot(iframe);
    const all = root.locator(selector);
    return { all, first: all.first() };
  }

  private async countQuietly(locator: Locator): Promise<number | null> {
    try {
      return await locator.count();
    } catch {
      return null;
    }
  }

  // Every action acts on .first() so exploration isn't blocked by a
  // multi-match selector — but a spec that reuses that selector verbatim fails
  // Playwright's strict mode with "resolved to N elements". Surfacing the count
  // on success is what lets the agent narrow the locator *before* writing the
  // spec instead of spending fix-up attempts discovering it afterwards.
  private async ambiguityNote(all: Locator, selector: string): Promise<string> {
    const count = await this.countQuietly(all);
    if (count === null || count <= 1) return "";
    return (
      `\n\n⚠️ "${selector}" matches ${count} elements — this acted on the first. Narrow it ` +
      "before writing the spec: Playwright's strict mode fails any spec whose locator resolves " +
      "to more than one element."
    );
  }

  // A Playwright action failure is almost always a timeout whose message
  // doesn't say whether the selector matched nothing, matched something
  // invisible, or matched many — the three need completely different fixes.
  private async enrichSelectorError(e: unknown, all: Locator, selector: string) {
    const message = e instanceof Error ? e.message : String(e);
    const count = await this.countQuietly(all);
    if (count === 0) {
      return errText(
        `${message}\n\n"${selector}" matched no elements. Take a fresh accessibilitySnapshot — ` +
          "the page may have changed, the element may be inside an iframe (pass `iframe`), or it " +
          "may be in a popup opened in another tab (see list_tabs)."
      );
    }
    if (count !== null && count > 1) {
      return errText(
        `${message}\n\n"${selector}" matches ${count} elements and the first one wasn't ` +
          "actionable (it may be a hidden template or placeholder node). Narrow the selector to " +
          "the one you mean rather than relying on match order."
      );
    }
    return errText(message);
  }

  // Shared by the screenshot tool below, write_screenshot (testWriterTools),
  // and the Ollama-only vision fallback (visionTools), which needs the raw
  // base64 PNG rather than an SDK image content block.
  async captureScreenshotBase64(
    opts: { selector?: string; fullPage?: boolean; iframe?: string } = {}
  ): Promise<string> {
    const page = await this.ensurePage();
    if (opts.selector) {
      const { first } = await this.locate(opts.selector, opts.iframe);
      return (await first.screenshot({ timeout: ACTION_TIMEOUT_MS })).toString("base64");
    }
    const buffer = await page.screenshot({
      fullPage: opts.fullPage ?? false,
      type: "png",
      timeout: ACTION_TIMEOUT_MS,
    });
    return buffer.toString("base64");
  }

  async dispose() {
    await this.closeContext();
    const browser = this.browser;
    this.browser = undefined;
    await browser?.close().catch(() => {});
  }

  // The explicit return type (rather than a narrower inferred union) is what
  // createSdkMcpServer() below needs to accept this array: its `tools` field is
  // typed against a single ToolDefinition shape, and letting TypeScript infer a
  // union of ~25 differently-parameterised generics fails to match it.
  getTools(): ToolDefinition<any>[] {
    const goto = tool(
      "goto",
      "Navigate the current page to a URL and wait for the load event.",
      {
        url: z
          .string()
          .describe(
            "An absolute URL including the scheme, e.g. \"http://localhost:5173/signup\". " +
              "A bare path like \"/signup\" will NOT work — this browser has no baseURL."
          ),
      },
      async ({ url }) => {
        try {
          const page = await this.ensurePage();
          const response = await page.goto(url, { waitUntil: "load", timeout: ACTION_TIMEOUT_MS });
          const status = response?.status();
          let message = `Navigated to ${page.url()} (status ${status ?? "unknown"})`;
          const restrictionNote = await detectAccessRestriction(page, status);
          if (restrictionNote) message += `\n\n⚠️ ${restrictionNote}`;
          const errors = this.consoleEntries.filter((e) => e.type === "pageerror" || e.type === "error");
          if (errors.length > 0) {
            message +=
              `\n\n⚠️ ${errors.length} console error(s)/uncaught exception(s) fired during load. ` +
              "Call getConsoleMessages — an uncaught error is usually a real defect worth reporting.";
          }
          return ok(message);
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          if (isCertificateError(message)) {
            return errText(
              `${message}\n\nThis looks like a TLS/certificate error (self-signed, expired, ` +
                "hostname-mismatch, or untrusted-CA cert). If that's expected for this target " +
                "(e.g. a local or staging environment), call trust_self_signed_certificates and " +
                "retry goto. Do not do this for a target where a real certificate problem would " +
                "be a genuine bug."
            );
          }
          const hint = connectionErrorHint(message);
          return hint ? errText(`${message}\n\n${hint}`) : err(e);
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
          this.ignoreHttpsErrors = true;
          await this.recreateContext();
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
      "Inspect this session's current cookies, localStorage, and sessionStorage. The exploration " +
        "browser is one continuous context for the whole chat session — cookies and storage set by " +
        "an earlier scenario (a login, a dismissed banner, a feature flag) are still there for this " +
        "one unless resetBrowserState was called. Use this to check whether leftover state — not a " +
        "real app bug — explains unexpected behavior (already logged in, a first-visit banner " +
        "missing, etc.) before concluding the app is broken.",
      {},
      async () => {
        try {
          const page = await this.ensurePage();
          // context.cookies() with no URL argument returns cookies for EVERY
          // origin this context has visited, not just the current page's.
          const cookies = await page.context().cookies();
          // localStorage throws a SecurityError on an opaque origin, which is
          // what about:blank is before the first goto — reported as empty
          // rather than failing the whole call.
          const storage = await page
            .evaluate(() => ({ localStorage: { ...localStorage }, sessionStorage: { ...sessionStorage } }))
            .catch(() => ({
              localStorage: {},
              sessionStorage: {},
              note: "Storage is unavailable on this origin (no page loaded yet?).",
            }));
          const payload = JSON.stringify({ cookies, ...storage }, null, 2);
          return ok(truncated(payload, MAX_STATE_CHARS, "inspect one key with evaluate instead"));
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
        "so the current page, any extra tabs, and the console/dialog history are lost — call goto " +
        "again afterwards. Certificate trust and viewport size are preserved.",
      {},
      async () => {
        try {
          await this.recreateContext();
          return ok("Browser state reset — no cookies, storage, or cache remain. Call goto again to navigate.");
        } catch (e) {
          return err(e);
        }
      }
    );

    // ---- element actions -------------------------------------------------

    const click = tool(
      "click",
      "Click the first element matching a selector. Auto-waits for it to be visible and enabled.",
      {
        selector: z.string().describe(selectorDescription),
        iframe: z.string().optional().describe(iframeDescription),
      },
      async ({ selector, iframe }) => {
        const { all, first } = await this.locate(selector, iframe);
        try {
          await first.click({ timeout: ACTION_TIMEOUT_MS });
          return ok(`Clicked ${selector}${await this.ambiguityNote(all, selector)}${this.newDialogNote()}`);
        } catch (e) {
          return this.enrichSelectorError(e, all, selector);
        }
      }
    );

    const type_ = tool(
      "type",
      "Fill a text input, textarea, or contenteditable matched by selector, replacing its current value.",
      {
        selector: z.string().describe(selectorDescription),
        text: z.string(),
        iframe: z.string().optional().describe(iframeDescription),
      },
      async ({ selector, text, iframe }) => {
        const { all, first } = await this.locate(selector, iframe);
        try {
          await first.fill(text, { timeout: ACTION_TIMEOUT_MS });
          return ok(`Typed into ${selector}${await this.ambiguityNote(all, selector)}`);
        } catch (e) {
          return this.enrichSelectorError(e, all, selector);
        }
      }
    );

    const press = tool(
      "press",
      "Press a keyboard key (e.g. \"Enter\", \"Tab\", \"Escape\", \"Control+a\"). With a selector, " +
        "presses it on that element; omit the selector to send it to the page's focused element, " +
        "which is how you test a global keyboard shortcut.",
      {
        key: z.string(),
        selector: z.string().optional().describe(`${selectorDescription} Omit to send to the focused element.`),
        iframe: z.string().optional().describe(iframeDescription),
      },
      async ({ selector, key, iframe }) => {
        try {
          if (!selector) {
            const page = await this.ensurePage();
            await page.keyboard.press(key);
            return ok(`Pressed "${key}" on the focused element${this.newDialogNote()}`);
          }
          const { all, first } = await this.locate(selector, iframe);
          try {
            await first.press(key, { timeout: ACTION_TIMEOUT_MS });
            return ok(`Pressed "${key}" on ${selector}${await this.ambiguityNote(all, selector)}${this.newDialogNote()}`);
          } catch (e) {
            return this.enrichSelectorError(e, all, selector);
          }
        } catch (e) {
          return err(e);
        }
      }
    );

    const hover = tool(
      "hover",
      "Move the mouse over the first element matching a selector, e.g. to reveal a hidden menu.",
      {
        selector: z.string().describe(selectorDescription),
        iframe: z.string().optional().describe(iframeDescription),
      },
      async ({ selector, iframe }) => {
        const { all, first } = await this.locate(selector, iframe);
        try {
          await first.hover({ timeout: ACTION_TIMEOUT_MS });
          return ok(`Hovered ${selector}${await this.ambiguityNote(all, selector)}`);
        } catch (e) {
          return this.enrichSelectorError(e, all, selector);
        }
      }
    );

    const selectOption = tool(
      "selectOption",
      "Choose one or more options in a <select> element matched by selector, by value or visible label.",
      {
        selector: z.string().describe(selectorDescription),
        values: z.array(z.string()).describe("Option value(s) or visible label(s) to select"),
        iframe: z.string().optional().describe(iframeDescription),
      },
      async ({ selector, values, iframe }) => {
        const { all, first } = await this.locate(selector, iframe);
        try {
          await first.selectOption(values, { timeout: ACTION_TIMEOUT_MS });
          return ok(`Selected [${values.join(", ")}] in ${selector}${await this.ambiguityNote(all, selector)}`);
        } catch (e) {
          return this.enrichSelectorError(e, all, selector);
        }
      }
    );

    const setChecked = tool(
      "setChecked",
      "Check or uncheck a checkbox or radio button matched by selector.",
      {
        selector: z.string().describe(selectorDescription),
        checked: z.boolean(),
        iframe: z.string().optional().describe(iframeDescription),
      },
      async ({ selector, checked, iframe }) => {
        const { all, first } = await this.locate(selector, iframe);
        try {
          await first.setChecked(checked, { timeout: ACTION_TIMEOUT_MS });
          return ok(`Set checked=${checked} on ${selector}${await this.ambiguityNote(all, selector)}`);
        } catch (e) {
          return this.enrichSelectorError(e, all, selector);
        }
      }
    );

    const uploadFile = tool(
      "upload_file",
      "Set the file(s) on an <input type=\"file\">. Clicking such an input opens a native OS file " +
        "chooser that cannot be driven, so this is the ONLY way to test an upload flow. Writes the " +
        "given text content to a temporary file first, so you don't need a fixture on disk; use " +
        "`existingPath` instead to attach a real file (e.g. an image from the source directory). " +
        "The equivalent in the written spec is `locator.setInputFiles(...)`.",
      {
        selector: z.string().describe(`${selectorDescription} Must match an <input type="file">.`),
        filename: z.string().describe("The name the app should see, e.g. \"receipt.csv\" or \"avatar.png\""),
        content: z
          .string()
          .optional()
          .describe("Text content for the generated file. Ignored when existingPath is set."),
        existingPath: z
          .string()
          .optional()
          .describe("Absolute path to a real file to upload instead of generating one."),
        iframe: z.string().optional().describe(iframeDescription),
      },
      async ({ selector, filename, content, existingPath, iframe }) => {
        const { all, first } = await this.locate(selector, iframe);
        try {
          if (existingPath) {
            await first.setInputFiles(existingPath, { timeout: ACTION_TIMEOUT_MS });
            return ok(`Uploaded ${existingPath} to ${selector}${await this.ambiguityNote(all, selector)}`);
          }
          // Passing the buffer inline (rather than writing a temp file) keeps
          // this from leaving anything on disk to clean up, and works the same
          // way over a remote browser connection.
          await first.setInputFiles(
            { name: path.basename(filename), mimeType: guessMimeType(filename), buffer: Buffer.from(content ?? "") },
            { timeout: ACTION_TIMEOUT_MS }
          );
          return ok(
            `Uploaded a generated file "${path.basename(filename)}" ` +
              `(${Buffer.byteLength(content ?? "")} bytes) to ${selector}` +
              `${await this.ambiguityNote(all, selector)}`
          );
        } catch (e) {
          return this.enrichSelectorError(e, all, selector);
        }
      }
    );

    // ---- observation -----------------------------------------------------

    const screenshot = tool(
      "screenshot",
      "Take a PNG screenshot of the current page or one element. Prefer accessibilitySnapshot for " +
        "exploring structure; use this only when you need to visually inspect layout or rendering. " +
        "To save a screenshot into the flow's folder for the handoff report, use write_screenshot.",
      {
        fullPage: z
          .boolean()
          .optional()
          .describe("Capture the full scrollable page instead of just the viewport. Default false."),
        selector: z.string().optional().describe(`${selectorDescription} Omit to capture the page.`),
        iframe: z.string().optional().describe(iframeDescription),
      },
      async ({ fullPage, selector, iframe }) => {
        try {
          const data = await this.captureScreenshotBase64({ fullPage, selector, iframe });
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
        "screenshot since it's cheaper and maps directly to Playwright locators. It does NOT see " +
        "inside iframes: pass `iframe` to snapshot an embedded widget's contents.",
      {
        selector: z.string().optional().describe(`${selectorDescription} Omit to snapshot the whole page.`),
        iframe: z.string().optional().describe(iframeDescription),
      },
      async ({ selector, iframe }) => {
        try {
          // Rooting at "body" rather than page.ariaSnapshot() keeps the output
          // identical whether or not a selector was passed, and drops the
          // <head>/document wrapper that isn't useful for locating controls.
          const { first } = await this.locate(selector ?? "body", iframe);
          const snapshot = await first.ariaSnapshot({ timeout: ACTION_TIMEOUT_MS });
          return ok(truncated(snapshot, MAX_SNAPSHOT_CHARS, "snapshot a specific selector instead"));
        } catch (e) {
          return err(e);
        }
      }
    );

    const evaluate = tool(
      "evaluate",
      "Run JavaScript in the page and return the result. `script` is a JS function, e.g. " +
        "\"() => document.title\" (a bare expression like \"document.title\" also works). If " +
        "`selector` is given, the matched element is passed as the first argument, e.g. " +
        "\"(el) => el.getAttribute('data-testid')\" — handy for checking data-testid on a node " +
        "found via accessibilitySnapshot. Returning a DOM element is reported as such rather than " +
        "as a value: return a property of it (id, textContent, an attribute) instead.",
      {
        script: z.string(),
        selector: z.string().optional().describe(selectorDescription),
        iframe: z.string().optional().describe(iframeDescription),
      },
      async ({ script, selector, iframe }) => {
        try {
          // The script runs INSIDE THE PAGE, never in this Node process. An
          // earlier version built it with `new Function(...)()` here, which
          // meant a non-function script — or a malicious one that reached the
          // agent through page content it had read — executed in the server's
          // own realm with `process` in scope.
          //
          // The describe-the-result logic is deliberately written out in both
          // branches rather than shared: Playwright serializes the function
          // source and re-creates it in the page, so it cannot close over
          // anything declared out here.
          let raw: EvaluateResult;
          if (selector) {
            const { first } = await this.locate(selector, iframe);
            raw = (await first.evaluate(
              (el, src) => {
                const produced = eval(src);
                const value = typeof produced === "function" ? produced(el) : produced;
                if (value === undefined) return { kind: "undefined" };
                if (value === null) return { kind: "null" };
                if (value instanceof Node) {
                  const n = value as Element;
                  return { kind: "node", description: `<${n.nodeName.toLowerCase()}${n.id ? ` id="${n.id}"` : ""}>` };
                }
                try {
                  return { kind: "json", json: JSON.stringify(value) ?? "undefined" };
                } catch {
                  return { kind: "unserializable", description: String(value) };
                }
              },
              script,
              { timeout: ACTION_TIMEOUT_MS }
            )) as EvaluateResult;
          } else {
            const page = await this.ensurePage();
            raw = (await withTimeout(
              page.evaluate((src) => {
                const produced = eval(src);
                const value = typeof produced === "function" ? produced() : produced;
                if (value === undefined) return { kind: "undefined" };
                if (value === null) return { kind: "null" };
                if (value instanceof Node) {
                  const n = value as Element;
                  return { kind: "node", description: `<${n.nodeName.toLowerCase()}${n.id ? ` id="${n.id}"` : ""}>` };
                }
                try {
                  return { kind: "json", json: JSON.stringify(value) ?? "undefined" };
                } catch {
                  return { kind: "unserializable", description: String(value) };
                }
              }, script),
              EVALUATE_TIMEOUT_MS,
              "evaluate timed out — the page's main thread may be blocked, which is itself worth reporting."
            )) as EvaluateResult;
          }

          switch (raw.kind) {
            case "undefined":
              return ok(
                "undefined — the script returned nothing. Note this is NOT the same as the " +
                  "element being absent; make sure the function actually returns a value."
              );
            case "null":
              return ok("null");
            case "node":
              return ok(
                `Returned a DOM element (${raw.description}), which can't be serialized out of the ` +
                  "page. Return a property instead, e.g. \"(el) => el.textContent\" or " +
                  "\"(el) => el.getAttribute('data-testid')\"."
              );
            case "unserializable":
              return ok(`Returned a non-serializable value: ${raw.description ?? "unknown"}`);
            default:
              return ok(truncated(raw.json ?? "null", MAX_EVALUATE_CHARS, "return a smaller slice of the data"));
          }
        } catch (e) {
          return err(e);
        }
      }
    );

    const getConsoleMessages = tool(
      "getConsoleMessages",
      "Return the console output and uncaught JavaScript errors this session's pages have " +
        "produced, newest last. Playwright shows none of this by default, so an uncaught " +
        "TypeError on the page is otherwise invisible and reads as \"the button did nothing\". " +
        "Check this whenever an interaction has no visible effect, and before concluding a UI is " +
        "merely confusing — an uncaught error is usually a real defect worth reporting to the user.",
      {
        errorsOnly: z
          .boolean()
          .optional()
          .describe("Only return console.error entries and uncaught exceptions. Default false."),
      },
      async ({ errorsOnly }) => {
        const entries = errorsOnly
          ? this.consoleEntries.filter((e) => e.type === "error" || e.type === "pageerror")
          : this.consoleEntries;
        if (entries.length === 0) {
          return ok(errorsOnly ? "No console errors or uncaught exceptions." : "No console output.");
        }
        const lines = entries.map(
          (e) => `[${e.type}] ${e.text}${e.location ? ` (${e.location})` : ""}`
        );
        return ok(truncated(lines.join("\n"), MAX_SNAPSHOT_CHARS, "use errorsOnly: true"));
      }
    );

    // ---- dialogs ---------------------------------------------------------

    const setDialogHandler = tool(
      "set_dialog_handler",
      "Decide how native dialogs — window.confirm, window.alert, window.prompt, and " +
        "beforeunload — are answered for the rest of this session. IMPORTANT: the default is " +
        "\"dismiss\", which is also Playwright's own default, so a confirm() on a destructive " +
        "action returns false and the action silently does NOT happen. Call this with " +
        "action: \"accept\" before clicking anything guarded by a confirmation you intend to go " +
        "through with. Whatever you choose here, the written spec must set up the same handling " +
        "itself with page.on('dialog', ...) — this session's choice does not carry over to " +
        "run_test_file.",
      {
        action: z.enum(["accept", "dismiss"]).describe("How to answer every dialog from now on."),
        promptText: z
          .string()
          .optional()
          .describe("Text to type into a window.prompt when accepting. Ignored for other dialog types."),
      },
      async ({ action, promptText }) => {
        this.dialogAction = action;
        this.dialogPromptText = promptText;
        // ensurePage so the listener is definitely installed before the agent
        // triggers the dialog it just configured.
        await this.ensurePage().catch(() => {});
        return ok(
          `Native dialogs will now be ${action === "accept" ? "accepted" : "dismissed"}` +
            `${action === "accept" && promptText !== undefined ? ` (prompt text: "${promptText}")` : ""}. ` +
            "Remember to handle dialogs explicitly in the written spec too."
        );
      }
    );

    const getDialogs = tool(
      "getDialogs",
      "Return the native dialogs (confirm/alert/prompt/beforeunload) that have appeared this " +
        "session and how each was answered, newest last. Use this when a click seemed to do " +
        "nothing: a dialog that was auto-dismissed is the most common cause, and it leaves no " +
        "other trace on the page.",
      {},
      async () => {
        if (this.dialogEntries.length === 0) return ok("No native dialogs have appeared this session.");
        const lines = this.dialogEntries.map(
          (d) =>
            `[${d.type}] ${JSON.stringify(d.message)} → ${d.handledBy}` +
            `${d.promptText !== undefined ? ` with prompt text ${JSON.stringify(d.promptText)}` : ""}`
        );
        return ok(lines.join("\n"));
      }
    );

    // ---- tabs ------------------------------------------------------------

    const listTabs = tool(
      "list_tabs",
      "List every open tab/page in this browser context with its index, URL, and which one is " +
        "active. A link with target=\"_blank\", an OAuth/SSO redirect, or a window.open() call " +
        "opens a NEW tab that is not the one you're driving — without switching to it, snapshots " +
        "keep describing the old page and getUrl keeps returning the old URL.",
      {},
      async () => {
        await this.ensurePage();
        const live = this.pages.filter((p) => !p.isClosed());
        const lines = live.map(
          (p, i) => `${i === this.activePageIndex ? "* " : "  "}[${i}] ${p.url()}`
        );
        return ok(
          `${live.length} tab(s) open (* = active):\n${lines.join("\n")}` +
            (live.length > 1 ? "\n\nUse switch_tab to act on another one." : "")
        );
      }
    );

    const switchTab = tool(
      "switch_tab",
      "Make another tab the active one, so subsequent actions and snapshots apply to it. Get " +
        "indexes from list_tabs. The written spec's equivalent is waiting for the popup event, " +
        "e.g. `const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()])`.",
      { index: z.number().describe("Tab index from list_tabs") },
      async ({ index }) => {
        await this.ensurePage();
        const live = this.pages.filter((p) => !p.isClosed());
        const target = live[index];
        if (!target) {
          return errText(`No tab at index ${index}. There are ${live.length} open — call list_tabs.`);
        }
        this.page = target;
        this.activePageIndex = index;
        await target.bringToFront().catch(() => {});
        return ok(`Switched to tab [${index}] ${target.url()}`);
      }
    );

    const closeTab = tool(
      "close_tab",
      "Close a tab by index (from list_tabs) — e.g. to dismiss a printable-invoice popup and " +
        "return to the main flow. Closing the active tab makes the first remaining tab active.",
      { index: z.number().describe("Tab index from list_tabs") },
      async ({ index }) => {
        await this.ensurePage();
        const live = this.pages.filter((p) => !p.isClosed());
        const target = live[index];
        if (!target) {
          return errText(`No tab at index ${index}. There are ${live.length} open — call list_tabs.`);
        }
        if (live.length === 1) {
          return errText("Refusing to close the only open tab — there would be no page left to act on.");
        }
        await target.close().catch(() => {});
        const remaining = this.pages.filter((p) => !p.isClosed());
        return ok(`Closed tab [${index}]. ${remaining.length} tab(s) remain; active is now ${this.page?.url()}`);
      }
    );

    // ---- waiting ---------------------------------------------------------

    const waitFor = tool(
      "waitFor",
      "Wait for an element matched by selector to reach a given state before continuing. Use " +
        "this instead of arbitrary sleeps to let animations, network requests, or transitions settle.",
      {
        selector: z.string().describe(selectorDescription),
        state: z.enum(["visible", "hidden", "attached", "detached"]).optional().describe("Defaults to \"visible\""),
        timeoutMs: z
          .number()
          .optional()
          .describe(`Defaults to ${ACTION_TIMEOUT_MS}; capped at ${ACTION_TIMEOUT_MS * 2}.`),
        iframe: z.string().optional().describe(iframeDescription),
      },
      async ({ selector, state, timeoutMs, iframe }) => {
        const { all, first } = await this.locate(selector, iframe);
        try {
          // Clamped so a stuck page can't be "fixed" by asking for an
          // ever-larger wait — the exact flaky pattern tests-author.md forbids.
          const timeout = Math.min(timeoutMs ?? ACTION_TIMEOUT_MS, ACTION_TIMEOUT_MS * 2);
          await first.waitFor({ state: state ?? "visible", timeout });
          return ok(`${selector} reached state "${state ?? "visible"}"`);
        } catch (e) {
          return this.enrichSelectorError(e, all, selector);
        }
      }
    );

    const waitForResponse = tool(
      "wait_for_response",
      "Run an action and wait for a matching network response, returning its status and a short " +
        "body preview. This is how you tell \"the API failed\" apart from \"it's still loading\" — " +
        "without it, a failed request looks identical to a slow one and invites a bigger timeout, " +
        "which is never the fix. Also confirms a request fired at all.",
      {
        urlPattern: z
          .string()
          .describe("Substring or glob matched against the response URL, e.g. \"/api/orders\" or \"**/orders*\""),
        triggerSelector: z
          .string()
          .optional()
          .describe("Optional selector to click to trigger the request. Omit if it's already in flight."),
        timeoutMs: z.number().optional().describe(`Defaults to ${ACTION_TIMEOUT_MS}.`),
      },
      async ({ urlPattern, triggerSelector, timeoutMs }) => {
        try {
          const page = await this.ensurePage();
          const timeout = Math.min(timeoutMs ?? ACTION_TIMEOUT_MS, ACTION_TIMEOUT_MS * 2);
          const matcher = (url: string) => url.includes(urlPattern) || globLikeMatch(urlPattern, url);
          const waiting = page.waitForResponse((response) => matcher(response.url()), { timeout });
          if (triggerSelector) {
            const { first } = await this.locate(triggerSelector);
            await first.click({ timeout: ACTION_TIMEOUT_MS });
          }
          const response = await waiting;
          const body = await response.text().catch(() => "");
          const status = response.status();
          return ok(
            `${response.request().method()} ${response.url()} → ${status} ${response.statusText()}\n` +
              `${status >= 400 ? "⚠️ This request FAILED — that is likely the real cause of what you're seeing on the page.\n" : ""}` +
              `Body preview: ${truncated(body, 2_000, "read it with evaluate if you need more")}`
          );
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          return errText(
            `${message}\n\nNo response matching "${urlPattern}" arrived in time. Either the request ` +
              "was never made (check the trigger actually fired, and getConsoleMessages for an " +
              "error that prevented it) or the pattern doesn't match — list what's actually " +
              "requested by widening the pattern."
          );
        }
      }
    );

    // ---- environment -----------------------------------------------------

    const setViewport = tool(
      "set_viewport",
      "Resize the browser viewport, for testing responsive behavior — a mobile hamburger menu, a " +
        "layout that collapses below a breakpoint. Without this the viewport is always " +
        `${DEFAULT_VIEWPORT.width}x${DEFAULT_VIEWPORT.height}, so mobile-only elements never render ` +
        "and a snapshot will confidently describe the desktop layout instead. The written spec's " +
        "equivalent is `test.use({ viewport: { width, height } })` or `page.setViewportSize(...)`.",
      {
        preset: z
          .enum(["desktop", "tablet", "mobile"])
          .optional()
          .describe(
            `Named size: desktop ${DEFAULT_VIEWPORT.width}x${DEFAULT_VIEWPORT.height}, ` +
              `tablet ${VIEWPORT_PRESETS.tablet.width}x${VIEWPORT_PRESETS.tablet.height}, ` +
              `mobile ${VIEWPORT_PRESETS.mobile.width}x${VIEWPORT_PRESETS.mobile.height}.`
          ),
        width: z.number().optional().describe("Explicit width; overrides preset."),
        height: z.number().optional().describe("Explicit height; overrides preset."),
      },
      async ({ preset, width, height }) => {
        try {
          const base = VIEWPORT_PRESETS[(preset ?? "desktop") as ViewportPreset];
          const size = { width: width ?? base.width, height: height ?? base.height };
          if (size.width < 200 || size.height < 200 || size.width > 4000 || size.height > 4000) {
            return errText(`Viewport ${size.width}x${size.height} is outside the supported 200-4000 range.`);
          }
          const page = await this.ensurePage();
          await page.setViewportSize(size);
          // Remembered so a later resetBrowserState/certificate recreate keeps
          // the size the scenario is being explored at.
          this.viewport = size;
          return ok(
            `Viewport is now ${size.width}x${size.height}. Remember to declare the same size in the ` +
              "written spec — run_test_file uses the project default otherwise."
          );
        } catch (e) {
          return err(e);
        }
      }
    );

    const goBack = tool("goBack", "Navigate back to the previous page in browser history.", {}, async () => {
      try {
        const page = await this.ensurePage();
        await page.goBack({ waitUntil: "load", timeout: ACTION_TIMEOUT_MS });
        return ok(`Went back to ${page.url()}`);
      } catch (e) {
        return err(e);
      }
    });

    const getUrl = tool(
      "getUrl",
      "Return the active tab's current URL. If a link may have opened a new tab, call list_tabs — " +
        "this reports the tab you're driving, which may not be the one now in front of the user.",
      {},
      async () => {
        try {
          const page = await this.ensurePage();
          return ok(page.url());
        } catch (e) {
          return err(e);
        }
      }
    );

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
      uploadFile,
      screenshot,
      accessibilitySnapshot,
      evaluate,
      getConsoleMessages,
      setDialogHandler,
      getDialogs,
      listTabs,
      switchTab,
      closeTab,
      waitFor,
      waitForResponse,
      setViewport,
      goBack,
      getUrl,
    ];
  }

  // Appended to click/press results so a dialog that fired as a direct result
  // of the action is impossible to miss — the whole point being that an
  // auto-dismissed confirm() otherwise leaves no trace anywhere.
  private newDialogNote(): string {
    const latest = this.dialogEntries[this.dialogEntries.length - 1];
    if (!latest) return "";
    if (latest.handledBy === "dismissed") {
      return (
        `\n\n⚠️ A native ${latest.type} dialog appeared (${JSON.stringify(latest.message)}) and was ` +
        "DISMISSED, so the guarded action did not happen. If it should go through, call " +
        "set_dialog_handler with action: \"accept\" and retry."
      );
    }
    return `\n\nA native ${latest.type} dialog appeared (${JSON.stringify(latest.message)}) and was accepted.`;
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

function formatConsoleLocation(location: { url?: string; lineNumber?: number } | undefined): string | undefined {
  if (!location?.url) return undefined;
  return location.lineNumber ? `${location.url}:${location.lineNumber}` : location.url;
}

function guessMimeType(filename: string): string {
  const extension = path.extname(filename).toLowerCase();
  switch (extension) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".pdf":
      return "application/pdf";
    case ".json":
      return "application/json";
    case ".csv":
      return "text/csv";
    default:
      return "text/plain";
  }
}

// Playwright's own URL predicates accept globs, but wait_for_response takes a
// plain string so the model can pass either a substring or a glob without
// choosing a mode. This handles the glob half.
function globLikeMatch(pattern: string, value: string): boolean {
  if (!pattern.includes("*")) return false;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, " ").replace(/\*/g, "[^/]*").replace(/ /g, ".*");
  try {
    return new RegExp(`^${escaped}$`).test(value);
  } catch {
    return false;
  }
}

// page.evaluate() has no timeout option of its own, so this is the only way to
// stop a page with a blocked main thread from hanging the agent indefinitely.
async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
