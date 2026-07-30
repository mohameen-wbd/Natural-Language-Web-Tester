import { describe, it, expect } from "vitest";
import { z } from "zod";
import { describeOllamaError, resultToText, toOllamaTool } from "./testsAuthorAgent_ollama.js";
import { tool } from "./toolDefinition.js";

describe("toOllamaTool", () => {
  it("converts a ToolDefinition into Ollama's function-calling tool shape", () => {
    const t = tool("goto", "Navigate to a URL", { url: z.string() }, async () => ({ content: [] }));
    const ollamaTool = toOllamaTool(t);
    expect(ollamaTool.type).toBe("function");
    expect(ollamaTool.function.name).toBe("goto");
    expect(ollamaTool.function.description).toBe("Navigate to a URL");
    expect(ollamaTool.function.parameters).toMatchObject({
      type: "object",
      properties: { url: { type: "string" } },
    });
  });
});

describe("resultToText", () => {
  it("joins text blocks with newlines", () => {
    const text = resultToText({
      content: [
        { type: "text", text: "line one" },
        { type: "text", text: "line two" },
      ],
    });
    expect(text).toBe("line one\nline two");
  });

  it("replaces non-text content with a placeholder note", () => {
    const text = resultToText({ content: [{ type: "image" }] });
    expect(text).toMatch(/image content omitted/);
    expect(text).toMatch(/accessibilitySnapshot/);
  });

  it("falls back to '(no output)' for empty, non-error content", () => {
    expect(resultToText({ content: [] })).toBe("(no output)");
  });

  it("falls back to an error placeholder for empty, error content", () => {
    expect(resultToText({ content: [], isError: true })).toBe("Error (no message)");
  });
});

describe("describeOllamaError", () => {
  it("explains a connection refused error with how to start Ollama", () => {
    const msg = describeOllamaError(new Error("connect ECONNREFUSED 127.0.0.1:11434"), "qwen3:4b");
    expect(msg).toMatch(/ollama serve/i);
  });

  it("explains a fetch-failed error the same way", () => {
    const msg = describeOllamaError(new Error("fetch failed"), "qwen3:4b");
    expect(msg).toMatch(/ollama serve/i);
  });

  it("explains a missing/not-pulled model", () => {
    const msg = describeOllamaError(new Error("model 'qwen3:4b' not found, try pulling it first"), "qwen3:4b");
    expect(msg).toMatch(/ollama pull qwen3:4b/);
  });

  it("explains a model that doesn't support tool calling", () => {
    const msg = describeOllamaError(new Error("this model does not support tools"), "gemma2:2b");
    expect(msg).toMatch(/doesn't support tool calling/);
  });

  it("falls back to a generic Ollama error message", () => {
    const msg = describeOllamaError(new Error("some other failure"), "qwen3:4b");
    expect(msg).toBe("Ollama error: some other failure");
  });

  it("handles a non-Error thrown value", () => {
    const msg = describeOllamaError("just a string", "qwen3:4b");
    expect(msg).toBe("Ollama error: just a string");
  });
});
