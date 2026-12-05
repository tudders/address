import type { KeyValueStore } from '../../ports/key-value-store';

export function createCloudflareKeyValueStore(namespace: KVNamespace): KeyValueStore {
	return {
		put: (key, value) => namespace.put(key, value),
		get: (key) => namespace.get(key),
		async list(prefix) {
			const result = await namespace.list({ prefix, limit: 50 });
			return result.keys.map(({ name, expiration }) => ({ name, expiration }));
		},
		delete: (key) => namespace.delete(key)
	};
}
