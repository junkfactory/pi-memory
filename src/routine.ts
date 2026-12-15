/**
 * Self-improvement routine state: the newest stamp row written by a completed
 * routine run, read back through the ai-memory CLI.
 *
 * Read-only by design. Boot composes the "routine due" line from
 * `routineState`; the extension never stamps on its own — only a completed
 * routine, via the `memory_stamp` tool, writes the stamp, otherwise a
 * session that opens and never runs the routine would claim it had.
 */

import { resolveBinary, spawnOk } from "./bin.js";

/** Namespace holding the stamp row. */
export const STAMP_NAMESPACE = "pi-memory-config";
/** Title identifying the stamp row among other rows in that namespace. */
export const STAMP_TITLE = "self-improvement routine run";
/** Tag the stamp row is filed under. */
export const STAMP_TAGS = "routine-run";

export interface RoutineState {
	/** True when the routine has not run today (or has never run). */
	due: boolean;
	/** Last completed run as YYYY-MM-DD, or null when never/invalid. */
	lastRun: string | null;
	/** id of the newest stamp row, present only when one exists. */
	stamp?: { id: string };
	/** True when any title-matching stamp row exists, readable or not. */
	hasStampRow: boolean;
}

export interface RoutineStateOpts {
	/** Resolved ai-memory binary (from bin.ts); defaults to a fresh resolveBinary(). */
	bin?: string;
	/** Local YYYY-MM-DD override for tests. */
	today?: string;
	/** Caller's abort signal, forwarded to the CLI spawn. */
	signal?: AbortSignal;
}

/** One stamp row as consumed from `ai-memory list --json`. */
interface StampRow {
	id?: unknown;
	title?: unknown;
	content?: unknown;
	updated_at?: unknown;
}

/** Strict calendar-date shape; anything else is treated as never-run. */
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Calendar day of `d` in the operator's zone. */
function localDay(d: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local calendar date; midnight-spanning sessions fire the routine once. */
export function localToday(): string {
	return localDay(new Date());
}

/**
 * Calendar day a stamp refers to. A bare `YYYY-MM-DD` is already a local day;
 * any other value is read as an instant and converted, so a run at 21:00
 * local (already tomorrow in UTC) is not recorded as tomorrow's run.
 */
function stampDay(value: string): string | null {
	const raw = value.trim();
	if (DATE.test(raw)) return raw;
	const ts = Date.parse(raw);
	return Number.isNaN(ts) ? null : localDay(new Date(ts));
}

/**
 * Read the newest routine stamp row via the CLI. Zero rows is a never-run
 * state; spawn failure, non-zero exit, or unparseable JSON throws so a
 * broken state cannot fake a due line (callers already handle this).
 */
export async function routineState(
	opts: RoutineStateOpts = {},
): Promise<RoutineState> {
	const bin = opts.bin ?? (await resolveBinary()) ?? "ai-memory";
	// No --tags filter: rows updated before the tool re-asserted tags may
	// have lost theirs, and a tag drop would make the state read as
	// never-run forever. The title filter below is the authority inside the
	// dedicated namespace.
	const out = await spawnOk(
		bin,
		["list", "-n", STAMP_NAMESPACE, "--json", "--limit", "200"],
		10_000,
		opts.signal,
	);
	const parsed: { memories?: unknown } = JSON.parse(out);
	const rows = Array.isArray(parsed.memories)
		? (parsed.memories as StampRow[])
		: [];
	const stamps = rows.filter((r) => r.title === STAMP_TITLE);
	if (stamps.length === 0)
		return { due: true, lastRun: null, hasStampRow: false };
	// Malformed updated_at parses to NaN; coerce to 0 so it cannot win the
	// "newest" race (V8 leaves NaN-comparator ordering unspecified).
	const stamp = (row: StampRow): number => {
		const ts = Date.parse(String(row.updated_at ?? ""));
		return Number.isNaN(ts) ? 0 : ts;
	};
	stamps.sort((a, b) => stamp(b) - stamp(a));
	const newest = stamps[0];
	const newestId =
		typeof newest.id === "string" && newest.id ? newest.id : null;
	const content =
		typeof newest.content === "string" ? newest.content.trim() : "";
	const updatedAt =
		typeof newest.updated_at === "string" ? newest.updated_at : "";
	const lastRun = stampDay(content) ?? stampDay(updatedAt);
	return {
		due: lastRun !== (opts.today ?? localToday()),
		lastRun,
		hasStampRow: true,
		// Conditional spread: the `stamp` key itself must be absent for an
		// id-less row, not merely set to undefined (`'stamp' in state`).
		...(newestId ? { stamp: { id: newestId } } : {}),
	};
}
