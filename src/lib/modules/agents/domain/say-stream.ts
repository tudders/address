import { messageRules } from './message';

// What a watcher is shown of a turn's answer as it arrives (agents stage 8), and what the settled
// reply is. Since recall R2 (decision 1) a model acts only by calling a native tool, so its text is
// always the reply, as written: `sayStream` passes it through, and stage 8's reading of `say` out of
// a JSON answer is gone. Both trim and cut the same way, so the preview ends exactly as the stored
// reply begins.
//
// What `sayStream` yields is a preview: never parsed, stored, or acted on. `replyText` of the whole
// answer is the reply, and replaces it.

const space = /\s/;

/** The reply a model's whole answer makes: trimmed, and at most a message (ending `…` when cut). */
export function replyText(answer: string): string {
	const trimmed = answer.trim();
	return trimmed.length > messageRules.bodyMax
		? `${trimmed.slice(0, messageRules.bodyMax - 1)}…`
		: trimmed;
}

/**
 * Feeds a model's answer as it arrives; each `push` returns the text that delta added (often ''),
 * matching `replyText`: no leading space, trailing space only once a word follows it, and never
 * longer than a message (`messageRules.bodyMax`, ending `…` when cut).
 */
export function sayStream(): { push(delta: string): string } {
	let count = 0;
	let spaces = '';
	/** The last character a message can hold, waiting to see whether more follows it. */
	let held = '';
	let stopped = false;

	return {
		push(delta: string): string {
			let out = '';
			for (const unit of delta) {
				if (stopped) break;
				if (space.test(unit)) {
					if (count > 0 || held) spaces += unit;
					continue;
				}
				const next = spaces + unit;
				spaces = '';
				for (const char of next) {
					if (held) {
						// More follows the last character a message holds: `replyText` cuts here.
						out += '…';
						held = '';
						stopped = true;
						break;
					}
					if (count + char.length >= messageRules.bodyMax) held = char;
					else {
						out += char;
						count += char.length;
					}
				}
			}
			return out;
		}
	};
}
