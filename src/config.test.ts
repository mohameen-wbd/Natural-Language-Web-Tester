import { describe, it, expect } from "vitest";
import {
  asWebUrl,
  isValidAiRunner,
  isValidEffort,
  isValidOllamaVisionMode,
  parseAiRunner,
  parseEffort,
  parseOllamaVisionMode,
  parsePort,
  parsePositiveInt,
  parseTargetAppUrl,
} from "./config.js";

// These parsers all read untrusted .env strings, where the traps are the
// values that coerce to something plausible instead of failing loudly:
// Number("") is 0, Number(undefined) is NaN, and new URL() accepts far more
// than what a browser can actually navigate to.
describe("parsePort", () => {
  it("accepts a valid port, trimming whitespace", () => {
    expect(parsePort("8080", 4000)).toBe(8080);
    expect(parsePort("  8080  ", 4000)).toBe(8080);
  });

  it("falls back when the value is missing, blank, or not a number", () => {
    expect(parsePort(undefined, 4000)).toBe(4000);
    expect(parsePort("", 4000)).toBe(4000);
    expect(parsePort("   ", 4000)).toBe(4000);
    expect(parsePort("not-a-port", 4000)).toBe(4000);
  });

  it("falls back when the value is outside the valid port range or not an integer", () => {
    expect(parsePort("0", 4000)).toBe(4000);
    expect(parsePort("-1", 4000)).toBe(4000);
    expect(parsePort("70000", 4000)).toBe(4000);
    expect(parsePort("8080.5", 4000)).toBe(4000);
  });
});

describe("parsePositiveInt", () => {
  it("accepts a positive integer", () => {
    expect(parsePositiveInt("32768", 100)).toBe(32768);
  });

  it("falls back on missing, blank, zero, negative, or non-integer values", () => {
    expect(parsePositiveInt(undefined, 100)).toBe(100);
    expect(parsePositiveInt("", 100)).toBe(100);
    expect(parsePositiveInt("0", 100)).toBe(100);
    expect(parsePositiveInt("-5", 100)).toBe(100);
    expect(parsePositiveInt("1.5", 100)).toBe(100);
    expect(parsePositiveInt("nope", 100)).toBe(100);
  });
});

describe("effort levels", () => {
  it("accepts every documented level", () => {
    for (const level of ["low", "medium", "high", "xhigh", "max"] as const) {
      expect(isValidEffort(level)).toBe(true);
      expect(parseEffort(level, "medium")).toBe(level);
    }
  });

  it("rejects an unknown level", () => {
    expect(isValidEffort("ultra")).toBe(false);
    expect(parseEffort("ultra", "medium")).toBe("medium");
    expect(parseEffort(undefined, "medium")).toBe("medium");
  });

  it("normalizes case and whitespace", () => {
    expect(parseEffort(" HIGH ", "medium")).toBe("high");
  });
});

describe("AI runners", () => {
  it("accepts claude and ollama, normalizing case and whitespace", () => {
    expect(isValidAiRunner("claude")).toBe(true);
    expect(isValidAiRunner("ollama")).toBe(true);
    expect(parseAiRunner(" OLLAMA ", "claude")).toBe("ollama");
  });

  it("rejects anything else", () => {
    expect(isValidAiRunner("gpt")).toBe(false);
    expect(parseAiRunner("gpt", "claude")).toBe("claude");
    expect(parseAiRunner(undefined, "claude")).toBe("claude");
  });
});

describe("Ollama vision modes", () => {
  it("accepts off, parallel, and one-at-a-time", () => {
    for (const mode of ["off", "parallel", "one-at-a-time"] as const) {
      expect(isValidOllamaVisionMode(mode)).toBe(true);
      expect(parseOllamaVisionMode(mode, "off")).toBe(mode);
    }
  });

  it("falls back on an invalid mode", () => {
    expect(isValidOllamaVisionMode("bogus")).toBe(false);
    expect(parseOllamaVisionMode("bogus", "off")).toBe("off");
  });
});

describe("asWebUrl", () => {
  it("accepts http and https URLs", () => {
    expect(asWebUrl("http://localhost:5173")).toBe("http://localhost:5173");
    expect(asWebUrl("https://example.com/path?x=1")).toBe("https://example.com/path?x=1");
  });

  // The subtlety this function exists for: new URL("localhost:3000") does NOT
  // throw — it parses as scheme "localhost:" with an empty host — so a
  // try/catch alone would wave this through as a usable URL.
  it("rejects a bare host:port, which URL misparses as an opaque scheme", () => {
    expect(asWebUrl("localhost:3000")).toBeUndefined();
  });

  it("rejects non-web protocols and unparseable input", () => {
    expect(asWebUrl("ftp://example.com")).toBeUndefined();
    expect(asWebUrl("not a url at all")).toBeUndefined();
  });
});

describe("parseTargetAppUrl", () => {
  it("passes a full URL through unchanged", () => {
    expect(parseTargetAppUrl("https://example.com/login")).toBe("https://example.com/login");
  });

  // Mirrors what a browser does with an address-bar entry that has no scheme.
  it("assumes http for a bare host, host:port, or domain", () => {
    expect(parseTargetAppUrl("localhost:5173")).toBe("http://localhost:5173");
    expect(parseTargetAppUrl("192.168.1.10:8080")).toBe("http://192.168.1.10:8080");
    expect(parseTargetAppUrl("myapp.example.com")).toBe("http://myapp.example.com");
  });

  it("preserves a path and query on a schemeless entry", () => {
    expect(parseTargetAppUrl("localhost:5173/login?flow=signup")).toBe(
      "http://localhost:5173/login?flow=signup"
    );
  });

  // Callers must handle this: an unset target means the user hasn't said what
  // to test yet, and there is deliberately no fallback.
  it("returns undefined for empty or unusable input", () => {
    expect(parseTargetAppUrl(undefined)).toBeUndefined();
    expect(parseTargetAppUrl("   ")).toBeUndefined();
    expect(parseTargetAppUrl("not a url at all")).toBeUndefined();
  });
});
