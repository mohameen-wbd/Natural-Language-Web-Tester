import { describe, it, expect } from "vitest";
import { z } from "zod";
import { tool } from "./toolDefinition.js";

describe("tool()", () => {
  it("builds a definition with the given name, description, and schema", () => {
    const t = tool("greet", "Says hello", { name: z.string() }, async ({ name }) => ({
      content: [{ type: "text", text: `hello ${name}` }],
    }));
    expect(t.name).toBe("greet");
    expect(t.description).toBe("Says hello");
    expect(t.inputSchema).toHaveProperty("name");
    expect(t._meta).toBeUndefined();
    expect(t.annotations).toBeUndefined();
  });

  it("invokes the handler with parsed args", async () => {
    const t = tool("greet", "Says hello", { name: z.string() }, async ({ name }) => ({
      content: [{ type: "text", text: `hello ${name}` }],
    }));
    const result = await t.handler({ name: "Ada" }, undefined);
    expect(result.content[0]).toEqual({ type: "text", text: "hello Ada" });
  });

  it("encodes searchHint into _meta", () => {
    const t = tool("x", "desc", {}, async () => ({ content: [] }), { searchHint: "use this for x" });
    expect(t._meta).toEqual({ "anthropic/searchHint": "use this for x" });
  });

  it("encodes alwaysLoad into _meta", () => {
    const t = tool("x", "desc", {}, async () => ({ content: [] }), { alwaysLoad: true });
    expect(t._meta).toEqual({ "anthropic/alwaysLoad": true });
  });

  it("encodes both searchHint and alwaysLoad together", () => {
    const t = tool("x", "desc", {}, async () => ({ content: [] }), {
      searchHint: "hint",
      alwaysLoad: true,
    });
    expect(t._meta).toEqual({ "anthropic/searchHint": "hint", "anthropic/alwaysLoad": true });
  });

  it("passes through annotations unchanged", () => {
    const t = tool("x", "desc", {}, async () => ({ content: [] }), {
      annotations: { readOnlyHint: true, title: "X" },
    });
    expect(t.annotations).toEqual({ readOnlyHint: true, title: "X" });
  });
});
