import { $ } from "zx";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type Finding,
  runReview,
  type StartRef,
  startRef,
  type StopRef,
  stopRef,
} from "./code-review-lib.ts";

// Integration tests: a real git repo on disk, reviewed by runReview, which shells out to
// the real intents CLI (INTENTS_CLI is set in vitest.config.ts).

const noThread = (async () => {
  throw new Error("no instruction files exist, so no review thread should spawn");
}) as never;

let repo: string;
let logs: string[];

function write(rel: string, content: string) {
  const abs = path.join(repo, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

async function commit(message: string): Promise<string> {
  await $`git -C ${repo} add -A`;
  await $`git -C ${repo} commit -q -m ${message}`;
  return (await $`git -C ${repo} rev-parse HEAD`).stdout.trim();
}

const ALPHA_DOC = (text: string) =>
  `# Design\n\n<!-- intent:def:alpha -->\n\n${text}\n\n<!-- intent:def-end:alpha -->\n`;
const A_TS = (value: number) =>
  `export const before = 0;\n// intent:begin:alpha\nexport const alpha = ${value};\n// intent:end:alpha\nexport const after = 0;\n`;
const BETA_TS = (value: number) =>
  `// intent:def:beta\n// Beta is a whole-file intent.\n// intent:def-end:beta\n// intent:file:beta\nexport const beta = ${value};\n`;
const DOOMED_TS = `// intent:def:doomed\n// Going away.\n// intent:def-end:doomed\n// intent:begin:doomed\nexport const doomed = 1;\n// intent:end:doomed\n`;

async function review(start: StartRef, stop?: StopRef): Promise<Finding[]> {
  const results = await runReview({
    params: { start, stop, repo },
    thread: noThread,
    log: (m: string) => logs.push(m),
  });
  return results.find((r) => r.instruction === "intents")?.findings ?? [];
}

function findingFor(findings: Finding[], id: string): Finding {
  const f = findings.find((f) => f.comment.startsWith(`intent ${id} `));
  if (!f) throw new Error(`no finding for ${id}: ${JSON.stringify(findings)}`);
  return f;
}

// Run the discovery command embedded in a finding, as the addressing agent would.
async function runEmbeddedCommand(finding: Finding): Promise<string> {
  const cmd = /`([^`]+)`/.exec(finding.comment)?.[1];
  if (!cmd) throw new Error(`no command in finding: ${finding.comment}`);
  return (await $`${cmd.split(" ")}`).stdout;
}

let base: StartRef;

beforeEach(async () => {
  repo = mkdtempSync(path.join(tmpdir(), "intents-review-"));
  logs = [];
  await $`git -C ${repo} init -q -b main`;
  await $`git -C ${repo} config user.email t@t`;
  await $`git -C ${repo} config user.name t`;
  write("docs/design.md", ALPHA_DOC("Alpha is one."));
  write("src/a.ts", A_TS(1));
  write("src/beta.ts", BETA_TS(1));
  write("src/doomed.ts", DOOMED_TS);
  base = startRef(await commit("init"));
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("runReview intent findings (working tree)", () => {
  it("reports a scope change and a command that shows its hunk", async () => {
    write("src/a.ts", A_TS(2));
    const findings = await review(base);
    expect(findings).toHaveLength(1);
    const alpha = findingFor(findings, "alpha");
    expect(alpha.file).toBe("docs/design.md");
    expect(alpha.line).toBe(3);
    expect(alpha.comment).toContain("scope changed");
    expect(alpha.comment).not.toContain("definition changed");
    expect(alpha.comment).toContain(`--base ${base} --id alpha`);
    expect(alpha.comment).not.toContain("--head");

    const out = await runEmbeddedCommand(alpha);
    expect(out).toContain("--- scope src/a.ts:2-4 ---");
    expect(out).toContain("-export const alpha = 1;");
    expect(out).toContain("+export const alpha = 2;");
  });

  it("reports a definition text change", async () => {
    write("docs/design.md", ALPHA_DOC("Alpha is two."));
    const alpha = findingFor(await review(base), "alpha");
    expect(alpha.comment).toContain("definition changed");
    expect(alpha.comment).not.toContain("scope changed");
    const out = await runEmbeddedCommand(alpha);
    expect(out).toContain("--- definition docs/design.md:3-7 ---");
    expect(out).toContain("+Alpha is two.");
  });

  it("ignores changes outside every scope", async () => {
    write("src/a.ts", A_TS(1).replace("after = 0", "after = 9"));
    expect(await review(base)).toEqual([]);
    expect(logs.some((l) => l.includes("Intents: 0 changed"))).toBe(true);
  });

  it("reports a whole-file scope change", async () => {
    write("src/beta.ts", BETA_TS(2));
    const beta = findingFor(await review(base), "beta");
    expect(beta.comment).toContain("scope changed");
    const out = await runEmbeddedCommand(beta);
    expect(out).toContain("--- scope src/beta.ts (whole file) ---");
    expect(out).toContain("+export const beta = 2;");
  });

  it("reports a new intent in an untracked file, printing it in full", async () => {
    write(
      "src/gamma.ts",
      "// intent:def:gamma\n// Gamma.\n// intent:def-end:gamma\n// intent:file:gamma\nexport const gamma = 1;\n",
    );
    const gamma = findingFor(await review(base), "gamma");
    expect(gamma.comment).toMatch(/\(new, definition changed \[new file\], scope changed\)/);
    const out = await runEmbeddedCommand(gamma);
    expect(out).toContain("+export const gamma = 1;");
  });

  it("reports removed intents and lint errors", async () => {
    rmSync(path.join(repo, "src/doomed.ts"));
    write("src/a.ts", A_TS(1).replace("// intent:end:alpha\n", ""));
    const findings = await review(base);
    const removed = findings.find((f) => f.comment.includes("doomed"));
    expect(removed?.severity).toBe("warning");
    const lint = findings.find((f) => f.comment.startsWith("intents lint:"));
    expect(lint).toMatchObject({ file: "src/a.ts", severity: "blocker" });
  });
});

describe("runReview intent findings (start..stop)", () => {
  it("reviews only the committed range, ignoring the working tree", async () => {
    write("src/a.ts", A_TS(2));
    const stop = stopRef(await commit("change alpha"));
    // Uncommitted noise that must not leak into a start..stop review.
    write("src/beta.ts", BETA_TS(2));
    write("src/gamma.ts", "// intent:begin:nope\n");

    const findings = await review(base, stop);
    expect(findings).toHaveLength(1);
    const alpha = findingFor(findings, "alpha");
    expect(alpha.comment).toContain(`--base ${base} --head ${stop} --id alpha`);
    const out = await runEmbeddedCommand(alpha);
    expect(out).toContain(`head: ${stop}`);
    expect(out).toContain("+export const alpha = 2;");
  });

  it("uses line numbers from the stop revision", async () => {
    write("src/a.ts", `// pad\n// pad\n${A_TS(2)}`);
    const stop = stopRef(await commit("shift alpha"));
    write("src/a.ts", A_TS(1));
    const out = await runEmbeddedCommand(findingFor(await review(base, stop), "alpha"));
    expect(out).toContain("--- scope src/a.ts:4-6 ---");
  });

  it("finds nothing for a range with no intent changes", async () => {
    write("README.md", "hi\n");
    const stop = stopRef(await commit("readme"));
    write("src/a.ts", A_TS(2));
    expect(await review(base, stop)).toEqual([]);
  });
});

describe("intents CLI --head", () => {
  const cli = () => process.env.INTENTS_CLI!;

  it("lints a revision regardless of a broken working tree", async () => {
    write("src/a.ts", A_TS(1).replace("// intent:end:alpha\n", ""));
    expect((await $`${cli()} lint ${repo}`.nothrow()).exitCode).toBe(1);
    expect((await $`${cli()} lint ${repo} --head HEAD`.nothrow()).exitCode).toBe(0);
  });

  it("errors on an unknown --id", async () => {
    const r = await $`${cli()} diff ${repo} --base HEAD --id nope`.nothrow();
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("no intent with id nope");
  });
});

describe("missing intents CLI", () => {
  it("skips intent review with a log", async () => {
    const saved = process.env.INTENTS_CLI;
    process.env.INTENTS_CLI = path.join(repo, "missing.ts");
    try {
      write("src/a.ts", A_TS(2));
      expect(await review(base)).toEqual([]);
      expect(logs.some((l) => l.includes("Intents CLI not found"))).toBe(true);
    } finally {
      process.env.INTENTS_CLI = saved;
    }
  });
});
