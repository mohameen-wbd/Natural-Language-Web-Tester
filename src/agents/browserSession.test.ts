import { describe, it, expect, vi, beforeEach } from "vitest";
import { BrowserSession } from "./browserTools.js";

// BrowserSession only reaches the outside world through chromium.launch(),
// then browser.newContext() / context.newPage() — mocking those (no real
// Chromium process) exercises every tool handler's own logic: error
// classification, context recreation, and the exact arguments handed to
// Playwright.
const chromiumLaunch = vi.hoisted(() => vi.fn());
vi.mock("@playwright/test", () => ({ chromium: { launch: chromiumLaunch } }));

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
        screenshot: vi.fn(async () => Buffer.from("cropped-png")),
        ariaSnapshot: vi.fn(async () => '- button "Submit"'),
        evaluate: vi.fn(async (fn: any) => fn({ getAttribute: () => "fake-value" })),
        waitFor: vi.fn(async () => {}),
      };
      locator.first = vi.fn(() => locator);
      bySelector.set(selector, locator);
    }
    return locator;
  });
  return { factory, locatorFor: (selector: string) => factory(selector) };
}

let page: any;
let context: any;
let browser: any;
let locatorFor: (selector: string) => any;

beforeEach(() => {
  const locators = makeLocatorFactory();
  locatorFor = locators.locatorFor;
  let currentUrl = "about:blank";

  page = {
    goto: vi.fn(async (target: string) => {
      currentUrl = target;
      return { status: () => 200 };
    }),
    // Default page-level evaluate result; detectAccessRestriction reads this
    // as the page's innerText, so an innocuous string means "no restriction".
    evaluate: vi.fn(async () => "ordinary page text"),
    locator: locators.factory,
    goBack: vi.fn(async () => {
      currentUrl = "http://example.com/previous";
    }),
    url: vi.fn(() => currentUrl),
    screenshot: vi.fn(async () => Buffer.from("full-page-png")),
    close: vi.fn(async () => {}),
    context: vi.fn(() => context),
  };
  context = {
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

    it("dispose closes the page, context, and browser", async () => {
      const session = new BrowserSession(true);
      await call(session, "getUrl");
      await session.dispose();
      expect(page.close).toHaveBeenCalled();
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
  });

  describe("certificate trust and state reset", () => {
    it("trust_self_signed_certificates recreates the context with ignoreHTTPSErrors", async () => {
      const session = new BrowserSession(true);
      await call(session, "goto", { url: "http://example.com" });
      expect(browser.newContext).toHaveBeenLastCalledWith({ ignoreHTTPSErrors: false });
      const result = await call(session, "trust_self_signed_certificates");
      expect(result.isError).toBeUndefined();
      expect(browser.newContext).toHaveBeenLastCalledWith({ ignoreHTTPSErrors: true });
    });

    it("resetBrowserState recreates the context, preserving established cert trust", async () => {
      const session = new BrowserSession(true);
      await call(session, "trust_self_signed_certificates");
      await call(session, "resetBrowserState");
      // Still true — a reset must not silently undo the trust the session
      // already needed to reach this target at all.
      expect(browser.newContext).toHaveBeenLastCalledWith({ ignoreHTTPSErrors: true });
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

    it("press sends the given key", async () => {
      const session = new BrowserSession(true);
      await call(session, "press", { selector: "#email", key: "Enter" });
      expect(locatorFor("#email").press).toHaveBeenCalledWith("Enter", expect.any(Object));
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
  });

  describe("captureScreenshotBase64 and the screenshot tool", () => {
    it("captures the viewport by default", async () => {
      const session = new BrowserSession(true);
      await session.captureScreenshotBase64();
      expect(page.screenshot).toHaveBeenCalledWith({ fullPage: false, type: "png" });
    });

    it("captures the full page when asked", async () => {
      const session = new BrowserSession(true);
      await session.captureScreenshotBase64({ fullPage: true });
      expect(page.screenshot).toHaveBeenCalledWith({ fullPage: true, type: "png" });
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

    it("evaluate with a selector runs the script against that element", async () => {
      const session = new BrowserSession(true);
      const result = await call(session, "evaluate", {
        script: "(el) => el.getAttribute('data-testid')",
        selector: "#x",
      });
      expect(result.content[0].text).toContain("fake-value");
    });

    it("evaluate without a selector runs the script against the page", async () => {
      page.evaluate = vi.fn(async () => "page-level result");
      const session = new BrowserSession(true);
      const result = await call(session, "evaluate", { script: "() => document.title" });
      expect(result.content[0].text).toContain("page-level result");
    });

    it("evaluate serializes an undefined result as null rather than crashing", async () => {
      page.evaluate = vi.fn(async () => undefined);
      const session = new BrowserSession(true);
      const result = await call(session, "evaluate", { script: "() => undefined" });
      expect(result.content[0].text).toBe("null");
    });
  });

  describe("waitFor, goBack, getUrl", () => {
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
  });
});
