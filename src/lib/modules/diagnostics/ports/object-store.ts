export interface StoredObjectSummary {
	readonly key: string;
	readonly size: number;
	readonly uploaded: Date;
}

export interface ObjectStore {
	put(key: string, payload: string): Promise<unknown>;
	get(key: string): Promise<string | null>;
	list(prefix: string): Promise<readonly StoredObjectSummary[]>;
	delete(key: string): Promise<void>;
}
