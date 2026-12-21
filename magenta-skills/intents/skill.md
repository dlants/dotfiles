---
name: intents
description: Humans understand natural-language explanations of the intent of the code. The intent system links these to agent-generated code. Use this skill when you see `intent:` markers in code or markdown, when writing or modifying code inside an intent's scope, when asked to add/update intents, or when reviewing whether code still matches its intents.
---

# Intents

We translate human comprehension into natural language, and the AI infers code from it. This resembles compilation: for well-constrained leaf code, we increasingly trust the "compiler" (the AI) and stop reading its output closely.

The goal is a system that keeps two layers distinct and mechanically linked:

- Comprehension layer: natural-language specs and decisions, authored or endorsed by a human, reviewed as the source of truth.
- Inference layer: code generated from the specs, traceable back to the spec (and transcript) that produced it, reviewed at a level that matches the trust placed in it.

The main problem is intent signaling: what we want, and which code it governs.

## Syntax

Every marker has the form `intent:<kind>:<id>` and sits in a comment (any comment style: `//`, `#`, `--`, `<!-- -->`). IDs are kebab-case and unique across the repo.

Five kinds, plus references (below). Definitions and scope are separate:

- `intent:def:<id>` … `intent:def-end:<id>`: defines the intent. The intent text is exactly the lines between the two markers. Same form in code comments and markdown.
- `intent:begin:<id>` … `intent:end:<id>`: applies the intent to a range of a file.
- `intent:file:<id>`: applies the intent to the whole file. Put it at the top of the file, one line per intent.

Any file can be in an intent's scope, including markdown.

### References

`intent:<id>` (no kind) refers to an intent without defining or scoping anything. Use it whenever you mention an intent, in code comments, markdown, commit messages, PR descriptions, and replies to the user (e.g. "this keeps intent:retry-backoff intact"). Editors and greps resolve the reference to the definition and the other markers, so always write the full `intent:<id>` form instead of the bare ID or a paraphrase. A reference does not put any code in scope.

### Inline intent (local to one place)

A definition block followed directly by a scope marker:

```ts
// intent:def:retry-backoff
// Retries use exponential backoff capped at 30s because ...
// intent:def-end:retry-backoff
// intent:begin:retry-backoff
...code...
// intent:end:retry-backoff
```

For a whole-file inline intent, put the definition block at the top of the file followed by `intent:file:<id>`.

### Markdown intent (spans several locations)

When an intent governs multiple files or ranges, define it in a markdown file colocated with the code it governs (a module's README, an `intents.md` next to the code, a design doc). There is no dedicated intents directory. Use HTML comments so markers don't render:

```markdown
## Retry backoff

<!-- intent:def:retry-backoff -->

Retries use exponential backoff capped at 30s because ...

<!-- intent:def-end:retry-backoff -->
```

Then mark each governed location with `intent:begin`/`intent:end` or `intent:file`. Each `end` names its ID, so ranges of different intents can overlap or nest freely, and one file can carry several whole-file intents. For example, in a Python file:

```python
# intent:file:http-client-errors
# intent:file:no-global-state

# intent:begin:retry-backoff
def next_delay(attempt: int) -> float:
    return min(2**attempt, 30.0)

# intent:begin:request-timeouts
def send_with_retry(request, attempt: int = 0):
    response = send(request, timeout=10.0)
# intent:end:retry-backoff
    log_latency(response)
    return response
# intent:end:request-timeouts
```

Here `next_delay` is governed by `retry-backoff`, the first line of `send_with_retry` by both `retry-backoff` and `request-timeouts`, and the rest of `send_with_retry` by `request-timeouts` only. Every line of the file is also governed by the two whole-file intents.

## Writing a good intent

- State an invariant or constraint that should hold about the code, not a description of what the code does or how many times something happens. Check the claim against how the code is actually used.
- Explain why the invariant matters: which product behavior or downstream code relies on it. A reader should be able to judge a change against the reason, not just the rule.
- Both the code that implements and enforces the intent, and code that relies on the constraint should be within the intent scope. A change on either side should show up as touching the intent.
- Omit from the scope anything the type checker enforces. For a type-enforced invariant, scope only the type declarations that create or consume the constraint (the brand, the union, the minting function, the exhaustive switch), not the code the type flows through.
- When introducing an intent, first mark its full scope, including code that currently violates it, then change the code until everything in scope satisfies the text. A violation that stays for now is a known gap and goes in the text.
- Leave out anything self-evident from the scope: where the intent is implemented (function, query and file names), how it is enforced (a constraint, type or check inside the scope), and how the code does it. Scopes are the link to code, and restating it in the text goes stale as code moves. Name an identifier only when it is part of the constraint itself (e.g. "only `withOrgTx` mints an `OrgTx`").
- Do name what the scope can't show: known gaps, temporary exceptions, and anything that holds only by convention.
- If an intent governs a single place or file, define it inline there instead of in a shared markdown file.

## Finding an intent

On seeing a marker, find every marker for that ID (and not other text containing it, or longer IDs that share its prefix):

```sh
rg 'intent:((def|def-end|begin|end|file):)?<id>([^A-Za-z0-9_-]|$)'
```

The `intent:def:<id>` line is the definition, and its text runs to `intent:def-end:<id>`. The `begin`/`end`/`file` lines are its scope, and bare `intent:<id>` lines are references. To jump straight to the definition, use `rg 'intent:def:<id>([^A-Za-z0-9_-]|$)'`. `rg 'intent:def:'` lists all definitions.

## When writing code

- Read the intents governing the code you touch, and keep the code consistent with them.
- If a change contradicts an intent, stop and ask rather than silently editing the intent. Intents are the human-endorsed source of truth.
- Keep markers accurate: new code that implements an intent goes inside its scope, and code that no longer implements it moves out.
- Adding or rewording intents is fine when asked. Keep IDs stable when rewording.

## CLI

`scripts/intents.ts` (relative to this skill's directory) needs node >= 23. Run `help` for every command, option and check.

```sh
./scripts/intents.ts help
./scripts/intents.ts lint                        # check markers; exits 1 on errors
./scripts/intents.ts diff                        # intents and scopes changed vs merge-base with main
./scripts/intents.ts diff --base HEAD --json     # vs HEAD, machine-readable
./scripts/intents.ts diff --base HEAD --id <id>  # one intent, with the diff hunks touching it
```

## Review

- An intent changed if the diff touches lines between its `def` and `def-end`.
- Its scoped code changed if the diff touches its `begin`/`end` ranges, or any file it covers through `intent:file`.
- Review flow:
  1. Run `intents.ts diff`. The human reviews the diff of every changed intent definition.
  2. For each intent whose definition or scope changed, an agent checks that:
     - the scoped code satisfies the current intent text
     - all code relevant to the intent is marked, and nothing outside it
  3. Remaining uncovered changes are reviewed line by line.
