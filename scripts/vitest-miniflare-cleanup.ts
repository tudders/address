import { readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Miniflare makes a `miniflare-*` folder in the OS temp directory for each instance. On Windows,
// `dispose()` leaves it behind (workerd still holds its files while Miniflare tries to remove them),
// and the scan guard's and recall spike's databases run to gigabytes: a week of test runs filled
// the drive (2026-12-12). This teardown removes the folders this run made. It never touches a
// folder from before the run started, and skips any folder still locked, such as a dev server's.
export default function setup() {
	const startedAt = Date.now() - 1_000;
	return async function teardown() {
		const root = tmpdir();
		const names = await readdir(root).catch(() => [] as string[]);
		await Promise.all(
			names
				.filter((name) => name.startsWith('miniflare-'))
				.map(async (name) => {
					const folder = path.join(root, name);
					try {
						const info = await stat(folder);
						if (!info.isDirectory() || info.birthtimeMs < startedAt) return;
						await rm(folder, { recursive: true, force: true, maxRetries: 3 });
					} catch {
						// Still in use, or already gone: leave it.
					}
				})
		);
	};
}
