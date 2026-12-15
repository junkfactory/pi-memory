import { beforeEach, describe, expect, it, vi } from "vitest";

const binMock = vi.hoisted(() => ({
	spawnOk: vi.fn(),
	resolveBinary: vi.fn(),
}));

// Routine state is one CLI read: stub the spawn seam so cases feed exact
// `ai-memory list --json` envelopes and nothing touches the operator DB.
vi.mock("../src/bin.js", () => ({
	spawnOk: (...args: unknown[]) => binMock.spawnOk(...args),
	resolveBinary: () => binMock.resolveBinary(),
}));

import {
	routineState,
	STAMP_NAMESPACE,
	STAMP_TAGS,
	STAMP_TITLE,
} from "../src/routine.js";

// The reader converts stamp timestamps to local days, so these cases must not
// drift with the host zone.
process.env.TZ = "America/Los_Angeles";

const TODAY = "2026-12-02";

/** Exact argv the stamp query must issue; a dropped flag cannot hide here. */
const LIST_ARGS = [
	"list",
	"-n",
	"pi-memory-config",
	"--json",
	"--limit",
	"200",
];

/** One `ai-memory list --json` envelope holding the given rows. */
const envelope = (...rows: unknown[]) => JSON.stringify({ memories: rows });

/** One `ai-memory list --json` stamp row; rows carry an id and a version. */
const stamp = (
	content: unknown,
	updatedAt: unknown,
	title: unknown = STAMP_TITLE,
	id?: string,
	version?: number,
) => ({ id, version, title, content, updated_at: updatedAt });

const expectStampQuery = (bin = "ai-memory") =>
	expect(binMock.spawnOk).toHaveBeenCalledWith(
		bin,
		LIST_ARGS,
		10_000,
		undefined,
	);

beforeEach(() => {
	binMock.spawnOk.mockReset();
	binMock.resolveBinary.mockReset();
	binMock.resolveBinary.mockResolvedValue("ai-memory");
	binMock.spawnOk.mockResolvedValue(envelope());
});

describe("routineState", () => {
	it("is due and never-run when no stamp row exists", async () => {
		// A row under an unrelated title is not a stamp.
		binMock.spawnOk.mockResolvedValue(
			envelope(stamp("2026-12-01T10:00:00Z", "2026-12-01T10:00:00Z", "other")),
		);

		const state = await routineState({ today: TODAY });

		expect(state).toEqual({ due: true, lastRun: null, hasStampRow: false });
		expect(state.stamp).toBeUndefined();
		// The key itself must be absent, not merely undefined-valued.
		expect("stamp" in state).toBe(false);
		expectStampQuery();
	});

	it("reads the date off the stamp content and is due when stale", async () => {
		binMock.spawnOk.mockResolvedValue(
			envelope(stamp("2026-12-01T10:00:00+01:00", "2026-12-01T09:00:00Z")),
		);

		const state = await routineState({ today: TODAY });

		expect(state).toEqual({
			due: true,
			lastRun: "2026-12-01",
			hasStampRow: true,
		});
		expectStampQuery();
	});

	it("is not due when the stamp holds today", async () => {
		binMock.spawnOk.mockResolvedValue(
			envelope(stamp("2026-12-02T08:15:00Z", "2026-12-02T08:15:00Z")),
		);

		const state = await routineState({ today: TODAY });

		expect(state).toEqual({ due: false, lastRun: TODAY, hasStampRow: true });
	});

	it("takes the newest updated_at when duplicate stamp rows exist", async () => {
		binMock.spawnOk.mockResolvedValue(
			envelope(
				stamp("2026-11-20T10:00:00Z", "2026-11-20T10:00:00Z"),
				stamp("2026-12-01T10:00:00Z", "2026-12-01T12:00:00Z"),
			),
		);

		const state = await routineState({ today: TODAY, bin: "/opt/ai-memory" });

		expect(state).toEqual({
			due: true,
			lastRun: "2026-12-01",
			hasStampRow: true,
		});
		expect(state.hasStampRow).toBe(true);
		expect(binMock.resolveBinary).not.toHaveBeenCalled();
		expectStampQuery("/opt/ai-memory");
	});

	it("surfaces the id of the newest stamp row", async () => {
		binMock.spawnOk.mockResolvedValue(
			envelope(
				stamp(
					"2026-11-20T10:00:00Z",
					"2026-11-20T10:00:00Z",
					STAMP_TITLE,
					"mem_old",
					3,
				),
				stamp(
					"2026-12-01T10:00:00Z",
					"2026-12-01T12:00:00Z",
					STAMP_TITLE,
					"mem_new",
					4,
				),
			),
		);

		const state = await routineState({ today: TODAY });

		// Only the newest row's id: the older row is not the stamp to update.
		expect(state.stamp).toEqual({ id: "mem_new" });
		expectStampQuery();
	});

	it("yields no stamp id when the newest row has no id", async () => {
		binMock.spawnOk.mockResolvedValue(
			envelope(
				stamp("2026-12-01T10:00:00Z", "2026-12-01T12:00:00Z", STAMP_TITLE, ""),
			),
		);

		const state = await routineState({ today: TODAY });

		expect(state.stamp).toBeUndefined();
		// The key itself must be absent, not merely undefined-valued.
		expect("stamp" in state).toBe(false);
		expect(state.hasStampRow).toBe(true);
		expect(state).toEqual({
			due: true,
			lastRun: "2026-12-01",
			hasStampRow: true,
		});
	});

	// The newest row decides, even when it is the id-less one: an older
	// readable row must not be picked as the stamp to update.
	it("yields no stamp id when the newest of two rows has none", async () => {
		binMock.spawnOk.mockResolvedValue(
			envelope(
				stamp(
					"2026-11-20T10:00:00Z",
					"2026-11-20T10:00:00Z",
					STAMP_TITLE,
					"mem_old",
					3,
				),
				stamp("2026-12-01T10:00:00Z", "2026-12-01T12:00:00Z", STAMP_TITLE),
			),
		);

		const state = await routineState({ today: TODAY });

		expect(state.hasStampRow).toBe(true);
		expect(state.stamp).toBeUndefined();
		// The key itself must be absent, not merely undefined-valued.
		expect("stamp" in state).toBe(false);
		expectStampQuery();
	});

	it("does not let a malformed updated_at win the newest race", async () => {
		binMock.spawnOk.mockResolvedValue(
			envelope(
				stamp("2026-12-01T10:00:00Z", ""),
				stamp("2026-11-20T10:00:00Z", "2026-11-20T10:00:00Z"),
			),
		);

		// The garbage-updated_at row sorts last (coerced to 0): the valid
		// row is newest, so its content — not the garbage row's newer
		// content — provides the date.
		expect(await routineState({ today: TODAY })).toEqual({
			due: true,
			lastRun: "2026-11-20",
			hasStampRow: true,
		});
	});

	it("falls back to the updated_at date when the content is malformed", async () => {
		binMock.spawnOk.mockResolvedValue(
			envelope(stamp("ran earlier", "2026-12-01T09:00:00Z")),
		);
		expect(await routineState({ today: TODAY })).toEqual({
			due: true,
			lastRun: "2026-12-01",
			hasStampRow: true,
		});

		// Neither source yields a date: due with no recorded run.
		binMock.spawnOk.mockResolvedValue(envelope(stamp("ran earlier", "")));
		expect(await routineState({ today: TODAY })).toEqual({
			due: true,
			lastRun: null,
			hasStampRow: true,
		});
	});

	it("rejects on non-JSON stdout", async () => {
		binMock.spawnOk.mockResolvedValue("ai-memory: not json");

		await expect(routineState({ today: TODAY })).rejects.toThrow(SyntaxError);
	});

	it("propagates a spawn failure", async () => {
		binMock.spawnOk.mockRejectedValue(new Error("db locked"));

		await expect(routineState({ today: TODAY })).rejects.toThrow("db locked");
	});

	it("forwards an abort signal to the CLI spawn", async () => {
		const controller = new AbortController();

		await routineState({ today: TODAY, signal: controller.signal });

		// Guards the routine→spawnOk hop: a dropped signal would regress the
		// ledger's abort behavior while every other case still passes.
		expect(binMock.spawnOk).toHaveBeenCalledWith(
			"ai-memory",
			LIST_ARGS,
			10_000,
			controller.signal,
		);
	});

	it("reads a late-evening UTC stamp as the local day it was written", async () => {
		// 2026-12-09 21:01 PST, already 2026-12-10T05:01Z.
		binMock.spawnOk.mockResolvedValue(
			envelope(stamp("2026-12-10T05:01:17Z", "2026-12-10T05:01:17Z")),
		);

		expect(await routineState({ today: "2026-12-09" })).toEqual({
			due: false,
			lastRun: "2026-12-09",
			hasStampRow: true,
		});
	});

	it("keeps a bare local date stamp as written", async () => {
		binMock.spawnOk.mockResolvedValue(
			envelope(stamp(TODAY, "2026-12-02T08:15:00Z")),
		);

		expect(await routineState({ today: TODAY })).toEqual({
			due: false,
			lastRun: TODAY,
			hasStampRow: true,
		});
	});

	it("converts a nanosecond updated_at fallback to the local day", async () => {
		binMock.spawnOk.mockResolvedValue(
			envelope(stamp("", "2026-12-10T05:01:17.495807238+00:00")),
		);

		expect(await routineState({ today: "2026-12-09" })).toEqual({
			due: false,
			lastRun: "2026-12-09",
			hasStampRow: true,
		});
	});
});

describe("stamp constants", () => {
	it("names the stamp row the routine writes and updates in place", () => {
		expect(STAMP_NAMESPACE).toBe("pi-memory-config");
		expect(STAMP_TITLE).toBe("self-improvement routine run");
		expect(STAMP_TAGS).toBe("routine-run");
	});
});
