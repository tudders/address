import type { DatabaseTable } from '../domain/database-table';

/**
 * Reads the shape of the relational database itself, not the rows a feature owns. It is deliberately
 * read-only: this port exists to answer "what is deployed here", and nothing more.
 */
export interface DatabaseInspector {
	listTables(): Promise<readonly DatabaseTable[]>;
}
