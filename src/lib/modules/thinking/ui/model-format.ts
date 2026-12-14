// How a model's figures read on the page. Dates are formatted in UTC and numbers in one locale, so
// the server's render and the browser's agree.

import { microUsdPerUsd } from '../domain/money';
import {
	capabilitiesOf,
	isFree,
	tierOf,
	type ModelCapability,
	type ModelProfile,
	type ModelTier
} from '../domain/model';

const numbers = new Intl.NumberFormat('en-US');
const days = new Intl.DateTimeFormat('en-GB', {
	timeZone: 'UTC',
	day: 'numeric',
	month: 'short',
	year: 'numeric'
});
const moments = new Intl.DateTimeFormat('en-GB', {
	timeZone: 'UTC',
	day: 'numeric',
	month: 'short',
	hour: '2-digit',
	minute: '2-digit'
});

/** Micro-USD as dollars, with enough places that a small price is not shown as nothing. */
export function usd(micro: number): string {
	const dollars = micro / microUsdPerUsd;
	if (dollars === 0) return '$0';
	return `$${dollars.toFixed(dollars < 0.1 ? 3 : 2)}`;
}

/** "$0.10 in · $0.50 out" per million tokens, or "free". */
export function priceLine(model: ModelProfile): string {
	if (isFree(model)) return 'free';
	return `${usd(model.pricing.input)} in · ${usd(model.pricing.output)} out`;
}

export function count(value: number): string {
	return numbers.format(value);
}

/** An ISO date as "1 Feb 2027"; anything else as given. */
export function day(value: string): string {
	const parsed = Date.parse(value);
	return Number.isNaN(parsed) ? value : days.format(parsed);
}

export function moment(value: Date | string): string {
	return `${moments.format(new Date(value))} UTC`;
}

/** Whether the provider has announced the model's retirement. */
export function retiring(model: ModelProfile): string | null {
	return model.retires ? day(model.retires) : null;
}

export const tierLabels: Readonly<Record<ModelTier, string>> = {
	economy: 'Economy',
	standard: 'Standard',
	flagship: 'Flagship'
};

export const tierHints: Readonly<Record<ModelTier, string>> = {
	economy: 'up to $1 per million tokens in',
	standard: 'up to $3 per million tokens in',
	flagship: 'above $3 per million tokens in'
};

export interface ModelBadge {
	readonly key: ModelCapability | 'free' | 'always-reasons';
	readonly label: string;
}

const capabilityLabels: Readonly<Record<ModelCapability, string>> = {
	tools: 'tools',
	search: 'search',
	vision: 'vision',
	reasoning: 'reasoning',
	'structured-output': 'structured'
};

/** The badges a model's row carries: what it can do, and whether it costs nothing. */
export function badgesOf(model: ModelProfile): readonly ModelBadge[] {
	const badges: ModelBadge[] = capabilitiesOf(model).map((capability) =>
		capability === 'reasoning' && model.reasoning.mandatory
			? { key: 'always-reasons', label: 'always reasons' }
			: { key: capability, label: capabilityLabels[capability] }
	);
	if (isFree(model)) badges.push({ key: 'free', label: 'free' });
	return badges;
}

/** Whether a model matches what the owner typed: part of its name, maker, or id. */
export function matches(model: ModelProfile, query: string): boolean {
	const typed = query.trim().toLowerCase();
	if (!typed) return true;
	return [model.name, model.maker, model.id].some((field) => field.toLowerCase().includes(typed));
}

/** The list in tiers, each cheapest first, then by name. Empty tiers are left out. */
export function byTier(
	models: readonly ModelProfile[]
): { tier: ModelTier; models: ModelProfile[] }[] {
	const order: ModelTier[] = ['economy', 'standard', 'flagship'];
	return order
		.map((tier) => ({
			tier,
			models: models
				.filter((model) => tierOf(model) === tier)
				.sort((a, b) => a.pricing.input - b.pricing.input || a.name.localeCompare(b.name))
		}))
		.filter((group) => group.models.length > 0);
}
