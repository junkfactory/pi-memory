import { describe, expect, it } from "vitest";
import { buildFacts, factsDue } from "../src/facts.js";

// The renderer reads the operator's zone; pin it so expectations never drift
// with the host.
process.env.TZ = "America/Los_Angeles";

const INSTANT = new Date("2026-12-10T05:43:17Z");
const MODEL = { provider: "opencode-go", id: "qwen3.8-flash" };

describe("buildFacts", () => {
	it("renders thinking level, zone, local and UTC time without model text", () => {
		// 05:43Z is 21:43 the previous day in Los Angeles.
		expect(buildFacts(INSTANT, MODEL, "high").text).toBe(
			"<session-facts>think=high tz=America/Los_Angeles local=2026-12-09T21:43-08:00 utc=2026-12-10T05:43Z</session-facts>",
		);
	});

	it("omits thinking level and model text when unset", () => {
		const facts = buildFacts(INSTANT);

		expect(facts.text).not.toContain("think=");
		expect(facts.text).not.toContain("model=");
		expect(facts.text).toContain("tz=");
		// The model still decides re-injection even when the text drops it.
		expect(facts.signature).toContain("unknown");
	});

	it("renders a half-hour offset zone", () => {
		process.env.TZ = "Asia/Kolkata";
		try {
			expect(buildFacts(INSTANT, MODEL).text).toContain("+05:30");
		} finally {
			process.env.TZ = "America/Los_Angeles";
		}
	});
});

describe("factsDue", () => {
	const facts = buildFacts(INSTANT, MODEL, "high");
	const mark = { signature: facts.signature, at: INSTANT.getTime() };

	it("injects on the first prompt", () => {
		expect(factsDue(null, facts, INSTANT.getTime())).toBe(true);
	});

	it("skips a repeat inside half an hour", () => {
		expect(factsDue(mark, facts, INSTANT.getTime() + 29 * 60_000)).toBe(false);
	});

	it("injects once the mark is half an hour old", () => {
		expect(factsDue(mark, facts, INSTANT.getTime() + 30 * 60_000)).toBe(true);
	});

	it("changes the signature on a new UTC hour or model", () => {
		const nextHour = buildFacts(
			new Date("2026-12-10T06:05:00Z"),
			MODEL,
			"high",
		);
		const otherModel = buildFacts(
			INSTANT,
			{ provider: "anthropic", id: "claude-x" },
			"high",
		);

		expect(nextHour.signature).not.toBe(facts.signature);
		expect(otherModel.signature).not.toBe(facts.signature);
	});
});
