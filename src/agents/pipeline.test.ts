import { describe, it, expect } from "vitest";
import { buildPhaseTask, enabledPhases, loadPhasePrompt, PHASE_AGENT_NAMES } from "./pipeline.js";

describe("loadPhasePrompt", () => {
  it("reads each phase's persona file off disk", async () => {
    const review = await loadPhasePrompt("review");
    expect(review).toContain("tests-reviewer");
    const report = await loadPhasePrompt("report");
    expect(report).toContain("test-reporter");
    const recommend = await loadPhasePrompt("recommend");
    expect(recommend).toContain("test-recommender");
  });
});

describe("buildPhaseTask", () => {
  it("includes the target URL, spec path, and flow folder", () => {
    const task = buildPhaseTask("review", {
      targetAppUrl: "http://localhost:5174",
      specRelativePath: "host-ts/login/login.spec.ts",
      flowDirRelative: "host-ts/login",
    });
    expect(task).toContain("http://localhost:5174");
    expect(task).toContain("host-ts/login/login.spec.ts");
    expect(task).toContain("host-ts/login");
    expect(task).toContain(PHASE_AGENT_NAMES.review);
  });
});

describe("enabledPhases", () => {
  it("returns only the toggled-on phases, preserving review -> report -> recommend order", () => {
    expect(enabledPhases({ review: true, report: false, recommend: true })).toEqual(["review", "recommend"]);
  });

  it("returns an empty array when nothing is enabled", () => {
    expect(enabledPhases({ review: false, report: false, recommend: false })).toEqual([]);
  });

  it("returns all three when everything is enabled", () => {
    expect(enabledPhases({ review: true, report: true, recommend: true })).toEqual(["review", "report", "recommend"]);
  });
});
