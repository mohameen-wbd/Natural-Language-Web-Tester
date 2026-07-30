import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FilesystemTools } from "./filesystemTools.js";

function getTool(tools: ReturnType<FilesystemTools["getTools"]>, name: string) {
  const t = tools.find((t) => t.name === name);
  if (!t) throw new Error(`tool "${name}" not found`);
  return t;
}

describe("FilesystemTools", () => {
  let tmp: string;
  let root: string;

  beforeEach(async () => {
    // `root` is the only granted directory; `tmp` is its parent, so sibling
    // and parent paths below are genuinely outside the allowlist.
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nl-webt-fstools-"));
    root = path.join(tmp, "app");
    await fs.mkdir(path.join(root, "src", "components"), { recursive: true });
    await fs.mkdir(path.join(root, "node_modules", "some-pkg"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "App.tsx"), "export const App = () => <div>hi</div>;\n");
    await fs.writeFile(
      path.join(root, "src", "components", "Button.tsx"),
      'export function Button() { return <button data-testid="submit">Go</button>; }\n'
    );
    await fs.writeFile(path.join(root, "node_modules", "some-pkg", "index.js"), "module.exports = {};");
    await fs.writeFile(path.join(tmp, "outside-secret.txt"), "should never be readable");
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  function tools() {
    return new FilesystemTools([root]).getTools();
  }

  describe("read_file", () => {
    it("reads a file inside an allowed root", async () => {
      const result = await getTool(tools(), "read_file").handler(
        { path: path.join(root, "src", "App.tsx") },
        undefined
      );
      expect(result.isError).toBeUndefined();
      expect(result.content[0].text).toContain("export const App");
    });

    it("errors when the path is a directory, not a file", async () => {
      const result = await getTool(tools(), "read_file").handler({ path: path.join(root, "src") }, undefined);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/not a file/);
    });

    it("truncates a file longer than the read cap, saying so", async () => {
      const big = path.join(root, "big.txt");
      await fs.writeFile(big, "x".repeat(50_000));
      const result = await getTool(tools(), "read_file").handler({ path: big }, undefined);
      expect(result.isError).toBeUndefined();
      expect(result.content[0].text).toMatch(/truncated at 40000 characters/);
      expect((result.content[0].text as string).length).toBeLessThan(50_000);
    });

    // The containment check is the only thing stopping the agent from reading
    // arbitrary files on the machine, so its escape cases matter more than the
    // happy path.
    describe("path containment", () => {
      it("rejects a path in the granted root's parent directory", async () => {
        const result = await getTool(tools(), "read_file").handler(
          { path: path.join(tmp, "outside-secret.txt") },
          undefined
        );
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toMatch(/outside the directories/);
      });

      it("rejects a '..' traversal that climbs out of the granted root", async () => {
        const result = await getTool(tools(), "read_file").handler(
          { path: path.join(root, "..", "outside-secret.txt") },
          undefined
        );
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toMatch(/outside the directories/);
      });

      // "<root>-evil" shares the granted root's full string prefix, so a bare
      // startsWith(root) check without the path separator would allow it.
      it("rejects a sibling directory that merely starts with the root's name", async () => {
        const lookalike = `${root}-evil`;
        await fs.mkdir(lookalike, { recursive: true });
        await fs.writeFile(path.join(lookalike, "secret.txt"), "nope");
        const result = await getTool(tools(), "read_file").handler(
          { path: path.join(lookalike, "secret.txt") },
          undefined
        );
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toMatch(/outside the directories/);
      });

      it("allows the granted root itself to be listed", async () => {
        const result = await getTool(tools(), "list_files").handler({ path: root }, undefined);
        expect(result.isError).toBeUndefined();
      });

      it("rejects everything when no roots are granted at all", async () => {
        const noRoots = new FilesystemTools([]).getTools();
        const result = await getTool(noRoots, "read_file").handler(
          { path: path.join(root, "src", "App.tsx") },
          undefined
        );
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toMatch(/none configured/);
      });
    });
  });

  describe("list_files", () => {
    it("lists nested entries but skips node_modules", async () => {
      const result = await getTool(tools(), "list_files").handler({ path: root }, undefined);
      const text = result.content[0].text as string;
      expect(text).toContain("src/");
      expect(text).toContain(path.join("src", "App.tsx"));
      expect(text).not.toContain("node_modules");
    });

    it("stops recursing past the requested depth", async () => {
      const result = await getTool(tools(), "list_files").handler({ path: root, maxDepth: 0 }, undefined);
      const text = result.content[0].text as string;
      expect(text).toContain("src/");
      expect(text).not.toContain("App.tsx");
    });

    it("errors when the path is not a directory", async () => {
      const result = await getTool(tools(), "list_files").handler(
        { path: path.join(root, "src", "App.tsx") },
        undefined
      );
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/not a directory/);
    });
  });

  describe("search_files", () => {
    it("finds a literal substring, reporting file, line number, and the line", async () => {
      const result = await getTool(tools(), "search_files").handler(
        { query: "data-testid", path: root },
        undefined
      );
      const text = result.content[0].text as string;
      expect(text).toContain("Button.tsx");
      expect(text).toMatch(/Button\.tsx:1:/);
    });

    it("treats the query as a regular expression when asked", async () => {
      const result = await getTool(tools(), "search_files").handler(
        { query: 'data-testid="(submit|cancel)"', path: root, regex: true },
        undefined
      );
      expect(result.content[0].text).toContain("Button.tsx");
    });

    it("treats regex syntax literally when regex is not set", async () => {
      const result = await getTool(tools(), "search_files").handler(
        { query: 'data-testid="(submit|cancel)"', path: root },
        undefined
      );
      expect(result.content[0].text).toBe("No matches.");
    });

    it("reports no matches plainly", async () => {
      const result = await getTool(tools(), "search_files").handler(
        { query: "totally-absent-token", path: root },
        undefined
      );
      expect(result.content[0].text).toBe("No matches.");
    });

    it("does not search inside node_modules", async () => {
      const result = await getTool(tools(), "search_files").handler(
        { query: "module.exports", path: root },
        undefined
      );
      expect(result.content[0].text).toBe("No matches.");
    });
  });
});
