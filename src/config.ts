import dotenv from "dotenv";
import path from "node:path";
import nlWebtConfig from "../nl-webt.config.json" with { type: "json" };

// Sensible, non-secret defaults live in the tracked `.env`. API keys and
// other secrets go in `.secret.env`, which is gitignored and loaded on top.
// quiet: true suppresses dotenv's promotional "injected env" banner, which
// it otherwise prints to stdout — harmless for the chat server, but fatal
// for src/mcpServer.ts, whose stdout is a JSON-RPC stream that can't
// tolerate stray non-JSON lines.
dotenv.config({ path: path.resolve(process.cwd(), ".env"), quiet: true });
dotenv.config({ path: path.resolve(process.cwd(), ".secret.env"), override: true, quiet: true });

// Chat-UI-only defaults (model/effort/target URL/source directory/headless/
// allow-questions/special instructions), saved on demand from the "Save as
// default" button and layered over these .env values, live in
// chat-ui-defaults.config.json — see chatUiDefaults.ts. Deliberately not
// merged in here: that file is gitignored and read fresh per-request (not
// baked into these startup-computed constants) so Save/Reset take effect
// immediately, with no server restart.
const sourceCodeDirectory =
  process.env.NL_WEBT_TARGET_APP_SOURCE_CODE_DIRECTORY?.trim();

export function parsePort(value: string | undefined, fallback: number): number {
  const parsed = Number(value?.trim());
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536
    ? parsed
    : fallback;
}

export function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value?.trim());
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export function isValidEffort(value: string): value is EffortLevel {
  return (EFFORT_LEVELS as readonly string[]).includes(value);
}

export function parseEffort(value: string | undefined, fallback: EffortLevel): EffortLevel {
  const trimmed = value?.trim().toLowerCase();
  return trimmed && isValidEffort(trimmed) ? trimmed : fallback;
}

// Which backend drives the tests-author agent. Claude uses the hosted
// Claude Agent SDK (model + effort); Ollama runs entirely locally against
// a model you've already pulled (no effort knob — model choice itself is
// the quality/speed trade-off).
export const AI_RUNNERS = ["claude", "ollama"] as const;
export type AiRunner = (typeof AI_RUNNERS)[number];

export function isValidAiRunner(value: string): value is AiRunner {
  return (AI_RUNNERS as readonly string[]).includes(value);
}

export function parseAiRunner(value: string | undefined, fallback: AiRunner): AiRunner {
  const trimmed = value?.trim().toLowerCase();
  return trimmed && isValidAiRunner(trimmed) ? trimmed : fallback;
}

const WEB_URL_PROTOCOLS = new Set(["http:", "https:"]);

// New URL("localhost:3000") does NOT throw — it misparses this as a valid
// but useless URL with scheme "localhost:" and an empty host, because a
// bare "word:port" satisfies the generic <scheme>:<opaque-path> grammar.
// Restricting to http(s) protocols catches that case (and anything else
// that isn't actually web-navigable) instead of silently accepting it.
export function asWebUrl(candidate: string): string | undefined {
  try {
    const url = new URL(candidate);
    return WEB_URL_PROTOCOLS.has(url.protocol) ? candidate : undefined;
  } catch {
    return undefined;
  }
}

// Accepts anything a normal user could type into a browser's address bar to
// reach the target app: a full URL ("https://example.com"), a bare host
// with a port ("localhost:3000", "192.168.1.10:8080"), a domain name
// ("myapp.example.com"), or any of those with a path/query. Bare
// host[:port][/path] input is assumed to be http, mirroring how browsers
// default an address-bar entry with no scheme.
export function parseTargetAppUrl(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return asWebUrl(trimmed) ?? asWebUrl(`http://${trimmed}`);
}

export const NL_WEBT_CONFIG = nlWebtConfig;

// Which post-authoring phases run after a scenario's spec passes. Each is a
// separate agent persona (agents/tests-reviewer.md, reporter.md,
// recommender.md) rather than more work for the tests author, so each gets a
// clean context and a narrowed toolset. Toggled per session from the chat UI,
// defaulting to nl-webt.config.json's `pipeline.*.enabled`.
export interface PipelineToggles {
  review: boolean;
  report: boolean;
  recommend: boolean;
}

export const PIPELINE_PHASES = ["review", "report", "recommend"] as const;
export type PipelinePhase = (typeof PIPELINE_PHASES)[number];

// The agent definition file backing each phase. Loaded by whichever runner is
// active: the Claude runner registers them as real SDK subagents, while the
// Ollama runner replays them through the one loaded model, one phase at a
// time (see runPipelinePhases in testsAuthorAgent_ollama.ts).
export const PIPELINE_PHASE_PROMPTS: Record<PipelinePhase, string> = {
  review: "agents/tests-reviewer.md",
  report: "agents/reporter.md",
  recommend: "agents/recommender.md",
};

export const PIPELINE_DEFAULTS: PipelineToggles = {
  review: nlWebtConfig.pipeline.review.enabled,
  report: nlWebtConfig.pipeline.report.enabled,
  recommend: nlWebtConfig.pipeline.recommend.enabled,
};

// Nothing in this app can answer an interactive permission prompt, and the
// pipeline phases are pure post-processing — so an unknown phase name is a
// programming error worth failing loudly on rather than silently skipping.
export function isPipelinePhase(value: string): value is PipelinePhase {
  return (PIPELINE_PHASES as readonly string[]).includes(value);
}
// Fixed by design, not user-configurable: every generated test gets its own
// "<slug>-<year-month-day-hour-minute>" subfolder under here (created by
// write_test_file in testsAuthorAgent_claude.ts), so there's no single flat
// directory whose location needs tuning. Move finished tests into your real
// suite yourself if you want them somewhere else.
export const OUTPUT_PATH = "generated";
export const OUTPUT_DIR = path.resolve(process.cwd(), OUTPUT_PATH);
// Claude model and reasoning-effort defaults for the tests author agent.
// Both can be overridden per session from the chat UI, or from a saved
// chat-ui-defaults.config.json (see chatUiDefaults.ts).
export const DEFAULT_MODEL = process.env.NL_WEBT_MODEL?.trim() || "claude-sonnet-5";
export const DEFAULT_EFFORT = parseEffort(process.env.NL_WEBT_EFFORT, "high");
// Which runner a fresh session uses by default; overridable per session
// from the chat UI, or from a saved chat-ui-defaults.config.json.
export const DEFAULT_AI_RUNNER = parseAiRunner(process.env.NL_WEBT_AI_RUNNER, "claude");
// qwen3:4b (~2.5GB quantized) was picked as the default after actually
// testing this app's full explore-verify-write-run-report workflow against
// several tool-calling-capable local models — see the README's Ollama
// section for the full results and reasoning. It's a plain `ollama pull
// qwen3:4b` on any machine, not a bespoke import. Notably, Gemma and some
// third-party GGUF imports of otherwise-capable models don't support tool
// calling at all in Ollama, despite being popular "light model" picks —
// don't assume model-family popularity implies working tool support without
// checking `ollama show <model>`'s capabilities.
export const DEFAULT_OLLAMA_MODEL = process.env.NL_WEBT_OLLAMA_MODEL?.trim() || "qwen3:4b";
export const OLLAMA_HOST = process.env.NL_WEBT_OLLAMA_HOST?.trim() || "http://localhost:11434";

// Whether (and how) a second, vision-capable Ollama model backs the
// describe_screenshot fallback tool (visionTools.ts) — for pages the
// accessibility tree alone doesn't describe well. "off" registers no such
// tool at all. "parallel" and "one-at-a-time" both register it, differing
// only in whether the main and vision models are explicitly unloaded
// between calls to conserve GPU/RAM — see visionTools.ts.
export const OLLAMA_VISION_MODES = ["off", "parallel", "one-at-a-time"] as const;
export type OllamaVisionMode = (typeof OLLAMA_VISION_MODES)[number];

export function isValidOllamaVisionMode(value: string): value is OllamaVisionMode {
  return (OLLAMA_VISION_MODES as readonly string[]).includes(value);
}

export function parseOllamaVisionMode(value: string | undefined, fallback: OllamaVisionMode): OllamaVisionMode {
  const trimmed = value?.trim().toLowerCase();
  return trimmed && isValidOllamaVisionMode(trimmed) ? trimmed : fallback;
}

export const DEFAULT_OLLAMA_VISION_MODE = parseOllamaVisionMode(process.env.NL_WEBT_OLLAMA_VISION_MODE, "off");
// See the README's Ollama section for the vision-model benchmark behind
// this pick — same "actually tested it" approach as DEFAULT_OLLAMA_MODEL
// above, just for image understanding instead of tool calling.
export const DEFAULT_OLLAMA_VISION_MODEL = process.env.NL_WEBT_OLLAMA_VISION_MODEL?.trim() || "qwen2.5vl:3b";
// Ollama's own default context window (2048-4096 depending on model) is
// nowhere near enough: this app's system prompt plus all its tool schemas
// alone measure ~7.8k tokens before any real conversation starts, so a
// smaller num_ctx leaves no room for the scenario, tool results, and
// exploration history that follow — the model silently loses that context
// mid-session and starts hallucinating or "forgetting" the scenario it was
// just given. 32768 leaves comfortable headroom for a typical session;
// raise it further in .env if you have the RAM/VRAM for longer ones (it's
// the main driver of this model's memory use, well beyond its on-disk size).
export const OLLAMA_NUM_CTX = parsePositiveInt(process.env.NL_WEBT_OLLAMA_NUM_CTX, 32768);
// Intentionally has no fallback: an unset or invalid value means the user
// hasn't told NL-WebT what to test, and callers must handle that case.
export const TARGET_APP_URL = parseTargetAppUrl(
  process.env.NL_WEBT_TARGET_APP_URL
);
export const TARGET_APP_SOURCE_CODE_DIRECTORY = sourceCodeDirectory
  ? path.resolve(process.cwd(), sourceCodeDirectory)
  : undefined;
// Defaults away from 3000 since that's a common target-app dev port; the
// chat server and the app under test must run on different ports.
export const SERVER_PORT = parsePort(process.env.NL_WEBT_SERVER_PORT, 4000);
