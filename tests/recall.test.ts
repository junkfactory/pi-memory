import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetBinaryCache } from "../src/bin.js";
import { recallForPrompt } from "../src/recall.js";

const execFileMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({
	execFile: (...args: unknown[]) => execFileMock(...args),
}));

// Same promisified-execFile stub as tests/boot.test.ts: the queue holds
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

function memory(overrides: Record<string, unknown> = {}) {
	return {
		score: 9.6,
		confidence: 1.0,
		id: "abc123",
		title: "Memory title",
		content: "Memory body",
		namespace: "vcs/jj",
		tier: "long",
		created_at: "2026-10-31T00:00:00Z",
		...overrides,
	};
}

function envelope(memories: unknown[], count = memories.length) {
	return JSON.stringify({
		count,
		memories,
		meta: {},
		budget_tokens: 300,
		tokens_used: 42,
		mode: "keyword",
	});
}

// One entry per spawn: binary resolution first, then one per recall attempt.
function queue(...results: Array<string | Error>) {
	execFileMock.queue = results;
}

function recallCall() {
	return execFileMock.mock.calls.find(
		(call) => (call[1] as string[] | undefined)?.[0] === "recall",
	);
}

describe("recallForPrompt", () => {
	beforeEach(() => {
		execFileMock.queue = [];
		execFileMock.mockClear();
		resetBinaryCache();
	});

	it("formats survivors as compact tier/id/title/ns entries with a body", async () => {
		queue("ai-memory 0.10.0", envelope([memory()]));

		const out = await recallForPrompt("what did we decide?");

		expect(out).toContain("<ai-memory recall>");
		expect(out).toContain("[long/abc123] Memory title (vcs/jj)");
		expect(out).toContain("Memory body");
		expect(out).not.toContain("score=");
		expect(out).not.toContain("memory(ies)");
		expect(out).toContain("</ai-memory recall>");
	});

	it("passes the documented argv (semantic tier) with the query truncated to 300 chars", async () => {
		queue("ai-memory 0.10.0", envelope([memory()]));

		await recallForPrompt("x".repeat(400));

		const call = recallCall();
		expect(call?.[0]).toBe("ai-memory");
		expect(call?.[1]).toEqual([
			"recall",
			"-T",
			"semantic",
			"--limit",
			"5",
			"--budget-tokens",
			"1200",
			"--json",
			"--",
			"x".repeat(300),
		]);
		expect(call?.[2]).toMatchObject({ timeout: 5_000 });
	});

	it("does not fall back to keyword when the semantic call succeeds", async () => {
		queue("ai-memory 0.10.0", envelope([memory()]));

		await recallForPrompt("meaningful query");

		const recallCalls = execFileMock.mock.calls.filter(
			(call) => (call[1] as string[] | undefined)?.[0] === "recall",
		);
		expect(recallCalls).toHaveLength(1);
	});

	it("falls back to keyword when the semantic call fails", async () => {
		queue("ai-memory 0.10.0", new Error("exit 1"), envelope([memory()]));

		const out = await recallForPrompt("meaningful query");

		expect(out).toContain("[long/abc123]");
		const argvs = execFileMock.mock.calls
			.filter((call) => (call[1] as string[] | undefined)?.[0] === "recall")
			.map((call) => (call[1] as string[])[2]);
		expect(argvs).toEqual(["semantic", "keyword"]);
	});

	it("keeps a prompt with shell metacharacters as one argv element", async () => {
		queue("ai-memory 0.10.0", envelope([memory()]));

		await recallForPrompt("find; rm -rf / && `id`");

		const argv = recallCall()?.[1] as string[] | undefined;
		expect(argv?.at(-1)).toBe("find; rm -rf / && `id`");
	});

	it("passes a flag-shaped prompt as literal text after --", async () => {
		queue("ai-memory 0.10.0", envelope([memory()]));

		await recallForPrompt("-T semantic --help");

		const argv = recallCall()?.[1] as string[] | undefined;
		expect(argv?.at(-1)).toBe("-T semantic --help");
	});

	it("honors PI_MEMORY_SEMANTIC_FLOOR, clamped to [0,1]", async () => {
		const prev = process.env.PI_MEMORY_SEMANTIC_FLOOR;
		try {
			// Each subcase resets the binary cache so the lookup table below
			// (probe item first) stays deterministic.
			resetBinaryCache();
			process.env.PI_MEMORY_SEMANTIC_FLOOR = "0.9";
			queue(
				"ai-memory 0.10.0",
				envelope([memory({ score: 0.6 })]),
				envelope([memory({ score: 9.9 })]),
			);
			expect(await recallForPrompt("meaningful query")).toBeNull(); // below raised floor

			process.env.PI_MEMORY_SEMANTIC_FLOOR = "5";
			resetBinaryCache();
			queue(
				"ai-memory 0.10.0",
				envelope([memory({ score: 0.99 })]),
				envelope([memory({ score: 1.0 })]),
			);
			expect(await recallForPrompt("meaningful query")).toBeNull(); // 0.99 < clamped 1
			expect(await recallForPrompt("meaningful query")).not.toBeNull(); // boundary inclusive

			process.env.PI_MEMORY_SEMANTIC_FLOOR = "garbage";
			resetBinaryCache();
			queue("ai-memory 0.10.0", envelope([memory({ score: 0.6 })]));
			expect(await recallForPrompt("meaningful query")).not.toBeNull(); // falls back to 0.5
		} finally {
			if (prev === undefined) delete process.env.PI_MEMORY_SEMANTIC_FLOOR;
			else process.env.PI_MEMORY_SEMANTIC_FLOOR = prev;
		}
	});

	it("drops memories below the semantic floor (0.5)", async () => {
		queue("ai-memory 0.10.0", envelope([memory({ score: 0.6 })]));
		expect(await recallForPrompt("meaningful query")).not.toBeNull();
		execFileMock.mockClear();

		// Binary is cached from the first invocation above: no probe item.
		queue(
			envelope([memory({ score: 0.49 })]),
			envelope([memory({ score: 9.9 })]), // must NOT be consumed by a fallback
		);
		expect(await recallForPrompt("meaningful query")).toBeNull();
		// A healthy semantic no-match is final — keyword is noise, not a rescue.
		const recallCalls = execFileMock.mock.calls.filter(
			(call) => (call[1] as string[] | undefined)?.[0] === "recall",
		);
		expect(recallCalls).toHaveLength(1);
	});

	it("keeps only survivors when scores straddle the floor", async () => {
		queue(
			"ai-memory 0.10.0",
			envelope([
				memory({ id: "gold", score: 0.87 }),
				memory({ id: "noise", score: 0.45 }),
			]),
		);

		const out = await recallForPrompt("meaningful query");

		expect(out).toContain("[long/gold]");
		expect(out).not.toContain("[long/noise]");
		expect(out).not.toContain("memory(ies)");
	});

	it("returns null on count 0 (no fallback spawn)", async () => {
		queue("ai-memory 0.10.0", envelope([], 0), envelope([memory()]));
		expect(await recallForPrompt("meaningful query")).toBeNull();
		// count 0 is a healthy answer, not a failure: no keyword fallback.
		const recallCalls = execFileMock.mock.calls.filter(
			(call) => (call[1] as string[] | undefined)?.[0] === "recall",
		);
		expect(recallCalls).toHaveLength(1);
	});

	it("returns null on an empty memories array without fallback", async () => {
		queue("ai-memory 0.10.0", envelope([], 1), envelope([], 1));
		expect(await recallForPrompt("meaningful query")).toBeNull();
		const recallCalls = execFileMock.mock.calls.filter(
			(call) => (call[1] as string[] | undefined)?.[0] === "recall",
		);
		expect(recallCalls).toHaveLength(1);
	});

	it("returns null on malformed JSON (both tiers)", async () => {
		queue("ai-memory 0.10.0", "not json at all", "still not json");
		expect(await recallForPrompt("meaningful query")).toBeNull();
	});

	it("returns null on non-zero exit (both tiers)", async () => {
		queue(
			"ai-memory 0.10.0",
			new Error("Command failed: exit 1"),
			new Error("Command failed: exit 1"),
		);
		expect(await recallForPrompt("meaningful query")).toBeNull();
	});

	it("returns null on timeout (both tiers)", async () => {
		queue("ai-memory 0.10.0", new Error("ETIMEDOUT"), new Error("ETIMEDOUT"));
		expect(await recallForPrompt("meaningful query")).toBeNull();
	});

	it("returns null when the binary cannot be resolved", async () => {
		execFileMock.queue = [
			new Error("spawn ai-memory ENOENT"),
			new Error("spawn ENOENT"),
		];
		expect(await recallForPrompt("meaningful query")).toBeNull();
	});

	it("returns null without spawning on an empty prompt", async () => {
		expect(await recallForPrompt("   ")).toBeNull();
		expect(execFileMock).not.toHaveBeenCalled();
	});

	it("skips ack and short prompts without spawning", async () => {
		for (const prompt of ["ok", "go", "yes continue", "go ahead.", "why?"]) {
			expect(await recallForPrompt(prompt)).toBeNull();
		}
		expect(execFileMock).not.toHaveBeenCalled();
	});

	it("fits the chosen entries into the client content budget", async () => {
		queue(
			"ai-memory 0.10.0",
			envelope([
				memory({ id: "aaa1", content: "a".repeat(500) }),
				memory({ id: "bbb2", content: "b".repeat(600) }),
				memory({ id: "ccc3", content: "c".repeat(700) }),
			]),
		);

		const out = await recallForPrompt("meaningful query");

		expect(out).toContain("[long/aaa1]");
		expect(out).toContain("[long/bbb2]");
		expect(out).not.toContain("[long/ccc3]");
	});

	it("never throws on a row with missing content or id", async () => {
		queue(
			"ai-memory 0.10.0",
			envelope([memory({ content: undefined, id: undefined })]),
		);

		const out = await recallForPrompt("meaningful query");
		expect(out).not.toBeNull();
		expect(out).toContain("Memory title");
	});

	it("renders a row with a missing id without throwing", async () => {
		queue(
			"ai-memory 0.10.0",
			envelope([memory({ id: undefined, content: "body without id" })]),
		);

		const out = await recallForPrompt("meaningful query");

		expect(out).toContain("[long/] Memory title (vcs/jj)");
		expect(out).toContain("body without id");
	});

	it("skips a row that would exceed the content budget but keeps later ones", async () => {
		queue(
			"ai-memory 0.10.0",
			envelope([
				memory({ id: "firstA", content: "a".repeat(800) }),
				memory({ id: "secondB", content: "b".repeat(800) }),
				memory({ id: "thirdC", content: "c".repeat(100) }),
			]),
		);

		const out = await recallForPrompt("meaningful query");

		expect(out).toContain("[long/firstA]");
		expect(out).toContain("[long/thirdC]");
		expect(out).not.toContain("[long/secondB]");
	});

	it("keeps the first survivor and truncates an oversized body", async () => {
		queue(
			"ai-memory 0.10.0",
			envelope([memory({ id: "big1", content: "x".repeat(1000) })]),
		);

		const out = await recallForPrompt("meaningful query");

		expect(out).toContain("[long/big1]");
		expect(out).toContain(`${"x".repeat(800)}…`);
		expect(out).not.toContain("x".repeat(801));
	});

	it("redacts db path lines from recalled content", async () => {
		queue(
			"ai-memory 0.10.0",
			envelope([
				memory({ content: "keep this\ndb: /Users/me/memory.db (schema=v80)" }),
			]),
		);

		const out = await recallForPrompt("meaningful query");

		expect(out).toContain("keep this");
		expect(out).not.toContain("memory.db");
		expect(out).toContain("[redacted db path line]");
	});

	it("warns exactly once per process across failures", async () => {
		vi.resetModules();
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const fresh = await import("../src/recall.js");

		queue("ai-memory 0.10.0", new Error("exit 1"), new Error("exit 1b"));
		await expect(
			fresh.recallForPrompt("first meaningful prompt"),
		).resolves.toBeNull();
		queue("ai-memory 0.10.0", new Error("exit 2"), new Error("exit 2b"));
		await expect(
			fresh.recallForPrompt("second meaningful prompt"),
		).resolves.toBeNull();

		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy.mock.calls[0][0]).toContain("[pi-memory]");
		warnSpy.mockRestore();
	});
});
