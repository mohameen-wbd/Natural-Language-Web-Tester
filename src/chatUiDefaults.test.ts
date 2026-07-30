import { describe, it, expect, vi, beforeEach } from "vitest";

// chatUiDefaults.ts resolves its file path against the real process.cwd(),
// i.e. the actual repo-root chat-ui-defaults.config.json — a real,
// gitignored file that may hold a developer's real saved settings. Mocking
// node:fs/promises entirely (rather than pointing at a temp file) is what
// keeps these tests from ever touching that real file.
const { readFile, writeFile, rm } = vi.hoisted(() => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
  rm: vi.fn(),
}));
vi.mock("node:fs/promises", () => ({ default: { readFile, writeFile, rm } }));

import {
  readChatUiDefaultsFile,
  saveChatUiDefaultsFile,
  resetChatUiDefaultsFile,
  resolveEffectiveDefaults,
} from "./chatUiDefaults.js";

function enoent() {
  const e = new Error("no such file") as NodeJS.ErrnoException;
  e.code = "ENOENT";
  return e;
}

describe("readChatUiDefaultsFile", () => {
  beforeEach(() => {
    readFile.mockReset();
  });

  it("returns all-null defaults when the file doesn't exist", async () => {
    readFile.mockRejectedValueOnce(enoent());
    const result = await readChatUiDefaultsFile();
    expect(result.targetAppUrl).toBeNull();
    expect(result.model).toBeNull();
  });

  it("merges saved values over the all-null defaults", async () => {
    readFile.mockResolvedValueOnce(JSON.stringify({ targetAppUrl: "http://localhost:5173", darkMode: true }));
    const result = await readChatUiDefaultsFile();
    expect(result.targetAppUrl).toBe("http://localhost:5173");
    expect(result.darkMode).toBe(true);
    expect(result.model).toBeNull();
  });

  it("returns all-null defaults (without throwing) on an unexpected read error", async () => {
    readFile.mockRejectedValueOnce(new Error("permission denied"));
    const result = await readChatUiDefaultsFile();
    expect(result.targetAppUrl).toBeNull();
  });
});

describe("saveChatUiDefaultsFile / resetChatUiDefaultsFile", () => {
  beforeEach(() => {
    writeFile.mockReset();
    rm.mockReset();
  });

  it("writes the given values as formatted JSON", async () => {
    writeFile.mockResolvedValueOnce(undefined);
    const values = {
      targetAppUrl: "http://localhost:5173",
      sourceDirectory: null,
      aiRunner: "claude",
      model: null,
      effort: null,
      ollamaModel: null,
      ollamaVisionModel: null,
      ollamaVisionMode: null,
      headless: true,
      allowQuestions: true,
      specialInstructions: null,
      darkMode: false,
    };
    await saveChatUiDefaultsFile(values);
    expect(writeFile).toHaveBeenCalledTimes(1);
    const [, content] = writeFile.mock.calls[0];
    expect(JSON.parse(content)).toEqual(values);
  });

  it("deletes the file, tolerating it already being gone", async () => {
    rm.mockResolvedValueOnce(undefined);
    await resetChatUiDefaultsFile();
    expect(rm).toHaveBeenCalledWith(expect.any(String), { force: true });
  });
});

describe("resolveEffectiveDefaults", () => {
  beforeEach(() => {
    readFile.mockReset();
  });

  it("falls back to built-in/.env defaults when nothing is saved", async () => {
    readFile.mockRejectedValueOnce(enoent());
    const result = await resolveEffectiveDefaults();
    expect(result.aiRunner).toBeDefined();
    expect(result.model).toBeDefined();
    expect(result.headless).toBe(true);
    expect(result.allowQuestions).toBe(true);
    expect(result.darkMode).toBe(false);
  });

  it("prefers saved values over defaults when present and valid", async () => {
    readFile.mockResolvedValueOnce(
      JSON.stringify({
        targetAppUrl: "localhost:5174",
        aiRunner: "ollama",
        effort: "low",
        headless: false,
        allowQuestions: false,
        specialInstructions: "  use the seeded demo accounts  ",
        darkMode: true,
      })
    );
    const result = await resolveEffectiveDefaults();
    expect(result.targetAppUrl).toBe("http://localhost:5174");
    expect(result.aiRunner).toBe("ollama");
    expect(result.effort).toBe("low");
    expect(result.headless).toBe(false);
    expect(result.allowQuestions).toBe(false);
    expect(result.specialInstructions).toBe("use the seeded demo accounts");
    expect(result.darkMode).toBe(true);
  });

  it("ignores an invalid saved aiRunner/effort and falls back instead", async () => {
    readFile.mockResolvedValueOnce(JSON.stringify({ aiRunner: "bogus", effort: "extreme" }));
    const result = await resolveEffectiveDefaults();
    expect(result.aiRunner).not.toBe("bogus");
    expect(result.effort).not.toBe("extreme");
  });
});
