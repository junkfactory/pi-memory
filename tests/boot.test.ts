import { homedir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetBinaryCache, resolveBinary } from "../src/bin.js";
import { BOOT_MARKER, bootSection } from "../src/boot.js";

const execFileMock = vi.hoisted(() => vi.fn());
const routineMock = vi.hoisted(() => ({ routineState: vi.fn() }));

vi.mock("node:child_process", () => ({
	execFile: (...args: unknown[]) => execFileMock(...args),
}));

// The due line comes from one CLI read in routine.ts; stub that seam so the
// cases feed states directly and no test spawns ai-memory for the stamp.
// Real constants spread through (STAMP_TITLE) so the dropStampRows fixture
// cannot drift from the production title.
vi.mock("../src/routine.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/routine.js")>();
	return {
		...actual,
		routineState: (...args: unknown[]) => routineMock.routineState(...args),
	};
});

// node:child_process is mocked, so promisify wraps our mock. Easier to
// stub the promisified call target: promisify(execFile) calls execFile with
// (file, args, options, callback). Provide a callback-style impl.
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

const TODAY = "2026-10-31";

beforeEach(() => {
	routineMock.routineState.mockReset();
	routineMock.routineState.mockResolvedValue({
		due: true,
		lastRun: null,
		hasStampRow: false,
	});
});

/** bootSection with a pinned date; the routine state itself is mocked. */
const boot = () => bootSection({ today: TODAY });

describe("bootSection", () => {
	beforeEach(() => {
		execFileMock.queue = [];
	});

	it("returns formatted section on success", async () => {
		execFileMock.queue = ["# ai-memory boot: info\nversion: 0.10.0"];
		const out = await boot();
		expect(out).toContain(
			`\n\n${BOOT_MARKER}\n# ai-memory boot: info\nversion: 0.10.0`,
		);
		expect(out).toContain("# Memory usage");
		expect(out).toContain("Destructive");
		expect(out).toContain("memory_stamp");
		expect(out).not.toContain("ai-memory update");
		expect(execFileMock).toHaveBeenCalledWith(
			"ai-memory",
			["boot", "--quiet", "--no-header", "--budget-tokens", "1000"],
			expect.objectContaining({ timeout: 10_000 }),
			expect.any(Function),
		);
	});

	it("drops routine-stamp boot rows but keeps ordinary rows", async () => {
		execFileMock.queue = [
			"# ai-memory boot: ok\n- [long/abc1234] self-improvement routine run (ns=pi-memory-config, p=5, 1d ago)\n- [mid/def5678] keep me",
		];
		const out = (await boot()) ?? "";

		expect(out).toContain("- [mid/def5678] keep me");
		expect(out).not.toContain("] self-improvement routine run (");
		// Only the stamp row was present as a fact; the due line still renders.
		expect(out).toContain("# self-improvement: routine due");
	});

	it("renders header and due line when the only boot row is the stamp", async () => {
		execFileMock.queue = [
			"# ai-memory boot: ok\n- [long/abc1234] self-improvement routine run (ns=pi-memory-config, p=5, 1d ago)",
		];
		const out = (await boot()) ?? "";

		expect(out).toContain("# ai-memory boot: ok");
		expect(out).toContain("# self-improvement: routine due");
		expect(out).not.toContain("] self-improvement routine run (");
	});

	it("returns null on empty output (quiet + empty DB)", async () => {
		execFileMock.queue = ["  \n  "];
		await expect(boot()).resolves.toBeNull();
	});

	it("returns null on non-zero exit", async () => {
		execFileMock.queue = [new Error("exit 1")];
		await expect(boot()).resolves.toBeNull();
	});

	it("returns null when binary is missing", async () => {
		execFileMock.queue = [new Error("spawn ai-memory ENOENT")];
		await expect(boot()).resolves.toBeNull();
	});
});

describe("routine due line", () => {
	beforeEach(() => {
		execFileMock.queue = [
			"# ai-memory boot: ok\n#   db: /Users/me/memory.db (schema=v80)\n- [long/fad33ada] some memory",
		];
	});

	it("flags the routine as never run when no stamp row exists", async () => {
		const out = await boot();
		const section = out ?? "";

		expect(routineMock.routineState).toHaveBeenCalledWith({
			bin: "ai-memory",
			today: TODAY,
		});

		expect(out).toContain(
			"# self-improvement: routine due (last run: never) — run the AGENTS.md routine first",
		);
		// Inside the boot block: after the marker and rows, before OPS.
		expect(section.indexOf(BOOT_MARKER)).toBeLessThan(
			section.indexOf("# self-improvement:"),
		);
		expect(section.indexOf("- [long/fad33ada]")).toBeLessThan(
			section.indexOf("# self-improvement:"),
		);
		expect(section.indexOf("# self-improvement:")).toBeLessThan(
			section.indexOf("# Memory usage"),
		);
		// Composed before redaction, so db redaction still applies.
		expect(out).not.toContain("memory.db");
	});

	it("shows the stale last-run date when the routine is due", async () => {
		routineMock.routineState.mockResolvedValue({
			due: true,
			lastRun: "2026-10-30",
			hasStampRow: true,
		});

		const out = await boot();

		expect(out).toContain(
			"# self-improvement: routine due (last run: 2026-10-30) — run the AGENTS.md routine first",
		);
	});

	it("omits the line when the routine already ran today", async () => {
		routineMock.routineState.mockResolvedValue({
			due: false,
			lastRun: TODAY,
			hasStampRow: true,
		});

		const out = await boot();

		expect(out).not.toContain("# self-improvement: routine due");
		expect(out).toContain(BOOT_MARKER);
		expect(out).toContain("# Memory usage");
	});

	it("drops the line but keeps the section when routine state cannot be read", async () => {
		routineMock.routineState.mockRejectedValueOnce(
			new Error("ai-memory: db locked"),
		);

		const out = await boot();

		expect(out).not.toContain("# self-improvement: routine due");
		expect(out).toContain(`${BOOT_MARKER}\n# ai-memory boot: ok`);
		expect(out).toContain("# Memory usage");
	});
});

describe("global boot merge", () => {
	const cwdBody =
		"# ai-memory boot: ok\n#   version: 0.10.0\n- [long/aaaaaaa] cwd memory";
	const globalArgs = [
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

	beforeEach(() => {
		execFileMock.queue = [];
	});

	it("keeps global rows when the cwd pass succeeds with empty output", async () => {
		execFileMock.queue = [
			"  \n  ",
			"# ai-memory boot: global\n- [long/ccccccc] global only",
		];

		const out = await boot();

		expect(out).toContain(BOOT_MARKER);
		expect(out).toContain("- [long/ccccccc] global only");
		expect(out).toContain("# self-improvement: routine due");
		expect(execFileMock).toHaveBeenCalledWith(
			"ai-memory",
			globalArgs,
			expect.objectContaining({ timeout: 10_000 }),
			expect.any(Function),
		);
	});

	it("returns null when the cwd pass is empty and the global pass fails", async () => {
		execFileMock.queue = ["  \n  ", new Error("exit 2")];

		await expect(boot()).resolves.toBeNull();
	});

	it("leaves the section unchanged when the global pass fails", async () => {
		execFileMock.queue = [cwdBody, new Error("exit 2")];

		const out = await boot();

		expect(out).toContain(cwdBody);
		expect(out).not.toContain("bbbbbbb");
		expect(execFileMock).toHaveBeenCalledWith(
			"ai-memory",
			globalArgs,
			expect.objectContaining({ timeout: 10_000 }),
			expect.any(Function),
		);
	});

	it("leaves the section unchanged when the global pass is empty", async () => {
		execFileMock.queue = [cwdBody, "# ai-memory boot: global\n"];

		const out = await boot();

		expect(out).toContain(cwdBody);
		expect(out).not.toContain("ai-memory boot: global");
	});

	it("drops a global row whose id already appears in the cwd rows", async () => {
		execFileMock.queue = [
			cwdBody,
			"# ai-memory boot: global\n- [long/aaaaaaa] cwd memory\n- [long/ccccccc] global only",
		];

		const out = (await boot()) ?? "";

		expect(out.match(/aaaaaaa/g)).toHaveLength(1);
		expect(out).toContain("- [long/ccccccc] global only");
		expect(out.match(/- \[long\//g)).toHaveLength(2);
	});

	it("appends distinct global rows after the cwd rows, before the due line", async () => {
		execFileMock.queue = [
			cwdBody,
			"# ai-memory boot: global\n- [long/ccccccc] global only",
		];

		const out = (await boot()) ?? "";

		const cwdRow = out.indexOf("- [long/aaaaaaa] cwd memory");
		const globalRow = out.indexOf("- [long/ccccccc] global only");
		expect(cwdRow).toBeGreaterThanOrEqual(0);
		expect(globalRow).toBeGreaterThan(cwdRow);
		expect(globalRow).toBeLessThan(out.indexOf("# self-improvement:"));
		expect(out.indexOf(BOOT_MARKER)).toBeLessThan(cwdRow);
	});

	it("keeps only the global pass's rows, not its header lines", async () => {
		execFileMock.queue = [
			cwdBody,
			"# ai-memory boot: global\n#   db: /Users/me/memory.db\n#   tier: semantic\n- [short/bbbbbbb] global only",
		];

		const out = (await boot()) ?? "";

		expect(out).toContain("- [short/bbbbbbb] global only");
		expect(out).not.toContain("ai-memory boot: global");
		expect(out).not.toContain("tier: semantic", "only the cwd header remains");
		expect(out.split(`\n\n${BOOT_MARKER}\n`)).toHaveLength(2);
	});
});

describe("fallback spawn", () => {
	beforeEach(() => {
		execFileMock.queue = [];
	});

	it("retries at ~/.cargo/bin when the bare name fails", async () => {
		execFileMock.queue = [
			new Error("spawn ai-memory ENOENT"),
			"# ai-memory boot: info",
		];
		const out = await boot();
		expect(out).toContain(BOOT_MARKER);
		expect(execFileMock).toHaveBeenCalledWith(
			join(homedir(), ".cargo", "bin", "ai-memory"),
			["boot", "--quiet", "--no-header", "--budget-tokens", "1000"],
			expect.objectContaining({ timeout: 10_000 }),
			expect.any(Function),
		);
	});

	it("returns null and warns exactly once when both spawns fail", async () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		execFileMock.queue = [
			new Error("spawn ai-memory ENOENT"),
			new Error("spawn ENOENT"),
		];
		await expect(boot()).resolves.toBeNull();
		await expect(boot()).resolves.toBeNull();
		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy.mock.calls[0][0]).toContain("[pi-memory]");
		warnSpy.mockRestore();
	});
});

describe("redactPaths (via bootSection)", () => {
	it("strips the db path line, keeps the rest", async () => {
		execFileMock.queue = [
			"# ai-memory boot: ok\n#   version: 0.10.0\n#   db: /Users/amielmontecillo/.agents/memory/ai-memory.db (schema=v80, 6 memories)\n#   tier: semantic\n- [long/fad33ada] some memory",
		];
		const out = await boot();
		expect(out).toBeDefined();
		expect(out).not.toContain(".agents/memory");
		expect(out).toContain("#   version: 0.10.0");
		expect(out).toContain("- [long/fad33ada] some memory");
	});

	it("strips a db line without comment decoration", async () => {
		execFileMock.queue = [
			"# ai-memory boot: ok\ndb: /Users/me/memory.db (schema=v80)\n#   tier: semantic",
		];
		const out = await boot();
		expect(out).not.toContain("memory.db");
		expect(out).toContain("#   tier: semantic");
	});
});

describe("resolveBinary", () => {
	beforeEach(() => {
		execFileMock.queue = [];
		execFileMock.mockClear();
		resetBinaryCache();
	});

	it("caches a positive probe and skips re-probing", async () => {
		execFileMock.queue = ["ai-memory 0.10.0"];

		await expect(resolveBinary()).resolves.toBe("ai-memory");
		await expect(resolveBinary()).resolves.toBe("ai-memory");
		expect(execFileMock).toHaveBeenCalledTimes(1);
	});

	it("treats a miss as valid for 60s, then re-probes for a fresh install", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(0);
		try {
			execFileMock.queue = [
				new Error("spawn ENOENT"),
				new Error("spawn ENOENT"),
			];
			await expect(resolveBinary()).resolves.toBeNull();
			expect(execFileMock).toHaveBeenCalledTimes(2);

			// Inside the TTL a miss is reused: no probe spawns at all.
			vi.setSystemTime(30_000);
			await expect(resolveBinary()).resolves.toBeNull();
			expect(execFileMock).toHaveBeenCalledTimes(2);

			// Past the TTL it re-probes and a fresh install self-heals.
			vi.setSystemTime(61_000);
			execFileMock.queue = ["ai-memory 0.10.0"];
			await expect(resolveBinary()).resolves.toBe("ai-memory");
			expect(execFileMock).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});
});
