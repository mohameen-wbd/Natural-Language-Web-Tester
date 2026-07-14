import { fileURLToPath } from "node:url";
import http from "node:http";
import path from "node:path";
import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { createRequire } from "node:module";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import { query, type ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { Ollama } from "ollama";
import { TestsAuthorAgent_claude } from "../agents/testsAuthorAgent_claude.js";
import { TestsAuthorAgent_ollama } from "../agents/testsAuthorAgent_ollama.js";
import {
    AI_RUNNERS,
    EFFORT_LEVELS,
    isValidAiRunner,
    isValidEffort,
    isValidOllamaVisionMode,
    OLLAMA_HOST,
    OLLAMA_VISION_MODES,
    OUTPUT_DIR,
    OUTPUT_PATH,
    parseTargetAppUrl,
    SERVER_PORT,
} from "../config.js";
import {
    type ChatUiDefaultsFile,
    resetChatUiDefaultsFile,
    resolveEffectiveDefaults,
    saveChatUiDefaultsFile,
} from "../chatUiDefaults.js";
import { resolvePathReferences } from "../pathReferences.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = express()
app.use(express.json())
app.use(express.static(path.join(__dirname, "frontend")))

// Serve the chat UI's markdown renderer and sanitizer straight from
// node_modules, so it works offline with no CDN dependency and no bundler.
// marked's package.json only exports its ESM entrypoint, not the browser
// UMD bundle the plain-<script>-tag frontend needs — resolving
// "marked/package.json" (which IS exported) and deriving the lib/ dir from
// that sidesteps the restriction; dompurify's dist path resolves directly.
const require = createRequire(import.meta.url);
app.use("/vendor/marked", express.static(path.join(path.dirname(require.resolve("marked/package.json")), "lib")));
app.use("/vendor/dompurify", express.static(path.dirname(require.resolve("dompurify/dist/purify.min.js"))));

// The model dropdown is populated from the CLI's own account/policy-aware
// model list (aliases like "sonnet"/"opus"/"haiku", not hardcoded here) so
// it never offers a model the account or an enterprise policy disallows.
// Fetching it means briefly spinning up a throwaway SDK session, so the
// result is cached for the life of this server process.
let cachedModels: Promise<ModelInfo[]> | null = null;

async function fetchSupportedModels(): Promise<ModelInfo[]> {
    const stream = query({ prompt: "", options: { maxTurns: 1 } });
    try {
        return (await stream.initializationResult()).models;
    } finally {
        stream.close();
    }
}

function getSupportedModels(): Promise<ModelInfo[]> {
    if (!cachedModels) {
        cachedModels = fetchSupportedModels().catch((error) => {
            console.warn(
                "Could not fetch the supported model list from the Claude CLI " +
                "(the model field will fall back to free text this run):",
                (error as Error).message
            );
            cachedModels = null; // allow a retry on the next request
            return [];
        });
    }
    return cachedModels;
}

// Kick the fetch off at startup rather than waiting for the first /config
// request, so the dropdown is warm by the time anyone opens the page.
void getSupportedModels();

// Structural interface both runner classes satisfy — lets the WebSocket
// handler below hold either one in a single variable without caring which.
interface AgentSession {
    start(): Promise<void>;
    send(text: string): void;
    dispose(): void | Promise<void>;
}

const ollamaClient = new Ollama({ host: OLLAMA_HOST });

// Unlike the Claude model list, this is cheap (a local HTTP call) and can
// change mid-session (the user pulls a new model), so it's fetched fresh
// on every /config request rather than cached at startup.
async function getOllamaModels(): Promise<{ name: string; parameterSize?: string }[]> {
    try {
        const { models } = await ollamaClient.list();
        return models.map((m) => ({ name: m.name, parameterSize: m.details?.parameter_size }));
    } catch (e) {
        console.warn(
            `Could not list local Ollama models from ${OLLAMA_HOST} (is "ollama serve" running?):`,
            (e as Error).message
        );
        return [];
    }
}

// Lets the frontend pre-fill the setup form with the effective defaults
// (saved chat-ui-defaults.config.json, layered over .env) before the user
// has started a session (and thus before any WebSocket "ready"). Resolved
// fresh on every request, not cached, so Save/Reset below take effect on
// the very next page load with no server restart.
app.get("/config", async (_req, res) => {
    const defaults = await resolveEffectiveDefaults();
    res.json({
        defaultTargetAppUrl: defaults.targetAppUrl ?? null,
        defaultSourceDirectory: defaults.sourceDirectory ?? null,
        aiRunners: AI_RUNNERS,
        defaultAiRunner: defaults.aiRunner,
        defaultModel: defaults.model,
        defaultEffort: defaults.effort,
        effortLevels: EFFORT_LEVELS,
        defaultOllamaModel: defaults.ollamaModel,
        ollamaVisionModes: OLLAMA_VISION_MODES,
        defaultOllamaVisionMode: defaults.ollamaVisionMode,
        defaultOllamaVisionModel: defaults.ollamaVisionModel,
        defaultHeadless: defaults.headless,
        defaultAllowQuestions: defaults.allowQuestions,
        defaultSpecialInstructions: defaults.specialInstructions ?? null,
        defaultDarkMode: defaults.darkMode,
        models: await getSupportedModels(),
        ollamaModels: await getOllamaModels(),
    })
})

// Turns the setup form's current values into a validated ChatUiDefaultsFile
// (blank string fields become null, meaning "no override, fall back to
// .env"), for the "Save as default" button.
function parseDefaultsPayload(body: unknown): ChatUiDefaultsFile | { error: string } {
    if (typeof body !== "object" || body === null) {
        return { error: "Invalid request body." };
    }
    const b = body as Record<string, unknown>;
    const str = (v: unknown): string | null =>
        typeof v === "string" && v.trim().length > 0 ? v.trim() : null;

    const targetAppUrl = str(b.targetAppUrl);
    if (targetAppUrl && !parseTargetAppUrl(targetAppUrl)) {
        return { error: `"${targetAppUrl}" is not a valid address.` };
    }
    const aiRunner = str(b.aiRunner);
    if (aiRunner && !isValidAiRunner(aiRunner)) {
        return { error: `"${aiRunner}" is not a valid AI runner. Use one of: ${AI_RUNNERS.join(", ")}.` };
    }
    const effort = str(b.effort);
    if (effort && !isValidEffort(effort)) {
        return {
            error: `"${effort}" is not a valid effort level. Use one of: ${EFFORT_LEVELS.join(", ")}.`,
        };
    }
    const ollamaVisionMode = str(b.ollamaVisionMode);
    if (ollamaVisionMode && !isValidOllamaVisionMode(ollamaVisionMode)) {
        return {
            error: `"${ollamaVisionMode}" is not a valid vision mode. Use one of: ${OLLAMA_VISION_MODES.join(", ")}.`,
        };
    }
    return {
        targetAppUrl,
        sourceDirectory: str(b.sourceDirectory),
        aiRunner,
        model: str(b.model),
        effort,
        ollamaModel: str(b.ollamaModel),
        ollamaVisionModel: str(b.ollamaVisionModel),
        ollamaVisionMode,
        headless: typeof b.headless === "boolean" ? b.headless : null,
        allowQuestions: typeof b.allowQuestions === "boolean" ? b.allowQuestions : null,
        specialInstructions: str(b.specialInstructions),
        darkMode: typeof b.darkMode === "boolean" ? b.darkMode : null,
    };
}

// Saves the setup form's current values as the new local default, for next
// time — chat-ui-defaults.config.json is gitignored, so this never gets
// committed on the user's behalf.
app.post("/config/defaults", async (req, res) => {
    const parsed = parseDefaultsPayload(req.body);
    if ("error" in parsed) {
        res.status(400).json({ error: parsed.error });
        return;
    }
    await saveChatUiDefaultsFile(parsed);
    res.json({ ok: true });
})

// "Reset defaults" — wipes chat-ui-defaults.config.json so the setup form
// falls back to .env / built-in defaults again.
app.delete("/config/defaults", async (_req, res) => {
    await resetChatUiDefaultsFile();
    res.json({ ok: true });
})

const server = http.createServer(app);
const wss = new WebSocketServer({server, path: "/ws"})

// Tracked so Ctrl+C can dispose every live session, not just crash out from
// under them.
const activeAgents = new Set<AgentSession>();

async function warnIfTargetAppUrlMissing() {
    if ((await resolveEffectiveDefaults()).targetAppUrl) return;
    console.warn(
        "Warning: no target app URL is set — not in a saved chat-ui-defaults.config.json, " +
        "nor NL_WEBT_TARGET_APP_URL in .env. Sessions will need it entered in the frontend instead."
    );
}

function collidesWithServerPort(targetAppUrl: string): boolean {
    try {
        const url = new URL(targetAppUrl);
        const targetPort = Number(url.port || (url.protocol === "https:" ? "443" : "80"));
        return targetPort === SERVER_PORT;
    } catch {
        return false;
    }
}

async function warnIfPortsCollide() {
    const targetAppUrl = (await resolveEffectiveDefaults()).targetAppUrl;
    if (targetAppUrl && collidesWithServerPort(targetAppUrl)) {
        console.warn(
            `Warning: NL_WEBT_SERVER_PORT (${SERVER_PORT}) is the same as the default target app ` +
            `URL's port (${targetAppUrl}). The chat server and the app under test must run on ` +
            "different ports — update NL_WEBT_SERVER_PORT in .env, or change the saved/session URL."
        );
    }
}

// Run at "Load Configs to Chat" time, before the agent (and the Claude CLI subprocess
// it spawns) ever starts. Catches a bad path or an OS-level permission
// problem (e.g. macOS's per-folder Files & Folders privacy gate) immediately
// with an actionable message — instead of leaving the session to hang
// later on a directory-access decision nothing in this app can answer (see
// additionalDirectories above).
async function checkFilesystemPermissions(sourceDirectory: string | undefined): Promise<string | null> {
    if (sourceDirectory) {
        try {
            const stat = await fs.stat(sourceDirectory);
            if (!stat.isDirectory()) {
                return `"${sourceDirectory}" is not a directory.`;
            }
            await fs.access(sourceDirectory, fsConstants.R_OK);
        } catch (e) {
            const code = (e as NodeJS.ErrnoException).code;
            if (code === "ENOENT") {
                return `The source directory "${sourceDirectory}" does not exist. Check the path and try again.`;
            }
            if (code === "EACCES" || code === "EPERM") {
                return (
                    `This app doesn't have permission to read "${sourceDirectory}". On macOS, grant access ` +
                    "under System Settings → Privacy & Security → Files and Folders for the terminal (or IDE) " +
                    "running this server, then press Load Configs to Chat again."
                );
            }
            return `Could not access "${sourceDirectory}": ${(e as Error).message}`;
        }
    }

    // Also confirm the fixed generated-tests output directory is writable —
    // a permission problem here would otherwise only surface deep into a
    // session, the first time write_test_file runs.
    try {
        await fs.mkdir(OUTPUT_DIR, { recursive: true });
        await fs.access(OUTPUT_DIR, fsConstants.W_OK);
    } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "EACCES" || code === "EPERM") {
            return (
                `This app doesn't have permission to write to "${OUTPUT_DIR}" (where generated tests go). ` +
                "Check its ownership/permissions, or grant access on macOS under System Settings → Privacy " +
                "& Security → Files and Folders, then press Load Configs to Chat again."
            );
        }
        return `Could not create/access the output directory "${OUTPUT_DIR}": ${(e as Error).message}`;
    }

    return null;
}

wss.on("connection", (ws: WebSocket)=> {
    let agent: AgentSession | null = null;
    ws.on("message", async(raw)=>{
        const m = JSON.parse(raw.toString())
        if(m.type === "init"){
            // Saved chat-ui-defaults.config.json, layered over .env — resolved
            // fresh here so a "Save as default" from a moment ago is already
            // in effect, with no server restart needed.
            const defaults = await resolveEffectiveDefaults();

            // Like specialInstructions/sourceDirectory, this trusts whatever's
            // actually in the field and does NOT fall back to a saved/.env
            // default when it's blank. The UI already pre-fills this field
            // with that default on page load (so the normal "just hit Load
            // Configs to Chat" flow is unaffected either way) — an empty
            // field here specifically means the user cleared it, and should
            // be treated as "nothing provided", not silently backed by
            // whatever happens to be saved on disk.
            const rawOverride = typeof m.targetAppUrl === "string" ? m.targetAppUrl.trim() : "";
            let targetAppUrl: string | undefined;
            if (rawOverride.length > 0) {
                targetAppUrl = parseTargetAppUrl(rawOverride);
                if (!targetAppUrl) {
                    ws.send(JSON.stringify({
                        type: "error",
                        message: `"${rawOverride}" is not a valid address. Enter anything you'd ` +
                            "type into a browser to reach the app — e.g. localhost:5173, " +
                            "192.168.1.10:8080, or https://staging.example.com.",
                    }))
                    return;
                }
            }

            if (!targetAppUrl) {
                ws.send(JSON.stringify({
                    type: "error",
                    message: "No target app URL provided. Enter one in the field above, then try again.",
                }))
                return;
            }

            if (collidesWithServerPort(targetAppUrl)) {
                ws.send(JSON.stringify({
                    type: "error",
                    message: `The target app URL (${targetAppUrl}) uses the same port as this ` +
                        `chat server (${SERVER_PORT}). Point it at the app under test, not this server.`,
                }))
                return;
            }

            // Which backend drives this session — same override-or-default pattern.
            const rawAiRunner = typeof m.aiRunner === "string" ? m.aiRunner.trim().toLowerCase() : "";
            const isAiRunnerOverride = rawAiRunner.length > 0;
            if (isAiRunnerOverride && !isValidAiRunner(rawAiRunner)) {
                ws.send(JSON.stringify({
                    type: "error",
                    message: `"${rawAiRunner}" is not a valid AI runner. Use one of: ${AI_RUNNERS.join(", ")}.`,
                }))
                return;
            }
            const aiRunner = isAiRunnerOverride ? rawAiRunner : defaults.aiRunner;

            // Same override-or-default pattern as targetAppUrl above. Only
            // relevant when aiRunner is "claude" — parsed either way since
            // it's cheap, and it keeps this section's shape uniform.
            const rawModel = typeof m.model === "string" ? m.model.trim() : "";
            const isModelOverride = rawModel.length > 0;
            const model = isModelOverride ? rawModel : defaults.model;

            const rawEffort = typeof m.effort === "string" ? m.effort.trim().toLowerCase() : "";
            const isEffortOverride = rawEffort.length > 0;
            if (isEffortOverride && !isValidEffort(rawEffort)) {
                ws.send(JSON.stringify({
                    type: "error",
                    message: `"${rawEffort}" is not a valid effort level. Use one of: ` +
                        `${EFFORT_LEVELS.join(", ")}, or leave it blank to use the default.`,
                }))
                return;
            }
            const effort = isEffortOverride ? rawEffort : defaults.effort;

            // Ollama has no effort knob — model choice alone is the quality/
            // speed trade-off. Only relevant when aiRunner is "ollama".
            const rawOllamaModel = typeof m.ollamaModel === "string" ? m.ollamaModel.trim() : "";
            const isOllamaModelOverride = rawOllamaModel.length > 0;
            const ollamaModel = isOllamaModelOverride ? rawOllamaModel : defaults.ollamaModel;

            // Same override-or-default pattern, for the optional vision-model
            // fallback tool. Only relevant when aiRunner is "ollama".
            const rawOllamaVisionMode = typeof m.ollamaVisionMode === "string" ? m.ollamaVisionMode.trim().toLowerCase() : "";
            const isOllamaVisionModeOverride = rawOllamaVisionMode.length > 0;
            if (isOllamaVisionModeOverride && !isValidOllamaVisionMode(rawOllamaVisionMode)) {
                ws.send(JSON.stringify({
                    type: "error",
                    message: `"${rawOllamaVisionMode}" is not a valid vision mode. Use one of: ${OLLAMA_VISION_MODES.join(", ")}.`,
                }))
                return;
            }
            const ollamaVisionMode = isOllamaVisionModeOverride ? rawOllamaVisionMode : defaults.ollamaVisionMode;

            const rawOllamaVisionModel = typeof m.ollamaVisionModel === "string" ? m.ollamaVisionModel.trim() : "";
            const isOllamaVisionModelOverride = rawOllamaVisionModel.length > 0;
            const ollamaVisionModel = isOllamaVisionModelOverride ? rawOllamaVisionModel : defaults.ollamaVisionModel;

            // Like specialInstructions above, this does NOT fall back to the
            // saved default when blank — the UI already pre-fills this field
            // with that default on page load, so an empty field here means
            // the user explicitly cleared it, and granting filesystem access
            // to some other, previously-saved directory behind their back
            // would be far worse than just skipping the source read.
            const rawSourceDirectory = typeof m.sourceDirectory === "string" ? m.sourceDirectory.trim() : "";
            const sourceDirectory = rawSourceDirectory.length > 0
                ? path.resolve(process.cwd(), rawSourceDirectory)
                : undefined;

            // Free-form notes for app-specific quirks (e.g. a consent dialog to
            // dismiss first, or test credentials). Unlike the fields above,
            // this does NOT fall back to the saved default when blank: the UI
            // already pre-fills the textarea with that default on page load
            // (see applyConfig client-side), so if it's still empty here the
            // user explicitly cleared it — respect that as "no instructions
            // this session" instead of silently reinstating the old saved text.
            const rawSpecialInstructions = typeof m.specialInstructions === "string" ? m.specialInstructions.trim() : "";
            const specialInstructions = rawSpecialInstructions.length > 0 ? rawSpecialInstructions : undefined;

            // Special instructions often name a real directory (test
            // conventions, another repo's e2e suite, etc.) the agent has no
            // way to read otherwise, since only sourceDirectory is ever
            // granted filesystem access — surface any that turn out to be
            // missing/unreadable now, and grant the rest, instead of the
            // agent only discovering this mid-conversation.
            const { accessibleDirectories: specialInstructionsDirectories, inaccessible: inaccessiblePaths } =
                await resolvePathReferences(specialInstructions);

            // Only run_test_file's verification run is ever headless-forced;
            // this only controls the browser the agent explores the app with.
            const headless = typeof m.headless === "boolean" ? m.headless : defaults.headless;

            // Unchecking forces full autonomy: the agent must assume an answer
            // and document it instead of pausing to ask in chat.
            const allowQuestions = typeof m.allowQuestions === "boolean" ? m.allowQuestions : defaults.allowQuestions;

            const permissionError = await checkFilesystemPermissions(sourceDirectory);
            if (permissionError) {
                ws.send(JSON.stringify({ type: "error", message: permissionError }));
                return;
            }

            // A stray second "init" on the same socket would otherwise leak the
            // previous agent's SDK subprocess and Playwright browser.
            if (agent) {
                activeAgents.delete(agent);
                agent.dispose();
                agent = null;
            }
            const onEvent = (event: unknown) => {
                if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
            };
            agent = aiRunner === "ollama"
                ? new TestsAuthorAgent_ollama(
                    onEvent, targetAppUrl, sourceDirectory, specialInstructionsDirectories,
                    specialInstructions, allowQuestions, ollamaModel, headless,
                    ollamaVisionMode, ollamaVisionModel
                )
                : new TestsAuthorAgent_claude(
                    onEvent, targetAppUrl, sourceDirectory, specialInstructionsDirectories,
                    specialInstructions, allowQuestions, model, effort, headless
                );
            activeAgents.add(agent);
            await agent.start()
            ws.send(JSON.stringify({
                type: "ready",
                targetAppUrl,
                targetAppUrlSource: "provided",
                sourceDirectory: sourceDirectory ?? null,
                sourceDirectorySource: sourceDirectory ? "provided" : "none",
                aiRunner,
                aiRunnerSource: isAiRunnerOverride ? "override" : "default",
                model,
                modelSource: isModelOverride ? "override" : "default",
                effort,
                effortSource: isEffortOverride ? "override" : "default",
                ollamaModel,
                ollamaModelSource: isOllamaModelOverride ? "override" : "default",
                ollamaVisionMode,
                ollamaVisionModeSource: isOllamaVisionModeOverride ? "override" : "default",
                ollamaVisionModel,
                ollamaVisionModelSource: isOllamaVisionModelOverride ? "override" : "default",
                headless,
                allowQuestions,
                outputPath: OUTPUT_PATH,
                pathWarnings: inaccessiblePaths.map(
                    (p) => `Special instructions mention "${p.path}", but it ${p.reason} — the agent won't be able to read it.`
                ),
            }))
            // Just a seed turn so the agent introduces itself — not a scenario, and worded to
            // read unambiguously as one: an eager local model otherwise sometimes starts
            // exploring the target app right off this message alone (see the Workflow-gating
            // note in agents/tests-author.md and the agentLoopNote in testsAuthorAgent_ollama.ts).
            agent.send(
                "The session just connected. No testing scenario has been given yet — greet the " +
                    "user briefly and ask what they'd like you to test. Do not explore the app or " +
                    "call any tool in response to this message."
            )
            return;
        }
        if (m.type === "message" && agent){
            agent.send(m.text)
        }
        if (m.type === "stop" && agent) {
            // Disposing tears down the SDK session and the exploration browser.
            // There's no resume — the user re-enters settings and presses
            // Load Configs to Chat to start a fresh session, per the "stop to edit and restart" UX.
            activeAgents.delete(agent);
            agent.dispose();
            agent = null;
            ws.send(JSON.stringify({ type: "stopped" }));
        }
    })
    ws.on("close", ()=> {
        if (agent) activeAgents.delete(agent);
        agent?.dispose();
        agent = null;
    })
})

void warnIfTargetAppUrlMissing();
void warnIfPortsCollide();

// Without this, Ctrl+C relies on the Claude SDK/Playwright's own signal
// cleanup to let the process exit — fine for a fresh session, but a browser
// or CLI subprocess left idle for hours can take far longer than usual to
// tear down (or never respond at all), so `tsx watch` ends up force-killing
// the whole thing 5s later anyway. Disposing sessions ourselves and exiting
// on a short fixed timer means Ctrl+C is always fast, whatever state those
// subprocesses are in.
let shuttingDown = false;
function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\nReceived ${signal}, disposing ${activeAgents.size} active session(s) and exiting...`);
    for (const agent of activeAgents) agent.dispose();
    setTimeout(() => process.exit(0), 300);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

server.listen(SERVER_PORT, ()=>{
      console.log(`Chat test-authoring tool running at http://localhost:${SERVER_PORT}`);
})
