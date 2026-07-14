import { tool } from "./toolDefinition.js";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";

const MAX_READ_CHARS = 40_000;
const MAX_LIST_ENTRIES = 500;
const MAX_SEARCH_MATCHES = 100;
const MAX_SEARCHABLE_FILE_BYTES = 1_000_000;
const SKIP_DIR_NAMES = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage", "generated"]);
const SKIP_FILE_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".svg",
  ".woff", ".woff2", ".ttf", ".eot",
  ".zip", ".gz", ".tar", ".lock",
  ".mp4", ".mp3", ".pdf",
]);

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

/**
 * Read-only file access for the Ollama runner, scoped to a fixed set of
 * allowed root directories — the closest equivalent to the Claude Agent
 * SDK's built-in Read/Grep/Glob tools (which only exist inside that SDK's
 * own subprocess), so the same source-directory guidance in
 * agents/tests-author.md works under either runner.
 */
export class FilesystemTools {
  private allowedRoots: string[];

  constructor(allowedRoots: string[]) {
    this.allowedRoots = allowedRoots.map((root) => path.resolve(root));
  }

  private resolveWithinAllowedRoots(inputPath: string): string {
    const resolved = path.resolve(inputPath);
    const isAllowed = this.allowedRoots.some(
      (root) => resolved === root || resolved.startsWith(root + path.sep)
    );
    if (!isAllowed) {
      throw new Error(
        `"${inputPath}" is outside the directories this session has access to ` +
          `(${this.allowedRoots.join(", ") || "none configured"}).`
      );
    }
    return resolved;
  }

  private async walk(root: string, dir: string, depth: number, out: string[]): Promise<void> {
    if (out.length >= MAX_LIST_ENTRIES) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= MAX_LIST_ENTRIES) return;
      if (entry.name.startsWith(".") && entry.name !== ".env") continue;
      const full = path.join(dir, entry.name);
      const relative = path.relative(root, full);
      if (entry.isDirectory()) {
        if (SKIP_DIR_NAMES.has(entry.name)) continue;
        out.push(`${relative}/`);
        if (depth > 0) await this.walk(root, full, depth - 1, out);
      } else {
        out.push(relative);
      }
    }
  }

  private async searchWalk(
    root: string,
    dir: string,
    matcher: (line: string) => boolean,
    query: string,
    out: string[]
  ): Promise<void> {
    if (out.length >= MAX_SEARCH_MATCHES) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= MAX_SEARCH_MATCHES) return;
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIR_NAMES.has(entry.name)) continue;
        await this.searchWalk(root, full, matcher, query, out);
        continue;
      }
      if (SKIP_FILE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      try {
        const stat = await fs.stat(full);
        if (stat.size > MAX_SEARCHABLE_FILE_BYTES) continue;
        const text = await fs.readFile(full, "utf8");
        const relative = path.relative(root, full);
        const lines = text.split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (out.length >= MAX_SEARCH_MATCHES) return;
          if (matcher(lines[i])) out.push(`${relative}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
        }
      } catch {
        // Binary or unreadable file — skip rather than fail the whole search.
      }
    }
  }

  getTools() {
    const readFile = tool(
      "read_file",
      "Read a text file's contents (source code, tests, config, fixtures, etc.), within one of " +
        "the directories this session has access to.",
      { path: z.string().describe("Absolute path, or one relative to the working directory") },
      async ({ path: inputPath }) => {
        try {
          const resolved = this.resolveWithinAllowedRoots(inputPath);
          const stat = await fs.stat(resolved);
          if (!stat.isFile()) return err(new Error(`"${inputPath}" is not a file.`));
          const content = await fs.readFile(resolved, "utf8");
          if (content.length <= MAX_READ_CHARS) return ok(content);
          return ok(`${content.slice(0, MAX_READ_CHARS)}\n\n...[truncated at ${MAX_READ_CHARS} characters]`);
        } catch (e) {
          return err(e);
        }
      }
    );

    const listFiles = tool(
      "list_files",
      "List files and subdirectories under a directory, recursively (capped depth and count), " +
        "within one of the directories this session has access to. Skips node_modules/.git/dist/" +
        "build/.next/coverage and dotfiles.",
      {
        path: z.string().describe("Directory to list, absolute or relative to the working directory"),
        maxDepth: z.number().optional().describe("How many levels deep to recurse. Defaults to 4."),
      },
      async ({ path: inputPath, maxDepth }) => {
        try {
          const resolved = this.resolveWithinAllowedRoots(inputPath);
          const stat = await fs.stat(resolved);
          if (!stat.isDirectory()) return err(new Error(`"${inputPath}" is not a directory.`));
          const entries: string[] = [];
          await this.walk(resolved, resolved, maxDepth ?? 4, entries);
          if (entries.length === 0) return ok("(empty)");
          const suffix = entries.length >= MAX_LIST_ENTRIES ? `\n...[capped at ${MAX_LIST_ENTRIES}, narrow the path]` : "";
          return ok(entries.join("\n") + suffix);
        } catch (e) {
          return err(e);
        }
      }
    );

    const searchFiles = tool(
      "search_files",
      "Search for a literal substring (or, optionally, a regular expression) across text files " +
        "under a directory, within one of the directories this session has access to. Returns " +
        "matching file:line and the line's text — a grep equivalent.",
      {
        query: z.string(),
        path: z.string().describe("Directory to search under, absolute or relative to the working directory"),
        regex: z.boolean().optional().describe("Treat query as a regular expression. Defaults to false (literal substring)."),
      },
      async ({ query, path: inputPath, regex }) => {
        try {
          const resolved = this.resolveWithinAllowedRoots(inputPath);
          const pattern = regex ? new RegExp(query) : null;
          const matcher = pattern ? (line: string) => pattern.test(line) : (line: string) => line.includes(query);
          const results: string[] = [];
          await this.searchWalk(resolved, resolved, matcher, query, results);
          if (results.length === 0) return ok("No matches.");
          const suffix = results.length >= MAX_SEARCH_MATCHES ? `\n...[capped at ${MAX_SEARCH_MATCHES}, narrow the query]` : "";
          return ok(results.join("\n") + suffix);
        } catch (e) {
          return err(e);
        }
      }
    );

    return [readFile, listFiles, searchFiles];
  }
}
