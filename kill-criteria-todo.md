# pi-memory post-release kill-criteria follow-up (TODO)

Status: `PENDING-OBSERVATION` — do NOT change recall code unless evidence below triggers a criterion.
Created: 2026-12-31 local / 2027-01-01 04:26 UTC (immediately after `pi-memory` `v1.5.0` was tagged and released).
Evaluate after: on or after ~2027-01-07 (one week of real usage on `pi-memory >= 1.5.0`), or earlier if the user reports noisy ack recall or missing expected lessons.

This file lives in the `pi-memory` repo root and is tracked in VCS for continued observation (moved out of `.git/` on 2027-01-01). Ask the user before deleting it once resolved.

## 1. Repo, release, and environment context

- Repo root (colocated git+jj repo; ALWAYS `cd` here first — parent directory is NOT a repo):
  `/Users/amielmontecillo/Projects/junkfactory/pi/pi-memory`
- VCS rules: `jj` only, NEVER `git` state commands. Never commit, switch bookmarks, stash, push, or release without an explicit user request.
  - Feature commit shipped: `ymtk 3525` — `feat: cut recall and boot token cost and support ai-memory 1.0`.
  - Release commit: `xxlw 04d8` on `main` and tag `v1.5.0` — `chore: release v1.5.0` (published and verified on GitHub Releases).
- CLI side of the environment at release time:
  - Live `ai-memory` binary (`~/.cargo/bin/ai-memory`) upgraded from `0.10.0` to `1.0.5` during this work.
  - `ai-memory config check` passed (exit 0) on user config. DB auto-migrated to `schema=v109`.
  - `ai-memory reembed` was run after upgrade: 42/42 vectors re-embedded under local Candle `all-MiniLM-L6-v2` (384-dim) and stamped with `embedding_space` (`meta.semantic_withheld.unverified_space` went from `42` to `0`).
  - Pre-reembed backup kept at `/Users/amielmontecillo/.agents/memory/pre-reembed-backup/ai-memory-2027-01-01T041533Z.db` (unsigned manifest — restore needs `--allow-unsigned-manifest`).
  - Ollama was NOT running locally at release time; `recall` loaded local MiniLM (384-dim) while `boot`'s header label still printed `nomic-embed-text-v1.5`.
- What shipped in v1.5.0 (deliberate design decisions — do not undo casually):
  - Auto recall (`recallForPrompt` in `src/recall.ts`) gates trivial prompts BEFORE spawning CLI, calls `ai-memory recall -T semantic --limit 5 --budget-tokens 1200 --json -- <query>` (keyword `-T keyword` with floor `5.0` only when semantic CLI fails outright), filters by `semanticFloor()` (default `0.5`, env `PI_MEMORY_SEMANTIC_FLOOR`), then applies a client-side body budget and renders compact `[tier/id7] title (namespace)` + body entries with no scores, UUID tails, or count footer. Injected ephemerally in `<ai-memory recall>` (never persisted to transcript).
  - Boot (`src/boot.ts`) uses `boot --quiet --no-header --budget-tokens 1000` (cwd) and `boot --quiet --no-header --namespace global --limit 20 --budget-tokens 800` (global), compact 5-bullet `# Memory usage` (`OPS`, ~959 chars), and stamp-row filtering. Boot-ID dedupe of recall was deliberately CUT (re-surfacing relevant boot lessons near prompt tail is considered useful).
  - Cross-namespace recall stays enabled (no `-n` filter on auto recall) — explicitly deferred option, see §6.
  - `<session-facts>` omits `model=` text (model stays in `signature` so model switches re-inject; Pi's `<model>` prompt section names the model).
  - Tools (`src/tools.ts`): `memory_recall` returns bodies via `formatRecallEntries(selectRecallContentBudget(memories))` with `limit` 1–5 default `3`; `memory_get` returns compact JSON (accepts 7-char prefixes); `memory_update`/`memory_delete` accept 7-char prefixes; `memory_delete` is archive-aware on `ai-memory` 1.0+ (`archived: true` → restore hint) and uses `redactContentPaths` for body previews.

## 2. Verified baseline (at v1.5.0 release, 2027-01-01 UTC)

- `npm test` (`vitest run`): 10 test files, **186 tests passed** (pre-change baseline was 171).
- `npm run lint` (`biome check src tests`) and `npx @biomejs/biome check .`: clean.
- `npx tsc --noEmit`: clean.
- Mandatory live smoke on `ai-memory 1.0.5` (post-`reembed`) passed:
  - `recallForPrompt("go")` → `null` (gated before spawning).
  - `recallForPrompt("pi-minion workflow cancellation")` → non-null `<ai-memory recall>` block (1,376 chars) containing `Continuation workflow packets`.
- Raw CLI cosine scores for positive probe (`--limit 5 --budget-tokens 1200`):
  - Top hit `[b6beadea]` title `Continuation workflow packets must pre-declare approved deviations; cancelled jobs may be complete` scored **`0.717`** (clears `0.5` floor with wide margin).
  - Typical relevant prompts on 1.0.5 post-`reembed` top out around `0.51–0.73`; off-topic noise scores ~`0.10`.

### CRITICAL re-diagnosis guard (learned the hard way during this upgrade)

If positive probe scores suddenly collapse to ~`0.44–0.52` or off-topic queries return empty hits, **do NOT lower `PI_MEMORY_SEMANTIC_FLOOR`** before checking vector stamps:
`ai-memory` 1.0's `#2167` space gate forces cosine to `0.0` for vectors lacking an `embedding_space` stamp and keeps them visible only via FTS keyword scores (`mode: "hybrid"`), which land around `0.45–0.50`.
Always check `meta.semantic_withheld` from `ai-memory recall -T semantic --limit 5 --budget-tokens 1200 --json -- "<probe>"` and `ai-memory reembed --dry-run --json` first. Remedy for unstamped rows is operator-run `ai-memory reembed` (DB write — get explicit user consent), never a floor change. Also never read/edit `config.toml` or SQLite DB files directly — use `ai-memory` CLI.

## 3. Exact kill criteria (from the approved token-cost plan)

### Kill criterion 1 — ACK_EXACT whitelist mechanism is wrong

- Condition: after ~1 week of real use on v1.5.0, unlisted ack/control variants (e.g. `yes please`, `sure thing`, `sounds good to me`) still inject irrelevant lessons regularly.
- Why: `ACK_EXACT` in `src/recall.ts` is an exact-match set (trailing `.`/`!` stripped, lowercased), and `MIN_QUERY_CHARS = 12` skips anything shorter than 12 chars. Longer unlisted acks pass straight to `recall`. Extending the string list indefinitely is whack-a-mole.
- Required action if triggered: replace the exact-match list mechanism with **intent/structural gating**, NOT more strings in `ACK_EXACT`. Discuss mechanism options with the user before implementing (e.g. token-level check rejecting prompts composed solely of acknowledgement/control tokens plus filler like `please`/`thanks`, or a short imperative/question requirement). Keep gate ahead of `resolveBinary()`/spawn so skipped prompts cost zero subprocesses. Never gate explicit `memory_recall` tool calls.

### Kill criterion 2 — Budgets or filtering crowd out relevant lessons

- Condition: `recallForPrompt("pi-minion workflow cancellation")` stops surfacing its lesson (`Continuation workflow packets...` / id prefix `b6beadea`), OR live/unit evidence shows relevant lessons crowded out or truncated away.
- Required action if triggered (only AFTER ruling out the unstamped-vector trap in §2): loosen budgets rather than dropping recall:
  - `RECALL_CONTENT_BUDGET` (currently `1200` body chars; headers excluded) in `src/recall.ts`.
  - `RECALL_ITEM_CHAR_CAP` (currently `800` chars, `…` ellipsis appended after slice — note rendered item is `801` chars when truncated) in `src/recall.ts`.
  - `CLI_RECALL_BUDGET_TOKENS` (currently `"1200"` tokens) if CLI budget trimming (which happens UPSTREAM of the client floor filter) is starving high-score rows.
- Impact radius: `selectRecallContentBudget` and `formatRecallEntries` in `src/recall.ts` are SHARED by auto recall (`recallForPrompt`) AND the `memory_recall` tool (`src/tools.ts`), so budget/cap edits affect both. Update README tool/recall bullets and tests together.

### Related watch item (trade-off, not a formal kill criterion)

- `MIN_QUERY_CHARS = 12` also skips real short prompts (`"run tests"` = 9, `"fix the bug"` = 11). If the user reports missing recall on short prompts, tune `MIN_QUERY_CHARS` (e.g. 6–8) or refine `isTrivialQuery` rather than removing ack gating altogether. Decide with the user first.

## 4. Where the code lives

- `src/recall.ts` (main file for criteria 1–2):
  - `QUERY_LIMIT = 300` (prompt chars sliced after `trim()`).
  - `MIN_QUERY_CHARS = 12`, `ACK_EXACT` set, `isTrivialQuery(query)` (checks `query.length < MIN_QUERY_CHARS` or `ACK_EXACT.has(query.toLowerCase().replace(/[.!]+$/, ""))`).
  - `RECALL_ITEM_CHAR_CAP = 800`, `RECALL_CONTENT_BUDGET = 1200`, `CLI_RECALL_BUDGET_TOKENS = "1200"`.
  - `semanticFloor()` (reads `process.env.PI_MEMORY_SEMANTIC_FLOOR` per call; default `0.5`, clamped `[0,1]`, NaN → `0.5`), `KEYWORD_FLOOR = 5.0`.
  - `formatRecallEntries(memories)` (exported; 800-char slice + `…`, header `[tier/id7] title (namespace)`), `selectRecallContentBudget(memories)` (exported; greedy `continue` for non-fitting items, always keeps first survivor), `queryTier`, `queryMemories` (semantic-first; keyword only on semantic spawn/exit/parse failure; healthy empty semantic is final), `recallForPrompt(prompt, signal?)` (gate before `resolveBinary()`, try/catch returns `null`, never throws).
- `src/index.ts`: `context` handler hashes last user message and calls `recallForPrompt(lastUserText, ctx.signal)`; do not move recall into system prompt or persist in transcript (explicit design constraint).
- Tests to update/extend when code changes:
  - `tests/recall.test.ts` (mock `execFile`; `execFileMock` queue: first entry is `--version` probe `VERSION_PROBE` or `"ai-memory 0.10.0"` after `beforeEach` — read file before writing tests; non-trivial prompt fixtures must be ≥12 chars or in non-ack list).
  - `tests/tools-read.test.ts` (covers `memory_recall`/`memory_get` argv and budget formatting; CLI `--budget-tokens` argv assertions currently expect `"1200"`).
  - `README.md` (Behaviour → Automatic per-prompt recall and Memory tools sections; keep markdownlint clean via script below).

## 5. How a fresh session should evaluate after ~1 week

1. **Establish repo baseline (read-only):**
   - `cd /Users/amielmontecillo/Projects/junkfactory/pi/pi-memory`
   - `jj status --no-pager` and `jj log -r 'main' --no-pager` (check what version/branch state repo is in now; do not assume `v1.5.0` is still tip if newer commits landed).
   - `ai-memory --version` (record current CLI version; if changed since 1.0.5, re-verify flags and run `ai-memory config check` and check `reembed --dry-run --json` / `semantic_withheld` before judging recall).
   - `npm test`, `npm run lint`, `npx tsc --noEmit`.
2. **Gather live user evidence (ask user + check live behavior, never write to DB):**
   - Ask the user which of these they observed in the past week:
     a. Frequent irrelevant lessons on ack/control follow-ups (`go`, `ok`, `continue` are gated; longer phrases like `yes please`, `sure thing` are NOT) → criterion 1.
     b. Relevant past lessons failing to surface, or too few bodies recalled → criterion 2.
     c. Short commands (`run tests`) missing expected recall → watch item in §3.
     d. Cross-project (`thoughts` or other namespace) lessons surfacing on unrelated work → deferred namespace scoping in §6 (NOT one of the two kill criteria).
3. **Run live read-only smoke probes** against current code and real DB (compiles only `src/recall.ts` and local imports into `.git/pi-memory-smoke/` and cleans `.js` files and dir before exiting; never calls store/update/delete/reembed):

   ```bash
   cd /Users/amielmontecillo/Projects/junkfactory/pi/pi-memory
   SMOKE_DIR=".git/pi-memory-smoke"
   mkdir -p "$SMOKE_DIR"
   smoke_rc=0
   npx tsc --outDir "$SMOKE_DIR" --rootDir src --noEmit false --declaration false --module ES2022 --target ES2022 --moduleResolution bundler --skipLibCheck src/recall.ts || smoke_rc=$?
   if [ "$smoke_rc" -eq 0 ]; then
     node --input-type=module -e '
   import { pathToFileURL } from "node:url";
   import { join } from "node:path";
   const mod = await import(pathToFileURL(join(process.cwd(), ".git/pi-memory-smoke/recall.js")).href);
   const probes = ["go", "ok", "yes continue", "pi-minion workflow cancellation", "how do I release pi-minion with tag.sh"];
   for (const p of probes) {
     const out = await mod.recallForPrompt(p);
     console.log(JSON.stringify({ probe: p, isNull: out === null, preview: out ? out.slice(0, 220) : null }));
   }
   ' || smoke_rc=$?
   fi
   rm -f "$SMOKE_DIR"/*.js
   rmdir "$SMOKE_DIR" 2>/dev/null || true
   test "$smoke_rc" -eq 0
   ```

   (Node may print a harmless `MODULE_TYPELESS_PACKAGE_JSON` warning on stderr.)

4. **If no criterion was triggered:** report that evidence to the user and ask whether to keep observing or mark this follow-up complete (delete this file only with user approval).
5. **If a criterion WAS triggered:**
   - Present findings, exact probe outputs, and the recommended code change from §3 to the user, and wait for approval before editing (respect strict execution gating).
   - For any non-trivial gate redesign or budget change, follow repo conventions: apply decision ladder (YAGNI/Reuse/Simplicity), `edit` existing files, add tests for every new behavior, run `npm test`, `npm run lint`, `npx tsc --noEmit`, the live smoke above, and markdownlint:
     `bash "/Users/amielmontecillo/.agents/skills/format-markdown/scripts/run-markdownlint.sh" "<file>"` (if exit 3 report `markdownlint not run`, never install linters).
   - Never commit/push/release without explicit user request. If asked to release: `jj commit` feature changes FIRST leaving an empty `@`, then `DRY_RUN=1 ./.github/ci/tag.sh <version>` and `./.github/ci/tag.sh <version>` from repo root (`tag.sh` requires clean `jj status`, bumps `package.json`, commits `chore: release vX.Y.Z` on `main`, tags and pushes; CI `.github/ci/release.sh` creates GitHub Release with `--generate-notes`). Keep manual `CHANGELOG.md` sections (`## [X.Y.Z]`) updated in the feature commit.

## 6. Explicitly deferred / out-of-scope items (context only, not kill criteria)

- Namespace-scoped auto recall (e.g. restricting recall to cwd-inferred namespace + `global` via `-n` flags, or supporting a `PI_MEMORY_*` scope env): deferred at planning time to avoid changing recall semantics before gating landed. Cross-project noise (e.g. a Java/DAP lesson surfacing in `pi` work) is possible while scores clear `0.5`. Only propose if user wants it after observing a week.
- Tool deferral (`exposure: "deferred"`) and broad tool-description compression: previously measured NOT beneficial for pi-memory (lesson `c99bf7fa`); do not re-propose.
- Semantic floor recalibration on a labelled sample (`src/recall.ts` comment still calls `0.5` an initial guess; post-`reembed` hits ~`0.71` clear it): only calibrate on TRUE cosine scores after confirming `unverified_space == 0`.
- CLI `recall --min-score` (added in `ai-memory` 1.0.1): evaluated and deliberately NOT adopted because CLI `--budget-tokens` trimming runs upstream of `--min-score`, so it saves zero model tokens over our client floor filter.
