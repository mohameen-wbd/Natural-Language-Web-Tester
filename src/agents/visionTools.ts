import { tool, type ToolDefinition } from "./toolDefinition.js";
import { z } from "zod";
import { Ollama } from "ollama";
import type { BrowserSession } from "./browserTools.js";
import type { OllamaVisionMode } from "../config.js";

function ok(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function err(e: unknown) {
  const message = e instanceof Error ? e.message : String(e);
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

const DEFAULT_QUESTION =
  "Describe every interactive element visible in this screenshot — buttons, text/password " +
  "inputs, links, checkboxes, toggles, menus, icons — including its visible text or icon, " +
  "color/shape, and approximate position. This is a fallback for elements the accessibility " +
  "tree doesn't expose (e.g. an icon-only button with no accessible name), so describe only " +
  "what's actually visible, don't guess at DOM structure.";

// Ollama can keep multiple models loaded in memory simultaneously, but on a
// weak or shared GPU that thrashes badly. Explicitly unloading the other
// model first (an empty-prompt generate with keep_alive: 0) trades a
// reload's latency for that headroom — see OLLAMA_VISION_MODES in config.ts.
async function unloadModel(client: Ollama, model: string): Promise<void> {
  try {
    await client.generate({ model, prompt: "", keep_alive: 0, stream: false });
  } catch {
    // Best-effort — nothing to unload if it wasn't loaded, or the server
    // rejected the request for some other reason; either way, proceeding
    // with the actual vision call is more useful than failing here.
  }
}

/**
 * Ollama-only fallback tool: hands a screenshot to a separate vision-
 * capable model and returns its text description. The main tool-calling
 * model driving the agent loop stays text-only (see resultToText in
 * testsAuthorAgent_ollama.ts) — this is the one place an image actually
 * gets "seen", for cases accessibilitySnapshot doesn't describe well
 * (icon-only controls, canvases/charts, custom widgets).
 */
export function createDescribeScreenshotTool(
  browserSession: BrowserSession,
  client: Ollama,
  visionModel: string,
  mainModel: string,
  mode: OllamaVisionMode
): ToolDefinition<any> {
  return tool(
    "describe_screenshot",
    "Take a screenshot and describe it with a separate vision-capable model. Use this only " +
      "when accessibilitySnapshot doesn't give you enough to act on — an icon-only button with " +
      "no accessible name, a canvas/chart, or another custom widget. Prefer accessibilitySnapshot " +
      "for anything it already describes well; this is slower and only for what it misses.",
    {
      selector: z
        .string()
        .optional()
        .describe("Limit the screenshot to one element instead of the whole viewport."),
      fullPage: z
        .boolean()
        .optional()
        .describe("Capture the full scrollable page instead of just the viewport. Ignored if selector is set. Default false."),
      question: z
        .string()
        .optional()
        .describe("What to look for in the screenshot. Defaults to a general description of interactive elements."),
    },
    async ({ selector, fullPage, question }) => {
      try {
        const image = await browserSession.captureScreenshotBase64({ selector, fullPage });
        if (mode === "one-at-a-time") await unloadModel(client, mainModel);
        const response = await client.chat({
          model: visionModel,
          messages: [{ role: "user", content: question || DEFAULT_QUESTION, images: [image] }],
          stream: false,
        });
        if (mode === "one-at-a-time") await unloadModel(client, visionModel);
        return ok(response.message.content || "(vision model returned no description)");
      } catch (e) {
        return err(e);
      }
    }
  );
}
