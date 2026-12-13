// Agents stage 8: live chat. The agent's page holds one WebSocket to the agent's home and stops
// polling: messages, status changes, the reply as it is written, and approvals are pushed. See
// features/agents/stage8/docs/E2E.md for the journeys and what each one proves.
//
// Three ways to look at a socket, each where it fits:
//
// - `watchLive` observes the page's own socket (`page.on('websocket')`, `framereceived`);
// - `socketIn` and `holdSocket` open one by hand inside a signed-in page, so the browser sends the
//   session cookie as the app does, and the close code can be read;
// - `page.routeWebSocket` stands in for the server, to drop a socket or to block every attempt.
//
// The fake model's words are paced on preview (`REHEARSAL_STREAM_MS:40` in `preview:e2e`), so a
// watched turn sends token frames. The relay has no timer: the words of the last quarter second
// never arrive as a token, so a preview is asserted as a prefix of the reply, never the whole.
//
// Turns are asynchronous: each test waits with `expect.poll` or a locator, never a fixed sleep. To
// show that nothing arrived, a later message that does produce frames is the fence.

import { createHmac, randomBytes } from 'node:crypto';
import http from 'node:http';
import {
	expect,
	test,
	type APIRequestContext,
	type Browser,
	type BrowserContext,
	type Page,
	type WebSocketRoute
} from '@playwright/test';

/** `DEV_OTP` fixes the code in the e2e environment (see `preview:e2e`). */
const OTP = '111111';
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** A turn goes through the Queue; give each one room under a parallel run. */
const turnTimeout = 45_000;
const livePath = /\/api\/agents\/[^/]+\/live/;

test.describe.configure({ timeout: 180_000 });

function unique(prefix: string): string {
	return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

async function signInAs(page: Page, email: string): Promise<void> {
	await page.getByLabel('Email address').fill(email);
	await page.getByRole('button', { name: 'Send one-time code' }).click();
	await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
	await page.getByLabel('One-time code').fill(OTP);
	await page.getByRole('button', { name: 'Verify and continue' }).click();
}

/** Signs a new owner in and returns their (now verified) address. */
async function signInFresh(page: Page): Promise<string> {
	const email = `${unique('owner')}@example.com`;
	await page.goto('/login');
	await signInAs(page, email);
	await expect(page).toHaveURL(/\/app$/);
	return email;
}

/** The admin invites a plain member, who accepts in her own browser. */
async function inviteMember(
	admin: Page,
	browser: Browser
): Promise<{ member: Page; email: string }> {
	const email = `${unique('ana')}@example.com`;
	await admin.goto('/app/settings/organisation');
	await admin.getByLabel('Email', { exact: true }).fill(email);
	await admin.getByLabel('Role', { exact: true }).selectOption('user');
	await admin.getByRole('button', { name: 'Send invitation' }).click();
	const row = admin.getByRole('row').filter({ hasText: email });
	await expect(row).toBeVisible();
	const invitationId = await row.locator('input[name="invitationId"]').inputValue();

	const member = await (await browser.newContext()).newPage();
	await member.goto(`/invitations/${invitationId}`);
	await signInAs(member, email);
	await member.getByRole('button', { name: 'Accept invitation' }).click();
	await expect(member).toHaveURL(/\/app$/);
	return { member, email };
}

/** Births an agent and returns its id and its owner address. */
async function birth(
	api: APIRequestContext,
	name = 'Scout'
): Promise<{ agentId: string; ownerAddress: string }> {
	const born = await api.post('/api/agents', {
		data: { name, purpose: 'Find gardening forums', clientId: crypto.randomUUID() }
	});
	expect(born.status()).toBe(201);
	const json = await born.json();
	return { agentId: json.agent.id, ownerAddress: json.ownerAddress.email };
}

// --- the wire ------------------------------------------------------------------------------------

type Answering = { channel: 'email' | 'webhook'; label: string };

interface WireMessage {
	id: string;
	author: string;
	body: string;
	status: string;
	causeId: string | null;
	answering: Answering | null;
	cursor: string;
}

interface WireApproval {
	id: string;
	status: string;
	action: { summary: string; initiator: string };
}

type Frame =
	| { type: 'ready'; cursor: string; lease: string; catchUp: boolean }
	| { type: 'message'; message: WireMessage; cursor: string }
	| {
			type: 'token';
			causeId: string;
			answering: Answering | null;
			attempt: number;
			seq: number;
			text: string;
	  }
	| { type: 'approval'; approval: WireApproval }
	| { type: 'closing'; error: { code: string; message: string } };

type MessageFrame = Extract<Frame, { type: 'message' }>;
type TokenFrame = Extract<Frame, { type: 'token' }>;

/** A frame from its text. Null for what is not one: the `pong` that answers a `ping`. */
function readFrame(payload: string | Buffer): Frame | null {
	try {
		const frame = JSON.parse(String(payload));
		return frame && typeof frame.type === 'string' ? (frame as Frame) : null;
	} catch {
		return null;
	}
}

interface LiveLog {
	readonly url: string;
	readonly frames: Frame[];
	closed: boolean;
}

/** Every live socket the page itself opens, with the frames each received. Call before `goto`. */
function watchLive(page: Page): LiveLog[] {
	const sockets: LiveLog[] = [];
	page.on('websocket', (socket) => {
		if (!livePath.test(socket.url())) return;
		const log: LiveLog = { url: socket.url(), frames: [], closed: false };
		sockets.push(log);
		socket.on('framereceived', ({ payload }) => {
			const frame = readFrame(payload);
			if (frame) log.frames.push(frame);
		});
		socket.on('close', () => {
			log.closed = true;
		});
	});
	return sockets;
}

const messagesIn = (frames: readonly Frame[]) =>
	frames.filter((frame): frame is MessageFrame => frame.type === 'message');
const tokensIn = (frames: readonly Frame[], causeId: string) =>
	frames.filter(
		(frame): frame is TokenFrame => frame.type === 'token' && frame.causeId === causeId
	);

/** The agent's reply to `causeId` among the frames, once it has been pushed. */
function replyIn(frames: readonly Frame[], agentId: string, causeId: string) {
	return messagesIn(frames).find(
		(frame) => frame.message.author === `agent:${agentId}` && frame.message.causeId === causeId
	)?.message;
}

/** Opens the agent's page and waits for its socket to be `ready`. */
async function openAgent(page: Page, agentId: string): Promise<void> {
	await page.goto(`/app/agents/${agentId}`);
	await expect(page.getByTestId('chat-live')).toHaveAttribute('data-state', 'open');
}

/** Marks the document, so a later check can tell it was never thrown away. */
async function markAlive(page: Page): Promise<void> {
	await page.evaluate(() => {
		(window as unknown as { __alive?: boolean }).__alive = true;
	});
}

const alive = (page: Page) =>
	page.evaluate(() => (window as unknown as { __alive?: boolean }).__alive === true);

async function say(page: Page, agentId: string, body: string): Promise<void> {
	await page.getByPlaceholder(`Message agent:${agentId}`).fill(body);
	await page.getByRole('button', { name: 'Send' }).click();
}

/** Sends a chat message through the API and returns it. */
async function post(api: APIRequestContext, agentId: string, body: string): Promise<WireMessage> {
	const sent = await api.post(`/api/agents/${agentId}/messages`, {
		data: { body, clientId: crypto.randomUUID() }
	});
	expect(sent.status()).toBe(202);
	return (await sent.json()).message;
}

interface Latest {
	items: WireMessage[];
	older: string | null;
	head: string;
}

async function latest(api: APIRequestContext, agentId: string, query = ''): Promise<Latest> {
	const response = await api.get(`/api/agents/${agentId}/messages/latest${query}`);
	expect(response.status(), await response.text()).toBe(200);
	return response.json();
}

/** The whole conversation by arrival, oldest first, read a page at a time from the newest. */
async function history(api: APIRequestContext, agentId: string): Promise<WireMessage[]> {
	const all: WireMessage[] = [];
	let before: string | null = null;
	do {
		const page: Latest = await latest(
			api,
			agentId,
			`?limit=100${before ? `&before=${encodeURIComponent(before)}` : ''}`
		);
		all.unshift(...page.items);
		before = page.older;
	} while (before);
	return all;
}

/** Posts `count` messages and waits until the fake model has answered every one. */
async function converse(api: APIRequestContext, agentId: string, count: number): Promise<void> {
	const before = (await history(api, agentId)).length;
	for (let index = 0; index < count; index++) await post(api, agentId, `Note ${index + 1}`);
	await expect
		.poll(
			async () => {
				const all = await history(api, agentId);
				const owed = all.filter(
					(item) => !item.author.startsWith('agent:') && item.status !== 'answered'
				);
				return [all.length - before, owed.length];
			},
			{ timeout: 150_000, intervals: [500, 1000] }
		)
		.toEqual([count * 2, 0]);
}

/** What the page asked of the conversation over HTTP: the change feed, and the history. */
function watchRequests(page: Page, agentId: string): { feed: string[]; latest: string[] } {
	const seen = { feed: [] as string[], latest: [] as string[] };
	page.on('request', (request) => {
		if (request.method() !== 'GET') return;
		const url = new URL(request.url());
		if (url.pathname === `/api/agents/${agentId}/messages`) seen.feed.push(url.search);
		if (url.pathname === `/api/agents/${agentId}/messages/latest`) seen.latest.push(url.search);
	});
	return seen;
}

interface SeenPreview {
	cause: string | null;
	busy: string | null;
	heading: string | null;
	text: string;
}

/**
 * Records every state of the reply previews as the page renders them. A preview lives for half a
 * second, so it is recorded as it changes, not looked for afterwards.
 */
async function recordPreviews(page: Page): Promise<void> {
	await page.evaluate(() => {
		const seen: SeenPreview[] = [];
		(window as unknown as { __previews: SeenPreview[] }).__previews = seen;
		const read = () => {
			for (const preview of document.querySelectorAll('[data-testid="chat-preview"]')) {
				seen.push({
					cause: preview.getAttribute('data-cause-id'),
					busy: preview.getAttribute('aria-busy'),
					heading:
						preview.querySelector('[data-testid="chat-answering"]')?.textContent?.trim() ?? null,
					text:
						preview.querySelector('[data-testid="chat-preview-body"]')?.textContent?.trim() ?? ''
				});
			}
		};
		new MutationObserver(read).observe(document.body, {
			childList: true,
			subtree: true,
			characterData: true
		});
	});
}

const previewsSeen = (page: Page) =>
	page.evaluate(() => (window as unknown as { __previews: SeenPreview[] }).__previews);

// --- sockets opened by hand, in the page -----------------------------------------------------------

interface Closed {
	frames: Frame[];
	pongs: number;
	/** Null: still open when the wait ran out. */
	code: number | null;
	reason: string;
}

/**
 * Opens a socket in the page and resolves when it closes. It pings on open, as the app's client
 * does once `ready`: a socket that never wrote can hear a server's close seconds late. `send` goes
 * out after `ready`.
 */
function socketIn(page: Page, path: string, send: string[] = []): Promise<Closed> {
	return page.evaluate(
		({ path, send }) =>
			new Promise<Closed>((resolve) => {
				const socket = new WebSocket(location.origin.replace(/^http/, 'ws') + path);
				const frames: Frame[] = [];
				let pongs = 0;
				const timer = setTimeout(() => {
					resolve({ frames, pongs, code: null, reason: 'still open' });
					socket.close();
				}, 20_000);
				socket.onopen = () => socket.send('ping');
				socket.onmessage = (event) => {
					if (event.data === 'pong') {
						pongs++;
						return;
					}
					const frame = JSON.parse(String(event.data)) as Frame;
					frames.push(frame);
					if (frame.type === 'ready') for (const text of send) socket.send(text);
				};
				socket.onclose = (event) => {
					clearTimeout(timer);
					resolve({ frames, pongs, code: event.code, reason: event.reason });
				};
			}),
		{ path, send }
	);
}

interface Held {
	frames: Frame[];
	closed: { code: number; reason: string } | null;
}

/** Opens a socket in the page and leaves it open under `name`; resolves once it is `ready`. */
async function holdSocket(page: Page, name: string, path: string): Promise<void> {
	await page.evaluate(
		({ name, path }) =>
			new Promise<void>((resolve, reject) => {
				const held: Held = { frames: [], closed: null };
				const all = ((window as unknown as { __held?: Record<string, Held> }).__held ??= {});
				all[name] = held;
				const socket = new WebSocket(location.origin.replace(/^http/, 'ws') + path);
				socket.onmessage = (event) => {
					if (event.data === 'pong') return;
					const frame = JSON.parse(String(event.data)) as Frame;
					held.frames.push(frame);
					if (frame.type === 'ready') {
						socket.send('ping');
						resolve();
					}
				};
				socket.onclose = (event) => {
					held.closed = { code: event.code, reason: event.reason };
					reject(new Error(`closed ${event.code} before ready`));
				};
			}),
		{ name, path }
	);
}

const heldSocket = (page: Page, name: string) =>
	page.evaluate(
		(name) => (window as unknown as { __held: Record<string, Held> }).__held[name],
		name
	);

/** A WebSocket handshake as plain HTTP, so headers a browser sets for itself can be chosen. */
function handshake(
	baseURL: string,
	path: string,
	headers: Record<string, string>
): Promise<{ status: number; body: string }> {
	const { hostname, port } = new URL(baseURL);
	return new Promise((resolve, reject) => {
		const request = http.request({
			host: hostname,
			port,
			path,
			headers: {
				Connection: 'Upgrade',
				Upgrade: 'websocket',
				'Sec-WebSocket-Version': '13',
				'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
				...headers
			}
		});
		request.on('upgrade', (response, socket) => {
			socket.destroy();
			resolve({ status: response.statusCode ?? 0, body: '' });
		});
		request.on('response', (response) => {
			let body = '';
			response.on('data', (chunk) => (body += chunk));
			response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
		});
		request.on('error', reject);
		request.end();
	});
}

async function cookieHeader(context: BrowserContext): Promise<string> {
	return (await context.cookies()).map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

// --- mail ----------------------------------------------------------------------------------------

interface Mail {
	from: string;
	to: string;
	subject: string;
	body: string;
}

/** What Email Routing does: hands the raw message to `email()`, vouched for by Cloudflare. */
async function sendMail(api: APIRequestContext, mail: Mail): Promise<void> {
	const raw = [
		`Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=${mail.from.split('@')[1]}`,
		`From: <${mail.from}>`,
		`To: <${mail.to}>`,
		`Subject: ${mail.subject}`,
		`Message-ID: <${crypto.randomUUID()}@example.com>`,
		`Date: ${new Date().toUTCString()}`,
		'Content-Type: text/plain; charset=utf-8',
		'',
		mail.body,
		''
	].join('\r\n');
	const params = new URLSearchParams({ from: mail.from, to: mail.to });
	const response = await api.post(`/cdn-cgi/handler/email?${params}`, {
		headers: { 'content-type': 'message/rfc822' },
		data: raw
	});
	expect(response.status()).toBe(200);
}

/** The inbox entry's id for one mail, once it has arrived. */
async function arrivedMail(
	api: APIRequestContext,
	agentId: string,
	subject: string
): Promise<string> {
	let found: { id: string } | undefined;
	await expect
		.poll(async () => {
			const inbox = await api.get(`/api/agents/${agentId}/inbox?limit=100&channel=email`);
			found = (await inbox.json()).items.find(
				(entry: { subject: string | null }) => entry.subject === subject
			);
			return found !== undefined;
		})
		.toBe(true);
	return found!.id;
}

// --- webhooks ------------------------------------------------------------------------------------

interface IssuedHook {
	id: string;
	url: string;
	secret: string;
}

async function issueHook(
	api: APIRequestContext,
	agentId: string,
	terms: Record<string, unknown>
): Promise<IssuedHook> {
	const issued = await api.post(`/api/agents/${agentId}/hooks`, { data: terms });
	expect(issued.status(), await issued.text()).toBe(201);
	const json = await issued.json();
	return { id: json.hook.id, url: json.hook.url, secret: json.secret };
}

/** A delivery signed as Standard Webhooks v1. Returns the stored item's id. */
async function deliver(api: APIRequestContext, hook: IssuedHook, text: string): Promise<string> {
	const body = JSON.stringify({ text });
	const id = `msg_${crypto.randomUUID()}`;
	const timestamp = Math.floor(Date.now() / 1000);
	const key = Buffer.from(hook.secret.slice('whsec_'.length), 'base64');
	const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
	const response = await api.post(new URL(hook.url).pathname, {
		headers: {
			'content-type': 'application/json',
			'webhook-id': id,
			'webhook-timestamp': String(timestamp),
			'webhook-signature': `v1,${signature}`
		},
		data: body
	});
	expect(response.status()).toBe(202);
	return (await response.json()).id;
}

// --- journeys ------------------------------------------------------------------------------------

test('a reply streams in and the stored reply replaces it; a forum turn shows words, not JSON', async ({
	page
}) => {
	await signInFresh(page);
	const api = page.request;
	const { agentId } = await birth(api);
	const sockets = watchLive(page);
	const requests = watchRequests(page, agentId);

	await openAgent(page, agentId);
	await markAlive(page);
	await recordPreviews(page);
	expect(sockets).toHaveLength(1);
	const frames = sockets[0].frames;
	expect(frames[0]).toMatchObject({ type: 'ready', catchUp: true });

	// A plain reply: delivered, thinking, the reply's words, answered, the stored reply.
	await say(page, agentId, 'What can you do?');
	await expect
		.poll(() => messagesIn(frames).find((frame) => frame.message.causeId !== null), {
			timeout: turnTimeout
		})
		.toBeDefined();
	const mine = messagesIn(frames)[0].message;
	expect(mine.body).toBe('What can you do?');
	const reply = replyIn(frames, agentId, mine.id)!;
	const tokens = tokensIn(frames, mine.id);

	const order = frames.slice(1).map((frame) => {
		if (frame.type === 'token') return `token:${frame.attempt}:${frame.seq}`;
		if (frame.type !== 'message') return frame.type;
		return frame.message.id === mine.id ? `mine:${frame.message.status}` : 'reply';
	});
	// At 40 ms a word the 14-word rehearsal reply takes about half a second: two or three calls of
	// the relay, which sends no sooner than every 250 ms.
	expect(tokens.length).toBeGreaterThanOrEqual(2);
	expect(tokens.length).toBeLessThanOrEqual(4);
	expect(order).toEqual([
		'mine:delivered',
		'mine:thinking',
		...tokens.map((_, seq) => `token:1:${seq}`),
		'mine:answered',
		'reply'
	]);
	expect(tokens.every((token) => token.answering === null)).toBe(true);
	const streamed = tokens.map((token) => token.text).join('');
	expect(streamed.length).toBeGreaterThan(0);
	expect(reply.body.startsWith(streamed)).toBe(true);
	expect(reply.body).toContain('What can you do?');

	// The page showed the words as they came, marked as being written, then one stored reply.
	const bubbles = page.getByTestId('chat-message');
	await expect(bubbles).toHaveCount(2);
	await expect(page.getByTestId('chat-preview')).toHaveCount(0);
	await expect(bubbles.nth(0).getByTestId('chat-status')).toHaveText('answered');
	await expect(bubbles.nth(1)).toHaveAttribute('data-author', 'agent');
	const stored = (await latest(api, agentId)).items.at(-1)!;
	expect(stored.id).toBe(reply.id);
	await expect(bubbles.nth(1).getByTestId('chat-body')).toHaveText(stored.body);
	const previews = (await previewsSeen(page)).filter((preview) => preview.cause === mine.id);
	expect(previews.length).toBeGreaterThan(0);
	for (const preview of previews) {
		expect(preview.busy).toBe('true');
		expect(preview.heading).toBeNull();
		expect(stored.body.startsWith(preview.text)).toBe(true);
	}

	// A forum turn: the model answers JSON; only the words of its `say` are ever shown.
	const title = `Live Swap ${crypto.randomUUID().slice(0, 8)}`;
	const from = frames.length;
	await say(page, agentId, `Create a forum called ${title}`);
	await expect
		.poll(
			() =>
				messagesIn(frames.slice(from)).find((frame) =>
					frame.message.body.includes('Created the forum')
				),
			{ timeout: turnTimeout }
		)
		.toBeDefined();
	const asked = messagesIn(frames.slice(from))[0].message;
	const words = tokensIn(frames, asked.id);
	expect(words.length).toBeGreaterThanOrEqual(1);
	const said = words.map((token) => token.text).join('');
	// Five or six words at 40 ms are done before the relay may send again: a prefix, never the whole.
	expect(said.startsWith('Creating')).toBe(true);
	expect(`Creating the forum ${title}.`.startsWith(said)).toBe(true);
	for (const token of words) {
		expect(token.text).not.toContain('{');
		expect(token.text).not.toContain('"say"');
		expect(token.text).not.toContain('create_forum');
	}
	const created = replyIn(frames.slice(from), agentId, asked.id)!;
	expect(created.body).toContain(`Created the forum ${title}`);
	await expect(page.getByTestId('chat-preview')).toHaveCount(0);
	await expect(bubbles).toHaveCount(4);
	await expect(bubbles.nth(3).getByTestId('chat-body')).toHaveText(created.body);
	const placeId = new RegExp(`place:(${uuid})`).exec(created.body)?.[1];
	expect((await api.get(`/api/places/${placeId}`)).status()).toBe(200);
	const shown = (await previewsSeen(page)).filter((preview) => preview.cause === asked.id);
	for (const preview of shown) expect(preview.text).not.toContain('{');

	// All of it on one socket, with no poll and no reload.
	expect(sockets).toHaveLength(1);
	expect(requests).toEqual({ feed: [], latest: [] });
	expect(await alive(page)).toBe(true);
});

test('an approval is pushed to every member watching, and says who asked', async ({
	page,
	browser
}) => {
	await signInFresh(page);
	const { agentId } = await birth(page.request);
	const { member } = await inviteMember(page, browser);
	const sam = watchLive(page);
	const ana = watchLive(member);
	await openAgent(page, agentId);
	await openAgent(member, agentId);
	await markAlive(page);
	await markAlive(member);
	const samFrames = sam[0].frames;
	const anaFrames = ana[0].frames;

	// Ana sees the agent's hooks from the same first read, with nothing an admin alone may see.
	expect(await member.content()).not.toContain('whsec_');
	await expect(page.getByTestId('approval')).toHaveCount(0);

	const title = `Seed Library ${crypto.randomUUID().slice(0, 8)}`;
	const summary = `Create the public forum ${title}`;
	await say(member, agentId, `Create a public forum called ${title}`);

	const approvalOf = (frames: readonly Frame[], status: string) =>
		frames.find(
			(frame): frame is Extract<Frame, { type: 'approval' }> =>
				frame.type === 'approval' && frame.approval.status === status
		)?.approval;
	for (const frames of [samFrames, anaFrames]) {
		await expect.poll(() => approvalOf(frames, 'pending'), { timeout: turnTimeout }).toBeDefined();
	}
	const asked = messagesIn(anaFrames)[0].message;
	expect(approvalOf(samFrames, 'pending')).toMatchObject({
		action: { summary, initiator: asked.author }
	});

	// The card arrives on both pages without a reload: buttons for the admin, none for Ana, and
	// both say who asked.
	for (const view of [page, member]) {
		const card = view.getByTestId('approval');
		await expect(card).toHaveCount(1);
		await expect(card.getByTestId('approval-summary')).toHaveText(summary);
		await expect(card.getByTestId('approval-initiator')).toHaveText(asked.author);
	}
	await expect(page.getByRole('button', { name: `Grant: ${summary}` })).toBeVisible();
	await expect(page.getByRole('button', { name: `Revoke: ${summary}` })).toBeVisible();
	await expect(member.getByRole('button', { name: /^Grant: / })).toHaveCount(0);
	await expect(member.getByRole('button', { name: /^Revoke: / })).toHaveCount(0);

	// The admin grants: both are told, the card leaves both lists, and the follow-up is pushed.
	await page.getByRole('button', { name: `Grant: ${summary}` }).click();
	for (const frames of [samFrames, anaFrames]) {
		await expect.poll(() => approvalOf(frames, 'granted'), { timeout: turnTimeout }).toBeDefined();
		await expect
			.poll(
				() =>
					messagesIn(frames).some((frame) =>
						frame.message.body.includes(`Created the forum ${title}`)
					),
				{ timeout: turnTimeout }
			)
			.toBe(true);
	}
	for (const view of [page, member]) {
		await expect(view.getByTestId('approval')).toHaveCount(0);
		await expect(view.getByTestId('approvals').getByRole('status')).toContainText('Granted.');
		await expect(
			view.getByTestId('chat-body').filter({ hasText: `Created the forum ${title}` })
		).toHaveCount(1);
	}

	// Both sockets were sent the same messages in the same order.
	const told = (frames: readonly Frame[]) =>
		messagesIn(frames).map((frame) => `${frame.message.id}:${frame.message.status}`);
	expect(told(anaFrames)).toEqual(told(samFrames));
	expect(sam).toHaveLength(1);
	expect(ana).toHaveLength(1);
	expect(await alive(page)).toBe(true);
	expect(await alive(member)).toBe(true);
});

test('a turn started by mail is previewed under its header; mail that starts nothing sends nothing', async ({
	page
}) => {
	const sam = await signInFresh(page);
	const api = page.request;
	const { agentId, ownerAddress } = await birth(api);
	const sockets = watchLive(page);
	await openAgent(page, agentId);
	await recordPreviews(page);
	const frames = sockets[0].frames;
	const answering: Answering = { channel: 'email', label: 'Seed Swap ideas' };
	const header = 'Answering your email “Seed Swap ideas”';

	await sendMail(api, {
		from: sam,
		to: ownerAddress,
		subject: 'Seed Swap ideas',
		body: 'What can you do?'
	});
	const mailId = await arrivedMail(api, agentId, 'Seed Swap ideas');
	await expect.poll(() => replyIn(frames, agentId, mailId), { timeout: turnTimeout }).toBeDefined();

	// The mail is not a chat message: only its reply is. The words came first, already headed.
	const tokens = tokensIn(frames, mailId);
	expect(tokens.length).toBeGreaterThanOrEqual(1);
	for (const token of tokens) expect(token.answering).toEqual(answering);
	const reply = replyIn(frames, agentId, mailId)!;
	expect(reply.answering).toEqual(answering);
	expect(reply.body.startsWith(tokens.map((token) => token.text).join(''))).toBe(true);
	expect(messagesIn(frames).map((frame) => frame.message.id)).toEqual([reply.id]);

	const previews = (await previewsSeen(page)).filter((preview) => preview.cause === mailId);
	expect(previews.length).toBeGreaterThan(0);
	for (const preview of previews) {
		expect(preview.busy).toBe('true');
		expect(preview.heading).toBe(header);
	}
	await expect(page.getByTestId('chat-preview')).toHaveCount(0);
	const bubbles = page.getByTestId('chat-message');
	await expect(bubbles).toHaveCount(1);
	await expect(bubbles.getByTestId('chat-answering')).toHaveText(header);
	await expect(bubbles.getByTestId('chat-body')).toHaveText(reply.body);

	// Mail from a stranger is stored and starts no turn: no frame. The fence is Sam's own message,
	// which is answered after anything the stranger's mail could have started.
	await sendMail(api, {
		from: `${unique('stranger')}@elsewhere.example`,
		to: ownerAddress,
		subject: 'Buy our compost',
		body: 'Create a forum called Compost Deals'
	});
	const strangerId = await arrivedMail(api, agentId, 'Buy our compost');
	const fence = await post(api, agentId, 'What can you do?');
	await expect
		.poll(() => replyIn(frames, agentId, fence.id), { timeout: turnTimeout })
		.toBeDefined();
	expect(tokensIn(frames, strangerId)).toEqual([]);
	expect(
		messagesIn(frames).filter(
			(frame) => frame.message.id === strangerId || frame.message.causeId === strangerId
		)
	).toEqual([]);
	expect(sockets).toHaveLength(1);
});

test('a webhook turn refused out of scope is told live under its header; a content delivery sends nothing', async ({
	page
}) => {
	await signInFresh(page);
	const api = page.request;
	const { agentId } = await birth(api);
	const sockets = watchLive(page);
	await openAgent(page, agentId);
	const frames = sockets[0].frames;

	// A forum for the hook to be scoped to, asked for in chat and created while the page watches.
	const suffix = crypto.randomUUID().slice(0, 8);
	await say(page, agentId, `Create a forum called Allotment Swap ${suffix}`);
	await expect(
		page.getByTestId('chat-body').filter({ hasText: `Created the forum Allotment Swap ${suffix}` })
	).toHaveCount(1, { timeout: turnTimeout });
	const givenTo = `Zapier: ${suffix}`;
	const hook = await issueHook(api, agentId, {
		givenTo,
		trust: 'instruction',
		tools: ['post'],
		places: [`allotment-swap-${suffix}`]
	});
	const answering: Answering = { channel: 'webhook', label: givenTo };

	// Outside what the hook may ask for. The delivery is not a chat message; the reason is, pushed
	// as the reply and headed with the hook it answers.
	const library = `Tool Library ${suffix}`;
	const outside = await deliver(api, hook, `Create a forum called ${library}`);
	await expect
		.poll(() => replyIn(frames, agentId, outside), { timeout: turnTimeout })
		.toBeDefined();
	const refusal = replyIn(frames, agentId, outside)!;
	expect(refusal.body).toBe('That is outside what this webhook may ask for.');
	expect(refusal.answering).toEqual(answering);
	for (const token of tokensIn(frames, outside)) expect(token.answering).toEqual(answering);
	expect(messagesIn(frames).some((frame) => frame.message.id === outside)).toBe(false);
	const bubble = page.locator(`[data-message-id="${refusal.id}"]`);
	await expect(bubble.getByTestId('chat-answering')).toHaveText(`Answering webhook ${givenTo}`);
	await expect(bubble.getByTestId('chat-body')).toHaveText(refusal.body);
	await expect(page.getByTestId('chat-preview')).toHaveCount(0);
	await expect(page.getByTestId('approval')).toHaveCount(0);
	const places = (await (await api.get('/api/places?limit=100')).json()).items;
	expect(places.filter((place: { title: string }) => place.title === library)).toEqual([]);

	// A `content` hook's delivery is stored and starts nothing: no frame, shown by the fence.
	const contact = await issueHook(api, agentId, { givenTo: 'Contact form' });
	const spam = await deliver(api, contact, `Create a forum called Spam ${suffix}`);
	const fence = await post(api, agentId, 'What can you do?');
	await expect
		.poll(() => replyIn(frames, agentId, fence.id), { timeout: turnTimeout })
		.toBeDefined();
	expect(tokensIn(frames, spam)).toEqual([]);
	expect(
		messagesIn(frames).filter(
			(frame) => frame.message.id === spam || frame.message.causeId === spam
		)
	).toEqual([]);
	expect(sockets).toHaveLength(1);
});

test('the chat opens on the latest messages and loads earlier ones, never the whole feed', async ({
	page
}) => {
	await signInFresh(page);
	const api = page.request;
	const { agentId } = await birth(api);
	await converse(api, agentId, 55);
	const all = await history(api, agentId);
	expect(all).toHaveLength(110);
	const ids = all.map((item) => item.id);

	const sockets = watchLive(page);
	const requests = watchRequests(page, agentId);
	await openAgent(page, agentId);
	await markAlive(page);

	// One first read, on the server: the newest 50, the last one the last reply.
	const bubbles = page.getByTestId('chat-message');
	const shownIds = () =>
		bubbles.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-message-id')));
	await expect(bubbles).toHaveCount(50);
	expect(await shownIds()).toEqual(ids.slice(-50));
	await expect(bubbles.last().getByTestId('chat-body')).toHaveText(all.at(-1)!.body);
	expect(requests).toEqual({ feed: [], latest: [] });

	const earlier = page.getByRole('button', { name: 'Load earlier messages' });
	await earlier.click();
	await expect(bubbles).toHaveCount(100);
	expect(await shownIds()).toEqual(ids.slice(-100));
	await earlier.click();
	await expect(bubbles).toHaveCount(110);
	expect(await shownIds()).toEqual(ids);
	// The start of the conversation: nothing earlier to load.
	await expect(earlier).toHaveCount(0);

	// Two pages were asked for, each from the cursor of the one below; the feed was never read, and
	// the socket was sent nothing but `ready`: nothing replays on open.
	expect(requests.latest).toHaveLength(2);
	for (const search of requests.latest) expect(search).toContain('before=');
	expect(requests.feed).toEqual([]);
	expect(sockets).toHaveLength(1);
	expect(sockets[0].frames.map((frame) => frame.type)).toEqual(['ready']);
	expect(await alive(page)).toBe(true);
});

test('a cursor this conversation never gave out is refused, never replayed from the start', async ({
	page
}) => {
	await signInFresh(page);
	const api = page.request;
	const { agentId } = await birth(api);
	const { agentId: wrenId } = await birth(api, 'Wren');
	await converse(api, agentId, 2);
	await converse(api, wrenId, 1);
	const feed = `/api/agents/${agentId}/messages`;

	const scout = await latest(api, agentId, '?limit=1');
	const wren = await latest(api, wrenId);
	expect(scout.older).toEqual(expect.any(String));

	// `m<seq>.<tag>`, as the home wrote it; raised by a thousand, it is ahead of the feed.
	const decoded = Buffer.from(scout.head, 'base64url').toString();
	const [, seq, tag] = /^m(\d+)\.(.+)$/.exec(decoded)!;
	const future = Buffer.from(`m${Number(seq) + 1000}.${tag}`).toString('base64url');

	const refused: [string, string][] = [
		['unreadable', `${feed}?after=garbage`],
		['empty', `${feed}?after=`],
		["another agent's", `${feed}?after=${wren.head}`],
		['from the future', `${feed}?after=${future}`],
		['a history cursor as after', `${feed}?after=${scout.older}`],
		['a feed cursor as before', `${feed}/latest?before=${scout.head}`],
		['an unreadable before', `${feed}/latest?before=garbage`]
	];
	for (const [what, url] of refused) {
		const response = await api.get(url);
		expect(response.status(), what).toBe(400);
		expect((await response.json()).error.code, what).toBe('invalid_cursor');
	}
	// The history takes `before`, never `after`.
	const wrongName = await api.get(`${feed}/latest?after=${scout.head}`);
	expect(wrongName.status()).toBe(400);
	expect((await wrongName.json()).error.code).toBe('invalid_request');

	// No cursor is still "from the start", and the head is the end.
	const start = await (await api.get(feed)).json();
	expect(start.items).toHaveLength(4);
	const end = await api.get(`${feed}?after=${scout.head}`);
	expect(end.status()).toBe(200);
	expect(await end.json()).toEqual({ items: [], next: null });

	// The socket says the same with a close code a browser can read.
	for (const after of ['garbage', future, wren.head]) {
		const closed = await socketIn(page, `/api/agents/${agentId}/live?after=${after}`);
		expect(closed.code, after).toBe(4400);
		expect(closed.frames, after).toEqual([
			{ type: 'closing', error: { code: 'invalid_cursor', message: expect.any(String) } }
		]);
	}
});

test('a dropped socket reconnects from its cursor and misses nothing; far behind, it reloads the latest', async ({
	page
}) => {
	await signInFresh(page);
	const api = page.request;
	const { agentId } = await birth(api);
	await converse(api, agentId, 1);
	const head = (await latest(api, agentId)).head;

	interface Attempt {
		url: URL;
		frames: Frame[];
		route: WebSocketRoute;
		server: WebSocketRoute | null;
	}
	const attempts: Attempt[] = [];
	let blocked = false;
	await page.routeWebSocket(livePath, (route) => {
		const attempt: Attempt = { url: new URL(route.url()), frames: [], route, server: null };
		attempts.push(attempt);
		if (blocked) return void route.close({ code: 1011 });
		const server = route.connectToServer();
		attempt.server = server;
		server.onMessage((message) => {
			const frame = readFrame(message);
			if (frame) attempt.frames.push(frame);
			route.send(message);
		});
	});
	/** What a deploy that resets the home does to an open socket (1012, "service restart"). */
	const drop = async (attempt: Attempt) => {
		await attempt.route.close({ code: 1012, reason: 'service restart' });
		await attempt.server?.close();
	};
	const requests = watchRequests(page, agentId);

	await openAgent(page, agentId);
	await markAlive(page);
	expect(attempts).toHaveLength(1);
	expect(attempts[0].url.searchParams.get('after')).toBe(head);
	expect(attempts[0].url.searchParams.has('resume')).toBe(false);
	const bubbles = page.getByTestId('chat-message');
	await expect(bubbles).toHaveCount(2);

	// Dropped, and a message is sent meanwhile from elsewhere. The page comes back from the cursor
	// it held, says what ended its last socket, and is sent what it missed.
	await drop(attempts[0]);
	const missed = await post(api, agentId, 'What can you do?');
	await expect.poll(() => attempts.length, { timeout: 15_000 }).toBe(2);
	const resumed = attempts[1].url.searchParams;
	expect(resumed.get('after')).toBe(head);
	expect(resumed.get('resume')).toBe('1012');
	expect(Number(resumed.get('gap'))).toBeGreaterThan(0);
	await expect(page.getByTestId('chat-live')).toHaveAttribute('data-state', 'open');
	await expect
		.poll(() => replyIn(attempts[1].frames, agentId, missed.id), { timeout: turnTimeout })
		.toBeDefined();
	expect(attempts[1].frames[0]).toMatchObject({ type: 'ready', catchUp: true });
	await expect(bubbles).toHaveCount(4);
	await expect(page.locator(`[data-message-id="${missed.id}"]`)).toHaveCount(1);
	await expect(
		page.locator(`[data-message-id="${missed.id}"]`).getByTestId('chat-status')
	).toHaveText('answered');
	const reply = replyIn(attempts[1].frames, agentId, missed.id)!;
	await expect(page.locator(`[data-message-id="${reply.id}"]`)).toHaveCount(1);
	// Caught up by the socket alone: nothing was paged or re-read.
	expect(requests.latest).toEqual([]);

	// Far behind: more than fifty changes while no socket could be held, and (the tab hidden) no
	// poll either. The server says so, and the page reads the latest once instead of walking the feed.
	await page.evaluate(() =>
		Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' })
	);
	blocked = true;
	await drop(attempts[1]);
	const feedBefore = requests.feed.length;
	await converse(api, agentId, 30);
	const now = await latest(api, agentId);
	// At least one attempt has been turned away (thirty unwatched turns take about a second).
	await expect.poll(() => attempts.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
	blocked = false;

	const far = () =>
		attempts.find((attempt) => attempt.frames[0]?.type === 'ready' && !attempt.frames[0].catchUp);
	await expect.poll(far, { timeout: 60_000 }).toBeDefined();
	expect(far()!.url.searchParams.get('resume')).toBe('1011');
	expect(far()!.frames).toHaveLength(1);
	await expect.poll(() => requests.latest.length).toBe(1);
	expect(requests.latest[0]).not.toContain('before=');
	// Then a socket from that read's head: a reconnect the page chose, not a resume.
	await expect
		.poll(() => attempts.at(-1)!.url.searchParams.get('after'), { timeout: 15_000 })
		.toBe(now.head);
	expect(attempts.at(-1)!.url.searchParams.has('resume')).toBe(false);
	await expect(page.getByTestId('chat-live')).toHaveAttribute('data-state', 'open');
	expect(attempts.at(-1)!.frames).toEqual([
		expect.objectContaining({ type: 'ready', catchUp: true })
	]);

	await expect(bubbles).toHaveCount(50);
	expect(
		await bubbles.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-message-id')))
	).toEqual(now.items.map((item) => item.id));
	expect(requests.feed.length).toBe(feedBefore);
	expect(requests.latest).toHaveLength(1);
	expect(await alive(page)).toBe(true);
});

test('with sockets blocked the chat falls back to polling, backs off, and never reloads', async ({
	page
}) => {
	await signInFresh(page);
	const { agentId } = await birth(page.request);
	const attempts: number[] = [];
	await page.routeWebSocket(livePath, (route) => {
		attempts.push(Date.now());
		void route.close({ code: 1011 });
	});
	const requests = watchRequests(page, agentId);
	let documents = 0;
	page.on('load', () => documents++);

	await page.goto(`/app/agents/${agentId}`);
	await markAlive(page);
	const live = page.getByTestId('chat-live');
	await expect(live).toContainText('Reconnecting…');
	await expect(live).not.toHaveAttribute('data-state', 'open');

	// The reply still arrives, by the change feed, a second apart while it is owed.
	await say(page, agentId, 'What can you do?');
	const bubbles = page.getByTestId('chat-message');
	await expect(bubbles).toHaveCount(2, { timeout: turnTimeout });
	await expect(bubbles.nth(0).getByTestId('chat-status')).toHaveText('answered');
	await expect(bubbles.nth(1)).toHaveAttribute('data-author', 'agent');
	await expect(bubbles.nth(1).getByTestId('chat-body')).toContainText('What can you do?');
	expect(requests.feed.length).toBeGreaterThan(0);
	for (const search of requests.feed) expect(search).toContain('after=');
	expect(requests.latest).toEqual([]);

	// Each attempt waits longer than the last: 1, 2, 4 seconds, with up to a quarter more.
	await expect.poll(() => attempts.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(4);
	const waits = attempts.slice(1, 4).map((at, index) => at - attempts[index]);
	expect(waits[0]).toBeGreaterThanOrEqual(900);
	expect(waits[1]).toBeGreaterThanOrEqual(1_900);
	expect(waits[2]).toBeGreaterThanOrEqual(3_800);
	expect(waits[2]).toBeLessThan(8_000);

	await expect(live).not.toHaveAttribute('data-state', 'open');
	expect(documents).toBe(1);
	expect(await alive(page)).toBe(true);
});

test('a removed member is closed out of every agent at once, and cannot come back', async ({
	page,
	browser
}) => {
	await signInFresh(page);
	const api = page.request;
	const { agentId } = await birth(api);
	const { agentId: wrenId } = await birth(api, 'Wren');
	const { member, email } = await inviteMember(page, browser);
	const sam = watchLive(page);
	const ana = watchLive(member);
	await openAgent(page, agentId);
	await openAgent(member, agentId);
	await markAlive(member);
	// Two more of Ana's sockets, opened by hand so their close codes can be read: one on this
	// agent, one on another agent of the same organisation.
	await holdSocket(member, 'scout', `/api/agents/${agentId}/live`);
	await holdSocket(member, 'wren', `/api/agents/${wrenId}/live`);
	const requests = watchRequests(member, agentId);
	// The page's own socket, and the two held by hand.
	expect(ana).toHaveLength(3);

	// The admin removes Ana, in another tab.
	const settings = await page.context().newPage();
	await settings.goto('/app/settings/organisation');
	const removedAt = Date.now();
	await settings
		.getByRole('row')
		.filter({ hasText: email })
		.getByRole('button', { name: 'Remove' })
		.click();

	// Her page says so, promptly: the socket is told why and closed, with no wait for a lease.
	const stopped = member.getByTestId('chat-stopped');
	await expect(stopped).toHaveText('You are no longer a member of this organisation.');
	const noticedMs = Date.now() - removedAt;
	test
		.info()
		.annotations.push({ type: 'removed member noticed (ms)', description: `${noticedMs}` });
	expect(noticedMs).toBeLessThan(5_000);
	await expect(member.getByTestId('chat-live')).toHaveAttribute('data-state', 'ended');
	expect(ana[0].frames.at(-1)).toEqual({
		type: 'closing',
		error: { code: 'not_a_member', message: expect.any(String) }
	});
	for (const name of ['scout', 'wren']) {
		await expect.poll(async () => (await heldSocket(member, name)).closed).not.toBeNull();
		const held = await heldSocket(member, name);
		expect(held.closed, name).toEqual({ code: 4403, reason: 'not_a_member' });
		expect(held.frames.at(-1), name).toMatchObject({
			type: 'closing',
			error: { code: 'not_a_member' }
		});
	}
	await expect(settings.getByRole('row').filter({ hasText: email })).toHaveCount(0);

	// The fence: Sam's next message is pushed to Sam. Ana's page was sent nothing after the close,
	// opened no new socket, and asked for nothing more.
	const samFrames = sam[0].frames;
	const sent = anaFramesAfterClosing(ana[0].frames);
	await say(page, agentId, 'What can you do?');
	await expect
		.poll(
			() => messagesIn(samFrames).some((frame) => frame.message.author === `agent:${agentId}`),
			{ timeout: turnTimeout }
		)
		.toBe(true);
	expect(anaFramesAfterClosing(ana[0].frames)).toBe(sent);
	expect(sent).toBe(0);
	expect(messagesIn(ana[0].frames)).toEqual([]);
	expect(ana).toHaveLength(3);
	expect(requests).toEqual({ feed: [], latest: [] });
	expect(await alive(member)).toBe(true);

	// And she cannot open another: the upgrade reads the member row, not the session's cached role.
	const again = await socketIn(member, `/api/agents/${agentId}/live`);
	expect(again.code).toBe(4403);
	expect(again.frames).toEqual([
		{ type: 'closing', error: { code: 'not_a_member', message: expect.any(String) } }
	]);

	// Plain HTTP follows. The removal cleared the organisation from her session; her browser may
	// keep reading the session from its cookie cache for up to a minute (`cookieCache.maxAge`), so
	// the test drops that cookie instead of waiting. The next request reads the stored session.
	const cached = (await member.context().cookies()).filter((cookie) =>
		cookie.name.endsWith('session_data')
	);
	expect(cached).toHaveLength(1);
	await member.context().clearCookies({ name: cached[0].name });
	const ana2 = member.request;
	for (const refused of [
		await ana2.get(`/api/agents/${agentId}/messages`),
		await ana2.get(`/api/agents/${agentId}/messages/latest`),
		await ana2.post(`/api/agents/${agentId}/messages`, {
			data: { body: 'Still here?', clientId: crypto.randomUUID() }
		})
	]) {
		expect(refused.status(), refused.url()).toBe(403);
		expect((await refused.json()).error.code).toBe('no_organisation');
	}
	// She is still signed in: only the organisation left her session.
	const session = await (await ana2.get('/api/auth/get-session')).json();
	expect(session.user.email).toBe(email);
	expect(session.session.activeOrganizationId ?? null).toBeNull();

	// Opening the agent's page again does not show the agent: the app gives her an organisation of
	// her own, where no such agent exists.
	const reopened = await member.goto(`/app/agents/${agentId}`);
	expect(reopened?.status()).toBe(404);
	await expect(member).toHaveURL(new RegExp(`/app/agents/${agentId}$`));
	await expect(member.getByTestId('chat-live')).toHaveCount(0);
	await expect(member.getByTestId('chat-message')).toHaveCount(0);
	const after = await ana2.get(`/api/agents/${agentId}/messages`);
	expect(after.status()).toBe(404);
	expect((await after.json()).error.code).toBe('not_found');
	// Nothing she tried reached the conversation.
	expect((await history(api, agentId)).map((item) => item.body)).not.toContain('Still here?');
});

/** How many frames a socket was sent after it was told it is closing. */
function anaFramesAfterClosing(frames: readonly Frame[]): number {
	const closing = frames.findIndex((frame) => frame.type === 'closing');
	return closing === -1 ? -1 : frames.length - closing - 1;
}

test('a removed member’s first page after removal renders, whichever page it is', async ({
	page,
	browser
}) => {
	await signInFresh(page);
	// Each page is the first one a freshly removed member opens: the first page served gives her an
	// organisation of her own, so each needs a removal of its own.
	for (const path of [
		'/app/agents',
		'/app/places',
		'/app/integrations',
		'/app/diagnostics',
		'/app/settings/thinking'
	]) {
		const { member, email } = await inviteMember(page, browser);
		await page.goto('/app/settings/organisation');
		await page
			.getByRole('row')
			.filter({ hasText: email })
			.getByRole('button', { name: 'Remove' })
			.click();
		await expect(page.getByRole('row').filter({ hasText: email })).toHaveCount(0);
		// The removal cleared her organisation; drop the cookie cache rather than wait out its minute.
		const cached = (await member.context().cookies()).filter((cookie) =>
			cookie.name.endsWith('session_data')
		);
		await member.context().clearCookies({ name: cached[0].name });
		const session = await (await member.request.get('/api/auth/get-session')).json();
		expect(session.session.activeOrganizationId ?? null, path).toBeNull();

		const opened = await member.goto(path);
		expect(opened?.status(), path).toBe(200);
		await member.context().close();
	}
});

test('the socket is the app’s own members’ alone, and only listens', async ({
	page,
	browser,
	baseURL
}) => {
	await signInFresh(page);
	const api = page.request;
	const { agentId } = await birth(api);
	const path = `/api/agents/${agentId}/live`;

	// Signed out: accepted and closed with a code the browser can read, never a failed handshake.
	const stranger = await (await browser.newContext()).newPage();
	await stranger.goto('/login');
	const signedOut = await socketIn(stranger, path);
	expect(signedOut.code).toBe(4401);
	expect(signedOut.frames).toEqual([
		{ type: 'closing', error: { code: 'unauthenticated', message: expect.any(String) } }
	]);

	// Another organisation's member sees what anyone sees of an agent that does not exist.
	await signInFresh(stranger);
	const outsider = await socketIn(stranger, path);
	expect(outsider.code).toBe(4404);
	expect(outsider.frames).toMatchObject([{ type: 'closing', error: { code: 'not_found' } }]);
	for (const unborn of ['0'.repeat(26), 'nobody-here']) {
		const closed = await socketIn(page, `/api/agents/${unborn}/live`);
		expect(closed.code, unborn).toBe(4404);
	}

	// The session is a cookie, and a browser applies no same-origin rule to a WebSocket: a
	// handshake from another site's page is refused as plain HTTP, before any read.
	const cookie = await cookieHeader(page.context());
	const foreign = await handshake(baseURL!, path, { cookie, origin: 'https://evil.example' });
	expect(foreign.status).toBe(403);
	expect(JSON.parse(foreign.body).error.code).toBe('forbidden_origin');
	expect((await handshake(baseURL!, path, { cookie, origin: baseURL! })).status).toBe(101);
	// No `Origin` is not a browser page: held to the session, like any API client.
	expect((await handshake(baseURL!, path, { cookie })).status).toBe(101);
	// Not a WebSocket at all.
	const plain = await api.get(path);
	expect(plain.status()).toBe(426);
	expect((await plain.json()).error.code).toBe('upgrade_required');

	// It only listens. `ping` is answered; anything else closes it.
	const talked = await socketIn(page, path, ['hello']);
	expect(talked.pongs).toBe(1);
	expect(talked.code).toBe(4400);
	expect(talked.frames.map((frame) => frame.type)).toEqual(['ready', 'closing']);
	expect(talked.frames.at(-1)).toMatchObject({ error: { code: 'receive_only' } });

	// Five sockets a viewer; a sixth takes the place of the oldest.
	for (let index = 1; index <= 6; index++) await holdSocket(page, `tab-${index}`, path);
	await expect.poll(async () => (await heldSocket(page, 'tab-1')).closed).not.toBeNull();
	expect((await heldSocket(page, 'tab-1')).closed).toEqual({ code: 4002, reason: 'replaced' });
	for (let index = 2; index <= 6; index++) {
		expect((await heldSocket(page, `tab-${index}`)).closed, `tab-${index}`).toBeNull();
	}
});
