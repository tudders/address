import { createBilling } from '$lib/modules/billing/server';
import { plans, products, type PlanId, type ProductId } from '$lib/modules/billing/client';
import { createValidator, formDataToObject } from '$lib/shared/validation';
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import type { CheckoutItem } from '$lib/modules/billing/server';

// This route is a protocol adapter and nothing else: it reads a form, names a use case, and turns
// the result into a redirect or a failure. No pricing logic, no entitlement logic, no Stripe.

export const load: PageServerLoad = async ({ locals, platform }) => {
	const user = locals.user;
	if (!user) redirect(303, '/login');
	if (!platform) return { state: { subscription: null, purchases: [], creditBalance: 0 } };

	return { state: await createBilling(platform.env).getBillingState(user.id) };
};

interface CheckoutForm {
	planId?: PlanId;
	productId?: ProductId;
}

// The enums are derived from the catalog, so a new plan or product is accepted here without an
// edit. Cabidela treats each anyOf branch as a complete schema, hence the repeated shape.
const checkoutForm = createValidator<CheckoutForm>({
	type: 'object',
	anyOf: [
		{
			type: 'object',
			properties: { planId: { type: 'string', enum: Object.keys(plans) } },
			required: ['planId']
		},
		{
			type: 'object',
			properties: { productId: { type: 'string', enum: Object.keys(products) } },
			required: ['productId']
		}
	],
	errorMessage: 'Choose a plan or a product.'
});

function toItem({ planId, productId }: CheckoutForm): CheckoutItem | null {
	if (planId) return { kind: 'plan', planId };
	if (productId) return { kind: 'product', productId };
	return null;
}

export const actions: Actions = {
	async checkout({ request, locals, platform, url }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform) return fail(503, { message: 'Platform bindings are unavailable.' });

		const parsed = checkoutForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message });

		const item = toItem(parsed.value);
		if (!item) return fail(400, { message: 'Choose a plan or a product.' });

		let target: string;
		try {
			const session = await createBilling(platform.env).startCheckout({
				user: { id: user.id, email: user.email, name: user.name },
				item,
				successUrl: `${url.origin}/app/settings/billing?checkout=success`,
				cancelUrl: `${url.origin}/app/settings/billing?checkout=cancelled`
			});
			target = session.url;
		} catch (cause) {
			// Surfacing the real message is deliberate in a starter: the overwhelmingly likely cause is
			// an unset billing key, and "Billing price is not configured; set BILLING_PRICE_PRO" is a
			// better first-run experience than a generic 500.
			console.error('checkout failed', cause);
			return fail(400, {
				message: cause instanceof Error ? cause.message : 'Could not start checkout.'
			});
		}

		// Outside the try: redirect() works by throwing, and catching it here would swallow it.
		redirect(303, target);
	},

	async portal({ locals, platform, url }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform) return fail(503, { message: 'Platform bindings are unavailable.' });

		let target: string;
		try {
			const session = await createBilling(platform.env).openBillingPortal({
				userId: user.id,
				returnUrl: `${url.origin}/app/settings/billing`
			});
			target = session.url;
		} catch (cause) {
			console.error('billing portal failed', cause);
			return fail(400, {
				message: cause instanceof Error ? cause.message : 'Could not open the billing portal.'
			});
		}

		redirect(303, target);
	}
};
