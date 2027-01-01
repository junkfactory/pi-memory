# pi-memory

Pi extension pairing Pi sessions with the [ai-memory](https://github.com/alphaonedev/ai-memory-mcp) CLI. It injects boot lessons into the system prompt, runs automatic per-prompt recall plus `<session-facts>` context, and exposes eight model tools for recall, storage, and the self-improvement loop. Every read and write goes through the `ai-memory` binary (`execFile`); the extension never touches the database or config files directly.

```text
┌─────────────┐  before_agent_start   ┌──────────────┐
│             │ ── boot --quiet ─────►│              │
│  pi + ext   │ ◄─ boot section ───── │  ai-memory   │
│             │  context / tools      │    (CLI)     │
│             │ ── recall / store ───►│              │
└─────────────┘ ◄─ facts + results ── └──────────────┘
```

## Install

```bash
pi install git:github.com/junkfactory/pi-memory
```

Requires `ai-memory` >= 0.10.0 on `PATH` (or at `~/.cargo/bin/ai-memory`); `boot` and `recall` pass `--budget-tokens` and other flags verified on 0.10.0 and 1.0.5. Missing binary, failed spawn, or empty DB → fail soft: nothing is injected and tools return `isError` results instead of throwing.

Upgrading from `ai-memory` 0.10 or older to 1.0+: run `ai-memory config check` before the upgrade (it exits 5 on unknown keys that 1.0 refuses; 1.0 itself refuses boot with exit code 78), then run `ai-memory reembed` after it — 1.0 excludes vectors without an `embedding_space` provenance stamp from semantic cosine scoring until they are re-embedded. For legacy flat config keys flagged by the check, `ai-memory config migrate` rewrites them to the sectioned format.

## Behaviour

### Boot section (`before_agent_start`)

- Sets `systemPromptOptions.sections.ai_memory_boot` to `# ai-memory boot` + boot output + `# Memory usage` guidance. Transcript-backed sections survive across turns, resume, and branch navigation; the `BOOT_MARKER` and section checks skip injection when already present (also guarding against `ai-memory wrap` double-injection).
- Runs `ai-memory boot --quiet --no-header --budget-tokens 1000` for the cwd-inferred namespace, then a best-effort `boot --quiet --no-header --namespace global --limit 20 --budget-tokens 800` pass, merging global rows after cwd rows and deduplicating by memory ID. `--no-header` omits the CLI status manifest header, so only memory rows are injected (inside this extension's own `# ai-memory boot` marker). Explicit token budgets bound boot growth as the DB grows. Global rows are injected even when the cwd namespace is empty; only an empty merged result skips injection.
- Strips operator-local `db:` path lines and hides the routine stamp row from the injected body.
- A compact `# Memory usage` section follows the boot facts with recall/store/naming/safety rules so project `AGENTS.md` files don't duplicate them; tier definitions live in `memory_store`'s schema and per-tool gates live in tool descriptions.
- A failed boot or missing binary is never fatal: nothing is set, spawn failure warns once per process, and the next turn retries (so transient failures self-heal).

### Automatic per-prompt recall (`context`)

- Finds the last user message, hashes it (SHA-256), and skips when the hash matches the previous recall in the session branch — so tool-call iterations within one turn don't re-query. The hash resets on `session_start`, `session_tree` (branch navigation), and `session_compact` (so post-compaction turns recall again even though the ephemeral recall block is gone).
- Skips trivial ack/control prompts (known ack phrases or fewer than 12 trimmed characters) before spawning the CLI. Otherwise runs `ai-memory recall -T semantic --limit 5 --budget-tokens 1200 --json -- <query>` on the first 300 trimmed characters of the prompt. Surviving rows clear a cosine score floor (default `0.5`, overridable via `PI_MEMORY_SEMANTIC_FLOOR` — re-read per call and clamped to `[0, 1]`, non-numeric values fall back to `0.5`). The larger CLI budget lets floor filtering run before the client-side content budget.
- Applies a client-side content budget after floor filtering: caps items at 800 content characters and selects up to 1,200 total content characters (headers excluded; always keeping the top survivor). Entries render as `[tier/id7] title (namespace)` plus body — no scores, full UUIDs, or count footer. Boot lessons are not filtered out of recall (re-surfacing a strongly relevant boot lesson near the prompt can reinforce it).
- Semantic is primary; keyword (`-T keyword`, score floor `5.0`) runs only as a fallback when the semantic call fails outright (spawn error, non-zero exit, unparseable JSON). A healthy semantic no-match is final.
- Hits are appended as an ephemeral `<ai-memory recall>` user message for that request only — never persisted to the transcript. Recall timeouts after 5s and catches all errors so recall never fails or blocks a turn.

### Session facts (`<session-facts>`)

- Rides in the same ephemeral `context` message as recall: `think=<level>` (when set), `tz`, `local`, and `utc` (minute precision). The active model is not repeated in the text because Pi's `<model>` system-prompt section names it, but model identity from in-process `ctx.model` still feeds the re-injection signature (never environment variables).
- Re-injected only when model, thinking level, or the UTC hour changes, or when 30 minutes have passed since the last injection — a long session never reads a stale clock without paying for the line on every turn.

## Memory tools

Eight tools registered at load time, all thin typed wrappers over the CLI (`isError: true` on failure, never throw):

- `memory_recall` — semantic-first recall sharing floor/fallback logic with per-prompt recall (`limit` 1–5, default 3); returns lesson bodies with compact `[tier/id7] title (namespace)` headers, capped at 800 content characters per item and 1,200 total content characters after `limit`. Explicit tool queries are never dropped by the auto-recall short-prompt gate. Distinguishes a healthy no-match from a broken CLI.
- `memory_search` — lexical search (`--limit` default 10, max 100, optional `tier` filter).
- `memory_get` — `get --json` by full id or short prefix (7-char ids from recall/search work directly); returns compact JSON (`id`, `title`, `content`, `namespace`; `tier`, `priority`, `version` when present; `tags` when non-empty).
- `memory_store` — `tier` (`short|mid|long`) is required with no tool default; `priority` defaults to 5; namespace is inferred by the CLI from cwd. Unless `confirm: true`, runs a title-keyword dedupe probe (`search --limit 5`) first: on candidate hits it stores nothing and returns the candidates to merge/update; if the probe itself fails, it stores and annotates `(dedupe probe failed; stored unconfirmed)`.
- `memory_update` — fetches the row first, derives its integer `version`, and passes `--expected-version` so a concurrent edit fails with a version conflict instead of being overwritten.
- `memory_delete` — accepts a full id or a 7-char prefix; two-phase gate with no carried state: without `confirm: true` it only returns a content preview; pass `confirm: true` after explicit user approval to delete. On `ai-memory` 1.0+ a delete is archive-first and recoverable via `ai-memory archive restore <id>`; `forget`/`gc` stay CLI-manual.
- `memory_ledger` — entries updated since `since` (defaults to the last routine run's date; errors if neither is known), sorted newest-first. Fans out per requested `namespaces` (default: cwd namespace); one failing namespace yields a partial ledger plus a note.
- `memory_stamp` — marks the self-improvement routine complete (see below). Never call it for raw stamping via Bash.

## Self-improvement loop

- **Routine trigger** — state is a single ai-memory row in namespace `pi-memory-config` titled `self-improvement routine run` (tier `long`, tag `routine-run`, kind `event` on creation). Its content is the local timestamp with UTC offset (`YYYY-MM-DDTHH:MM:SS±HHMM`); `lastRun` is read from that content (falling back to `updated_at`) as a local calendar date.
- **Due line** — when `lastRun` differs from local today (or no stamp exists), the boot body gains `# self-improvement: routine due (last run: <date | "never">) — run the AGENTS.md routine first`. A routine-state read failure only drops the due line. Legacy `~/.pi/agent/pi-memory/last-run.txt` is ignored.
- **Stamping** — only a completed routine calls `memory_stamp`; the extension never stamps on its own. The first call stores the row; later calls update it in place behind `--expected-version` and re-assert `--tags routine-run`. If a stamp row exists without a readable id, stamping fails loudly rather than creating a second row.
- **Ledger review** — `memory_ledger` defaults `since` to that stamp's `lastRun`, giving the routine a "what changed since last run" review input across namespaces.
- **Global lessons in boot** — the global-namespace merge in the boot section ensures universal discipline rows reach every project regardless of cwd.

## Development

```bash
npm install
npx vitest run   # tests (execFile mocked)
npm run lint     # biome check src tests
pi -e ./         # try without installing
```
