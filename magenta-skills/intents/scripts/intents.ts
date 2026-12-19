#!/usr/bin/env node
// Dependency-free: node >= 23 strips types natively.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import * as path from "node:path";

type Kind = "def" | "def-end" | "begin" | "end" | "file";
type Marker = { kind: Kind; id: string; file: string; line: number };
type Range = { start: number; end: number };
type Scope = { file: string; range?: Range }; // no range = whole file
type Intent = { id: string; def?: { file: string; range: Range }; scopes: Scope[] };
type LintError = { file: string; line: number; message: string };

const MARKER_RE = /intent:(def-end|def|begin|end|file):([A-Za-z0-9_-]+)/g;
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GREP_PATTERN = "intent:(def|def-end|begin|end|file):";

const HELP = `intents.ts - lint intent markers and diff them against a base revision (intent:<kind>:<id>)

usage:
  intents.ts help
  intents.ts lint [dir] [--head <rev>] [--json]
  intents.ts diff [dir] [--base <rev>] [--head <rev>] [--id <id>] [--json]

dir     a git repo or any directory inside one (default: cwd). The whole repo is scanned
        (tracked and untracked, non-ignored files). Markers inside \`\`\` fences in markdown
        files are ignored, so docs can show examples.
--json  machine-readable output.
--head <rev>  read markers and diff against this revision instead of the working tree
              (then uncommitted and untracked files are ignored).

lint
  Prints "file:line: message" per error. Exits 1 if there are any errors, else 0. Checks:
  - IDs are kebab-case.
  - Every def has a def-end, and every begin has an end, with the same ID in the same file.
  - Each ID is defined exactly once, and every begin/file reference has a definition.
  - No markers inside a definition block.
  - No definition inside another intent's scope (its own scope is allowed).

diff
  Compares --head (default: the working tree, including uncommitted and untracked files)
  against --base.
  --base <rev>  default: merge-base of HEAD with origin/main, main, origin/master or master.
  Lists every intent, changed intents first:
  - its definition location, and the changed lines within it
  - each scope (line range or whole file), and the changed lines within it
  - tags: new (not defined at base), definition changed, scope changed, unchanged
  Also lists intents defined at base but no longer defined, and lint errors at the top.
  Changed lines are line numbers in --head. A pure deletion counts as a change at the
  line before it. Untracked files count as entirely new.
  --id <id>  report only this intent. Text output then also prints the diff hunks that
             touch its definition and each scope (whole new files are printed in full).`;

function usage(): never {
  console.error(HELP);
  process.exit(2);
}

function git(root: string, args: string[], okCodes: number[] = [0]): string {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  } catch (e) {
    const err = e as { status?: number; stdout?: string };
    if (err.status !== undefined && okCodes.includes(err.status)) return err.stdout ?? "";
    throw e;
  }
}

function repoRoot(dir: string): string {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8" }).trim();
}

// Lines inside ``` fences in markdown are examples, not markers.
function fencedLines(content: string): Set<number> {
  const fenced = new Set<number>();
  const lines = content.split("\n");
  let inFence = false;
  lines.forEach((text, i) => {
    const isFence = /^\s*(```|~~~)/.test(text);
    if (inFence || isFence) fenced.add(i + 1);
    if (isFence) inFence = !inFence;
  });
  return fenced;
}

function parseGrep(
  output: string,
  fileOf: (raw: string) => string,
  readContent: (file: string) => string,
): Marker[] {
  const markers: Marker[] = [];
  const fenceCache = new Map<string, Set<number>>();
  for (const row of output.split("\n")) {
    const m = /^(.*?):(\d+):(.*)$/.exec(row);
    if (!m) continue;
    const file = fileOf(m[1]);
    const line = Number(m[2]);
    if (file.endsWith(".md")) {
      if (!fenceCache.has(file)) fenceCache.set(file, fencedLines(readContent(file)));
      if (fenceCache.get(file)!.has(line)) continue;
    }
    for (const mm of m[3].matchAll(MARKER_RE)) {
      markers.push({ kind: mm[1] as Kind, id: mm[2], file, line });
    }
  }
  return markers;
}

function scanWorktree(root: string): Marker[] {
  const out = git(root, ["grep", "--untracked", "-n", "-I", "-E", GREP_PATTERN], [0, 1]);
  return parseGrep(out, (f) => f, (f) => readFileSync(path.join(root, f), "utf8"));
}
function scanRev(root: string, rev: string, pattern = GREP_PATTERN): Marker[] {
  const out = git(root, ["grep", "-n", "-I", "-E", pattern, rev], [0, 1]);
  const prefix = `${rev}:`;
  return parseGrep(
    out,
    (f) => (f.startsWith(prefix) ? f.slice(prefix.length) : f),
    (f) => git(root, ["show", `${rev}:${f}`]),
  );
}
// `head` undefined means the working tree (including uncommitted and untracked files).
function scan(root: string, head: string | undefined): Marker[] {
  return head ? scanRev(root, head) : scanWorktree(root);
}
function defIdsAt(root: string, rev: string): Set<string> {
  return new Set(scanRev(root, rev, "intent:def:").filter((m) => m.kind === "def").map((m) => m.id));
}

function build(markers: Marker[]): { intents: Map<string, Intent>; errors: LintError[] } {
  const errors: LintError[] = [];
  const err = (m: { file: string; line: number }, message: string) =>
    errors.push({ file: m.file, line: m.line, message });
  const intents = new Map<string, Intent>();
  const get = (id: string) => {
    let i = intents.get(id);
    if (!i) intents.set(id, (i = { id, scopes: [] }));
    return i;
  };

  const byFile = new Map<string, Marker[]>();
  for (const m of markers) {
    if (!ID_RE.test(m.id)) err(m, `invalid intent id "${m.id}" (use kebab-case)`);
    if (!byFile.has(m.file)) byFile.set(m.file, []);
    byFile.get(m.file)!.push(m);
  }

  const defStarts = new Map<string, Marker>();
  for (const [file, ms] of byFile) {
    ms.sort((a, b) => a.line - b.line);
    const openDefs = new Map<string, Marker>();
    const openRanges = new Map<string, Marker>();
    for (const m of ms) {
      const inDef = [...openDefs.keys()];
      if (m.kind !== "def-end" && inDef.length > 0) {
        err(m, `intent:${m.kind}:${m.id} inside definition of ${inDef.join(", ")}`);
      }
      switch (m.kind) {
        case "def": {
          const prev = defStarts.get(m.id);
          if (prev) err(m, `duplicate definition of ${m.id} (also ${prev.file}:${prev.line})`);
          else defStarts.set(m.id, m);
          openDefs.set(m.id, m);
          break;
        }
        case "def-end": {
          const start = openDefs.get(m.id);
          if (!start) {
            err(m, `intent:def-end:${m.id} without matching intent:def:${m.id}`);
            break;
          }
          openDefs.delete(m.id);
          if (defStarts.get(m.id) === start) {
            get(m.id).def = { file, range: { start: start.line, end: m.line } };
          }
          break;
        }
        case "begin":
          if (openRanges.has(m.id)) err(m, `intent:begin:${m.id} while a range for ${m.id} is already open`);
          else openRanges.set(m.id, m);
          break;
        case "end": {
          const start = openRanges.get(m.id);
          if (!start) {
            err(m, `intent:end:${m.id} without matching intent:begin:${m.id}`);
            break;
          }
          openRanges.delete(m.id);
          get(m.id).scopes.push({ file, range: { start: start.line, end: m.line } });
          break;
        }
        case "file":
          get(m.id).scopes.push({ file });
          break;
      }
    }
    for (const m of openDefs.values()) err(m, `intent:def:${m.id} without matching intent:def-end:${m.id}`);
    for (const m of openRanges.values()) err(m, `intent:begin:${m.id} without matching intent:end:${m.id}`);
  }

  for (const intent of intents.values()) {
    if (!intent.def && !defStarts.has(intent.id)) {
      for (const s of intent.scopes) {
        const line = s.range?.start ?? markers.find((m) => m.file === s.file && m.id === intent.id)!.line;
        err({ file: s.file, line }, `reference to undefined intent ${intent.id}`);
      }
    }
  }
  for (const m of defStarts.values()) get(m.id);

  // A definition may sit in its own scope (inline whole-file intents), but not in another intent's.
  for (const intent of intents.values()) {
    if (!intent.def) continue;
    const { file, range } = intent.def;
    for (const other of intents.values()) {
      if (other.id === intent.id) continue;
      for (const s of other.scopes) {
        if (s.file !== file) continue;
        if (!s.range || (s.range.start <= range.end && range.start <= s.range.end)) {
          err({ file, line: range.start }, `definition of ${intent.id} is inside the scope of ${other.id}`);
        }
      }
    }
  }

  errors.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return { intents, errors };
}

function defaultBase(root: string): string {
  for (const branch of ["origin/main", "main", "origin/master", "master"]) {
    try {
      return git(root, ["merge-base", "HEAD", branch]).trim();
    } catch {}
  }
  return "HEAD";
}

// Changed lines per file, in working-tree line numbers. A pure deletion is recorded as the
// line it follows (clamped to 1), so it counts as a change to the range around it.
function revRange(base: string, head: string | undefined): string[] {
  return head ? [base, head] : [base];
}
function changedLines(
  root: string,
  base: string,
  head: string | undefined,
): { changed: Map<string, number[]>; added: Set<string> } {
  const changed = new Map<string, number[]>();
  const diff = git(root, ["diff", "-U0", "--no-color", "--no-ext-diff", ...revRange(base, head), "--"]);
  let file: string | undefined;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      file = line === "+++ /dev/null" ? undefined : line.slice(6);
      continue;
    }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!h || !file) continue;
    const start = Number(h[1]);
    const count = h[2] === undefined ? 1 : Number(h[2]);
    const lines = changed.get(file) ?? [];
    if (count === 0) lines.push(Math.max(start, 1));
    else for (let i = start; i < start + count; i++) lines.push(i);
    changed.set(file, lines);
  }
  if (head) return { changed, added: new Set() };
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean);
  return { changed, added: new Set(untracked) };
}

function toRanges(lines: number[]): Range[] {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const ranges: Range[] = [];
  for (const l of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && l === last.end + 1) last.end = l;
    else ranges.push({ start: l, end: l });
  }
  return ranges;
}

// Diff hunks (with context) whose working-tree side overlaps `range` (or any hunk if no range).
function hunksWithin(
  root: string,
  base: string,
  head: string | undefined,
  file: string,
  range: Range | undefined,
  isNew: boolean,
): string {
  if (isNew) {
    const lines = readFileSync(path.join(root, file), "utf8").split("\n");
    const [start, end] = range ? [range.start, range.end] : [1, lines.length];
    return lines.slice(start - 1, end).map((l) => `+${l}`).join("\n");
  }
  const diff = git(root, ["diff", "--no-color", "--no-ext-diff", ...revRange(base, head), "--", file]);
  const hunks: string[] = [];
  let current: string[] | undefined;
  let keep = false;
  const flush = () => {
    if (current && keep) hunks.push(current.join("\n"));
  };
  for (const line of diff.split("\n")) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h) {
      flush();
      const start = Number(h[1]);
      const end = start + Math.max((h[2] === undefined ? 1 : Number(h[2])) - 1, 0);
      keep = !range || (start <= range.end && end >= range.start);
      current = [line];
    } else if (current) current.push(line);
  }
  flush();
  return hunks.join("\n");
}
function fmtRange(r: Range): string {
  return r.start === r.end ? `${r.start}` : `${r.start}-${r.end}`;
}

function changesWithin(
  changes: { changed: Map<string, number[]>; added: Set<string> },
  file: string,
  range: Range | undefined,
): Range[] | "new" {
  if (changes.added.has(file)) return "new";
  const lines = (changes.changed.get(file) ?? []).filter((l) => !range || (l >= range.start && l <= range.end));
  return toRanges(lines);
}

function diff(root: string, base: string, head: string | undefined, json: boolean, onlyId?: string) {
  const { intents, errors } = build(scan(root, head));
  const changes = changedLines(root, base, head);
  const baseIds = defIdsAt(root, base);

  const report = [...intents.values()]
    .filter((intent) => !onlyId || intent.id === onlyId)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((intent) => {
      const defChanges = intent.def ? changesWithin(changes, intent.def.file, intent.def.range) : [];
      const scopes = intent.scopes.map((s) => ({ ...s, changes: changesWithin(changes, s.file, s.range) }));
      const isChanged = (c: Range[] | "new") => c === "new" || c.length > 0;
      return {
        id: intent.id,
        isNew: !baseIds.has(intent.id),
        def: intent.def,
        defChanged: isChanged(defChanges),
        defChanges,
        scopeChanged: scopes.some((s) => isChanged(s.changes)),
        scopes,
      };
    });
  const removed = [...baseIds].filter((id) => !intents.has(id) && (!onlyId || id === onlyId)).sort();
  if (onlyId && report.length === 0 && removed.length === 0) {
    console.error(`no intent with id ${onlyId}`);
    process.exit(1);
  }

  if (json) {
    console.log(JSON.stringify({ root, base, head: head ?? null, intents: report, removed, lintErrors: errors }, null, 2));
    return;
  }

  console.log(`base: ${base}  head: ${head ?? "(working tree)"}`);
  for (const e of errors) console.log(`lint: ${e.file}:${e.line}: ${e.message}`);
  const fmtChanges = (c: Range[] | "new") => (c === "new" ? "new file" : c.map(fmtRange).join(", "));
  const ordered = [...report.filter((r) => r.defChanged || r.scopeChanged), ...report.filter((r) => !r.defChanged && !r.scopeChanged)];
  for (const r of ordered) {
    const tags = [r.isNew && "new", r.defChanged && "definition changed", r.scopeChanged && "scope changed"].filter(Boolean);
    console.log(`\n${r.id}${tags.length ? `  [${tags.join(", ")}]` : "  [unchanged]"}`);
    if (r.def) {
      const where = `${r.def.file}:${fmtRange(r.def.range)}`;
      console.log(`  def: ${where}${r.defChanged ? `  changed: ${fmtChanges(r.defChanges)}` : ""}`);
    } else console.log("  def: (missing)");
    for (const s of r.scopes) {
      const where = s.range ? `${s.file}:${fmtRange(s.range)}` : `${s.file} (whole file)`;
      const changed = s.changes === "new" || s.changes.length > 0;
      console.log(`  scope: ${where}${changed ? `  changed: ${fmtChanges(s.changes)}` : ""}`);
    }
    if (onlyId) {
      const sections = [
        ...(r.def && r.defChanged ? [{ label: `definition ${r.def.file}:${fmtRange(r.def.range)}`, file: r.def.file, range: r.def.range as Range | undefined, isNew: r.defChanges === "new" }] : []),
        ...r.scopes
          .filter((s) => s.changes === "new" || s.changes.length > 0)
          .map((s) => ({ label: `scope ${s.range ? `${s.file}:${fmtRange(s.range)}` : `${s.file} (whole file)`}`, file: s.file, range: s.range, isNew: s.changes === "new" })),
      ];
      for (const sec of sections) {
        console.log(`\n--- ${sec.label} ---`);
        console.log(hunksWithin(root, base, head, sec.file, sec.range, sec.isNew));
      }
    }
  }
  if (removed.length) console.log(`\nremoved since base: ${removed.join(", ")}`);
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args.shift();
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    return;
  }
  let dir = process.cwd();
  let base: string | undefined;
  let head: string | undefined;
  let json = false;
  let id: string | undefined;
  while (args.length) {
    const a = args.shift()!;
    if (a === "--base") base = args.shift() ?? usage();
    else if (a === "--head") head = args.shift() ?? usage();
    else if (a === "--json") json = true;
    else if (a === "--id") id = args.shift() ?? usage();
    else if (a.startsWith("-")) usage();
    else dir = path.resolve(a);
  }
  const root = repoRoot(dir);

  if (cmd === "lint") {
    const { errors } = build(scan(root, head));
    if (json) console.log(JSON.stringify(errors, null, 2));
    else for (const e of errors) console.log(`${e.file}:${e.line}: ${e.message}`);
    process.exit(errors.length ? 1 : 0);
  } else if (cmd === "diff") {
    diff(root, base ?? defaultBase(root), head, json, id);
  } else usage();
}

main();
