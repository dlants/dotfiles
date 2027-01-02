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

Write the plan to `plans/YYYY-MM-DD-<planName>.md` (using the current date).

```markdown
# Objective and Context

[The user's request, captured verbatim.]

[The key types, interfaces, and entities involved, and how they relate.]

[The relevant files, each with a one-line description of its role.]

# Design

[A high-level description of the algorithm or system. The main components, how they interact, and the data flow between them. The reasoning behind the approach.]

## Interfaces

[Exact shapes of all interfaces, APIs, tables, etc...]

# Stages

## (⬜ Not Started | 📝 Amended | ⏭️ Skipped | ✅ Done) [stage name that summarizes it in a few words like "backend" or "preparing type system"]

### Goal

[What works once this stage is done.]

### Intents

#### intent:<id> (new | changed | existing)

[When defining the intent, the literal intent text, followed by what should be in scope. When updating the intent, just an explanation of how the intent will be changed. In a plan, refer to the intent only as intent:<id> since defs or scopes will interfere with the main code.]

### Tests

- When we do x, y should happen.
- Consider where the complexity of this implementation lives, and make sure the test captures that complexity.
- For example, if the hard part is in how the existing code integrates with the surrounding context, then verify the integration directly, rather than using a unit test that mocks everything out.

### Implementation Notes

[Only what needs the user's attention: deviations from the plan or an intent and why, unresolved problems, and questions for the user. One or two sentences each. Leave out what the diff, plan or intents already show, choices about details the plan left open, and checks that passed. Put anything a later stage must do differently in that stage's section. Omit this section if there is nothing to report.]

## ⬜ Not Started [stage name]

### Goal

[...]

### Intents

[...]

### Tests

[...]
```
