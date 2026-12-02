---
name: clean-file-format
description: Format and order a single source code file so it reads cleanly and can be understood immediately. Use whenever the user asks to clean up, reformat, reorganize, or "make readable" a file, asks how a code file should be laid out (header, imports, constants, types, public API, helpers, exports), wants a file header or section structure added, or wants a single file checked for production-awareness basics (validation, errors, logging, timeouts, config, TODO hygiene). Also use whenever writing a new code file or module from scratch (a new service, tool, helper, component, script, or pipeline step), even if the user only describes the feature and never mentions formatting, since the layout should be right from the first draft. Best for TypeScript/JavaScript but the ordering applies to any language. Covers one file only, not cross-module architecture, and not debugging.
---

# Clean file format

Goal: someone opens the file cold and understands it in about a minute. A file should read top to bottom like a short document: what it is, what it needs, what it exposes, then how it works. Readers scan top-down and stop when they have what they need, so the "what" goes before the "how".

## Section order

1. **Header comment**: what this module does, why it exists, anything non-obvious (invariants, cost, owner, link to design notes). 2-6 lines, not a novel. A header that only repeats the filename is noise; one that records a surprising constraint is valuable.
2. **Imports**: grouped as built-ins, third-party, then internal, with a blank line between groups. Grouping makes dependencies visible at a glance.
3. **Constants and config**: no magic numbers inline. Name each one and add a short comment on why it has that value, so tuning never requires reverse-engineering the logic.
4. **Types and schemas**: interfaces, Zod schemas, error classes. Derive types from schemas (`z.infer`) instead of declaring both.
5. **Public API**: the exported functions, placed near the top of the logic so readers see the "what" first. Give each a short doc comment (inputs, return, failure behavior).
6. **Internal helpers**: private functions below the public ones.
7. **Exports**: inline or one block at the bottom, but be consistent within the file. Prefer named exports. Keep default exports only where a framework requires them (for example Next.js pages, layouts, route files).

Notes on ordering: function declarations hoist, so public-before-helpers is safe. Constants read at module load must still appear above their first use.

## Template

```ts
/**
 * pageMap.ts
 * Maps chunk offsets back to source page numbers so every retrieved
 * chunk can cite its original page.
 *
 * Invariant: `pages` must be sorted by startOffset and non-overlapping.
 * Owner: <team/person>. See docs/provenance.md for design notes.
 */

import { readFile } from "node:fs/promises";

import { z } from "zod";

import { logger } from "../lib/logger";

// ---- Config -----------------------------------------------------------
const MAX_CHUNK_CHARS = 1200; // keeps chunks under embedding model's token limit

// ---- Types ------------------------------------------------------------
export const PageSpanSchema = z.object({
  page: z.number().int().positive(),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().positive(),
});
export type PageSpan = z.infer<typeof PageSpanSchema>;

export class PageMapError extends Error {}

// ---- Public API -------------------------------------------------------
export function resolvePage(spans: PageSpan[], offset: number): number { /* ... */ }

// ---- Internal helpers -------------------------------------------------
function binarySearchSpan(spans: PageSpan[], offset: number): PageSpan | undefined { /* ... */ }
```

## Formatting rules

- **Let tools decide style**: Prettier plus ESLint (or Biome), enforced in CI and pre-commit. Do not hand-edit whitespace or quote style; if no formatter config exists, recommend one.
- **One responsibility per file.** If describing the file needs "and", consider splitting. Roughly 200-400 lines is a soft ceiling, a prompt to look rather than a rule. Do not split a short, coherent file just to hit a structure.
- **Name things for intent**: `resolvePageForChunk` beats `process`. Booleans read as questions (`isStale`, `hasProvenance`).
- **Early returns** instead of deep nesting; functions short enough to fit on one screen.
- **Comment the why, not the what.** Comments explain tradeoffs, workarounds, and invariants. Delete comments that narrate the next line.
- **Section dividers sparingly.** They help in longer files and become noise in short ones (under ~80 lines, skip them).

## Production awareness

Code that runs in production should make its failure modes visible:

- **Validate at boundaries**: parse external input (API responses, LLM output, files) with a schema like Zod. Do not trust it.
- **Typed, specific errors**: say what failed and with what context (IDs, inputs), not a bare `Error("failed")`.
- **Structured logging** at key decision points, with correlation IDs, never `console.log`.
- **Timeouts, retries, and idempotency** are explicit for anything involving network calls or LLMs. Note them in comments if non-obvious. Check the library's defaults before claiming something is missing (many SDKs already retry).
- **No hidden config**: read env vars in one config module, validate at startup, fail fast.
- **Side effects at the edges**: keep core logic pure and testable; push I/O to the outer layers.
- **Flag known debt** as `TODO(name, ticket)`, never a bare TODO, so it is trackable.

## How to apply

**Reformatting an existing file.** Reorder and tidy only; do not change behavior. Return the full reorganized file, then a short list of what moved or was added (header, grouped imports, hoisted constants, section dividers). Keep the author's names and logic intact unless a rename is clearly a clarity win, and say so when you rename. Match the repo's existing conventions where they differ from this order.

**Production-awareness findings.** Do not silently rewrite logic to satisfy them. After the formatted file, list the relevant ones as short suggestions (what, why, where), most consequential first, and offer to apply them. Skip items that do not apply to the file.

**Writing a new file.** Apply this layout by default every time you create a code file, without waiting to be asked. The user usually describes a feature, not a format, and a file that is well laid out on the first draft never needs a cleanup pass.

1. Start from the template above and make the header specific: the real purpose, plus any invariant, cost, or constraint a reader would otherwise miss. Use `Owner: <team/person>` only if the user has given one; otherwise leave it out rather than inventing it.
2. Include only the sections the file needs. A 40-line helper may have no constants or types section and no dividers; an empty "Config" banner is clutter.
3. Bake the production basics in from the start instead of leaving them for later: schema-validate external input and model output, throw specific errors with context, use the project's logger, name every tunable constant, and make timeouts explicit for network or LLM calls. Keep this proportionate, since a pure utility function needs none of it.
4. Match the repo first. If neighboring files exist, read one or two and follow their naming, error handling, and logging conventions where they differ from this skill.
5. Name the file for its single responsibility. If the description needs "and", you are probably writing two files.
6. Deliver the file, then at most two or three lines on anything the user should decide or fill in (an owner, a config value, a library choice). Do not narrate the layout; the structure should speak for itself.

Keep replies brief. For reformatting: the file, then the change list, then any suggestions. For new files: the file, then the short notes above.
