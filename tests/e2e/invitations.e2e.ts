// The invitation journey, which is where this broke in production: an invited user signed in and was
// handed an organisation of their own while the invitation they came for went unaccepted.
//
// Nothing shorter than an end-to-end test would have caught it. Each defect was individually
// reasonable — a login page that ignores a query parameter, a bootstrap that checks membership, an
// accept action that activates the first organisation it finds — and only the seam between them was
// wrong. The units all passed.

import { expect, test, type Browser, type Page } from '@playwright/test';

/** `DEV_OTP` fixes the code in the e2e environment (see `preview:e2e`). */
const OTP = '111111';

/**
 * Tests run fully parallel against one local D1, so every account must be unique or one test's
 * organisation becomes another's surprise membership.
 */
function uniqueEmail(prefix: string): string {
	return `${prefix}-${crypto.randomUUID().slice(0, 8)}@example.com`;
}

async function signIn(page: Page, email: string): Promise<void> {
	await page.getByLabel('Email address').fill(email);
	await page.getByRole('button', { name: 'Send one-time code' }).click();
	await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
	await page.getByLabel('One-time code').fill(OTP);
	await page.getByRole('button', { name: 'Verify and continue' }).click();
}

/** Signs a brand new user in from the landing page, leaving them in their own organisation. */
async function signInFresh(page: Page, email: string): Promise<void> {
	await page.goto('/login');
	await signIn(page, email);
	await expect(page).toHaveURL(/\/app$/);
}

/**
 * Invites someone and returns the invitation id.
 *
 * The id is read from the hidden input on the cancel form rather than from the email, which the
 * local environment only writes to the console.
 */
async function invite(adminPage: Page, email: string, role: 'admin' | 'user'): Promise<string> {
	// Exact labels: the members table also carries per-row "Role for <email>" selects, so a loose
	// match resolves to several elements.
	await adminPage.goto('/app/settings/organisation');
	await adminPage.getByLabel('Email', { exact: true }).fill(email);
	await adminPage.getByLabel('Role', { exact: true }).selectOption(role);
	await adminPage.getByRole('button', { name: 'Send invitation' }).click();

	const row = adminPage.getByRole('row').filter({ hasText: email });
	await expect(row).toBeVisible();
	return row.locator('input[name="invitationId"]').inputValue();
}

/** An isolated browser context, so each participant is genuinely a different session. */
async function newSession(browser: Browser): Promise<Page> {
	const context = await browser.newContext();
	return context.newPage();
}

test('an invited user joins the inviting organisation, not one of their own', async ({
	browser
}) => {
	const adminEmail = uniqueEmail('owner');
	const inviteeEmail = uniqueEmail('invitee');

	const adminPage = await newSession(browser);
	await signInFresh(adminPage, adminEmail);
	const invitationId = await invite(adminPage, inviteeEmail, 'admin');

	// The invitee arrives at the link signed out — the case that produced the bug.
	const inviteePage = await newSession(browser);
	await inviteePage.goto(`/invitations/${invitationId}`);
	await expect(inviteePage).toHaveURL(/\/login\?redirect=/);

	await signIn(inviteePage, inviteeEmail);

	// Back to the invitation, NOT to /app. Landing on /app is what caused a personal organisation to
	// be created and the invitation to be stranded.
	await expect(inviteePage).toHaveURL(new RegExp(`/invitations/${invitationId}$`));
	await expect(inviteePage.getByRole('button', { name: 'Accept invitation' })).toBeVisible();

	await inviteePage.getByRole('button', { name: 'Accept invitation' }).click();
	await expect(inviteePage).toHaveURL(/\/app$/);

	// Invited as an admin, so the invitee can see the organisation they actually landed in. Both
	// people present means the inviting organisation; a personal one would hold only themselves.
	// Matched by row rather than by text — these accounts have no display name, so the email appears
	// twice per row and a bare text match is ambiguous.
	await inviteePage.goto('/app/settings/organisation');
	await expect(inviteePage.getByRole('row').filter({ hasText: adminEmail })).toHaveCount(1);
	await expect(inviteePage.getByRole('row').filter({ hasText: inviteeEmail })).toHaveCount(1);

	// And the invitation is consumed rather than left pending.
	await adminPage.goto('/app/settings/organisation');
	await expect(adminPage.getByText('No pending invitations.')).toBeVisible();
});

test('reaching the app with an invitation pending sends the user to it', async ({ browser }) => {
	// Independent of the login redirect: a user who signs in elsewhere, or types /app directly, must
	// still not be given an organisation of their own while an invitation is waiting.
	const adminEmail = uniqueEmail('owner');
	const inviteeEmail = uniqueEmail('invitee');

	const adminPage = await newSession(browser);
	await signInFresh(adminPage, adminEmail);
	const invitationId = await invite(adminPage, inviteeEmail, 'user');

	const inviteePage = await newSession(browser);
	await inviteePage.goto('/login');
	await signIn(inviteePage, inviteeEmail);

	// Signing in without the link aims at /app, and the bootstrap diverts them. Awaited here rather
	// than navigating straight on, so the assertion is about the redirect and not about whether the
	// sign-in had finished setting its cookie.
	await expect(inviteePage).toHaveURL(new RegExp(`/invitations/${invitationId}$`));

	// Returning to the app keeps diverting, rather than relenting and creating an organisation.
	await inviteePage.goto('/app');
	await expect(inviteePage).toHaveURL(new RegExp(`/invitations/${invitationId}$`));
});

test('declining an invitation releases the user into their own organisation', async ({
	browser
}) => {
	// Without this path the previous test's redirect is a trap: the invitation would send them back
	// every time they opened the app, and accepting would be the only way out.
	const adminEmail = uniqueEmail('owner');
	const inviteeEmail = uniqueEmail('invitee');

	const adminPage = await newSession(browser);
	await signInFresh(adminPage, adminEmail);
	const invitationId = await invite(adminPage, inviteeEmail, 'user');

	const inviteePage = await newSession(browser);
	await inviteePage.goto(`/invitations/${invitationId}`);
	await signIn(inviteePage, inviteeEmail);
	await expect(inviteePage).toHaveURL(new RegExp(`/invitations/${invitationId}$`));

	await inviteePage.getByRole('button', { name: 'Decline' }).click();
	await expect(inviteePage).toHaveURL(/\/app$/);

	// The app stays reachable rather than bouncing back to the declined invitation.
	await inviteePage.goto('/app');
	await expect(inviteePage).toHaveURL(/\/app$/);
});

test('an invitation addressed to someone else is refused with a usable explanation', async ({
	browser
}) => {
	const adminEmail = uniqueEmail('owner');
	const inviteeEmail = uniqueEmail('invitee');
	const strangerEmail = uniqueEmail('stranger');

	const adminPage = await newSession(browser);
	await signInFresh(adminPage, adminEmail);
	const invitationId = await invite(adminPage, inviteeEmail, 'user');

	// Signed in as the wrong person. The distinction matters: "wrong account" is recoverable and
	// "expired" is not, so they must not be collapsed into one message.
	const strangerPage = await newSession(browser);
	await signInFresh(strangerPage, strangerEmail);
	await strangerPage.goto(`/invitations/${invitationId}`);

	await expect(strangerPage.getByText(/different email address/i)).toBeVisible();
	await expect(strangerPage.getByRole('button', { name: 'Accept invitation' })).toHaveCount(0);
});

test('an invitation cannot be accepted twice', async ({ browser }) => {
	const adminEmail = uniqueEmail('owner');
	const inviteeEmail = uniqueEmail('invitee');

	const adminPage = await newSession(browser);
	await signInFresh(adminPage, adminEmail);
	const invitationId = await invite(adminPage, inviteeEmail, 'user');

	const inviteePage = await newSession(browser);
	await inviteePage.goto(`/invitations/${invitationId}`);
	await signIn(inviteePage, inviteeEmail);
	await inviteePage.getByRole('button', { name: 'Accept invitation' }).click();
	await expect(inviteePage).toHaveURL(/\/app$/);

	await inviteePage.goto(`/invitations/${invitationId}`);
	await expect(inviteePage.getByText(/expired or has already been used/i)).toBeVisible();
});

test('the sign-in redirect cannot be pointed at another origin', async ({ page }) => {
	// `safeRedirect` is unit tested, but this is the wiring that would make a hole real: a login link
	// carrying an attacker's host, followed by a freshly authenticated user.
	await page.goto('/login?redirect=https://evil.example/steal');
	await signIn(page, uniqueEmail('person'));

	await expect(page).toHaveURL(/127\.0\.0\.1:4173\/app$/);
});

test('a protocol-relative redirect is refused as firmly as an absolute one', async ({ page }) => {
	await page.goto('/login?redirect=//evil.example');
	await signIn(page, uniqueEmail('person'));

	await expect(page).toHaveURL(/127\.0\.0\.1:4173\/app$/);
});

// Q6: the Expo app never loads `/app`, so it asks for the same bootstrap over JSON. These drive only
// the JSON API, as the app does, through a request context of their own (its own cookie jar).

/** The headers a native client's auth requests carry: a trusted origin for Better Auth. */
const authHeaders = { origin: 'http://127.0.0.1:4173' };

/** Signs in with an email code through the API only: no page, no `/app`. */
async function signInByApi(page: Page, email: string): Promise<void> {
	const sent = await page.request.post('/api/auth/email-otp/send-verification-otp', {
		data: { email, type: 'sign-in' },
		headers: authHeaders
	});
	expect(sent.status(), await sent.text()).toBe(200);
	const signedIn = await page.request.post('/api/auth/sign-in/email-otp', {
		data: { email, otp: OTP },
		headers: authHeaders
	});
	expect(signedIn.status(), await signedIn.text()).toBe(200);
}

async function bootstrapByApi(page: Page) {
	const response = await page.request.post('/api/session/bootstrap', { data: {} });
	expect(response.status(), await response.text()).toBe(200);
	return response.json();
}

test('a phone-only sign-up gets an organisation of its own from the bootstrap', async ({
	browser
}) => {
	const phone = await newSession(browser);
	await signInByApi(phone, uniqueEmail('phone'));

	// Signed in, but no organisation yet: the agents API says so.
	const before = await phone.request.get('/api/agents');
	expect(before.status()).toBe(403);
	expect((await before.json()).error.code).toBe('no_organisation');

	const first = await bootstrapByApi(phone);
	expect(first).toEqual({ status: 'active', organizationId: expect.any(String) });
	expect((await phone.request.get('/api/agents')).status()).toBe(200);

	// Again: the same organisation, nothing new made.
	expect(await bootstrapByApi(phone)).toEqual(first);
});

test('a phone-only invitee is sent to the invitation, accepts it, and joins the inviting organisation', async ({
	browser
}) => {
	const adminPage = await newSession(browser);
	await signInFresh(adminPage, uniqueEmail('owner'));
	const born = await adminPage.request.post('/api/agents', {
		data: { name: 'Scout', purpose: 'Tests the phone bootstrap.' }
	});
	expect(born.status()).toBe(201);
	const scout = (await born.json()).agent.id;
	const inviteeEmail = uniqueEmail('invitee');
	const invitationId = await invite(adminPage, inviteeEmail, 'user');

	const phone = await newSession(browser);
	await signInByApi(phone, inviteeEmail);
	expect(await bootstrapByApi(phone)).toEqual({ status: 'invited', invitationId });
	// Still invited, and still no organisation of their own, however often the app asks.
	expect(await bootstrapByApi(phone)).toEqual({ status: 'invited', invitationId });
	expect((await phone.request.get('/api/agents')).status()).toBe(403);

	// The invitation, as the app shows it, then accepted through Better Auth's own endpoint.
	const shown = await phone.request.get(`/api/auth/organization/get-invitation?id=${invitationId}`);
	expect(shown.status(), await shown.text()).toBe(200);
	expect(await shown.json()).toMatchObject({ email: inviteeEmail, role: 'user' });
	const accepted = await phone.request.post('/api/auth/organization/accept-invitation', {
		data: { invitationId },
		headers: authHeaders
	});
	expect(accepted.status(), await accepted.text()).toBe(200);
	const organizationId = (await accepted.json()).member.organizationId;
	const active = await phone.request.post('/api/auth/organization/set-active', {
		data: { organizationId },
		headers: authHeaders
	});
	expect(active.status(), await active.text()).toBe(200);

	// In the inviting organisation: its agent is listed, and the bootstrap agrees.
	const agents = await phone.request.get('/api/agents');
	expect(agents.status()).toBe(200);
	expect((await agents.json()).items.map((agent: { id: string }) => agent.id)).toEqual([scout]);
	expect(await bootstrapByApi(phone)).toEqual({ status: 'active', organizationId });
});
