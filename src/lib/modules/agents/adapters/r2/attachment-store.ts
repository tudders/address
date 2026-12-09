import type { AttachmentStore } from '../../ports/arrivals';

// An item's files live in R2 (the FILES bucket), never inline in the home's SQLite. The key is the
// agent's own prefix plus the bytes' hash, so the same file arriving twice for one agent is stored
// once, and nothing is ever shared across agents (ADR 0004: dedup never crosses an owner boundary).
export function createAttachmentStore(bucket: R2Bucket): AttachmentStore {
	return {
		async put(agentId, bytes, type) {
			const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
			const hash = [...new Uint8Array(digest)]
				.map((byte) => byte.toString(16).padStart(2, '0'))
				.join('');
			const key = `agents/${agentId}/files/${hash}`;
			// A head is a class B read; a put is a class A write. Skipping the write for a file already
			// held is the cheaper side whenever redelivery happens at all.
			if (!(await bucket.head(key))) {
				await bucket.put(key, bytes, { httpMetadata: { contentType: type } });
			}
			return key;
		}
	};
}
