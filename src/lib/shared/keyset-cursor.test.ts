import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor, pageFrom } from './keyset-cursor';

describe('keyset cursor', () => {
	it('round-trips a position', () => {
		const position = { at: new Date('2026-12-09T10:00:00Z'), id: 'a/b+c' };
		expect(decodeCursor(encodeCursor(position))).toEqual(position);
	});

	it('is URL-safe', () => {
		expect(encodeCursor({ at: new Date(0), id: '???>>>' })).toMatch(/^[A-Za-z0-9_-]+$/);
	});

	it.each([null, '', 'not-base64!', btoa('{"a":1}'), btoa('[1.5,"x"]'), btoa('[1,2]')])(
		'reads %s as the first page',
		(cursor) => {
			expect(decodeCursor(cursor)).toBeNull();
		}
	);

	it('pages with one extra row and no count', () => {
		const rows = [1, 2, 3].map((n) => ({ n, at: new Date(n), id: `r${n}` }));
		const full = pageFrom(rows, 2, (row) => row);
		expect(full.items.map((row) => row.n)).toEqual([1, 2]);
		expect(decodeCursor(full.next)).toEqual({ at: new Date(2), id: 'r2' });

		const last = pageFrom(rows.slice(0, 2), 2, (row) => row);
		expect(last.next).toBeNull();
	});
});
