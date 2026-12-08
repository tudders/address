import { describe, expect, it } from 'vitest';
import { oppositeTheme, parseStoredTheme, resolveTheme } from './theme';

describe('parseStoredTheme', () => {
	it('accepts the two explicit themes', () => {
		expect(parseStoredTheme('light')).toBe('light');
		expect(parseStoredTheme('dark')).toBe('dark');
	});

	it('treats anything else as no choice so the OS preference applies', () => {
		expect(parseStoredTheme(null)).toBeNull();
		expect(parseStoredTheme(undefined)).toBeNull();
		expect(parseStoredTheme('')).toBeNull();
		expect(parseStoredTheme('system')).toBeNull();
		expect(parseStoredTheme('Dark')).toBeNull();
	});
});

describe('resolveTheme', () => {
	it('follows the OS preference when the reader has not chosen', () => {
		expect(resolveTheme(null, true)).toBe('dark');
		expect(resolveTheme(null, false)).toBe('light');
	});

	it('lets an explicit choice win over the OS preference', () => {
		expect(resolveTheme('light', true)).toBe('light');
		expect(resolveTheme('dark', false)).toBe('dark');
	});
});

describe('oppositeTheme', () => {
	it('flips between light and dark', () => {
		expect(oppositeTheme('light')).toBe('dark');
		expect(oppositeTheme('dark')).toBe('light');
	});
});
