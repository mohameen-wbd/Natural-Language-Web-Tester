import { describe, it, expect } from "vitest";
import {
  connectionErrorHint,
  detectAccessRestriction,
  isCertificateError,
  scriptToFunction,
} from "./browserTools.js";

describe("scriptToFunction", () => {
  it("converts an arrow-function source string into a callable function", () => {
    const fn = scriptToFunction("() => 42");
    expect(fn()).toBe(42);
  });

  it("passes arguments through to the resulting function", () => {
    const fn = scriptToFunction("(el) => el.getAttribute('data-testid')");
    const fakeEl = { getAttribute: (name: string) => `value-of-${name}` };
    expect(fn(fakeEl)).toBe("value-of-data-testid");
  });
});

describe("isCertificateError", () => {
  it("recognizes common certificate error phrases", () => {
    expect(isCertificateError("net::ERR_CERT_AUTHORITY_INVALID")).toBe(true);
    expect(isCertificateError("self-signed certificate in certificate chain")).toBe(true);
    expect(isCertificateError("SSL_PROTOCOL_ERROR")).toBe(true);
  });
  it("is case-insensitive", () => {
    expect(isCertificateError("Self Signed Certificate")).toBe(true);
  });
  it("returns false for an unrelated error", () => {
    expect(isCertificateError("net::ERR_CONNECTION_REFUSED")).toBe(false);
  });
});

describe("connectionErrorHint", () => {
  it("flags a genuinely unreachable server", () => {
    const hint = connectionErrorHint("net::ERR_CONNECTION_REFUSED at http://localhost:5173/");
    expect(hint).toMatch(/genuinely reachable|nothing is listening/i);
  });
  it("flags a server that responded but with no valid content for this path", () => {
    const hint = connectionErrorHint("net::ERR_EMPTY_RESPONSE");
    expect(hint).toMatch(/connection to the server DID succeed/i);
  });
  it("returns null for an error that matches neither pattern", () => {
    expect(connectionErrorHint("some unrelated error")).toBeNull();
  });
});

function fakePage(bodyText: string) {
  return { evaluate: async () => bodyText } as any;
}

describe("detectAccessRestriction", () => {
  it("returns null for a normal page with a 200 status", async () => {
    const result = await detectAccessRestriction(fakePage("Welcome to the store"), 200);
    expect(result).toBeNull();
  });

  it("flags a page whose body matches a known restriction phrase", async () => {
    const result = await detectAccessRestriction(
      fakePage("Sorry, this content is not available in your region."),
      200
    );
    expect(result).toMatch(/access restriction/i);
    expect(result).toMatch(/not available in your region/);
  });

  it("flags a 403 status even without a matching phrase", async () => {
    const result = await detectAccessRestriction(fakePage("Forbidden"), 403);
    expect(result).toMatch(/HTTP 403/);
  });

  it("flags a 451 status even without a matching phrase", async () => {
    const result = await detectAccessRestriction(fakePage("nope"), 451);
    expect(result).toMatch(/HTTP 451/);
  });

  it("returns null when evaluate throws (can't read the page)", async () => {
    const page = { evaluate: async () => { throw new Error("detached"); } } as any;
    const result = await detectAccessRestriction(page, 200);
    expect(result).toBeNull();
  });
});
