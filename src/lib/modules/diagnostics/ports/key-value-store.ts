export interface StoredKeySummary {
	readonly name: string;
	readonly expiration?: number;
}

export interface KeyValueStore {
	put(key: string, value: string): Promise<unknown>;
	get(key: string): Promise<string | null>;
	list(prefix: string): Promise<readonly StoredKeySummary[]>;
	delete(key: string): Promise<void>;
}
