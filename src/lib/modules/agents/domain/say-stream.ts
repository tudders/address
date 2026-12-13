import { messageRules } from './message';

// A turn's model answers one JSON object, `{ "say": …, "actions": […] }` (`turnInstructions`), or
// plain text (`parseAnswer`'s plain-reply case). A live preview must show the reply's words and never
// a brace, a key, or a tool call (agents stage 8, plan decision 3). `sayStream` reads the answer as it
// arrives and gives back only those words.
//
// What it yields is a preview: never parsed, stored, or acted on. The settled reply is
// `parseAnswer`'s reading of the whole, validated answer, and replaces it.

const space = /\s/;
const hex = /^[0-9a-fA-F]{4}$/;
/** What a fenced answer may open with before its JSON: ``` or ```json, as `parseAnswer` accepts. */
const fenceOpening = /^`{1,3}$|^```(?:j|js|jso|json)$/i;
const fenceOpened = /^```(?:json)?$/i;

const escapes: Readonly<Record<string, string>> = {
	'"': '"',
	'\\': '\\',
	'/': '/',
	b: '\b',
	f: '\f',
	n: '\n',
	r: '\r',
	t: '\t'
};

/**
 * Feeds a model's answer as it arrives; each `push` returns the decoded `say` text that delta added
 * (often ''). `mode` is decided by the first character that is not space (after an opening code
 * fence, if any): `{` is `json`, and only the top-level `say` string is yielded, escapes decoded;
 * anything else is `text`, passed through. Output matches `parseAnswer`: trimmed, and never longer
 * than a message (`messageRules.bodyMax`, ending `…` when cut).
 */
export function sayStream(): {
	push(delta: string): string;
	readonly mode: 'json' | 'text' | null;
} {
	let mode: 'json' | 'text' | null = null;
	/** Before the mode is known: a possible opening fence, held until it is one or is not. */
	let fence = '';
	let fenced = false;

	// The JSON lexer. `depth` counts open objects and arrays; a string at depth 1 is a key when the
	// object expects one, else a value.
	let depth = 0;
	let inString = false;
	let escaped = false;
	/** Hex digits of a `\u` escape being read; null outside one. */
	let unicode: string | null = null;
	/** A high surrogate waiting for its pair, so a delta never ends on half a character. */
	let surrogate = '';
	let expectKey = false;
	/** What the open string is: a top-level key, the `say` value, or anything else. */
	let reading: 'key' | 'say' | 'other' = 'other';
	let key = '';
	let lastKey: string | null = null;
	let said = false;

	// The output: `parseAnswer` trims and cuts, so leading space is dropped, trailing space waits for
	// a word to follow it, and the last character a message can hold waits to see if it is the last.
	let count = 0;
	let spaces = '';
	let held = '';
	let stopped = false;

	function emit(text: string): string {
		let out = '';
		for (const unit of text) {
			if (stopped) break;
			if (space.test(unit)) {
				if (count > 0 || held) spaces += unit;
				continue;
			}
			const next = spaces + unit;
			spaces = '';
			for (const char of next) {
				if (held) {
					// More follows the last character a message holds: `parseAnswer` cuts here.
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

	/** The `say` string closed: what was held was its end, not a cut. */
	function finish(): string {
		const out = stopped ? '' : held;
		held = '';
		spaces = '';
		stopped = true;
		return out;
	}

	function unit(code: string): string {
		if (reading === 'key') {
			key += code;
			return '';
		}
		return reading === 'say' ? emit(code) : '';
	}

	function lex(char: string): string {
		if (inString) {
			if (unicode !== null) {
				unicode += char;
				if (unicode.length < 4) return '';
				const digits = unicode;
				unicode = null;
				if (!hex.test(digits)) return '';
				const value = parseInt(digits, 16);
				if (value >= 0xd800 && value <= 0xdbff) {
					surrogate = String.fromCharCode(value);
					return '';
				}
				const pair = surrogate + String.fromCharCode(value);
				surrogate = '';
				return unit(pair);
			}
			if (escaped) {
				escaped = false;
				if (char === 'u') {
					unicode = '';
					return '';
				}
				surrogate = '';
				return unit(escapes[char] ?? char);
			}
			if (char === '\\') {
				escaped = true;
				return '';
			}
			if (char === '"') {
				inString = false;
				surrogate = '';
				if (reading === 'key') {
					lastKey = key;
					return '';
				}
				if (reading === 'say') {
					said = true;
					reading = 'other';
					return finish();
				}
				return '';
			}
			return unit(char);
		}

		if (char === '"') {
			inString = true;
			if (depth === 1 && expectKey) {
				reading = 'key';
				key = '';
			} else if (depth === 1 && lastKey === 'say' && !said) {
				reading = 'say';
			} else {
				reading = 'other';
			}
			return '';
		}
		if (char === '{' || char === '[') {
			depth++;
			expectKey = depth === 1 && char === '{';
			// A `say` that is an object or a list says nothing.
			if (depth === 2) lastKey = null;
			return '';
		}
		if (char === '}' || char === ']') {
			depth--;
			return '';
		}
		if (depth === 1) {
			if (char === ':') expectKey = false;
			else if (char === ',') {
				expectKey = true;
				lastKey = null;
			} else if (!space.test(char) && !expectKey) {
				// A bare value (a number, true, null): a `say` that is not a string says nothing.
				lastKey = null;
			}
		}
		return '';
	}

	function start(char: string): string {
		if (!fence && space.test(char)) return '';
		if (!fenced && (fence || char === '`')) {
			if (fenceOpening.test(fence + char)) {
				fence += char;
				return '';
			}
			if (fenceOpened.test(fence) && (space.test(char) || char === '{')) {
				fenced = true;
				if (char !== '{') return '';
				mode = 'json';
				return lex(char);
			}
			// Not a fence `parseAnswer` would open: the whole answer is a plain reply.
			mode = 'text';
			const opening = fence + char;
			fence = '';
			return emit(opening);
		}
		if (fenced && space.test(char)) return '';
		if (char === '{') {
			mode = 'json';
			return lex(char);
		}
		mode = 'text';
		const opening = fence + (fenced ? '\n' : '') + char;
		fence = '';
		return emit(opening);
	}

	return {
		push(delta: string): string {
			let out = '';
			for (const char of delta) {
				if (mode === null) out += start(char);
				else if (mode === 'json') out += lex(char);
				else out += emit(char);
			}
			return out;
		},
		get mode() {
			return mode;
		}
	};
}
