import { describe, expect, it } from 'vitest';

import { createValidator, formDataToObject } from './validation';

// Cabidela evaluates each anyOf branch as a complete schema; a bare `{ required: [...] }` branch
// with sibling `properties` is not supported, so every branch spells out its own shape.
const validator = createValidator<{ planId?: string; productId?: string }>({
	type: 'object',
	anyOf: [
		{
			type: 'object',
			properties: { planId: { type: 'string', enum: ['pro', 'team'] } },
			required: ['planId']
		},
		{
			type: 'object',
			properties: { productId: { type: 'string', enum: ['lifetime'] } },
			required: ['productId']
		}
	],
	errorMessage: 'Choose a plan or a product.'
});

describe('createValidator', () => {
	it('returns the payload when it matches the schema', () => {
		const result = validator.parse({ planId: 'pro' });

		expect(result).toEqual({ ok: true, value: { planId: 'pro' } });
	});

	it('accepts either branch of an anyOf', () => {
		expect(validator.parse({ productId: 'lifetime' }).ok).toBe(true);
	});

	it('rejects an empty payload with the schema error message', () => {
		const result = validator.parse({});

		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.message).toContain('Choose a plan or a product.');
	});

	it('rejects a value outside the enum', () => {
		const result = validator.parse({ planId: 'enterprise' });

		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.message).not.toHaveLength(0);
	});

	it('rejects a non-string value without throwing', () => {
		const result = validator.parse({ planId: 42 });

		expect(result.ok).toBe(false);
	});

	it('rejects a non-object payload without throwing', () => {
		expect(validator.parse(null).ok).toBe(false);
		expect(validator.parse('pro').ok).toBe(false);
	});
});

describe('formDataToObject', () => {
	it('keeps string fields and drops file fields', () => {
		const form = new FormData();
		form.set('planId', 'pro');
		form.set('upload', new File(['x'], 'x.txt'));

		expect(formDataToObject(form)).toEqual({ planId: 'pro' });
	});
});
