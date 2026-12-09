/** `sha256:<hex>` of the exact bytes received: what "stored once" is keyed by (ADR 0004). */
export async function contentHashOf(source: string | Uint8Array): Promise<string> {
	const bytes = typeof source === 'string' ? new TextEncoder().encode(source) : source;
	const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
	return `sha256:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}
