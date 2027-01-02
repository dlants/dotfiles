import { $ } from "zx";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";

export type { LogFn, ThreadFn } from "./magenta-sdk/index.ts";
import type { LogFn, ThreadFn } from "./magenta-sdk/index.ts";

/** Git revision the review diffs from (the "before" side). */
export type StartRef = string & { readonly __brand: "StartRef" };
/** Git revision the review diffs to (the "after" side). Absent means the working tree. */
export type StopRef = string & { readonly __brand: "StopRef" };
export const startRef = (rev: string) => rev as StartRef;
export const stopRef = (rev: string) => rev as StopRef;

export type CodeReviewParams = {
  start: StartRef;
  /** Omit to review up to the working tree, including uncommitted and untracked files. */
  stop?: StopRef;
  /**
   * Absolute path to the git repository to review. Required: the forked script
   * process's cwd is magenta's own install directory, not the project you have
   * open, so it cannot be inferred reliably.
   */
  repo: string;
};

export type Finding = {
  file: string;
  line?: number;
  severity?: string;
  comment: string;
};

export type InstructionFile = {
  /** Path relative to the repo root, used as a stable label. */
  name: string;
  /** Full instruction prose (frontmatter stripped). */
  body: string;
};

export const CODE_REVIEW_PARAM_SCHEMA = {
  type: "object",
  properties: {
    start: {
      type: "string",
      description: "Git identifier (commit/branch/tag) to diff from.",
    },
    stop: {
      type: "string",
      description:
        "Optional ending git identifier. If omitted, diffs <start> against the working tree, including untracked files.",
    },
    repo: {
      type: "string",
      description: "Absolute path to the git repository to review.",
    },
  },
  required: ["start", "repo"],
} as const;

export const FINDINGS_YIELD_SCHEMA = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          file: { type: "string" },
          line: { type: "number" },
          severity: {
            type: "string",
            description: "e.g. blocker, warning, nit",
          },
          comment: { type: "string" },
        },
        required: ["file", "comment"],
      },
    },
  },
  required: ["findings"],
} as const;

async function git(repo: string, ...args: string[]): Promise<string> {
  const result = await $`git -C ${repo} ${args}`;
  return result.stdout;
}

/**
 * Compute the set of changed file paths for the requested range. With a `stop`
 * ref, this is a plain `start..stop` diff; without it, the diff runs from
 * `start` to the working tree and also folds in untracked files — matching the
 * Copilot code-review selection behavior.
 */
export async function getChangedPaths(
  repo: string,
  start: StartRef,
  stop?: StopRef,
): Promise<string[]> {
  const paths = new Set<string>();
  const add = (output: string) => {
    for (const line of output.split("\n").filter(Boolean)) {
      paths.add(line);
    }
  };
  if (stop) {
    add(await git(repo, "diff", "--name-only", `${start}..${stop}`));
  } else {
    add(await git(repo, "diff", "--name-only", start));
    add(await git(repo, "ls-files", "--others", "--exclude-standard"));
  }
  return [...paths].sort();
}

/** Split a frontmatter block into its parsed keys and the remaining body. */
export function parseFrontmatter(text: string): {
  meta: Record<string, string | string[]>;
  body: string;
} {
  if (!text.startsWith("---")) return { meta: {}, body: text };
  const parts = text.split(/^---\s*$/m);
  // parts[0] is "" (before first ---), parts[1] is the frontmatter, parts[2..] body.
  if (parts.length < 3) return { meta: {}, body: text };
  const meta: Record<string, string | string[]> = {};
  for (const raw of parts[1].split("\n")) {
    const line = raw.trim();
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    let value = m[2].trim();
    if (value.startsWith("[") && value.endsWith("]")) {
      meta[key] = value
        .slice(1, -1)
        .split(",")
        .map((s) => stripQuotes(s.trim()))
        .filter(Boolean);
    } else {
      meta[key] = stripQuotes(value);
    }
  }
  return { meta, body: parts.slice(2).join("---").replace(/^\n+/, "") };
}

function stripQuotes(s: string): string {
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    return s.slice(1, -1);
  }
  return s;
}

function normalizeGlobs(applyTo: string | string[] | undefined): string[] {
  if (applyTo === undefined) return [];
  // Split on top-level commas only, so brace alternations like `*.{ts,lua}`
  // stay intact for globToRegExp.
  const list = Array.isArray(applyTo)
    ? applyTo
    : applyTo.split(/,(?![^{]*\})/);
  return list.map((g) => g.trim()).filter(Boolean);
}

/** Convert a gitignore-style glob into an anchored RegExp. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        // ** — any number of path segments
        i++;
        if (glob[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else if (c === "{") {
      re += "(?:";
    } else if (c === "}") {
      re += ")";
    } else if (c === ",") {
      re += "|";
    } else if (".+^$()|[]\\".includes(c)) {
      re += `\\${c}`;
    } else {
      re += c;
    }
  }
  return new RegExp(`^${re}$`);
}

export function globsMatch(globs: string[], paths: string[]): boolean {
  const regexes = globs.map(globToRegExp);
  return paths.some((p) => regexes.some((r) => r.test(p)));
}

/**
 * Select the instruction files that apply to the changed paths. Path-scoped
 * files in `.github/instructions/*.instructions.md` are matched by their
 * `applyTo` globs; the repository-wide `.github/copilot-instructions.md` is
 * always included. Files marked `excludeAgent: code-review` are skipped.
 */
export function discoverApplicableInstructions(
  repo: string,
  changedFiles: string[],
): InstructionFile[] {
  const applicable: InstructionFile[] = [];

  const repoWide = path.join(repo, ".github", "copilot-instructions.md");
  if (existsSync(repoWide)) {
    const { meta, body } = parseFrontmatter(readFileSync(repoWide, "utf8"));
    if (meta.excludeAgent !== "code-review") {
      applicable.push({ name: ".github/copilot-instructions.md", body });
    }
  }

  const instructionsDir = path.join(repo, ".github", "instructions");
  if (existsSync(instructionsDir)) {
    const files = readdirSync(instructionsDir)
      .filter((f) => f.endsWith(".instructions.md"))
      .sort();
    for (const f of files) {
      const { meta, body } = parseFrontmatter(
        readFileSync(path.join(instructionsDir, f), "utf8"),
      );
      if (meta.excludeAgent === "code-review") continue;
      const globs = normalizeGlobs(meta.applyTo);
      if (globs.length === 0) continue;
      if (globsMatch(globs, changedFiles)) {
        applicable.push({ name: `.github/instructions/${f}`, body });
      }
    }
  }

  return applicable;
}

/** Build the per-instruction review prompt handed to a spawned thread. */
export function buildReviewPrompt(
  instruction: InstructionFile,
  params: CodeReviewParams,
): string {
  const diffCmd = params.stop
    ? `git diff ${params.start}..${params.stop}`
    : `git diff ${params.start}`;
  const repoLine = params.repo ? `\nRepository: ${params.repo}` : "";
  return [
    `You are reviewing a changeset strictly from the perspective of one instruction file: ${instruction.name}.`,
    repoLine,
    "",
    "Review the actual diff produced by:",
    `  ${diffCmd}`,
    params.stop
      ? ""
      : "  (also consider staged, unstaged, and untracked files)",
    "",
    "Apply ONLY the following guidelines. Do not restate them. Report concrete,",
    "actionable findings with file and line references. If nothing applies, return",
    "an empty findings list.",
    "",
    "--- BEGIN GUIDELINES ---",
    instruction.body.trim(),
    "--- END GUIDELINES ---",
    "",
    "When done, yield_to_parent with the structured findings.",
  ].join("\n");
}

// INTENTS_CLI overrides the installed skill path (tests point it at the in-repo script).
function intentsCli(): string {
  return (
    process.env.INTENTS_CLI ??
    path.join(os.homedir(), ".claude/skills/intents/scripts/intents.ts")
  );
}

type IntentRange = { start: number; end: number };
type IntentChanges = IntentRange[] | "new";
export type IntentReport = {
  id: string;
  isNew: boolean;
  def?: { file: string; range: IntentRange };
  defChanged: boolean;
  defChanges: IntentChanges;
  scopeChanged: boolean;
  scopes: { file: string; range?: IntentRange; changes: IntentChanges }[];
};
type IntentsDiff = {
  intents: IntentReport[];
  removed: string[];
  lintErrors: { file: string; line: number; message: string }[];
};

function formatChanges(changes: IntentChanges): string {
  if (changes === "new") return "new file";
  if (changes.length === 0) return "unchanged";
  return changes
    .map((r) => (r.start === r.end ? `${r.start}` : `${r.start}-${r.end}`))
    .join(", ");
}

function intentsRangeArgs(start: StartRef, stop: StopRef | undefined): string[] {
  return stop ? ["--base", start, "--head", stop] : ["--base", start];
}

function intentFinding(
  intent: IntentReport,
  repo: string,
  start: StartRef,
  stop: StopRef | undefined,
): Finding {
  const what = [
    intent.isNew && "new",
    intent.defChanged && `definition changed [${formatChanges(intent.defChanges)}]`,
    intent.scopeChanged && "scope changed",
  ]
    .filter(Boolean)
    .join(", ");
  return {
    file: intent.def?.file ?? "(missing definition)",
    line: intent.def?.range.start,
    comment:
      `intent ${intent.id} (${what}). See its definition, scopes, and the diff hunks touching them with ` +
      `\`${[intentsCli(), "diff", repo, ...intentsRangeArgs(start, stop), "--id", intent.id].join(" ")}\`. ` +
      "Verify the scoped code satisfies the current intent text, that all code relevant to the intent " +
      "(and nothing else) is inside its scope markers, and that any definition change was requested by the plan " +
      "rather than rewritten to match the code. Fix any mismatch; if none, no change is needed.",
  };
}

/**
 * Run the intents CLI over start..stop and turn each changed intent, lint
 * error, and removed intent into a finding for the address-review thread.
 */
export async function runIntentReview({
  repo,
  start,
  stop,
  log,
}: {
  repo: string;
  start: StartRef;
  stop: StopRef | undefined;
  log: LogFn;
}): Promise<{ instruction: string; findings: Finding[] }[]> {
  const cli = intentsCli();
  if (!existsSync(cli)) {
    log(`Intents CLI not found at ${cli}; skipping intent review.`);
    return [];
  }
  const out = await $`${cli} diff ${repo} ${intentsRangeArgs(start, stop)} --json`;
  const report = JSON.parse(out.stdout) as IntentsDiff;

  const changed = report.intents.filter((i) => i.defChanged || i.scopeChanged);
  const findings: Finding[] = [
    ...changed.map((i) => intentFinding(i, repo, start, stop)),
    ...report.lintErrors.map((e) => ({
      file: e.file,
      line: e.line,
      severity: "blocker",
      comment: `intents lint: ${e.message}`,
    })),
    ...report.removed.map((id) => ({
      file: "(repo)",
      severity: "warning",
      comment: `intent ${id} was removed in this stage; confirm this was intended by the plan.`,
    })),
  ];
  log(`Intents: ${changed.length} changed, ${report.removed.length} removed, ${report.lintErrors.length} lint error(s).`);
  return findings.length ? [{ instruction: "intents", findings }] : [];
}

/**
 * Orchestrate a code review: discover the applicable instruction files, spawn
 * one review thread per file (in parallel), and aggregate their findings.
 * Returns the findings grouped by instruction file.
 */
export async function runReview({
  params,
  thread,
  log,
}: {
  params: CodeReviewParams;
  thread: ThreadFn;
  log: LogFn;
}): Promise<{ instruction: string; findings: Finding[] }[]> {
  const repo = params.repo;

  const changed = await getChangedPaths(repo, params.start, params.stop);
  if (changed.length === 0) {
    log("No changed files found for the given range.");
    return [];
  }
  log(`Reviewing ${changed.length} changed file(s).`);
  const intentResults = await runIntentReview({
    repo,
    start: params.start,
    stop: params.stop,
    log,
  });
  const instructions = discoverApplicableInstructions(repo, changed);
  if (instructions.length === 0) {
    log("No applicable instruction files for the changeset.");
    return intentResults;
  }  log(
    `Spawning ${instructions.length} review thread(s): ${instructions
      .map((i) => i.name)
      .join(", ")}`,
  );

  const results = await Promise.all(
    instructions.map(async (instruction) => {
      const { findings } = await thread<{ findings: Finding[] }>(
        buildReviewPrompt(instruction, params),
        FINDINGS_YIELD_SCHEMA,
        { projectDir: repo },
      );
      log(`${instruction.name}: ${findings.length} finding(s).`);
      return { instruction: instruction.name, findings };
    }),
  );

  const all = [...results, ...intentResults];
  const total = all.reduce((n, r) => n + r.findings.length, 0);
  log(`Code review complete: ${total} finding(s) across all guidelines.`);
  return all;}
