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

Requires the `ai-memory` CLI on `PATH` (or at `~/.cargo/bin/ai-memory`). Missing binary, failed spawn, or empty DB → fail soft: nothing is injected and tools return `isError` results instead of throwing.

## Behaviour

### Boot section (`before_agent_start`)

- Sets `systemPromptOptions.sections.ai_memory_boot` to `# ai-memory boot` + boot output + `# Memory usage` guidance. Transcript-backed sections survive across turns, resume, and branch navigation; the `BOOT_MARKER` and section checks skip injection when already present (also guarding against `ai-memory wrap` double-injection).
- Runs `ai-memory boot --quiet` for the cwd-inferred namespace, then a best-effort `boot --quiet --namespace global --limit 20` pass, merging global rows after cwd rows and deduplicating by memory ID. Global rows are injected even when the cwd namespace is empty; only an empty merged result skips injection.
- Strips operator-local `db:` path lines and hides the routine stamp row from the injected body.
- A `# Memory usage` section follows the boot facts: this package owns the agent-facing recall/store/delete/tier discipline so project `AGENTS.md` files don't have to.
- A failed boot or missing binary is never fatal: nothing is set, spawn failure warns once per process, and the next turn retries (so transient failures self-heal).

### Automatic per-prompt recall (`context`)

- Finds the last user message, hashes it (SHA-256), and skips when the hash matches the previous recall in the session branch — so tool-call iterations within one turn don't re-query. The hash resets on `session_start`, `session_tree` (branch navigation), and `session_compact` (so post-compaction turns recall again even though the ephemeral recall block is gone).
- Runs `ai-memory recall -T semantic --limit 5 --budget-tokens 300 --json -- <query>` on the first 300 trimmed characters of the prompt. Surviving rows clear a cosine score floor (default `0.5`, overridable via `PI_MEMORY_SEMANTIC_FLOOR` — re-read per call and clamped to `[0, 1]`, non-numeric values fall back to `0.5`).
- Semantic is primary; keyword (`-T keyword`, score floor `5.0`) runs only as a fallback when the semantic call fails outright (spawn error, non-zero exit, unparseable JSON). A healthy semantic no-match is final.
- Hits are appended as an ephemeral `<ai-memory recall>` user message for that request only — never persisted to the transcript. Recall timeouts after 5s and catches all errors so recall never fails or blocks a turn.

### Session facts (`<session-facts>`)

- Rides in the same ephemeral `context` message as recall: `model=provider/id`, `think=<level>`, `tz`, `local`, and `utc` (minute precision). Model identity comes from Pi's in-process `ctx.model` / `ctx.thinkingLevel`, never environment variables.
- Re-injected only when model, thinking level, or the UTC hour changes, or when 30 minutes have passed since the last injection — a long session never reads a stale clock without paying for the line on every turn.

## Memory tools

Eight tools registered at load time, all thin typed wrappers over the CLI (`isError: true` on failure, never throw):

- `memory_recall` — semantic-first recall sharing the exact floor/fallback logic of per-prompt recall (`limit` 1–5, default 5); returns one summary line per hit. Distinguishes a healthy no-match from a broken CLI.
- `memory_search` — lexical search (`--limit` default 10, max 100, optional `tier` filter).
- `memory_get` — `get --json` by id; full JSON record including integer `version`.
- `memory_store` — `tier` (`short|mid|long`) is required with no tool default; `priority` defaults to 5; namespace is inferred by the CLI from cwd. Unless `confirm: true`, runs a title-keyword dedupe probe (`search --limit 5`) first: on candidate hits it stores nothing and returns the candidates to merge/update; if the probe itself fails, it stores and annotates `(dedupe probe failed; stored unconfirmed)`.
- `memory_update` — fetches the row first, derives its integer `version`, and passes `--expected-version` so a concurrent edit fails with a version conflict instead of being overwritten.
- `memory_delete` — two-phase gate with no carried state: without `confirm: true` it only returns a content preview; pass `confirm: true` after explicit user approval to delete.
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
