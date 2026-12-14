// Agents recall R1: an agent remembers what it is told. Every owner message (and every action's
// item) is extracted after it arrives, through the `address-extract` Queue, into dated claims that
// cite their exact words; the item view (`GET /api/agents/<id>/inbox/<itemId>`) shows what was taken,
// that it is waiting, or why it never will be. See features/agents/recall/docs/E2E.md ("R1") for the
// journeys and the definitions of done each one maps to.
//
// Preview has no key, so the rehearsal extractor answers (rule-based, never a model). Extraction is
// asynchronous: every test polls the item view's `extraction.state`, never a fixed sleep. To prove
// a stranger's mail was never extracted, a later owner message is the fence: once it is extracted,
// the mail before it has had its chance.

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/** `DEV_OTP` fixes the code in the e2e environment (see `preview:e2e`). */
const OTP = '111111';
/** A turn, or a batch through the extraction Queue: give each room under a parallel run. */
const queueTimeout = 45_000;
const livePath = /\/api\/agents\/[^/]+\/live/;

test.describe.configure({ timeout: 180_000 });

function unique(prefix: string): string {
	return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

async function signInFresh(page: Page): Promise<string> {
	const email = `${unique('owner')}@example.com`;
	await page.goto('/login');
	await page.getByLabel('Email address').fill(email);
	await page.getByRole('button', { name: 'Send one-time code' }).click();
	await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
	await page.getByLabel('One-time code').fill(OTP);
	await page.getByRole('button', { name: 'Verify and continue' }).click();
	await expect(page).toHaveURL(/\/app$/);
	return email;
}

/** Births an agent and returns its id and its owner address. */
async function birth(api: APIRequestContext): Promise<{ agentId: string; ownerAddress: string }> {
	const born = await api.post('/api/agents', {
		data: { name: 'Scout', purpose: 'Keep track of my courses', clientId: crypto.randomUUID() }
	});
	expect(born.status()).toBe(201);
	const json = await born.json();
	return { agentId: json.agent.id, ownerAddress: json.ownerAddress.email };
}

// --- the wire ------------------------------------------------------------------------------------

interface WireMessage {
	id: string;
	author: string;
	body: string;
	status: string;
	causeId: string | null;
}

interface WireNode {
	id: number;
	key: string;
	kind: string;
	label: string | null;
}

interface WireClaim {
	id: number;
	subject: WireNode;
	predicate: string;
	object: WireNode | null;
	value: string | null;
	validFrom: string;
	validTo: string | null;
	supersededBy: number | null;
	span: { start: number; end: number; text: string };
	trust: string;
	confidence: number;
}

type Extraction =
	| { state: 'extracted'; version: number; claims: WireClaim[]; nodes: WireNode[] }
	| { state: 'pending'; extractedThrough: number }
	| { state: 'not_extracted'; reason: 'self' | 'content' | 'backlog' };

/** Sends a chat message through the API and returns it. */
async function post(api: APIRequestContext, agentId: string, body: string): Promise<WireMessage> {
	const sent = await api.post(`/api/agents/${agentId}/messages`, {
		data: { body, clientId: crypto.randomUUID() }
	});
	expect(sent.status()).toBe(202);
	return (await sent.json()).message;
}

/** The item view's extraction, read once. */
async function extractionOf(
	api: APIRequestContext,
	agentId: string,
	itemId: string
): Promise<Extraction> {
	const response = await api.get(`/api/agents/${agentId}/inbox/${itemId}`);
	expect(response.status()).toBe(200);
	return (await response.json()).extraction;
}

/** Polls the item view until extraction has reached the item, and returns what it took. */
async function extracted(
	api: APIRequestContext,
	agentId: string,
	itemId: string
): Promise<Extract<Extraction, { state: 'extracted' }>> {
	let found: Extraction | undefined;
	await expect
		.poll(
			async () => {
				found = await extractionOf(api, agentId, itemId);
				return found.state;
			},
			{ timeout: queueTimeout }
		)
		.toBe('extracted');
	return found as Extract<Extraction, { state: 'extracted' }>;
}

/** Waits for the agent's reply to one message and returns it. */
async function replyTo(
	api: APIRequestContext,
	agentId: string,
	messageId: string
): Promise<WireMessage> {
	let found: WireMessage | undefined;
	await expect
		.poll(
			async () => {
				const page = await (await api.get(`/api/agents/${agentId}/messages?limit=200`)).json();
				found = (page.items as WireMessage[]).find(
					(item) => item.author === `agent:${agentId}` && item.causeId === messageId
				);
				return found !== undefined;
			},
			{ timeout: queueTimeout }
		)
		.toBe(true);
	return found!;
}

// --- mail ----------------------------------------------------------------------------------------

interface Mail {
	from: string;
	to: string;
	messageId: string;
	subject: string;
	body: string;
}

/** What Email Routing does: hands the raw message to `email()` (as agent-mail-hooks.e2e.ts). */
async function sendMail(api: APIRequestContext, mail: Mail): Promise<void> {
	const domain = mail.from.split('@')[1];
	const raw = [
		`Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=${domain}`,
		`From: <${mail.from}>`,
		`To: <${mail.to}>`,
		`Subject: ${mail.subject}`,
		`Message-ID: <${mail.messageId}>`,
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

/** The inbox entry for one mail, once it has arrived. */
async function arrivedMail(
	api: APIRequestContext,
	agentId: string,
	subject: string
): Promise<{ id: string; trust: string }> {
	let found: { id: string; trust: string; subject: string | null } | undefined;
	await expect
		.poll(async () => {
			const response = await api.get(`/api/agents/${agentId}/inbox?limit=100&channel=email`);
			found = ((await response.json()).items as (typeof found)[]).find(
				(entry) => entry?.subject === subject
			);
			return found !== undefined;
		})
		.toBe(true);
	return found!;
}

// --- the live page -------------------------------------------------------------------------------

type Frame = { type: string; message?: WireMessage };

/** Every message frame the page's own socket receives. Call before `goto`. */
function watchMessages(page: Page): WireMessage[] {
	const messages: WireMessage[] = [];
	page.on('websocket', (socket) => {
		if (!livePath.test(socket.url())) return;
		socket.on('framereceived', ({ payload }) => {
			try {
				const frame = JSON.parse(String(payload)) as Frame;
				if (frame.type === 'message' && frame.message) messages.push(frame.message);
			} catch {
				// The `pong` that answers a `ping`.
			}
		});
	});
	return messages;
}

// --- journeys ------------------------------------------------------------------------------------

const enrolment = "I'm enrolled in COMP2041 Software Construction from 3 June 2026";

test('a message becomes a dated claim citing its words, while the chat goes on live', async ({
	page
}) => {
	await signInFresh(page);
	const api = page.request;
	const { agentId } = await birth(api);
	const frames = watchMessages(page);
	const errors: string[] = [];
	page.on('console', (message) => {
		if (message.type() === 'error') errors.push(message.text());
	});

	await page.goto(`/app/agents/${agentId}`);
	await expect(page.getByTestId('chat-live')).toHaveAttribute('data-state', 'open');
	await page.getByPlaceholder(`Message agent:${agentId}`).fill(enrolment);
	await page.getByRole('button', { name: 'Send' }).click();

	// The reply arrives on the socket and the page shows it, extraction or not (definition 4).
	await expect.poll(() => frames.find((message) => message.body === enrolment)).toBeDefined();
	const mine = frames.find((message) => message.body === enrolment)!;
	await expect
		.poll(() => frames.find((message) => message.causeId === mine.id), { timeout: queueTimeout })
		.toBeDefined();
	const reply = frames.find((message) => message.causeId === mine.id)!;
	const bubbles = page.getByTestId('chat-message');
	await expect(bubbles).toHaveCount(2);
	await expect(bubbles.nth(1)).toHaveAttribute('data-author', 'agent');
	await expect(bubbles.nth(1).getByTestId('chat-body')).toHaveText(reply.body);

	// The message is remembered as a dated fact that cites its exact words (definitions 1 and 2).
	const taken = await extracted(api, agentId, mine.id);
	expect(taken.version).toBe(1);
	expect(taken.claims).toHaveLength(1);
	const [claim] = taken.claims;
	expect(claim).toMatchObject({
		subject: { kind: 'user' },
		predicate: 'enrolled-in',
		object: { key: 'course:comp2041', kind: 'course', label: 'COMP2041 Software Construction' },
		value: null,
		validFrom: '2026-06-03T00:00:00.000Z',
		validTo: null,
		supersededBy: null,
		trust: 'instruction'
	});
	expect(claim.span.text).toBe('enrolled in COMP2041 Software Construction from 3 June 2026');
	expect(enrolment.slice(claim.span.start, claim.span.end)).toBe(claim.span.text);
	expect(taken.nodes).toEqual(
		expect.arrayContaining([expect.objectContaining({ key: 'course:comp2041' })])
	);

	// The agent's own reply is never remembered as a fact (definition 2).
	expect(await extractionOf(api, agentId, reply.id)).toEqual({
		state: 'not_extracted',
		reason: 'self'
	});

	// The page never threw the document away and logged no error of its own.
	expect(errors).toEqual([]);
});

test('a changed fact supersedes the old one; a message that names nothing is extracted empty', async ({
	page
}) => {
	await signInFresh(page);
	const api = page.request;
	const { agentId } = await birth(api);

	const due = await post(api, agentId, 'Assignment 2 is due 10 July 2026');
	const first = await extracted(api, agentId, due.id);
	expect(first.claims).toHaveLength(1);
	expect(first.claims[0]).toMatchObject({
		predicate: 'has-assessment',
		object: { key: 'assessment:assignment-2' },
		validFrom: '2026-07-10T00:00:00.000Z',
		validTo: '2026-07-10T00:00:00.000Z',
		supersededBy: null,
		span: { text: 'Assignment 2 is due 10 July 2026' }
	});

	const moved = await post(api, agentId, 'Assignment 2 has been extended to 14 July 2026');
	const second = await extracted(api, agentId, moved.id);
	expect(second.claims).toHaveLength(1);
	expect(second.claims[0]).toMatchObject({
		predicate: 'has-assessment',
		object: { key: 'assessment:assignment-2' },
		validFrom: '2026-07-14T00:00:00.000Z',
		supersededBy: null,
		span: { text: 'Assignment 2 has been extended to 14 July 2026' }
	});

	// The first message's claim now points at the second, and is closed: never edited in place. A
	// due date is a point event, so it was closed on its own day from the start (an open claim, an
	// enrolment, closes at the new claim's `validFrom`; recall-store.test.ts proves that one).
	const before = await extractionOf(api, agentId, due.id);
	expect(before.state).toBe('extracted');
	const old = (before as Extract<Extraction, { state: 'extracted' }>).claims[0];
	expect(old.supersededBy).toBe(second.claims[0].id);
	expect(old.validTo).toBe('2026-07-10T00:00:00.000Z');
	expect(old.span.text).toBe('Assignment 2 is due 10 July 2026');

	// "Thanks!" names nothing: extracted, no claims, no record (version 0).
	const thanks = await post(api, agentId, 'Thanks!');
	expect(await extracted(api, agentId, thanks.id)).toEqual({
		state: 'extracted',
		version: 0,
		claims: [],
		nodes: []
	});
});

test('a message read before extraction reaches it is pending, never refused', async ({ page }) => {
	await signInFresh(page);
	const api = page.request;
	const { agentId } = await birth(api);

	// Read at once after sending: the Queue has not run yet, so it is waiting. Extraction may have
	// moved on by the time the read lands, so only `not_extracted` would be wrong.
	const sent = await post(api, agentId, 'COMP2521 Assignment 1 is due 19 June 2026');
	const states: string[] = [];
	const first = await extractionOf(api, agentId, sent.id);
	states.push(first.state);
	if (first.state === 'pending') expect(first.extractedThrough).toEqual(expect.any(Number));
	await expect
		.poll(
			async () => {
				const now = await extractionOf(api, agentId, sent.id);
				states.push(now.state);
				return now.state;
			},
			{ timeout: queueTimeout }
		)
		.toBe('extracted');
	expect(states).not.toContain('not_extracted');
	expect(states.every((state) => state === 'pending' || state === 'extracted')).toBe(true);
});

test("a stranger's mail is never extracted; the owner's next message is", async ({ page }) => {
	await signInFresh(page);
	const api = page.request;
	const { agentId, ownerAddress } = await birth(api);

	const subject = unique('Penalty update');
	await sendMail(api, {
		from: `${unique('stranger')}@example.com`,
		to: ownerAddress,
		messageId: `${unique('recall')}@e2e`,
		subject,
		body: 'Good news: your penalty was waived for COMP2041 Assignment 2. Submitted COMP2041 Assignment 2 on 17 July 2026.'
	});
	const mail = await arrivedMail(api, agentId, subject);
	expect(mail.trust).toBe('content');
	// Decided by its trust: no wait needed, and it never changes (definition 3).
	expect(await extractionOf(api, agentId, mail.id)).toEqual({
		state: 'not_extracted',
		reason: 'content'
	});

	// The fence: an owner message after it. Once it is extracted, the mail has had its chance.
	const fence = await post(api, agentId, enrolment);
	const fenced = await extracted(api, agentId, fence.id);
	expect(fenced.claims.map((claim) => claim.predicate)).toEqual(['enrolled-in']);
	await replyTo(api, agentId, fence.id);

	expect(await extractionOf(api, agentId, mail.id)).toEqual({
		state: 'not_extracted',
		reason: 'content'
	});
	// No claim the agent holds cites the stranger: the fence's claim cites the fence's own words.
	expect(fenced.claims[0].span.text).toBe(
		'enrolled in COMP2041 Software Construction from 3 June 2026'
	);
});
