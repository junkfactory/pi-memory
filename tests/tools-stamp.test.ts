import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetBinaryCache } from "../src/bin.js";
import { memoryStampTool } from "../src/tools.js";

const execFileMock = vi.hoisted(() => vi.fn());
const routineMock = vi.hoisted(() => ({ routineState: vi.fn() }));

vi.mock("node:child_process", () => ({
	execFile: (...args: unknown[]) => execFileMock(...args),
}));

// The stamp row is read through routineState; keeping that pure here means
// these tests never touch the operator's real stamp row.
vi.mock("../src/routine.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/routine.js")>();
	return {
		...actual,
		routineState: (...args: unknown[]) => routineMock.routineState(...args),
	};
});

// Same promisified-execFile stub as tests/tools-write.test.ts: the queue holds
// stdout strings or Errors, one per spawn attempt.
execFileMock.mockImplementation(
	(
		_file: unknown,
		_args: unknown,
		_opts: unknown,
		cb: (err: Error | null, out: { stdout: string }) => void,
	) => {
		const result = execFileMock.queue?.shift();
		if (result instanceof Error) cb(result, { stdout: "" });
		else cb(null, { stdout: result ?? "" });
	},
);

const VERSION_PROBE = "ai-memory 0.10.0";
const ID = "66585a0a-407b-4625-ad72-bfef8ce8a024";
/** `date '+%Y-%m-%dT%H:%M:%S%z'` equivalent. */
const STAMP_FORMAT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{4}$/;

function memory(overrides: Record<string, unknown> = {}) {
	return {
		id: ID,
		title: "self-improvement routine run",
		content: "2026-12-01T10:00:00+0100",
		namespace: "pi-memory-config",
		tier: "long",
		priority: 5,
		version: 1,
		created_at: "2026-12-01T09:00:00Z",
		updated_at: "2026-12-01T09:00:00Z",
		...overrides,
	};
}

/** `get --json` envelope: `{ links, memory }` (verified live, v0.10.0). */
function getEnvelope(row: Record<string, unknown>) {
	return JSON.stringify({ links: [], memory: row });
}

function queue(...results: Array<string | Error>) {
	execFileMock.queue = results;
}

function callsOf(subcommand: string) {
	return execFileMock.mock.calls.filter(
		(call) => (call[1] as string[] | undefined)?.[0] === subcommand,
	);
}

function argvOf(subcommand: string) {
	return callsOf(subcommand)[0]?.[1] as string[] | undefined;
}

function body(result: { content: Array<{ text: string }> }) {
	return result.content[0]?.text ?? "";
}

/** State of a routine that has never run: no stamp row yet. */
function neverRun() {
	return { due: true, lastRun: null, hasStampRow: false };
}

/** State of a routine that ran before: one stamp row to update in place. */
function ranBefore() {
	return {
		due: false,
		lastRun: "2026-12-01",
		hasStampRow: true,
		stamp: { id: ID },
	};
}

beforeEach(() => {
	execFileMock.queue = [];
	execFileMock.mockClear();
	resetBinaryCache();
	routineMock.routineState.mockReset();
});

describe("memory_stamp", () => {
	it("stores the first stamp row when none exists", async () => {
		routineMock.routineState.mockResolvedValue(neverRun());
		queue(VERSION_PROBE, JSON.stringify(memory({ version: 1 })));

		const result = await memoryStampTool.execute("call-1", {}, undefined);

		expect(result.isError).toBeUndefined();
		expect(argvOf("store")).toEqual([
			"store",
			"--json",
			"-T",
			"self-improvement routine run",
			"-c",
			expect.stringMatching(STAMP_FORMAT),
			"-t",
			"long",
			"-n",
			"pi-memory-config",
			"--tags",
			"routine-run",
			"-p",
			"5",
			"--kind",
			"event",
		]);
		expect(body(result)).toContain(
			"stored [long/66585a0] self-improvement routine run",
		);
		expect(body(result)).toContain("(ns=pi-memory-config, p=5, version=1)");
		// No existing row: neither get nor update may run.
		expect(callsOf("get")).toHaveLength(0);
		expect(callsOf("update")).toHaveLength(0);
	});

	it("updates the stamp row in place behind the version gate", async () => {
		routineMock.routineState.mockResolvedValue(ranBefore());
		queue(
			VERSION_PROBE,
			getEnvelope(memory({ version: 3 })),
			JSON.stringify(memory({ version: 4 })),
		);

		const result = await memoryStampTool.execute("call-1", {}, undefined);

		expect(result.isError).toBeUndefined();
		expect(argvOf("get")).toEqual(["get", "--json", ID]);
		const argv = argvOf("update") ?? [];
		expect(argv.slice(0, 3)).toEqual(["update", "--json", "-c"]);
		expect(argv[3]).toMatch(STAMP_FORMAT);
		expect(argv.slice(4)).toEqual([
			"--tags",
			"routine-run",
			"--expected-version",
			"3",
			ID,
		]);
		// The stamp row is updated, never duplicated.
		expect(callsOf("store")).toHaveLength(0);
		expect(body(result)).toContain(
			"updated [long/66585a0] self-improvement routine run — version 3 -> 4",
		);
	});

	// The branch must key on the stamp row, not the due flag: a stamp from
	// an earlier day is still due, and still one row to update.
	it("updates when due but the stamp row exists", async () => {
		routineMock.routineState.mockResolvedValue({
			due: true,
			lastRun: "2026-12-01",
			hasStampRow: true,
			stamp: { id: ID },
		});
		queue(
			VERSION_PROBE,
			getEnvelope(memory({ version: 3 })),
			JSON.stringify(memory({ version: 4 })),
		);

		const result = await memoryStampTool.execute("call-1", {}, undefined);

		expect(result.isError).toBeUndefined();
		expect(callsOf("store")).toHaveLength(0);
		expect(callsOf("update")).toHaveLength(1);
		expect(argvOf("update")).toContain("--expected-version");
	});

	// A store that wrote the row but returned unparseable JSON is a write,
	// not a failure: the result must not be isError and must not throw.
	it("reports the write when the store reply is unparseable", async () => {
		routineMock.routineState.mockResolvedValue(neverRun());
		queue(VERSION_PROBE, "not json");

		const result = await memoryStampTool.execute("call-1", {}, undefined);

		expect(result.isError).toBeUndefined();
		expect(body(result)).toContain("row written; response not parseable");
	});

	it("reports the write when the update reply is unparseable", async () => {
		routineMock.routineState.mockResolvedValue(ranBefore());
		queue(VERSION_PROBE, getEnvelope(memory({ version: 3 })), "not json");

		const result = await memoryStampTool.execute("call-1", {}, undefined);

		expect(result.isError).toBeUndefined();
		expect(body(result)).toContain("row written; response not parseable");
	});

	// A stamp row exists but its id is unusable: storing would create a
	// second row. The tool must fail loudly and spawn nothing.
	it("refuses to store when the stamp row exists but is unreadable", async () => {
		routineMock.routineState.mockResolvedValue({
			due: true,
			lastRun: null,
			hasStampRow: true,
		});
		queue(VERSION_PROBE);

		const result = await memoryStampTool.execute("call-1", {}, undefined);

		expect(result.isError).toBe(true);
		expect(body(result)).toContain(
			"stamp row exists but is unreadable (no id) — not storing a second row; fix or delete it manually (memory_delete is user-gated)",
		);
		// The guard fires before any write spawn: no second row is written.
		expect(callsOf("store")).toHaveLength(0);
		expect(callsOf("get")).toHaveLength(0);
		expect(callsOf("update")).toHaveLength(0);
	});

	it("returns isError when the store spawn fails", async () => {
		routineMock.routineState.mockResolvedValue(neverRun());
		queue(VERSION_PROBE, new Error("store exited with status 1"));

		const result = await memoryStampTool.execute("call-1", {}, undefined);

		expect(result.isError).toBe(true);
		expect(body(result)).toContain("stamp store failed: store exited");
		expect(callsOf("get")).toHaveLength(0);
		expect(callsOf("update")).toHaveLength(0);
	});

	it("returns isError when the binary is missing", async () => {
		queue(new Error("spawn ENOENT"), new Error("spawn ENOENT"));

		const result = await memoryStampTool.execute("call-1", {}, undefined);

		expect(result.isError).toBe(true);
		expect(body(result)).toContain("ai-memory binary not found");
		expect(routineMock.routineState).not.toHaveBeenCalled();
		expect(callsOf("store")).toHaveLength(0);
	});

	it("returns isError when the stamp read fails", async () => {
		queue(VERSION_PROBE);
		routineMock.routineState.mockRejectedValue(new Error("EACCES"));

		const result = await memoryStampTool.execute("call-1", {}, undefined);

		expect(result.isError).toBe(true);
		expect(body(result)).toContain("stamp state read failed: EACCES");
		expect(callsOf("store")).toHaveLength(0);
		expect(callsOf("update")).toHaveLength(0);
	});

	it("returns isError when the pre-flight get fails", async () => {
		routineMock.routineState.mockResolvedValue(ranBefore());
		queue(VERSION_PROBE, new Error(`not found: ${ID}`));

		const result = await memoryStampTool.execute("call-1", {}, undefined);

		expect(result.isError).toBe(true);
		expect(body(result)).toContain("get failed");
		expect(callsOf("update")).toHaveLength(0);
	});

	it("returns isError when the gate has no integer version", async () => {
		routineMock.routineState.mockResolvedValue(ranBefore());
		queue(VERSION_PROBE, getEnvelope(memory({ version: "3" })));

		const result = await memoryStampTool.execute("call-1", {}, undefined);

		expect(result.isError).toBe(true);
		expect(body(result)).toContain("no integer `version`");
		expect(callsOf("update")).toHaveLength(0);
	});

	it("surfaces a version conflict as isError", async () => {
		routineMock.routineState.mockResolvedValue(ranBefore());
		queue(
			VERSION_PROBE,
			getEnvelope(memory({ version: 3 })),
			new Error("CONFLICT: expected_version=3 but stored version=4"),
		);

		const result = await memoryStampTool.execute("call-1", {}, undefined);

		expect(result.isError).toBe(true);
		expect(body(result)).toContain("failed: CONFLICT");
	});
});
