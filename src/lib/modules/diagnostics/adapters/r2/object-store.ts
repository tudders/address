import type { ObjectStore } from '../../ports/object-store';

export function createR2ObjectStore(bucket: R2Bucket): ObjectStore {
	return {
		put: (key, payload) =>
			bucket.put(key, payload, { httpMetadata: { contentType: 'text/plain' } }),
		async get(key) {
			const object = await bucket.get(key);
			return object ? object.text() : null;
		},
		async list(prefix) {
			const result = await bucket.list({ prefix, limit: 50 });
			return result.objects.map(({ key, size, uploaded }) => ({ key, size, uploaded }));
		},
		delete: (key) => bucket.delete(key)
	};
}
