import { FALLBACK_BIN, spawnOk } from "./bin.js";
import { routineState, STAMP_TITLE } from "./routine.js";

export const BOOT_MARKER = "# ai-memory boot";

/** Subset of the `ai-memory recall --json` memory shape used by recall.ts. */
export interface RecallMemory {
	score: number;
	id: string;
	title: string;
	content: string;
	namespace: string;
	tier: string;
}

/** Matches the boot header's db line regardless of leading decoration ("#   db: …", "db: …"). */
const DB_LINE = /^\s*#*\s*db:/;

/**
 * Strip operator-local paths from boot output before injecting: agents
 * should know what they know, not where it lives (and be tempted to edit
 * the database or config directly).
 */
export function redactPaths(text: string): string {
	return text
		.split("\n")
		.filter((line) => !DB_LINE.test(line))
		.join("\n");
}

/** Redact db: path lines inside memory bodies, keeping line position visible. */
export function redactContentPaths(text: string): string {
	return text
		.split("\n")
		.map((line) => (DB_LINE.test(line) ? "[redacted db path line]" : line))
		.join("\n");
}

/**
 * Memory usage guidance injected alongside boot facts. By contract, this
 * package owns the agent-facing discipline for ai-memory — AGENTS.md does
 * not duplicate it. Tier definitions live in the `memory_store` schema and
 * per-tool gates in the tool descriptions, so they are not repeated here.
 */
const OPS = `# Memory usage
- Recall with \`memory_recall\` at session/task start, before non-trivial decisions, or for past preferences/decisions. Short key-noun query; reword once on a miss. Boot rows are a sample only — recall before concluding nothing is stored.
- On a mistake, correction, or non-working approach, store the lesson via \`memory_store\` before finishing the reply (what to do next time, atomic, not project trivia). Merge stale entries with \`memory_update\`; \`memory_delete\` previews first and needs user approval. Namespace: global / snake_case cwd / task.
- Never read or edit ai-memory config or DB files directly. Destructive ops (delete/forget/gc): confirm with the user first.
- <session-facts> gives think level, zone, and local/UTC time when changed; the active model is in the <model> prompt section. Never dump env or print PI_* variables.
- After the self-improvement routine completes, call \`memory_stamp\` once — never stamp via Bash.`;

/** Boot argv for the cwd-inferred namespace: headerless rows only, token budget bounds prompt growth. */
const CWD_BOOT_ARGS = [
	"boot",
	"--quiet",
	"--no-header",
	"--budget-tokens",
	"1000",
];

/** Boot argv for the `global` namespace: smaller budget, same row limit. */
const GLOBAL_BOOT_ARGS = [
	"boot",
	"--quiet",
	"--no-header",
	"--namespace",
	"global",
	"--limit",
	"20",
	"--budget-tokens",
	"800",
];

let warnedSpawn = false;

/** A boot row: `- [tier/id7] title (ns, priority, updated)`. */
const BOOT_ROW = /^- \[/;
const ROW_ID = /^- \[[^/\]]+\/([^\]]+)\]/;

function rowId(line: string): string | null {
	const match = ROW_ID.exec(line);
	return match ? match[1].slice(0, 7) : null;
}

/**
 * Append the `global` namespace's rows to the boot body: after the cwd rows,
 * before anything else. Rows already shown by the cwd pass are dropped, and a
 * failing or empty global pass returns the body untouched — this must never
 * make boot worse.
 */
async function mergeGlobalRows(body: string, bin: string): Promise<string> {
	let globalOut: string;
	try {
		globalOut = await spawnOk(bin, GLOBAL_BOOT_ARGS, 10_000);
	} catch {
		return body;
	}

	const lines = body.split("\n");
	const seen = new Set<string>();
	let lastRow = -1;
	lines.forEach((line, i) => {
		if (!BOOT_ROW.test(line)) return;
		lastRow = i;
		const id = rowId(line);
		if (id) seen.add(id);
	});

	const extra: string[] = [];
	for (const line of globalOut.split("\n")) {
		if (!BOOT_ROW.test(line)) continue;
		const id = rowId(line);
		if (id && seen.has(id)) continue;
		if (id) seen.add(id);
		extra.push(line.trimEnd());
	}
	if (extra.length === 0) return body;

	// An empty cwd body must not leave a leading blank line before the
	// global rows (the empty-cwd boot case still merges).
	const at = lastRow === -1 ? (body.trim() ? lines.length : 0) : lastRow + 1;
	return [...lines.slice(0, at), ...extra, ...lines.slice(at)].join("\n");
}

/**
 * Boot row rendering the routine stamp. Hidden from the injected body: the
 * due line below already carries that state, and `ai-memory boot`'s empty-
 * namespace fallback can surface the stamp row in unrelated sessions.
 * String matching, not RegExp: the title constant must not need escaping.
 */
function isStampRow(line: string): boolean {
	return line.startsWith("- [") && line.includes(`] ${STAMP_TITLE} (`);
}

/** Remove stamp boot rows; plain rows and everything else pass through. */
function dropStampRows(body: string): string {
	return body
		.split("\n")
		.filter((line) => !isStampRow(line))
		.join("\n");
}

/** Routine-state options; tests override `today`, prod takes the defaults. */
export interface RoutineStateOpts {
	today?: string;
}

/**
 * Append the routine-due line to the boot body. A routine-state error drops
 * the line only: the section is worth more than the reminder. Composed before
 * redaction so the line lives inside the same block as the boot rows.
 */
async function withRoutineDue(
	body: string,
	opts: RoutineStateOpts,
	bin: string,
): Promise<string> {
	try {
		const { due, lastRun } = await routineState({ bin, today: opts.today });
		if (!due) return body;
		return `${body}\n# self-improvement: routine due (last run: ${lastRun ?? "never"}) — run the AGENTS.md routine first`;
	} catch {
		return body;
	}
}

/**
 * Run `ai-memory boot --quiet` (capped by `--budget-tokens`) and return the
 * formatted system-prompt section, or null when there is nothing to inject
 * (missing binary, non-zero exit, and no usable cwd or global rows). Never
 * throws.
 */
export async function bootSection(
	routineOpts: RoutineStateOpts = {},
): Promise<string | null> {
	let stdout: string;
	let bin = "ai-memory";
	try {
		stdout = await spawnOk(bin, CWD_BOOT_ARGS, 10_000);
	} catch (err) {
		try {
			bin = FALLBACK_BIN;
			stdout = await spawnOk(bin, CWD_BOOT_ARGS, 10_000);
		} catch {
			if (!warnedSpawn) {
				warnedSpawn = true;
				console.warn(
					"[pi-memory] `ai-memory` spawn failed (PATH + ~/.cargo/bin) — boot context skipped:",
					err instanceof Error ? err.message : err,
				);
			}
			return null;
		}
	}
	// The global pass runs even when the cwd pass is empty: a cwd namespace
	// with no rows must not hide the global rows. Null only when both
	// sources produce nothing usable.
	const merged = dropStampRows(await mergeGlobalRows(stdout.trim(), bin));
	if (!merged.trim()) return null;
	const body = await withRoutineDue(merged, routineOpts, bin);
	return `\n\n${BOOT_MARKER}\n${redactPaths(body)}\n${OPS}`;
}
