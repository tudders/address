import type { PlanId } from './catalog';

export const subscriptionStatuses = [
	'trialing',
	'active',
	'past_due',
	'canceled',
	'incomplete'
] as const;

export type SubscriptionStatus = (typeof subscriptionStatuses)[number];

export interface Subscription {
	readonly planId: PlanId;
	readonly status: SubscriptionStatus;
	readonly currentPeriodEnd: Date;
	readonly cancelAtPeriodEnd: boolean;
}

// `past_due` still entitles the user. Stripe retries a failed payment over several days (dunning),
// and revoking access on the first failure locks out people whose card merely expired. Access ends
// when Stripe gives up and moves the subscription to `canceled`.
const entitledStatuses: ReadonlySet<SubscriptionStatus> = new Set<SubscriptionStatus>([
	'trialing',
	'active',
	'past_due'
]);

/**
 * A subscription entitles its holder while its status is live AND the paid-for period has not
 * lapsed. The period check matters because a `canceled` webhook can be delayed or missed; the
 * period end is a self-healing backstop that does not depend on Stripe reaching us.
 */
export function isSubscriptionActive(
	subscription: Subscription | null,
	now: Date = new Date()
): boolean {
	if (!subscription) return false;
	if (!entitledStatuses.has(subscription.status)) return false;
	return subscription.currentPeriodEnd.getTime() > now.getTime();
}
