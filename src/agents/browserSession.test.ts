import { describe, it, expect, vi, beforeEach } from "vitest";
import { BrowserSession } from "./browserTools.js";

// BrowserSession only reaches the outside world through chromium.launch(),
// then browser.newContext() / context.newPage() — mocking those (no real
// Chromium process) exercises every tool handler's own logic: error
// classification, context recreation, and the exact arguments handed to
// Playwright.
const chromiumLaunch = vi.hoisted(() => vi.fn());
vi.mock("@playwright/test", () => ({ chromium: { launch: chromiumLaunch } }));

// evaluate() runs its callback INSIDE the browser, where `Node` is a real
// global — stubbing it here lets the classification logic in browserTools.ts
// (`value instanceof Node`) run unmodified against our mocked page/locator,
// instead of throwing ReferenceError in this Node.js test process.
class FakeDomNode {
  nodeName: string;
  id: string;
  constructor(nodeName = "DIV", id = "") {
    this.nodeName = nodeName;
    this.id = id;
  }
}
(globalThis as any).Node = FakeDomNode;

const DEFAULT_VIEWPORT = { width: 1280, height: 720 };

// One locator per selector, cached, so a test can assert against the locator
// for the selector it actually passed — a single shared locator would make
// "was the right selector used?" unfalsifiable.
function makeLocatorFactory() {
  const bySelector = new Map<string, any>();
  const factory = vi.fn((selector: string) => {
    let locator = bySelector.get(selector);
    if (!locator) {
      locator = {
        click: vi.fn(async () => {}),
        fill: vi.fn(async () => {}),
        press: vi.fn(async () => {}),
        hover: vi.fn(async () => {}),
        selectOption: vi.fn(async () => {}),
        setChecked: vi.fn(async () => {}),
        setInputFiles: vi.fn(async () => {}),
        screenshot: vi.fn(async () => Buffer.from("cropped-png")),
        ariaSnapshot: vi.fn(async () => '- button "Submit"'),
        // Mirrors locator.evaluate(pageFunction, arg, options): the fake
        // element is always the first argument, whatever `arg` (the actual
        // script text, for the evaluate tool) is passed straight through.
        evaluate: vi.fn(async (fn: any, arg?: any) => fn({ getAttribute: () => "fake-value" }, arg)),
        waitFor: vi.fn(async () => {}),
        count: vi.fn(async () => 1),
      };
      locator.first = vi.fn(() => locator);
      bySelector.set(selector, locator);
    }
    return locator;
  });
  return { factory, locatorFor: (selector: string) => factory(selector) };
}

// A minimal per-instance event emitter, since real Playwright Pages/Contexts
// dispatch "console" / "pageerror" / "dialog" / "close" / "page" — trigger()
// lets a test fire one of those exactly like Playwright would.
function makeEmitter() {
  const handlers = new Map<string, Array<(...args: any[]) => void>>();
  const on = vi.fn((event: string, cb: (...args: any[]) => void) => {
    const list = handlers.get(event) ?? [];
    list.push(cb);
    handlers.set(event, list);
  });
  const trigger = (event: string, ...args: any[]) => {
    for (const cb of handlers.get(event) ?? []) cb(...args);
  };
  return { on, trigger };
}

function makeResponse(overrides: Partial<{ status: number; statusText: string; url: string; method: string; body: string }> = {}) {
  const { status = 200, statusText = "OK", url = "http://example.com/api/x", method = "GET", body = "" } = overrides;
  return {
    status: () => status,
    statusText: () => statusText,
    url: () => url,
    request: () => ({ method: () => method }),
    text: vi.fn(async () => body),
  };
}

// Builds one mock Page — used for the primary page and for popups alike, so
// a popup gets its own independent locator cache and event listeners exactly
// like a real second Page would.
function makePage(initialUrl = "about:blank") {
  const emitter = makeEmitter();
  const locators = makeLocatorFactory();
  const iframeLocators = makeLocatorFactory();
  let currentUrl = initialUrl;
  let closed = false;
  const page: any = {
    on: emitter.on,
    trigger: emitter.trigger,
    goto: vi.fn(async (target: string) => {
      currentUrl = target;
      return { status: () => 200 };
    }),
    // Default page-level evaluate: called with just the callback (no data
    // argument) by detectAccessRestriction/getBrowserState — returns a canned
    // value rather than executing (that callback reads `document`, which
    // doesn't exist in this Node.js process). Called with a second argument
    // by the `evaluate` tool itself (no-selector path) — for that shape the
    // callback is genuinely invoked, so evaluate's real undefined/null/node/
    // json/unserializable classification logic runs unmodified.
    evaluate: vi.fn(async (fn: any, ...rest: any[]) => (rest.length === 0 ? "ordinary page text" : fn(...rest))),
    locator: locators.factory,
    frameLocator: vi.fn(() => ({ locator: iframeLocators.factory })),
    goBack: vi.fn(async () => {
      currentUrl = "http://example.com/previous";
    }),
    url: vi.fn(() => currentUrl),
    screenshot: vi.fn(async () => Buffer.from("full-page-png")),
    close: vi.fn(async () => {
      closed = true;
    }),
    isClosed: vi.fn(() => closed),
    setViewportSize: vi.fn(async () => {}),
    keyboard: { press: vi.fn(async () => {}) },
    waitForResponse: vi.fn(async () => makeResponse()),
    bringToFront: vi.fn(async () => {}),
    context: vi.fn(() => context),
  };
  return { page, locatorFor: locators.locatorFor, iframeLocatorFor: iframeLocators.locatorFor };
}

function makeDialog(type: string, message: string) {
  return {
    type: () => type,
    message: () => message,
    accept: vi.fn(async (_text?: string) => {}),
    dismiss: vi.fn(async () => {}),
  };
}

let page: any;
let context: any;
let browser: any;
let locatorFor: (selector: string) => any;
let contextTrigger: (event: string, ...args: any[]) => void;

beforeEach(() => {
  const primary = makePage();
  page = primary.page;
  locatorFor = primary.locatorFor;

  const contextEmitter = makeEmitter();
  contextTrigger = contextEmitter.trigger;
  context = {
    on: contextEmitter.on,
    newPage: vi.fn(async () => page),
    cookies: vi.fn(async () => [{ name: "session", value: "abc" }]),
    close: vi.fn(async () => {}),
  };
  browser = {
    newContext: vi.fn(async () => context),
    close: vi.fn(async () => {}),
  };
  chromiumLaunch.mockReset();
  chromiumLaunch.mockResolvedValue(browser);
});

function getTool(session: BrowserSession, name: string) {
  const t = session.getTools().find((t) => t.name === name);
  if (!t) throw new Error(`tool "${name}" not found`);
  return t;
}

function call(session: BrowserSession, name: string, args: Record<string, unknown> = {}) {
  return getTool(session, name).handler(args as any, undefined);
}

describe("BrowserSession", () => {
  describe("launch and lifecycle", () => {
    it("launches headless when constructed headless", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl");
      expect(chromiumLaunch).toHaveBeenCalledWith({ headless: true });
    });

    it("launches headed when constructed headed", async () => {
      const session = new BrowserSession(false);
      await call(session, "getUrl");
      expect(chromiumLaunch).toHaveBeenCalledWith({ headless: false });
    });

    it("reuses one browser and page across calls rather than relaunching", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl");
      await call(session, "getUrl");
      expect(chromiumLaunch).toHaveBeenCalledTimes(1);
      expect(context.newPage).toHaveBeenCalledTimes(1);
    });

    it("dispose closes the context and browser", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl");
      await session.dispose();
      expect(context.close).toHaveBeenCalled();
      expect(browser.close).toHaveBeenCalled();
    });
  });

  describe("goto", () => {
    it("navigates and reports the resulting URL and status", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "goto", { url: "http://localhost:5174/signup" });
      expect(result.isError).toBeUndefined();
      expect(result.content[0].text).toContain("http://localhost:5174/signup");
      expect(result.content[0].text).toContain("status 200");
    });

    it("flags a possible access restriction when the page text matches a known phrase", async () => {
      page.evaluate = vi.fn(async () => "Sorry, this service is not available in your region.");
      const session = new BrowserSession(true);
      const result = await call(session, "goto", { url: "http://example.com" });
      expect(result.isError).toBeUndefined(); // a warning, not a failure
      expect(result.content[0].text).toMatch(/access restriction/i);
    });

    it("points at trust_self_signed_certificates on a certificate error", async () => {
      page.goto = vi.fn(async () => {
        throw new Error("net::ERR_CERT_AUTHORITY_INVALID");
      });
      const session = new BrowserSession(true);
      const result = await call(session, "goto", { url: "https://self-signed.local" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/trust_self_signed_certificates/);
    });

    it("explains that nothing is listening on a connection-refused error", async () => {
      page.goto = vi.fn(async () => {
        throw new Error("net::ERR_CONNECTION_REFUSED at http://localhost:9999/");
      });
      const session = new BrowserSession(true);
      const result = await call(session, "goto", { url: "http://localhost:9999" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/nothing is listening/i);
    });

    it("explains that the server IS up on an empty-response error", async () => {
      page.goto = vi.fn(async () => {
        throw new Error("net::ERR_EMPTY_RESPONSE");
      });
      const session = new BrowserSession(true);
      const result = await call(session, "goto", { url: "http://localhost:5174/nope" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/DID succeed/);
    });

    it("reports console errors/exceptions that fired during load", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl"); // ensure the page (and its listeners) exist
      page.trigger("pageerror", { message: "Uncaught TypeError: boom" });
      const result = await call(session, "goto", { url: "http://example.com" });
      expect(result.content[0].text).toMatch(/console error/i);
    });
  });

  describe("certificate trust and state reset", () => {
    it("trust_self_signed_certificates recreates the context with ignoreHTTPSErrors", async () => {
      const session = new BrowserSession(true);
      await call(session, "goto", { url: "http://example.com" });
      expect(browser.newContext).toHaveBeenLastCalledWith({ ignoreHTTPSErrors: false, viewport: DEFAULT_VIEWPORT });
      const result = await call(session, "trust_self_signed_certificates");
      expect(result.isError).toBeUndefined();
      expect(browser.newContext).toHaveBeenLastCalledWith({ ignoreHTTPSErrors: true, viewport: DEFAULT_VIEWPORT });
    });

    it("resetBrowserState recreates the context, preserving established cert trust", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl"); // launch the browser first — trust_self_signed_certificates doesn't
      await call(session, "trust_self_signed_certificates");
      await call(session, "resetBrowserState");
      // Still true — a reset must not silently undo the trust the session
      // already needed to reach this target at all.
      expect(browser.newContext).toHaveBeenLastCalledWith({ ignoreHTTPSErrors: true, viewport: DEFAULT_VIEWPORT });
      expect(context.close).toHaveBeenCalled();
    });

    it("getBrowserState reports cookies plus local and session storage", async () => {
      page.evaluate = vi.fn(async () => ({ localStorage: { a: "1" }, sessionStorage: { b: "2" } }));
      const session = new BrowserSession(true);
      const result = await call(session, "getBrowserState");
      const parsed = JSON.parse(result.content[0].text as string);
      expect(parsed.cookies).toEqual([{ name: "session", value: "abc" }]);
      expect(parsed.localStorage).toEqual({ a: "1" });
      expect(parsed.sessionStorage).toEqual({ b: "2" });
    });

    it("getBrowserState falls back to empty storage when reading it throws (e.g. no page loaded yet)", async () => {
      page.evaluate = vi.fn(async () => {
        throw new Error("SecurityError: opaque origin");
      });
      const session = new BrowserSession(true);
      const result = await call(session, "getBrowserState");
      const parsed = JSON.parse(result.content[0].text as string);
      expect(parsed.localStorage).toEqual({});
      expect(parsed.sessionStorage).toEqual({});
      expect(parsed.note).toMatch(/unavailable/i);
    });

    it("getBrowserState reports an error rather than throwing when ensurePage itself fails", async () => {
      chromiumLaunch.mockRejectedValueOnce(new Error("failed to launch"));
      const session = new BrowserSession(true);
      const result = await call(session, "getBrowserState");
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("failed to launch");
    });

    it("trust_self_signed_certificates reports an error rather than throwing when recreating the context fails", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl");
      browser.newContext = vi.fn(async () => {
        throw new Error("newContext failed");
      });
      const result = await call(session, "trust_self_signed_certificates");
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("newContext failed");
    });

    it("resetBrowserState reports an error rather than throwing when recreating the context fails", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl");
      browser.newContext = vi.fn(async () => {
        throw new Error("newContext failed");
      });
      const result = await call(session, "resetBrowserState");
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("newContext failed");
    });
  });

  // These handlers are thin, but each one's value is the argument contract:
  // the right Playwright method, on the locator for the selector actually
  // requested, with the payload in the right position.
  describe("element actions", () => {
    it("click clicks the locator for the given selector", async () => {
      const session = new BrowserSession(true);
      await call(session, "click", { selector: "#submit" });
      expect(locatorFor("#submit").click).toHaveBeenCalled();
    });

    it("type fills the given text (replacing the value), not appending keystrokes", async () => {
      const session = new BrowserSession(true);
      await call(session, "type", { selector: "#email", text: "a@b.com" });
      expect(locatorFor("#email").fill).toHaveBeenCalledWith("a@b.com", expect.any(Object));
    });

    it("press sends the given key to a selector", async () => {
      const session = new BrowserSession(true);
      await call(session, "press", { selector: "#email", key: "Enter" });
      expect(locatorFor("#email").press).toHaveBeenCalledWith("Enter", expect.any(Object));
    });

    it("press with no selector sends the key to the page's focused element", async () => {
      const session = new BrowserSession(true);
      await call(session, "press", { key: "Escape" });
      expect(page.keyboard.press).toHaveBeenCalledWith("Escape");
    });

    it("hover hovers the given selector", async () => {
      const session = new BrowserSession(true);
      await call(session, "hover", { selector: "#menu" });
      expect(locatorFor("#menu").hover).toHaveBeenCalled();
    });

    it("setChecked passes the requested checked state through", async () => {
      const session = new BrowserSession(true);
      await call(session, "setChecked", { selector: "#agree", checked: false });
      expect(locatorFor("#agree").setChecked).toHaveBeenCalledWith(false, expect.any(Object));
    });

    it("selectOption passes the requested values through", async () => {
      const session = new BrowserSession(true);
      await call(session, "selectOption", { selector: "#role", values: ["admin", "editor"] });
      expect(locatorFor("#role").selectOption).toHaveBeenCalledWith(["admin", "editor"], expect.any(Object));
    });

    it("reports a failed action as an error result rather than throwing", async () => {
      const session = new BrowserSession(true);
      locatorFor("#missing").click = vi.fn(async () => {
        throw new Error("element not found");
      });
      const result = await call(session, "click", { selector: "#missing" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("element not found");
    });

    it("warns when a selector matches more than one element, without failing the action", async () => {
      const session = new BrowserSession(true);
      locatorFor("#item").count = vi.fn(async () => 3);
      const result = await call(session, "click", { selector: "#item" });
      expect(result.isError).toBeUndefined();
      expect(result.content[0].text).toMatch(/matches 3 elements/);
    });

    it("does not warn when counting matches itself fails", async () => {
      const session = new BrowserSession(true);
      locatorFor("#item").count = vi.fn(async () => {
        throw new Error("count failed");
      });
      const result = await call(session, "click", { selector: "#item" });
      expect(result.isError).toBeUndefined();
      expect(result.content[0].text).not.toMatch(/matches/);
    });

    it("a failed action against a selector matching nothing explains no elements matched", async () => {
      const session = new BrowserSession(true);
      const locator = locatorFor("#missing");
      locator.count = vi.fn(async () => 0);
      locator.click = vi.fn(async () => {
        throw new Error("timeout waiting for element");
      });
      const result = await call(session, "click", { selector: "#missing" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/matched no elements/);
    });

    it("a failed action against a selector matching several explains the first wasn't actionable", async () => {
      const session = new BrowserSession(true);
      const locator = locatorFor("#many");
      locator.count = vi.fn(async () => 4);
      locator.click = vi.fn(async () => {
        throw new Error("not actionable");
      });
      const result = await call(session, "click", { selector: "#many" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/matches 4 elements/);
      expect(result.content[0].text).toMatch(/wasn't\s+actionable/);
    });

    it("type reports an error via the same enrichment as click", async () => {
      const session = new BrowserSession(true);
      locatorFor("#email").fill = vi.fn(async () => {
        throw new Error("fill failed");
      });
      const result = await call(session, "type", { selector: "#email", text: "x" });
      expect(result.isError).toBe(true);
    });

    it("press with a selector reports an error via the same enrichment as click", async () => {
      const session = new BrowserSession(true);
      locatorFor("#email").press = vi.fn(async () => {
        throw new Error("press failed");
      });
      const result = await call(session, "press", { selector: "#email", key: "Enter" });
      expect(result.isError).toBe(true);
    });

    it("press with no selector reports an unexpected failure as a plain error", async () => {
      const session = new BrowserSession(true);
      page.keyboard.press = vi.fn(async () => {
        throw new Error("keyboard failed");
      });
      const result = await call(session, "press", { key: "Enter" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("keyboard failed");
    });

    it("hover reports an error via the same enrichment as click", async () => {
      const session = new BrowserSession(true);
      locatorFor("#menu").hover = vi.fn(async () => {
        throw new Error("hover failed");
      });
      const result = await call(session, "hover", { selector: "#menu" });
      expect(result.isError).toBe(true);
    });

    it("selectOption reports an error via the same enrichment as click", async () => {
      const session = new BrowserSession(true);
      locatorFor("#role").selectOption = vi.fn(async () => {
        throw new Error("select failed");
      });
      const result = await call(session, "selectOption", { selector: "#role", values: ["x"] });
      expect(result.isError).toBe(true);
    });

    it("setChecked reports an error via the same enrichment as click", async () => {
      const session = new BrowserSession(true);
      locatorFor("#agree").setChecked = vi.fn(async () => {
        throw new Error("check failed");
      });
      const result = await call(session, "setChecked", { selector: "#agree", checked: true });
      expect(result.isError).toBe(true);
    });

    it("upload_file reports an error via the same enrichment as click", async () => {
      const session = new BrowserSession(true);
      locatorFor("#avatar").setInputFiles = vi.fn(async () => {
        throw new Error("upload failed");
      });
      const result = await call(session, "upload_file", { selector: "#avatar", filename: "a.png", content: "x" });
      expect(result.isError).toBe(true);
    });

    it("upload_file writes generated content to a buffer-backed file", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "upload_file", {
        selector: "#avatar",
        filename: "avatar.png",
        content: "hello",
      });
      expect(locatorFor("#avatar").setInputFiles).toHaveBeenCalledWith(
        { name: "avatar.png", mimeType: "image/png", buffer: Buffer.from("hello") },
        expect.any(Object)
      );
      expect(result.content[0].text).toContain("avatar.png");
    });

    it("upload_file attaches a real file when existingPath is given, instead of generating one", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "upload_file", {
        selector: "#doc",
        filename: "ignored.txt",
        existingPath: "/tmp/real.csv",
      });
      expect(locatorFor("#doc").setInputFiles).toHaveBeenCalledWith("/tmp/real.csv", expect.any(Object));
      expect(result.content[0].text).toContain("/tmp/real.csv");
    });
  });

  describe("captureScreenshotBase64 and the screenshot tool", () => {
    it("captures the viewport by default", async () => {
      const session = new BrowserSession(true);
      await session.captureScreenshotBase64();
      expect(page.screenshot).toHaveBeenCalledWith({ fullPage: false, type: "png", timeout: expect.any(Number) });
    });

    it("captures the full page when asked", async () => {
      const session = new BrowserSession(true);
      await session.captureScreenshotBase64({ fullPage: true });
      expect(page.screenshot).toHaveBeenCalledWith({ fullPage: true, type: "png", timeout: expect.any(Number) });
    });

    it("captures a single element when a selector is given, ignoring fullPage", async () => {
      const session = new BrowserSession(true);
      const base64 = await session.captureScreenshotBase64({ selector: "#card", fullPage: true });
      expect(locatorFor("#card").screenshot).toHaveBeenCalled();
      expect(page.screenshot).not.toHaveBeenCalled();
      expect(Buffer.from(base64, "base64").toString()).toBe("cropped-png");
    });

    it("the screenshot tool returns a PNG image content block", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "screenshot", {});
      expect(result.content[0]).toMatchObject({ type: "image", mimeType: "image/png" });
    });

    it("the screenshot tool reports an error rather than throwing", async () => {
      page.screenshot = vi.fn(async () => {
        throw new Error("screenshot failed");
      });
      const session = new BrowserSession(true);
      const result = await call(session, "screenshot", {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("screenshot failed");
    });
  });

  describe("accessibilitySnapshot and evaluate", () => {
    it("snapshots the whole body when no selector is given", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "accessibilitySnapshot", {});
      expect(locatorFor("body").ariaSnapshot).toHaveBeenCalled();
      expect(result.content[0].text).toContain("Submit");
    });

    it("snapshots just the given selector when one is provided", async () => {
      const session = new BrowserSession(true);
      await call(session, "accessibilitySnapshot", { selector: "#card" });
      expect(locatorFor("#card").ariaSnapshot).toHaveBeenCalled();
    });

    it("snapshots inside an iframe via frameLocator when one is given", async () => {
      const session = new BrowserSession(true);
      await call(session, "accessibilitySnapshot", { selector: "#field", iframe: "iframe#card" });
      expect(page.frameLocator).toHaveBeenCalledWith("iframe#card");
    });

    it("accessibilitySnapshot reports an error rather than throwing", async () => {
      const session = new BrowserSession(true);
      locatorFor("body").ariaSnapshot = vi.fn(async () => {
        throw new Error("snapshot failed");
      });
      const result = await call(session, "accessibilitySnapshot", {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("snapshot failed");
    });

    it("evaluate reports an error rather than throwing", async () => {
      const session = new BrowserSession(true);
      locatorFor("#x").evaluate = vi.fn(async () => {
        throw new Error("evaluate failed");
      });
      const result = await call(session, "evaluate", { script: "(el) => el", selector: "#x" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("evaluate failed");
    });

    it("evaluate with a selector runs the script against that element", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "evaluate", {
        script: "(el) => el.getAttribute('data-testid')",
        selector: "#x",
      });
      expect(result.content[0].text).toContain("fake-value");
    });

    it("evaluate without a selector runs the script against the page", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "evaluate", { script: "() => 'page-level result'" });
      expect(result.content[0].text).toContain("page-level result");
    });

    it("evaluate distinguishes an undefined result from a genuine null", async () => {
      const session = new BrowserSession(true);
      const undefinedResult = await call(session, "evaluate", { script: "() => undefined" });
      expect(undefinedResult.content[0].text).toMatch(/^undefined —/);

      const nullResult = await call(session, "evaluate", { script: "() => null" });
      expect(nullResult.content[0].text).toBe("null");
    });

    it("evaluate reports a returned DOM node instead of trying to serialize it", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "evaluate", { script: "() => new Node('BUTTON', 'go')" });
      expect(result.content[0].text).toMatch(/DOM element/);
      expect(result.content[0].text).toContain('<button id="go">');
    });

    it("evaluate reports a non-JSON-serializable result (e.g. circular) distinctly", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "evaluate", {
        script: "() => { const o = {}; o.self = o; return o; }",
      });
      expect(result.content[0].text).toMatch(/non-serializable/);
    });
  });

  describe("dialogs", () => {
    it("dismisses dialogs by default and records them, warning the triggering click", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl"); // ensure the page (and its dialog listener) exists
      const dialog = makeDialog("confirm", "Delete this item?");
      locatorFor("#delete").click = vi.fn(async () => {
        page.trigger("dialog", dialog);
      });
      const result = await call(session, "click", { selector: "#delete" });
      expect(dialog.dismiss).toHaveBeenCalled();
      expect(dialog.accept).not.toHaveBeenCalled();
      expect(result.content[0].text).toMatch(/DISMISSED/);

      const dialogs = await call(session, "getDialogs");
      expect(dialogs.content[0].text).toContain("Delete this item?");
      expect(dialogs.content[0].text).toContain("dismissed");
    });

    it("set_dialog_handler accept answers subsequent dialogs with the given prompt text", async () => {
      const session = new BrowserSession(true);
      await call(session, "set_dialog_handler", { action: "accept", promptText: "yes" });
      const dialog = makeDialog("prompt", "Type to confirm:");
      locatorFor("#go").click = vi.fn(async () => {
        page.trigger("dialog", dialog);
      });
      const result = await call(session, "click", { selector: "#go" });
      expect(dialog.accept).toHaveBeenCalledWith("yes");
      expect(dialog.dismiss).not.toHaveBeenCalled();
      expect(result.content[0].text).toMatch(/accepted/);
    });

    it("getDialogs reports no dialogs when none have appeared", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "getDialogs");
      expect(result.content[0].text).toMatch(/no native dialogs/i);
    });
  });

  describe("console and uncaught-error capture", () => {
    it("captures console output and uncaught exceptions per page", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl"); // ensure the page (and its listeners) exists
      page.trigger("console", {
        type: () => "error",
        text: () => "Something broke",
        location: () => ({ url: "app.js", lineNumber: 10 }),
      });
      page.trigger("pageerror", { message: "Uncaught TypeError: x is not a function" });

      const all = await call(session, "getConsoleMessages", {});
      expect(all.content[0].text).toContain("Something broke");
      expect(all.content[0].text).toContain("Uncaught TypeError");

      const errorsOnly = await call(session, "getConsoleMessages", { errorsOnly: true });
      expect(errorsOnly.content[0].text).toContain("Something broke");
      expect(errorsOnly.content[0].text).toContain("Uncaught TypeError");
    });

    it("getConsoleMessages reports no output when none has been captured", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "getConsoleMessages", {});
      expect(result.content[0].text).toMatch(/no console output/i);
    });
  });

  describe("tabs and popups", () => {
    it("tracks a popup opened via context.on('page'), and switch_tab moves the active page", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl"); // ensure context/page exist so context.on("page") is wired up
      const popup = makePage("http://example.com/popup");
      contextTrigger("page", popup.page);

      const tabs = await call(session, "list_tabs");
      expect(tabs.content[0].text).toContain("2 tab(s) open");
      expect(tabs.content[0].text).toContain("http://example.com/popup");

      const switchResult = await call(session, "switch_tab", { index: 1 });
      expect(switchResult.isError).toBeUndefined();
      expect(popup.page.bringToFront).toHaveBeenCalled();

      const url = await call(session, "getUrl");
      expect(url.content[0].text).toBe("http://example.com/popup");
    });

    it("close_tab closes the given tab and falls back to the remaining one", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl");
      const popup = makePage("http://example.com/popup");
      contextTrigger("page", popup.page);

      const result = await call(session, "close_tab", { index: 1 });
      expect(popup.page.close).toHaveBeenCalled();
      expect(result.content[0].text).toMatch(/closed tab \[1\]/i);
    });

    it("close_tab refuses to close the only open tab", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl");
      const result = await call(session, "close_tab", { index: 0 });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/only open tab/i);
    });

    it("switch_tab reports an error for an out-of-range index", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl");
      const result = await call(session, "switch_tab", { index: 5 });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/no tab at index 5/i);
    });

    it("close_tab reports an error for an out-of-range index", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl");
      const popup = makePage("http://example.com/popup");
      contextTrigger("page", popup.page);
      const result = await call(session, "close_tab", { index: 5 });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/no tab at index 5/i);
    });

    it("a closed page's 'close' event drops it from the tracked pages and falls back to the first remaining one", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl");
      const popup = makePage("http://example.com/popup");
      contextTrigger("page", popup.page);
      await call(session, "switch_tab", { index: 1 });
      // Simulate Playwright firing "close" on the active (popup) page directly
      // (e.g. the app closed its own popup), rather than via close_tab.
      popup.page.trigger("close");
      const tabs = await call(session, "list_tabs");
      expect(tabs.content[0].text).toContain("1 tab(s) open");
      const url = await call(session, "getUrl");
      expect(url.content[0].text).toBe(page.url());
    });
  });

  describe("waitFor, wait_for_response, goBack, getUrl", () => {
    it("waitFor defaults to the visible state", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "waitFor", { selector: "#x" });
      expect(result.content[0].text).toContain('"visible"');
      expect(locatorFor("#x").waitFor).toHaveBeenCalledWith({
        state: "visible",
        timeout: expect.any(Number),
      });
    });

    it("waitFor honors an explicit state and timeout", async () => {
      const session = new BrowserSession(true);
      await call(session, "waitFor", { selector: "#spinner", state: "hidden", timeoutMs: 999 });
      expect(locatorFor("#spinner").waitFor).toHaveBeenCalledWith({ state: "hidden", timeout: 999 });
    });

    it("waitFor clamps an excessive timeout to the cap rather than waiting indefinitely", async () => {
      const session = new BrowserSession(true);
      await call(session, "waitFor", { selector: "#x", timeoutMs: 999_999 });
      expect(locatorFor("#x").waitFor).toHaveBeenCalledWith({ state: "visible", timeout: 30_000 });
    });

    it("waitFor reports an error via the same enrichment as click", async () => {
      const session = new BrowserSession(true);
      locatorFor("#x").waitFor = vi.fn(async () => {
        throw new Error("timed out waiting");
      });
      const result = await call(session, "waitFor", { selector: "#x" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("timed out waiting");
    });

    it("wait_for_response clicks the trigger selector before waiting for the response", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "wait_for_response", {
        urlPattern: "/api/orders",
        triggerSelector: "#place-order",
      });
      expect(locatorFor("#place-order").click).toHaveBeenCalled();
      expect(result.content[0].text).toContain("200");
    });

    it("wait_for_response reports an error rather than throwing when no matching response arrives", async () => {
      page.waitForResponse = vi.fn(async () => {
        throw new Error("Timeout waiting for event");
      });
      const session = new BrowserSession(true);
      const result = await call(session, "wait_for_response", { urlPattern: "/api/orders" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/no response matching/i);
    });

    it("wait_for_response reports a successful response's status and body", async () => {
      page.waitForResponse = vi.fn(async () => makeResponse({ url: "http://example.com/api/orders", body: "{\"ok\":true}" }));
      const session = new BrowserSession(true);
      const result = await call(session, "wait_for_response", { urlPattern: "/api/orders" });
      expect(result.content[0].text).toContain("200");
      expect(result.content[0].text).toContain("ok\":true");
    });

    it("wait_for_response flags a failing status as the likely cause", async () => {
      page.waitForResponse = vi.fn(async () => makeResponse({ status: 500, statusText: "Internal Server Error" }));
      const session = new BrowserSession(true);
      const result = await call(session, "wait_for_response", { urlPattern: "/api/orders" });
      expect(result.content[0].text).toMatch(/FAILED/);
    });

    it("goBack navigates back and reports the new URL", async () => {
      const session = new BrowserSession(true);
      await call(session, "goto", { url: "http://example.com/a" });
      const result = await call(session, "goBack", {});
      expect(result.content[0].text).toContain("http://example.com/previous");
    });

    it("getUrl returns the current page URL", async () => {
      const session = new BrowserSession(true);
      await call(session, "goto", { url: "http://example.com/x" });
      const result = await call(session, "getUrl", {});
      expect(result.content[0].text).toBe("http://example.com/x");
    });

    it("goBack reports an error rather than throwing", async () => {
      const session = new BrowserSession(true);
      page.goBack = vi.fn(async () => {
        throw new Error("no previous page");
      });
      const result = await call(session, "goBack", {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("no previous page");
    });

    it("getUrl reports an error rather than throwing", async () => {
      chromiumLaunch.mockRejectedValueOnce(new Error("failed to launch"));
      const session = new BrowserSession(true);
      const result = await call(session, "getUrl", {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("failed to launch");
    });
  });

  describe("set_viewport", () => {
    it("applies a named preset", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "set_viewport", { preset: "mobile" });
      expect(page.setViewportSize).toHaveBeenCalledWith({ width: 390, height: 844 });
      expect(result.content[0].text).toContain("390x844");
    });

    it("an explicit width/height overrides the preset", async () => {
      const session = new BrowserSession(true);
      await call(session, "set_viewport", { preset: "tablet", width: 800 });
      expect(page.setViewportSize).toHaveBeenCalledWith({ width: 800, height: 1024 });
    });

    it("rejects a size outside the supported 200-4000 range instead of passing it through", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "set_viewport", { width: 100, height: 100 });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/200-4000/);
      expect(page.setViewportSize).not.toHaveBeenCalled();
    });

    it("reports an error rather than throwing when applying the size fails", async () => {
      const session = new BrowserSession(true);
      page.setViewportSize = vi.fn(async () => {
        throw new Error("setViewportSize failed");
      });
      const result = await call(session, "set_viewport", { preset: "mobile" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("setViewportSize failed");
    });
  });

  describe("page lifecycle edge cases", () => {
    it("transparently replaces a dead page without recreating the context", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl"); // launches, creates the context and first page
      page.isClosed = vi.fn(() => true); // simulate a crashed renderer / window.close()
      const replacement = makePage("about:blank");
      context.newPage = vi.fn(async () => replacement.page);

      await call(session, "getUrl");

      expect(context.newPage).toHaveBeenCalledTimes(1);
      expect(browser.newContext).toHaveBeenCalledTimes(1); // context was NOT recreated
    });
  });
});
