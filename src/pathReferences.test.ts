import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolvePathReferences } from "./pathReferences.js";

describe("resolvePathReferences", () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "nl-webt-pathref-"));
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it("returns empty results for undefined input", async () => {
    const result = await resolvePathReferences(undefined);
    expect(result.accessibleDirectories).toEqual([]);
    expect(result.inaccessible).toEqual([]);
  });

  it("grants access to a directory referenced directly", async () => {
    const dir = path.join(tmpRoot, "conventions");
    await fs.mkdir(dir);
    const result = await resolvePathReferences(`Check ${dir} for conventions.`);
    expect(result.accessibleDirectories).toEqual([dir]);
    expect(result.inaccessible).toEqual([]);
  });

  it("resolves a file reference to its containing directory", async () => {
    const dir = path.join(tmpRoot, "e2e");
    await fs.mkdir(dir);
    const file = path.join(dir, "playwright.config.ts");
    await fs.writeFile(file, "export default {}");
    const result = await resolvePathReferences(`See ${file} for the base config`);
    expect(result.accessibleDirectories).toEqual([dir]);
  });

  it("reports a path-like reference that doesn't exist", async () => {
    const missing = path.join(tmpRoot, "does-not-exist");
    const result = await resolvePathReferences(`Look in ${missing} please`);
    expect(result.accessibleDirectories).toEqual([]);
    expect(result.inaccessible).toEqual([{ path: missing, reason: "does not exist" }]);
  });

  it("strips trailing sentence punctuation from a matched path", async () => {
    const dir = path.join(tmpRoot, "conventions");
    await fs.mkdir(dir);
    const result = await resolvePathReferences(`Check ${dir}.`);
    expect(result.accessibleDirectories).toEqual([dir]);
  });

  it("ignores tokens that look like app routes, not filesystem paths", async () => {
    const result = await resolvePathReferences("Navigate to /signup and /api/users first");
    expect(result.accessibleDirectories).toEqual([]);
    expect(result.inaccessible).toEqual([]);
  });

  it("deduplicates the same path mentioned twice", async () => {
    const dir = path.join(tmpRoot, "conventions");
    await fs.mkdir(dir);
    const result = await resolvePathReferences(`${dir} and again ${dir}`);
    expect(result.accessibleDirectories).toEqual([dir]);
  });
});
