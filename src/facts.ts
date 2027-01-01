/**
 * Session facts: thinking level, zone, and local + UTC time. Pi keeps no
 * clock in the system prompt (a changing prefix breaks provider caching) and
 * a mid-session model switch never touches it, so the facts ride in the
 * ephemeral per-prompt block instead, re-injected only when a fact that
 * decides something changes. The model name stays in the signature only:
 * pi's `<model>` system-prompt section already names the model, so repeating
 * it in the text costs tokens without adding information — but a model switch
 * must still force a re-injection.
 */

/** Inject again once the mark is this old, so no decision reads a clock older than half an hour. */
const MAX_AGE_MS = 30 * 60_000;

/** Rendered facts and the identity that decides whether they are re-injected. */
export interface SessionFacts {
	signature: string;
	text: string;
}

/** Last injection: what it said and when. */
export interface FactsMark {
	signature: string;
	at: number;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DDTHH:mm` in the operator's zone, with its numeric offset. */
function localIso(d: Date): string {
	const offset = -d.getTimezoneOffset();
	const sign = offset < 0 ? "-" : "+";
	const abs = Math.abs(offset);
	const zone = `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}${zone}`;
}

/**
 * Render the facts for `now`. The model comes from pi's in-process model
 * context, never from the environment, so no provider credential exists here
 * to leak into the prompt.
 */
export function buildFacts(
	now: Date,
	model?: { provider?: string; id?: string },
	thinkingLevel?: string,
): SessionFacts {
	const name =
		[model?.provider ?? "", model?.id ?? ""].filter(Boolean).join("/") ||
		"unknown";
	const think = thinkingLevel?.trim() ?? "";
	// Minute precision: seconds cost tokens and decide nothing.
	const utc = `${now.toISOString().slice(0, 16)}Z`;
	// The UTC hour, not the full stamp: peak-window and day rules turn on it,
	// so a second turn inside the same hour must not pay for the line again.
	const signature = [name, think, utc.slice(0, 13)].join("|");
	const fields: string[] = [];
	if (think !== "") fields.push(`think=${think}`);
	fields.push(
		`tz=${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
		`local=${localIso(now)}`,
		`utc=${utc}`,
	);
	return {
		signature,
		text: `<session-facts>${fields.join(" ")}</session-facts>`,
	};
}

/** Whether to inject: first prompt, a changed fact, or a mark past half an hour. */
export function factsDue(
	mark: FactsMark | null,
	next: SessionFacts,
	nowMs: number,
): boolean {
	if (mark === null) return true;
	if (mark.signature !== next.signature) return true;
	return nowMs - mark.at >= MAX_AGE_MS;
}
