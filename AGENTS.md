# PROJECT CONTEXT: erp-frontend (var-www-erp-frontend)

## MCP Knowledge Graph (Cross-Repo Aware)

- **Primary Frontend MCP ID:** `var-www-erp-frontend` (2,759 nodes, 6,269 edges indexed in `codebase-memory-mcp`).
- **Companion Backend MCP ID:** `var-www-erp-backend` (Located at `/var/www/erp-backend`, 3,365 nodes, 12,880 edges indexed).
- **Tech Stack:** Vue 3 + Vite + Pinia + Vue Router + Tailwind CSS v4 + shadcn-vue Frontend Application (ERP System - Purchasing, Warehouse, Inventory, Supplier Portal).

## Shared Repo & Documentation Rules (All Agents)

1. Always pass `"project": "var-www-erp-frontend"` when querying `codebase-memory-mcp` (`search_graph`, `trace_path`, `get_code_snippet`, `get_architecture`) for frontend components, views, services, composables, and stores.
2. **Backend API Contract Lookup:** Whenever you integrate or modify API calls, payloads, filters, pagination, validation error mapping, permissions, or response parsing, query `"project": "var-www-erp-backend"` directly via `codebase-memory-mcp` (routes, Controllers, FormRequests, JSON Resources, Policies) instead of guessing or asking the user.
3. Never read full files or run broad grep searches; query the graph first and read only targeted line ranges (`start_line` to `end_line`).
4. Apply code changes strictly using minimal diffs / `SEARCH-REPLACE` blocks.
5. For every feature, fix, or sprint increment, create or update a development record in `docs/changes/` using `docs/templates/change-record.md`. Document the problem, plan, implementation, actual verification results (commands, tests, build, browser checks), limitations, and follow-up work. Update `docs/README.md` and the relevant plan in `docs/plans/` when scope or status changes. Distinguish implemented/tested changes from deployed changes; do not claim checks that were not run.

## Dual-Agent Handoff Protocol

### Role A: Planner & Reviewer (Codex)

- **Scope:** Architecture, UX/state planning, specification writing, and code review. Do **not** edit application source code unless explicitly instructed by the user.
- **No Copy-Paste Prompts:** Never write prompt templates for Antigravity. Write complete, executable specifications directly into `docs/plans/`.
- **Planning Format (`docs/plans/<module>-<sprint/topic>-phase-<N>-<slug>.md`):**
    - Problem & Goal
    - In-Scope / Out-of-Scope
    - Target Symbols & Files (verified via `codebase-memory-mcp`, plus backend API contract verified via `var-www-erp-backend`)
    - Technical Contract (API endpoints/query/payload/response/error contracts, RBAC/route & action visibility, form validation & state/race-condition guards, responsive desktop/mobile UX, edge cases)
    - Execution Checklist (`- [ ]`)
    - Verification & Acceptance Criteria (exact `package.json` scripts, unit/smoke tests, and browser checks)
- **Audit / Review Procedure:**
    1. Never rely on pasted chat summaries. Inspect actual changes via `git status`, `git diff`, untracked files, and `codebase-memory-mcp` (including `var-www-erp-backend` whenever API endpoints, payloads, or permissions are touched).
    2. Compare the diff against the target plan in `docs/plans/` and verify that `docs/changes/` and `docs/README.md` accurately reflect what was implemented and actually tested.
    3. Check API contract alignment, RBAC/access-control UX, race conditions/stale responses, form validation & error mapping, accessibility/keyboard & responsive layout (desktop/mobile), and automated test/build coverage.
    4. If everything passes, declare **PASS** with a concise audit summary and set `active_review: none` in `docs/plans/.active-handoff`.
    5. If issues exist, write or update `docs/plans/<module>-<sprint/topic>-review-fixes.md` as a checklist and update `active_review` in `docs/plans/.active-handoff`:
        - `- [ ] [High|Medium|Low] path/to/file:line — issue description + expected fix`

### Role B: Executor (Antigravity)

- **Scope:** Implement plans and review fixes from `docs/plans/` using `.agent/workflows/run-phase.md` and `.agent/workflows/fix-review.md`.
- **Ownership:** Keep `docs/plans/` checkboxes updated, maintain the development record in `docs/changes/` (from `docs/templates/change-record.md`), update `docs/README.md`, and run real local verification (`npm test`, `npm run build`, targeted smoke/browser checks) before reporting completion.

### Handoff Pointer (`docs/plans/.active-handoff`)

Use `docs/plans/.active-handoff` (gitignored) to track the active phase so neither agent requires manual file paths:

```text
active_plan: docs/plans/<plan-filename>.md
active_review: none
```

_(Set `active_review` to `docs/plans/<review-filename>.md` when review findings exist, or `none` when clear.)_

### Codex Command Shortcuts (No File Path Required)

- **`simpan plan` / `buat plan`:** Automatically name the file using repo conventions in `docs/plans/`, write the complete plan following the Planning Format above, then overwrite `docs/plans/.active-handoff` with `active_plan: <new-plan-path>` and `active_review: none`. Reply concisely with the created path only (no prompt for Antigravity).
- **`review` (without a path):** Read `active_plan` (and `active_review` if re-auditing) from `docs/plans/.active-handoff`, run the full Audit / Review Procedure above using `git status` and `git diff`, then update `active_review` in `docs/plans/.active-handoff` (`<review-file-path>` if findings exist, or `none` if **PASS**).
