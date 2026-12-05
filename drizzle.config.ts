import { defineConfig } from 'drizzle-kit';

export default defineConfig({
	schema: './src/lib/composition/database-schema.ts',
	out: './drizzle',
	dialect: 'sqlite',
	verbose: true,
	strict: true
});
