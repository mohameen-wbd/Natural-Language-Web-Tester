import fs from "node:fs/promises";
import path from "node:path";
import {
  type AiRunner,
  DEFAULT_AI_RUNNER,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_OLLAMA_VISION_MODE,
  DEFAULT_OLLAMA_VISION_MODEL,
  type EffortLevel,
  isValidAiRunner,
  isValidEffort,
  isValidOllamaVisionMode,
  type OllamaVisionMode,
  parseTargetAppUrl,
  PIPELINE_DEFAULTS,
  TARGET_APP_SOURCE_CODE_DIRECTORY,
  TARGET_APP_URL,
} from "./config.js";

// Local, machine-specific defaults the user opts into saving from the chat
// UI's "Save as default" button — not shipped, not committed (see
// .gitignore). Missing file just means "no saved defaults yet", which is
// the normal state for a fresh clone. Read fresh on every request rather
// than cached, so Save/Reset take effect immediately with no server
// restart.
const CHAT_UI_DEFAULTS_PATH = path.resolve(process.cwd(), "chat-ui-defaults.config.json");

export interface ChatUiDefaultsFile {
  targetAppUrl: string | null;
  sourceDirectory: string | null;
  aiRunner: string | null;
  model: string | null;
  effort: string | null;
  ollamaModel: string | null;
  ollamaVisionModel: string | null;
  ollamaVisionMode: string | null;
  headless: boolean | null;
  allowQuestions: boolean | null;
  specialInstructions: string | null;
  // Post-authoring pipeline phases (see PipelineToggles in config.ts). Each
  // costs an extra agent pass per scenario, so they're opt-in per session
  // rather than always-on — null means "fall back to nl-webt.config.json's
  // pipeline.*.enabled".
  reviewEnabled: boolean | null;
  reportEnabled: boolean | null;
  recommendEnabled: boolean | null;
  // Purely a display preference — never sent to the agent, just carried
  // through the same save/reset flow as everything else here so it's
  // remembered across page loads too.
  darkMode: boolean | null;
}

const EMPTY_DEFAULTS: ChatUiDefaultsFile = {
  targetAppUrl: null,
  sourceDirectory: null,
  aiRunner: null,
  model: null,
  effort: null,
  ollamaModel: null,
  ollamaVisionModel: null,
  ollamaVisionMode: null,
  headless: null,
  allowQuestions: null,
  specialInstructions: null,
  reviewEnabled: null,
  reportEnabled: null,
  recommendEnabled: null,
  darkMode: null,
};

export async function readChatUiDefaultsFile(): Promise<ChatUiDefaultsFile> {
  try {
    const raw = await fs.readFile(CHAT_UI_DEFAULTS_PATH, "utf8");
    return { ...EMPTY_DEFAULTS, ...JSON.parse(raw) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return EMPTY_DEFAULTS;
    console.warn(
      `Could not read chat-ui-defaults.config.json, ignoring it: ${(e as Error).message}`
    );
    return EMPTY_DEFAULTS;
  }
}

export async function saveChatUiDefaultsFile(values: ChatUiDefaultsFile): Promise<void> {
  await fs.writeFile(CHAT_UI_DEFAULTS_PATH, `${JSON.stringify(values, null, 2)}\n`, "utf8");
}

// "Wipe out the config file" — deleting it (rather than writing an
// all-null one) is the clearest way to get back to "no saved defaults".
export async function resetChatUiDefaultsFile(): Promise<void> {
  await fs.rm(CHAT_UI_DEFAULTS_PATH, { force: true });
}

export interface EffectiveChatUiDefaults {
  targetAppUrl: string | undefined;
  sourceDirectory: string | undefined;
  aiRunner: AiRunner;
  model: string;
  effort: EffortLevel;
  ollamaModel: string;
  ollamaVisionModel: string;
  ollamaVisionMode: OllamaVisionMode;
  headless: boolean;
  allowQuestions: boolean;
  specialInstructions: string | undefined;
  reviewEnabled: boolean;
  reportEnabled: boolean;
  recommendEnabled: boolean;
  darkMode: boolean;
}

// Priority: saved chat-ui-defaults.config.json > .env > built-in fallback.
export async function resolveEffectiveDefaults(): Promise<EffectiveChatUiDefaults> {
  const saved = await readChatUiDefaultsFile();
  return {
    targetAppUrl: parseTargetAppUrl(saved.targetAppUrl ?? undefined) ?? TARGET_APP_URL,
    sourceDirectory: saved.sourceDirectory?.trim()
      ? path.resolve(process.cwd(), saved.sourceDirectory.trim())
      : TARGET_APP_SOURCE_CODE_DIRECTORY,
    aiRunner: (saved.aiRunner && isValidAiRunner(saved.aiRunner) ? saved.aiRunner : undefined) ?? DEFAULT_AI_RUNNER,
    model: saved.model?.trim() || DEFAULT_MODEL,
    effort: (saved.effort && isValidEffort(saved.effort) ? saved.effort : undefined) ?? DEFAULT_EFFORT,
    ollamaModel: saved.ollamaModel?.trim() || DEFAULT_OLLAMA_MODEL,
    ollamaVisionModel: saved.ollamaVisionModel?.trim() || DEFAULT_OLLAMA_VISION_MODEL,
    ollamaVisionMode:
      (saved.ollamaVisionMode && isValidOllamaVisionMode(saved.ollamaVisionMode) ? saved.ollamaVisionMode : undefined) ??
      DEFAULT_OLLAMA_VISION_MODE,
    headless: saved.headless ?? true,
    allowQuestions: saved.allowQuestions ?? true,
    specialInstructions: saved.specialInstructions?.trim() || undefined,
    reviewEnabled: saved.reviewEnabled ?? PIPELINE_DEFAULTS.review,
    reportEnabled: saved.reportEnabled ?? PIPELINE_DEFAULTS.report,
    recommendEnabled: saved.recommendEnabled ?? PIPELINE_DEFAULTS.recommend,
    darkMode: saved.darkMode ?? false,
  };
}
