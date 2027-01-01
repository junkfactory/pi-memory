# Changelog

## [1.5.0]

- Token cost: auto recall skips short (<12 char) and known ack prompts before spawning, caps recall bodies with a client-side budget after floor filtering, and renders compact `[tier/id7] title (namespace)` headers with bodies (no scores, full UUIDs, or count footer). Boot uses `--budget-tokens` caps (1000 cwd / 800 global) and `--no-header`, a shorter `# Memory usage` block, and `<session-facts>` omits redundant `model=` text while keeping model-switch re-injection.
- `memory_recall` returns lesson bodies by default (`limit` 1–5, default 3, with 800-char per-item and 1,200-char total body budgets). `memory_get` returns compact JSON and accepts 7-char prefixes; `memory_update` and `memory_delete` accept 7-char prefixes too, and delete previews mark `db:` lines instead of dropping them.
- Verified with `ai-memory` 0.10.0 and 1.0.5. On `ai-memory` 1.0+, `memory_delete` archives by default and reports the `ai-memory archive restore` command. README documents the required `ai-memory config check` / `ai-memory reembed` steps when upgrading from `ai-memory` 0.10 or older.

## [1.4.1]

- Bump pi dev dependency to 1.11.0.

## [1.3.0]

- Requires pi 1.9.1 or newer (peer floor raised from `*`, dev dependency moved to 1.9.1), so pi's `<model>` system-prompt section is always available.
- `# Memory usage` now reads the active model from that section and keeps the `<session-facts>` line for thinking level, zone, and local + UTC time.

## [1.2.0]

- Session facts: the ephemeral per-prompt block gains a `<session-facts>` line carrying the active `provider/model`, thinking level, time zone, and local + UTC time.
- The line is re-injected only when a deciding fact changes (model, thinking level, UTC hour) or 30 minutes pass, so it stays fresh at a negligible token cost.
- `# Memory usage` now points agents at that line and warns against dumping the environment for it.
- Routine state now compares calendar days in the operator's zone: a stamp written after 16:00 local (already the next day in UTC) no longer reads as a future run, which re-fired the routine the same evening and masked the next day's run.
- The boot stamping recipe writes a local timestamp with its UTC offset.

## [1.1.0]

- Routine state moved from `~/.pi/agent/pi-memory/last-run.txt` to an ai-memory stamp row (namespace `pi-memory-config`, updated in place).
- Removed the legacy state-file code.
- Aligned dev dependencies with pi 1.8.0.

## [1.0.1]

- Aligned dev dependencies with pi 1.5.0.
