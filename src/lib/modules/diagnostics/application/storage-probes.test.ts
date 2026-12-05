import { describe, expect, it, vi } from 'vitest';

import { createStorageProbe } from './create-storage-probe';
import { deleteStorageProbe } from './delete-storage-probe';
import { inspectStorageProbe } from './inspect-storage-probe';
import { listStorageInventory } from './list-storage-inventory';
import type { StorageProbe } from '../domain/storage-probe';
import type { DiagnosticsDependencies } from './dependencies';

function createFakeDependencies(): DiagnosticsDependencies & {
	records: Map<string, StorageProbe>;
	r2Objects: Map<string, string>;
	kvValues: Map<string, string>;
} {
	const records = new Map<string, StorageProbe>();
	const r2Objects = new Map<string, string>();
	const kvValues = new Map<string, string>();

	return {
		records,
		r2Objects,
		kvValues,
		repository: {
			create: async (probe) => records.set(probe.id, probe),
			findById: async (ownerId, id) => {
				const probe = records.get(id);
				return probe?.ownerId === ownerId ? probe : null;
			},
			listByOwner: async (ownerId) =>
				[...records.values()].filter((probe) => probe.ownerId === ownerId),
			delete: async (ownerId, id) => {
				const probe = records.get(id);
				if (probe?.ownerId === ownerId) records.delete(id);
			}
		},
		objectStore: {
			put: async (key, payload) => r2Objects.set(key, payload),
			get: async (key) => r2Objects.get(key) ?? null,
			list: async (prefix) =>
				[...r2Objects.entries()]
					.filter(([key]) => key.startsWith(prefix))
					.map(([key, value]) => ({ key, size: value.length, uploaded: new Date(0) })),
			delete: async (key) => void r2Objects.delete(key)
		},
		keyValueStore: {
			put: async (key, value) => kvValues.set(key, value),
			get: async (key) => kvValues.get(key) ?? null,
			list: async (prefix) =>
				[...kvValues.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })),
			delete: async (key) => void kvValues.delete(key)
		},
		database: {
			listTables: async () => []
		}
	};
}

describe('storage probes', () => {
	it('creates matching D1 metadata, R2 content, and a KV marker', async () => {
		const deps = createFakeDependencies();
		const probe = await createStorageProbe(
			deps,
			{ ownerId: 'user-1', label: 'Live wiring', payload: 'hello edge' },
			{ id: () => 'probe-1', now: () => new Date('2026-07-12T00:00:00Z') }
		);

		expect(deps.records.get('probe-1')).toEqual(probe);
		expect(deps.r2Objects.get('diagnostics/user-1/probe-1.txt')).toBe('hello edge');
		expect(deps.kvValues.get('diagnostics:user-1:probe-1')).toBe(
			JSON.stringify({
				id: 'probe-1',
				label: 'Live wiring',
				createdAt: '2026-07-12T00:00:00.000Z',
				status: 'ready'
			})
		);
	});

	it('removes the R2 object if the D1 write fails', async () => {
		const deps = createFakeDependencies();
		vi.spyOn(deps.repository, 'create').mockRejectedValueOnce(new Error('d1 unavailable'));

		await expect(
			createStorageProbe(deps, { ownerId: 'user-1', label: 'Probe', payload: 'content' })
		).rejects.toThrow('d1 unavailable');
		expect(deps.r2Objects.size).toBe(0);
		expect(deps.kvValues.size).toBe(0);
	});

	it('inspects the contents of D1, R2, and KV together', async () => {
		const deps = createFakeDependencies();
		await createStorageProbe(
			deps,
			{ ownerId: 'user-1', label: 'Probe', payload: 'round trip' },
			{ id: () => 'probe-1', now: () => new Date('2026-07-12T00:00:00Z') }
		);

		await expect(inspectStorageProbe(deps, 'user-1', 'probe-1')).resolves.toMatchObject({
			probe: {
				id: 'probe-1',
				label: 'Probe',
				objectKey: 'diagnostics/user-1/probe-1.txt',
				kvKey: 'diagnostics:user-1:probe-1'
			},
			r2Value: 'round trip',
			kvValue: JSON.stringify({
				id: 'probe-1',
				label: 'Probe',
				createdAt: '2026-07-12T00:00:00.000Z',
				status: 'ready'
			})
		});
	});

	it('lists D1, R2, and KV independently for one owner', async () => {
		const deps = createFakeDependencies();
		await createStorageProbe(
			deps,
			{ ownerId: 'user-1', label: 'Owned', payload: 'round trip' },
			{ id: () => 'probe-1', now: () => new Date('2026-07-12T00:00:00Z') }
		);
		await createStorageProbe(
			deps,
			{ ownerId: 'user-2', label: 'Private', payload: 'not yours' },
			{ id: () => 'probe-2', now: () => new Date('2026-07-12T01:00:00Z') }
		);
		deps.r2Objects.set('diagnostics/user-1/orphan.txt', 'orphan');
		deps.kvValues.set('diagnostics:user-1:orphan', 'orphan');

		await expect(listStorageInventory(deps, 'user-1')).resolves.toMatchObject({
			d1: [{ id: 'probe-1', label: 'Owned' }],
			r2: [{ key: 'diagnostics/user-1/probe-1.txt' }, { key: 'diagnostics/user-1/orphan.txt' }],
			kv: [{ name: 'diagnostics:user-1:probe-1' }, { name: 'diagnostics:user-1:orphan' }]
		});
	});

	it("does not expose another owner's probe", async () => {
		const deps = createFakeDependencies();
		await createStorageProbe(
			deps,
			{ ownerId: 'user-1', label: 'Private', payload: 'secret' },
			{ id: () => 'probe-1', now: () => new Date() }
		);

		await expect(inspectStorageProbe(deps, 'user-2', 'probe-1')).resolves.toBeNull();
	});

	it('deletes the R2 object and KV value before its D1 metadata', async () => {
		const deps = createFakeDependencies();
		const order: string[] = [];
		await createStorageProbe(
			deps,
			{ ownerId: 'user-1', label: 'Probe', payload: 'content' },
			{ id: () => 'probe-1', now: () => new Date() }
		);
		vi.spyOn(deps.objectStore, 'delete').mockImplementation(async (key) => {
			order.push('r2');
			deps.r2Objects.delete(key);
		});
		vi.spyOn(deps.keyValueStore, 'delete').mockImplementation(async (key) => {
			order.push('kv');
			deps.kvValues.delete(key);
		});
		vi.spyOn(deps.repository, 'delete').mockImplementation(async (_ownerId, id) => {
			order.push('d1');
			deps.records.delete(id);
		});

		await deleteStorageProbe(deps, 'user-1', 'probe-1');

		expect(order.slice(0, 2).sort()).toEqual(['kv', 'r2']);
		expect(order[2]).toBe('d1');
		expect(deps.records.size).toBe(0);
		expect(deps.r2Objects.size).toBe(0);
		expect(deps.kvValues.size).toBe(0);
	});
});
