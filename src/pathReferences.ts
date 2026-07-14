import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";

// A user's free-text specialInstructions can name a real directory (e.g.
// "check /Users/me/project/e2e for conventions") that the agent has no way
// to read, since only sourceDirectory is ever granted to the Claude CLI
// subprocess via additionalDirectories — the model then only discovers this
// mid-conversation, when it actually tries to use it. Scanning for and
// pre-granting any such path closes that gap; anything that turns out not
// to exist or not be readable is reported back so it can be surfaced at
// Load Configs to Chat time instead of buried deep in a transcript.
//
// Only matches paths under recognizable filesystem roots, not bare "/foo"
// tokens — special instructions mentioning an app route like "/signup" or
// "/api/users" would otherwise false-positive as a filesystem path.
const FILESYSTEM_ROOT_PREFIXES = ["/Users/", "/home/", "/tmp/", "/var/", "/opt/", "/srv/", "/mnt/"];
const PATH_TOKEN_PATTERN = /\/[^\s"'`,;()]+/g;

export interface PathReference {
  path: string;
  reason: string;
}

export interface ResolvedPathReferences {
  // Existing, readable directories to grant the agent access to (a file
  // reference resolves to its containing directory, since
  // additionalDirectories grants directories, not individual files).
  accessibleDirectories: string[];
  // Path-like references that looked like real filesystem paths but
  // couldn't be granted, with a human-readable reason.
  inaccessible: PathReference[];
}

function looksLikeFilesystemPath(candidate: string): boolean {
  return FILESYSTEM_ROOT_PREFIXES.some((prefix) => candidate.startsWith(prefix));
}

export async function resolvePathReferences(text: string | undefined): Promise<ResolvedPathReferences> {
  const accessibleDirectories: string[] = [];
  const inaccessible: PathReference[] = [];
  if (!text) return { accessibleDirectories, inaccessible };

  // Strip trailing sentence punctuation a regex match can't tell apart from
  // the path itself (e.g. "...cypress." at the end of a sentence) — real
  // paths essentially never end in these characters.
  const rawCandidates = (text.match(PATH_TOKEN_PATTERN) ?? []).map((m) => m.replace(/[.,;:!?]+$/, ""));
  const candidates = [...new Set(rawCandidates)].filter(looksLikeFilesystemPath);
  for (const candidate of candidates) {
    try {
      const stat = await fs.stat(candidate);
      const dir = stat.isDirectory() ? candidate : path.dirname(candidate);
      await fs.access(dir, fsConstants.R_OK);
      accessibleDirectories.push(dir);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        inaccessible.push({ path: candidate, reason: "does not exist" });
      } else if (code === "EACCES" || code === "EPERM") {
        inaccessible.push({ path: candidate, reason: "no read permission" });
      }
      // Any other error (e.g. ELOOP) is left unreported — not worth
      // blocking or warning about an edge case this unlikely.
    }
  }
  return { accessibleDirectories, inaccessible };
}
