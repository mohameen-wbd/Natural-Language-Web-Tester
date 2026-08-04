import fs from "node:fs/promises";
import path from "node:path";
import { PIPELINE_PHASES, PIPELINE_PHASE_PROMPTS, type PipelinePhase, type PipelineToggles } from "../config.js";

// The `name:` frontmatter each agents/*.md file declares itself under —
// what a Task call's subagent_type must match (Claude runner) and what's
// shown in status/log output (both runners).
export const PHASE_AGENT_NAMES: Record<PipelinePhase, string> = {
  review: "tests-reviewer",
  report: "test-reporter",
  recommend: "test-recommender",
};

// Reads the phase's persona file fresh every time rather than caching it:
// this only runs once per finished scenario at most, and re-reading means an
// edit to agents/*.md takes effect on the next scenario without a restart.
export async function loadPhasePrompt(phase: PipelinePhase): Promise<string> {
  return fs.readFile(path.join(process.cwd(), PIPELINE_PHASE_PROMPTS[phase]), "utf8");
}

export interface PhaseTaskContext {
  targetAppUrl: string;
  specRelativePath: string;
  flowDirRelative: string;
}

// The exact task handed to a phase once a scenario's spec has passed
// verification — deliberately built from TestWriterTools.getCurrentFlow()'s
// resolved path rather than asking the phase (or the tests-author model, for
// the Claude runner's Task call) to restate one, since a model-restated path
// is exactly the kind of drift getCurrentFlow() exists to avoid.
export function buildPhaseTask(phase: PipelinePhase, context: PhaseTaskContext): string {
  return [
    `Run the ${PHASE_AGENT_NAMES[phase]} phase for the flow just written and verified.`,
    `Target application URL: ${context.targetAppUrl}`,
    `Spec file (relative to the generated-tests output directory): ${context.specRelativePath}`,
    `Flow folder (write any reports here, via write_report_file): ${context.flowDirRelative}`,
  ].join("\n");
}

// Ordered subset of PIPELINE_PHASES that are actually switched on for this
// session, preserving review -> report -> recommend — report's job is to
// read the Playwright results run_test_file already persisted, and
// recommend's is to read report's output, so running them out of order
// would have each phase working from a stale or missing input.
export function enabledPhases(toggles: PipelineToggles): PipelinePhase[] {
  return PIPELINE_PHASES.filter((phase) => toggles[phase]);
}
