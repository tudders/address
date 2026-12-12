// Reading an email: enough of RFC 5322 and MIME to turn raw mail into an item. Headers (folded and
// RFC 2047-encoded), address lists, multipart bodies, base64 and quoted-printable, charsets, and
// attachments. It is deliberately small: no dependency is installed for this, and anything it can't
// read still arrives, with its raw bytes kept, so a better reader can re-read it later.
//
// Pure: bytes in, values out. Storing the attachments and deciding trust happen elsewhere.

export interface EmailAddress {
	readonly email: string;
	readonly name: string | null;
}

export interface EmailAttachment {
	readonly name: string | null;
	readonly type: string;
	readonly bytes: Uint8Array;
}

/** What the headers alone say: enough to decide whether to read the rest (agents stage 5). */
export interface EmailHead {
	/** Every header, unfolded and decoded, in order. */
	readonly headers: readonly (readonly [name: string, value: string])[];
	readonly messageId: string | null;
	readonly inReplyTo: string | null;
	readonly references: readonly string[];
	/** The first address in the first `From` header. */
	readonly from: EmailAddress | null;
	/**
	 * How many addresses every `From` header names, together. Anything but one makes the sender
	 * ambiguous: such mail is never treated as vouched for, whichever address a reader picks.
	 */
	readonly fromCount: number;
	readonly to: readonly EmailAddress[];
	readonly cc: readonly EmailAddress[];
	readonly subject: string | null;
	readonly date: Date | null;
}

export interface ParsedEmail extends EmailHead {
	/** The text/plain body, or the text of the HTML body when there is no plain one. */
	readonly text: string;
	readonly attachments: readonly EmailAttachment[];
}

/** Bytes as a string of code points 0–255, so headers and boundaries can be read without a charset. */
function binaryString(bytes: Uint8Array): string {
	let out = '';
	for (let i = 0; i < bytes.length; i += 0x8000) {
		out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return out;
}

function bytesOf(binary: string): Uint8Array {
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i) & 0xff;
	return bytes;
}

function decodeCharset(bytes: Uint8Array, charset: string | undefined): string {
	try {
		return new TextDecoder(charset || 'utf-8').decode(bytes);
	} catch {
		return new TextDecoder('utf-8').decode(bytes);
	}
}

/** RFC 2047: `=?utf-8?B?…?=` and `=?iso-8859-1?Q?…?=` inside a header value. */
export function decodeWords(value: string): string {
	return value
		.replace(/(=\?[^?]+\?[bBqQ]\?[^?]*\?=)\s+(?==\?)/g, '$1')
		.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_, charset: string, encoding: string, text) => {
			const binary =
				encoding.toUpperCase() === 'B'
					? safeAtob(text)
					: String(text)
							.replace(/_/g, ' ')
							.replace(/=([0-9A-Fa-f]{2})/g, (__, hex: string) =>
								String.fromCharCode(parseInt(hex, 16))
							);
			return decodeCharset(bytesOf(binary), charset.split('*')[0]);
		});
}

function safeAtob(text: string): string {
	try {
		return atob(text.replace(/[^A-Za-z0-9+/=]/g, ''));
	} catch {
		return '';
	}
}

function splitHead(binary: string): { head: string; body: string } {
	const match = /\r?\n\r?\n/.exec(binary);
	if (!match) return { head: binary, body: '' };
	return { head: binary.slice(0, match.index), body: binary.slice(match.index + match[0].length) };
}

function parseHeaderBlock(head: string): [string, string][] {
	const headers: [string, string][] = [];
	for (const line of head.split(/\r?\n/)) {
		if (/^[ \t]/.test(line) && headers.length > 0) {
			headers[headers.length - 1][1] += ` ${line.trim()}`;
			continue;
		}
		const colon = line.indexOf(':');
		if (colon <= 0) continue;
		headers.push([line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()]);
	}
	return headers;
}

function header(headers: readonly (readonly [string, string])[], name: string): string | null {
	return headers.find(([key]) => key === name)?.[1] ?? null;
}

/** `text/plain; charset="utf-8"` → type and lower-cased parameter names, quotes removed. */
function parseParams(value: string): { value: string; params: Record<string, string> } {
	const [first, ...rest] = splitOutsideQuotes(value, ';');
	const params: Record<string, string> = {};
	for (const part of rest) {
		const equals = part.indexOf('=');
		if (equals <= 0) continue;
		const key = part.slice(0, equals).trim().toLowerCase();
		let param = part.slice(equals + 1).trim();
		if (param.startsWith('"') && param.endsWith('"')) param = param.slice(1, -1);
		params[key.replace(/\*$/, '')] = key.endsWith('*') ? decodeExtended(param) : decodeWords(param);
	}
	return { value: (first ?? '').trim().toLowerCase(), params };
}

/** RFC 2231: `utf-8''na%C3%AFve.txt`. */
function decodeExtended(value: string): string {
	const match = /^([^']*)'[^']*'(.*)$/.exec(value);
	if (!match) return value;
	const binary = match[2].replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) =>
		String.fromCharCode(parseInt(hex, 16))
	);
	return decodeCharset(bytesOf(binary), match[1]);
}

function splitOutsideQuotes(value: string, separator: string): string[] {
	const parts: string[] = [];
	let current = '';
	let quoted = false;
	let angle = 0;
	for (let i = 0; i < value.length; i++) {
		const char = value[i];
		if (char === '\\' && quoted) {
			current += char + (value[i + 1] ?? '');
			i++;
			continue;
		}
		if (char === '"') quoted = !quoted;
		else if (!quoted && char === '<') angle++;
		else if (!quoted && char === '>') angle = Math.max(0, angle - 1);
		if (char === separator && !quoted && angle === 0) {
			parts.push(current);
			current = '';
		} else {
			current += char;
		}
	}
	parts.push(current);
	return parts;
}

/** `"Bob Smith" <bob@x.com>, carol@y.org` → addresses. Groups are flattened; junk is skipped. */
export function parseAddressList(value: string | null): EmailAddress[] {
	if (!value) return [];
	const addresses: EmailAddress[] = [];
	for (const raw of splitOutsideQuotes(value.replace(/^[^:<>"]*:(?=.*;\s*$)|;\s*$/g, ''), ',')) {
		const part = raw.trim();
		if (!part) continue;
		const angled = /^(.*?)<([^<>]+)>\s*$/.exec(part);
		const email = (angled ? angled[2] : part).trim().toLowerCase();
		if (!/^[^\s@]+@[^\s@]+$/.test(email)) continue;
		const name = angled ? decodeWords(angled[1].trim().replace(/^"|"$/g, '')).trim() : '';
		addresses.push({ email, name: name || null });
	}
	return addresses;
}

function messageIds(value: string | null): string[] {
	if (!value) return [];
	const angled = [...value.matchAll(/<([^<>\s]+)>/g)].map((match) => match[1]);
	return angled.length > 0 ? angled : value.split(/\s+/).filter(Boolean);
}

function decodeTransfer(body: string, encoding: string | null): Uint8Array {
	switch ((encoding ?? '').trim().toLowerCase()) {
		case 'base64':
			return bytesOf(safeAtob(body));
		case 'quoted-printable':
			return bytesOf(
				body
					.replace(/=\r?\n/g, '')
					.replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
			);
		default:
			return bytesOf(body);
	}
}

/** The readable text of an HTML body: good enough to search and preview, never rendered. */
export function textOfHtml(html: string): string {
	return html
		.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '')
		.replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/gi, '\n')
		.replace(/<[^>]+>/g, '')
		.replace(/&nbsp;/g, ' ')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&')
		.replace(/[ \t]+\n/g, '\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

interface Collected {
	plain: string[];
	html: string[];
	attachments: EmailAttachment[];
}

const maxDepth = 8;

function collectPart(
	headers: [string, string][],
	body: string,
	into: Collected,
	depth: number
): void {
	const type = parseParams(header(headers, 'content-type') ?? 'text/plain');
	const disposition = parseParams(header(headers, 'content-disposition') ?? '');
	const encoding = header(headers, 'content-transfer-encoding');

	if (type.value.startsWith('multipart/') && type.params.boundary && depth < maxDepth) {
		const delimiter = `--${type.params.boundary}`;
		const sections = body.split(new RegExp(`^${escapeRegExp(delimiter)}(?:--)?[ \\t]*\\r?$`, 'm'));
		// The first section is the preamble and the one after the closing delimiter the epilogue;
		// neither is a part. A message cut off before its closing delimiter keeps its last part.
		const closed = new RegExp(`^${escapeRegExp(delimiter)}--`, 'm').test(body);
		for (const section of sections.slice(1, closed ? -1 : undefined)) {
			const part = splitHead(section.replace(/^\r?\n/, ''));
			collectPart(parseHeaderBlock(part.head), part.body.replace(/\r?\n$/, ''), into, depth + 1);
		}
		return;
	}

	const name = disposition.params.filename ?? type.params.name ?? null;
	const isAttachment = disposition.value === 'attachment' || name !== null;
	if (!isAttachment && (type.value === 'text/plain' || type.value === '')) {
		into.plain.push(decodeCharset(decodeTransfer(body, encoding), type.params.charset));
		return;
	}
	if (!isAttachment && type.value === 'text/html') {
		into.html.push(textOfHtml(decodeCharset(decodeTransfer(body, encoding), type.params.charset)));
		return;
	}
	into.attachments.push({
		name,
		type: type.value || 'application/octet-stream',
		bytes: decodeTransfer(body, encoding)
	});
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function headOf(rawHeaders: [string, string][]): EmailHead {
	// Header values are read as bytes; an unencoded UTF-8 subject is decoded as UTF-8 here.
	const headers = rawHeaders.map(
		([name, value]) => [name, decodeWords(decodeCharset(bytesOf(value), 'utf-8'))] as const
	);
	const date = header(headers, 'date');
	const parsedDate = date ? new Date(date) : null;
	const fromCount = headers
		.filter(([name]) => name === 'from')
		.reduce((count, [, value]) => count + parseAddressList(value).length, 0);

	return {
		headers,
		messageId: messageIds(header(headers, 'message-id'))[0] ?? null,
		inReplyTo: messageIds(header(headers, 'in-reply-to'))[0] ?? null,
		references: messageIds(header(headers, 'references')),
		from: parseAddressList(header(headers, 'from'))[0] ?? null,
		fromCount,
		to: parseAddressList(header(headers, 'to')),
		cc: parseAddressList(header(headers, 'cc')),
		subject: header(headers, 'subject'),
		date: parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null
	};
}

/** The headers only: no body is decoded and no attachment is read. */
export function parseEmailHead(raw: Uint8Array): EmailHead {
	return headOf(parseHeaderBlock(splitHead(binaryString(raw)).head));
}

export function parseEmail(raw: Uint8Array): ParsedEmail {
	const { head, body } = splitHead(binaryString(raw));
	const rawHeaders = parseHeaderBlock(head);
	const collected: Collected = { plain: [], html: [], attachments: [] };
	collectPart(rawHeaders, body, collected, 0);

	return {
		...headOf(rawHeaders),
		text: (collected.plain.length > 0 ? collected.plain : collected.html)
			.join('\n\n')
			.replace(/\r\n/g, '\n')
			.trim(),
		attachments: collected.attachments
	};
}

/**
 * The thread an email belongs to: the first id in References (the thread's root), else the message
 * it replies to, else itself. Mail clients keep References, so every reply lands in its root's
 * locale. Null only when the mail carries no ids at all.
 */
export function threadRootOf(email: ParsedEmail): string | null {
	return email.references[0] ?? email.inReplyTo ?? email.messageId;
}

/**
 * The authserv-id Cloudflare Email Routing puts on its own `Authentication-Results`. A header naming
 * any other server was not written by the server that received this mail.
 */
export const cloudflareAuthServId = 'mx.cloudflare.net';

/**
 * Whether the receiving server vouched for the From address. Only the topmost
 * `Authentication-Results` header counts, and only when Cloudflare wrote it (its authserv-id): the
 * receiving server prepends its own, and any below it, or naming another server, came with the
 * message and may be forged. It must say `dmarc=pass`, aligned to the From domain when it names one.
 * A message with no single sender (two `From` headers, or two addresses in one) is never vouched
 * for, whichever address a reader would pick.
 */
export function isSenderAuthenticated(email: EmailHead): boolean {
	if (email.fromCount !== 1 || !email.from) return false;
	const results = email.headers.find(([name]) => name === 'authentication-results')?.[1];
	if (!results) return false;
	const servId = results.split(';')[0].trim().split(/\s+/)[0].toLowerCase();
	if (servId !== cloudflareAuthServId) return false;
	const dmarc = /\bdmarc=pass\b[^;]*/i.exec(results);
	if (!dmarc) return false;
	const aligned = /header\.from=([^\s;]+)/i.exec(dmarc[0]);
	const domain = email.from.email.split('@')[1];
	return !aligned || aligned[1].toLowerCase() === domain;
}

/**
 * The local part an address delivers to, when it is `<local part>@<agentDomain>` (sub-addressing
 * like `scout.3kq9…+news@` still reaches `scout.3kq9…`). Null for any other domain, or when no
 * domain is configured. Which agent, if any, holds that local part is the mail routes' answer.
 */
export function localPartAt(
	address: string,
	agentDomain: string | null | undefined
): string | null {
	const domain = agentDomain?.trim().toLowerCase();
	if (!domain) return null;
	const match = /^([^@\s]+)@([^@\s]+)$/.exec(address.trim().toLowerCase());
	if (!match || match[2] !== domain) return null;
	return match[1].split('+')[0] || null;
}

/** Lines that start what an owner quoted or forwarded, each read at the start of a line. */
const quoteMarkers: readonly RegExp[] = [
	/^>/,
	/^On .+ wrote:\s*$/,
	/-{2,}\s*Forwarded message/i,
	/^Begin forwarded message:/i,
	/-{2,}\s*Original Message/i
];

/**
 * The owner's words, and what they quoted or forwarded, split at the first marker (agents stage 7).
 * What follows the marker is someone else's, read as `content`. Cut conservatively: a false cut only
 * taints a turn, and a missed one would let someone else's words instruct. `quoted` is null when
 * there is no marker, or nothing after it.
 */
export function splitQuoted(body: string): { own: string; quoted: string | null } {
	const lines = body.replace(/\r\n/g, '\n').split('\n');
	const at = lines.findIndex((line) => quoteMarkers.some((marker) => marker.test(line.trim())));
	if (at === -1) return { own: body.trim(), quoted: null };
	const quoted = lines.slice(at).join('\n').trim();
	return { own: lines.slice(0, at).join('\n').trim(), quoted: quoted || null };
}
