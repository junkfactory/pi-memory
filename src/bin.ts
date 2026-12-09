import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const FALLBACK_BIN = join(homedir(), ".cargo", "bin", "ai-memory");

/** Run `bin args` and return stdout. Rejects when the spawn fails or exits non-zero. */
export async function spawnOk(
	bin: string,
	args: string[],
	timeout: number,
	signal?: AbortSignal,
): Promise<string> {
	const { stdout } = await run(bin, args, { timeout, signal });
	return stdout;
}

const NEGATIVE_TTL_MS = 60_000;
let cachedBinary: string | null | undefined; // undefined = never probed
let cachedAt = 0;

// Test hook: module cache would otherwise leak between test cases.
export function resetBinaryCache(): void {
	cachedBinary = undefined;
	cachedAt = 0;
}

/**
 * First usable ai-memory binary: bare `ai-memory` (PATH), then
 * `~/.cargo/bin/ai-memory`. Null when neither spawns. Never throws.
 *
 * A positive result is cached for the process (the resolved path won't
 * change under us); a miss is cached for 60 s only, so a fresh install
 * self-heals without paying two failed ENOENT probes per recall call.
 */
export async function resolveBinary(): Promise<string | null> {
	if (cachedBinary) return cachedBinary;
	if (cachedBinary === null && Date.now() - cachedAt < NEGATIVE_TTL_MS) {
		return null;
	}
	for (const bin of ["ai-memory", FALLBACK_BIN]) {
		try {
			await spawnOk(bin, ["--version"], 5_000);
			cachedBinary = bin;
			cachedAt = Date.now();
			return bin;
		} catch {
			// try next candidate
		}
	}
	cachedBinary = null;
	cachedAt = Date.now();
	return null;
}
