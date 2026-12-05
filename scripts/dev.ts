import { fileURLToPath } from 'node:url';

const runtimePort = 8791;
const wranglerCli = fileURLToPath(
	new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url)
);
const viteCli = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url));
const runtime = Bun.spawn(
	[
		'node',
		wranglerCli,
		'dev',
		'--config',
		'workers/auth-rate-limiter/wrangler.jsonc',
		'--port',
		String(runtimePort),
		'--local'
	],
	{ stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' }
);

let vite: ReturnType<typeof Bun.spawn> | undefined;
let stopping = false;

async function stop(exitCode: number): Promise<never> {
	if (!stopping) {
		stopping = true;
		vite?.kill();
		runtime.kill();
		await Promise.allSettled([runtime.exited, vite?.exited]);
	}
	process.exit(exitCode);
}

process.on('SIGINT', () => void stop(130));
process.on('SIGTERM', () => void stop(143));

try {
	await waitForRuntime(`http://127.0.0.1:${runtimePort}`);
	vite = Bun.spawn(['node', viteCli, 'dev', ...process.argv.slice(2)], {
		stdin: 'ignore',
		stdout: 'inherit',
		stderr: 'inherit'
	});

	const winner = await Promise.race([
		runtime.exited.then((code) => ({ process: 'auth runtime', code })),
		vite.exited.then((code) => ({ process: 'Vite', code }))
	]);
	if (!stopping && winner.code !== 0)
		console.error(`${winner.process} exited with code ${winner.code}.`);
	await stop(winner.code);
} catch (error) {
	console.error(error);
	await stop(1);
}

async function waitForRuntime(url: string): Promise<void> {
	const deadline = Date.now() + 15_000;
	while (Date.now() < deadline) {
		if (await hasResponded(url)) return;
		if ((await Promise.race([runtime.exited, Bun.sleep(0).then(() => undefined)])) !== undefined) {
			throw new Error('Auth rate-limit runtime exited before becoming ready.');
		}
		await Bun.sleep(100);
	}
	throw new Error(`Timed out waiting for auth rate-limit runtime at ${url}.`);
}

async function hasResponded(url: string): Promise<boolean> {
	try {
		return (await fetch(url)).ok;
	} catch {
		return false;
	}
}
