---
name: plan
description: Guide for creating plans for tackling complex work.
---

Before writing the plan, ground yourself in the project as it actually is rather than guessing about the shape of things.

- Identify all the relevant interfaces, types, functions, and APIs the task touches.
- Verify the actual signatures and declarations — don't assume. Use the hover tool and read the real definitions in the codebase.
- Confirm the installed versions of any packages or libraries involved, and check their real APIs rather than relying on memory.
- Study similar existing features to be informed about patterns you can follow.

When architecting your solution:

- Follow established codebase patterns.
- Prefer simple, minimal data structures over complex ones.
- In situations where performance isn't critical, prefer an approach that's easier to understand.
- Focus on getting a clear solution of the core problem first, leaving performance and other considerations until later.
- Think about which constraints the solution must uphold, including assumptions the current code depends on and edge cases it must handle. Capture these as intents: read the `intents` skill (`~/.claude/skills/intents/skill.md`) for how to write and scope them, and look for existing intents governing the code you'll touch.
- Think about how each feature will be tested. Investigate the project to understand what testing approaches are available to you.

# Plan structure

Write the plan to `~/src/benchling/plans/YYYY-MM-DD-<planName>.md` (using the current date).

```markdown
# Objective and Context

[The user's request, captured verbatim.]

[The key types, interfaces, and entities involved, and how they relate.]

[The relevant files, each with a one-line description of its role.]

# Design

[A high-level description of the algorithm or system. The main components, how they interact, and the data flow between them. The reasoning behind the approach.]

## Interfaces

[Exact shapes of all interfaces, APIs, tables, etc...]

## Intents

### intent:<id> (new | changed | existing)

[The intent text, as it should appear in the definition: a constraint that must hold and why it matters, e.g. "The cache never returns stale entries after an invalidation, because permission checks read from it." For an existing intent the work must preserve, reference it without repeating the text. For a changed one, give the new text and say what changed.]

- Defined in: [inline at the governed code, or the colocated markdown file]
- Scope: [the files, functions and types it would govern, both the code that enforces it and the code that relies on it. Include code that doesn't exist yet.]

# Stages

## [stage name that summarizes it in a few words like "backend" or "preparing type system"]

- Goal: [what works once this stage is done, and which intents it implements]
- Tests:
  - When we do x, y should happen.
  - Unit tests that just restate what the code is doing are insufficient.
  - Consider where the complexity of this implementation lives.
  - If the hard part is in how the existing code integrates with the surrounding context, then verify the integration directly.

## [stage name]

- Goal: [...]
- Tests: [...]
- Status: Not implemented.
```

In the plan, refer to intents only as `intent:<id>`. Leave the `def`, `begin`, `end` and `file` markers for the implementation, since a definition in the plan would duplicate the one in the code.

Each stage's goal should name the intents it implements, so their markers are added along with the code.
