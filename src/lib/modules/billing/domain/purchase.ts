import type { ProductId } from './catalog';

export const purchaseStatuses = ['pending', 'paid', 'refunded'] as const;

export type PurchaseStatus = (typeof purchaseStatuses)[number];

export interface Purchase {
	readonly productId: ProductId;
	readonly status: PurchaseStatus;
	readonly purchasedAt: Date;
}

/** Only a paid purchase confers anything. `pending` is checkout that was never completed. */
export function isFulfilled(purchase: Purchase): boolean {
	return purchase.status === 'paid';
}
