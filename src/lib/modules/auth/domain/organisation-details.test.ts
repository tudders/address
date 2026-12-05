import { describe, expect, it } from 'vitest';
import {
	organisationNameMaxLength,
	organisationSlugMaxLength,
	readOrganisationDetails,
	toOrganisationSlug
} from './organisation-details';

/** Built rather than typed, so no literal control character ends up in this file. */
const ctrl = (code: number) => String.fromCharCode(code);

describe('toOrganisationSlug', () => {
	it('lowercases and joins words with a single hyphen', () => {
		expect(toOrganisationSlug('Acme Widgets')).toBe('acme-widgets');
		expect(toOrganisationSlug('ACME   WIDGETS')).toBe('acme-widgets');
	});

	it('drops punctuation rather than encoding it', () => {
		expect(toOrganisationSlug("Sam's Studio, Ltd.")).toBe('sams-studio-ltd');
		expect(toOrganisationSlug('a/b?c#d')).toBe('a-b-c-d');
	});

	it('never leaves a leading, trailing, or doubled hyphen', () => {
		expect(toOrganisationSlug('  -- Acme -- ')).toBe('acme');
		expect(toOrganisationSlug('a -- b')).toBe('a-b');
	});

	it('truncates without leaving a trailing hyphen behind', () => {
		// The cut lands mid-separator, which would otherwise produce a slug ending in '-'.
		const slug = toOrganisationSlug(`${'a'.repeat(organisationSlugMaxLength - 1)} bbbb`);
		expect(slug.length).toBeLessThanOrEqual(organisationSlugMaxLength);
		expect(slug.endsWith('-')).toBe(false);
	});

	it('returns empty when there is nothing sluggable', () => {
		expect(toOrganisationSlug('!!!')).toBe('');
		expect(toOrganisationSlug('   ')).toBe('');
	});
});

describe('readOrganisationDetails', () => {
	it('accepts an ordinary name and slug', () => {
		const decision = readOrganisationDetails({ name: 'Acme Widgets', slug: 'acme-widgets' });
		expect(decision).toEqual({ ok: true, value: { name: 'Acme Widgets', slug: 'acme-widgets' } });
	});

	it('trims the name and collapses runs of whitespace', () => {
		const decision = readOrganisationDetails({ name: '  Acme   Widgets  ', slug: 'acme' });
		expect(decision.ok && decision.value.name).toBe('Acme Widgets');
	});

	it('normalises whatever slug was typed rather than refusing it', () => {
		// The field is forgiving on purpose: a slug is derived data, and rejecting 'Acme Widgets'
		// teaches the user a rule instead of just applying it.
		const decision = readOrganisationDetails({ name: 'Acme', slug: 'Acme Widgets!' });
		expect(decision.ok && decision.value.slug).toBe('acme-widgets');
	});

	it('derives the slug from the name when the field is left empty', () => {
		const decision = readOrganisationDetails({ name: 'Acme Widgets', slug: '   ' });
		expect(decision.ok && decision.value.slug).toBe('acme-widgets');
	});

	it('refuses a name that is empty or only whitespace', () => {
		expect(readOrganisationDetails({ name: '', slug: 'acme' }).ok).toBe(false);
		expect(readOrganisationDetails({ name: '   ', slug: 'acme' }).ok).toBe(false);
	});

	it('refuses a name longer than the column is meant to hold', () => {
		const decision = readOrganisationDetails({
			name: 'a'.repeat(organisationNameMaxLength + 1),
			slug: 'acme'
		});
		expect(decision.ok).toBe(false);
	});

	it('accepts a name exactly at the limit', () => {
		const name = 'a'.repeat(organisationNameMaxLength);
		expect(readOrganisationDetails({ name, slug: 'acme' }).ok).toBe(true);
	});

	it('refuses a name carrying control characters', () => {
		// The same reasoning as safeRedirect: the name is rendered into pages and can reach a header,
		// and a control character in it is never something a person typed on purpose.
		expect(readOrganisationDetails({ name: `Acme${ctrl(0)}`, slug: 'acme' }).ok).toBe(false);
		expect(readOrganisationDetails({ name: `Acme${ctrl(27)}[31m`, slug: 'acme' }).ok).toBe(false);
		expect(readOrganisationDetails({ name: `Acme${ctrl(127)}`, slug: 'acme' }).ok).toBe(false);
		expect(readOrganisationDetails({ name: `Acme${ctrl(133)}`, slug: 'acme' }).ok).toBe(false);
	});

	it('treats a newline or tab as whitespace rather than as an attack', () => {
		// Documented rather than incidental. CR and LF are the characters that matter in a header,
		// and normalisation removes them before the control-character check ever runs — so the
		// friendly outcome and the safe one are the same outcome here.
		const decision = readOrganisationDetails({
			name: `Acme${ctrl(13)}${ctrl(10)}Widgets${ctrl(9)}`,
			slug: 'acme'
		});
		expect(decision).toEqual({ ok: true, value: { name: 'Acme Widgets', slug: 'acme' } });
	});

	it('refuses when neither the slug nor the name can produce one', () => {
		const decision = readOrganisationDetails({ name: '!!!', slug: '!!!' });
		expect(decision.ok).toBe(false);
	});
});
