import { readFile } from 'node:fs/promises';
import path from 'node:path';

// The app runs under four Wrangler configs: `wrangler.jsonc` deploys to Cloudflare,
// `wrangler.dev.jsonc` backs the Vite platform proxy, `wrangler.local.jsonc` runs the built worker
// for preview and E2E, and `wrangler.adapter.jsonc` is the adapter's build-time entry. Wrangler's
// named environments do not inherit bindings, so the resource lists are duplicated by necessity --
// and duplication drifts.
//
// Drift here is silent and expensive. Miniflare keys each local resource by its *id*, not by its
// binding: a D1 database declared without `database_id` persists to a sqlite file named after the
// binding, while one declared with the production id persists to a different file entirely. Local
// writes then land in a database that `wrangler d1 execute --local` -- which resolves the default
// config -- cannot see. The same trap applies to KV `id` and R2 `bucket_name` the moment those gain
// real ids. This check makes the duplication verified rather than hoped-for.
const root = process.cwd();
const violations: string[] = [];

const productionConfig = 'wrangler.jsonc';
const derivedConfigs = ['wrangler.dev.jsonc', 'wrangler.local.jsonc'];
const allConfigs = [productionConfig, ...derivedConfigs, 'wrangler.adapter.jsonc'];

// Identity fields decide which underlying resource a binding resolves to. Everything else about a
// resource entry (`migrations_dir`, `preview_id`, `experimental_remote`) is allowed to differ.
const identityFields: Record<string, readonly string[]> = {
	d1_databases: ['database_name', 'database_id'],
	kv_namespaces: ['id'],
	r2_buckets: ['bucket_name'],
	analytics_engine_datasets: ['dataset']
};

// Queues live one level down, under `queues.producers` (matched on `binding`; `queue` is identity)
// and `queues.consumers` (matched on `queue`). A consumer's settings are behaviour, not just
// identity: preview and E2E must retry and batch exactly as production does, or a retry bug passes
// locally and ships.
const queueProducerFields = ['queue'] as const;
const queueConsumerFields = [
	'max_concurrency',
	'max_batch_size',
	'max_batch_timeout',
	'max_retries',
	'retry_delay',
	'dead_letter_queue'
] as const;

// Durable Objects are matched on `name`, and `script_name` is the one identity field that *must*
// differ: dev reaches the rate limiter as an external worker on port 8791, production hosts it
// in-place. Only the implementing class has to agree.
const durableObjectFields = ['class_name'] as const;

type ResourceEntry = Record<string, unknown>;
type WranglerConfig = Record<string, unknown>;

// A hand-rolled reader beats a dependency here: the configs are committed JSONC and this script runs
// in CI ahead of `architecture:check`. Comment stripping has to respect string literals, or a URL in
// a value would truncate the file.
function parseJsonc(source: string, file: string): WranglerConfig {
	// Compared by code point rather than matched by a regex: written as a pattern, the BOM is a
	// literal invisible byte in the source, which is how three other files in this repository ended up
	// with control characters nobody could see. `0xfeff` says what it is.
	if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
	let output = '';
	let inString = false;
	let inLineComment = false;
	let inBlockComment = false;

	for (let index = 0; index < source.length; index += 1) {
		const character = source[index];
		const next = source[index + 1];

		if (inLineComment) {
			if (character === '\n') {
				inLineComment = false;
				output += character;
			}
			continue;
		}
		if (inBlockComment) {
			if (character === '*' && next === '/') {
				inBlockComment = false;
				index += 1;
			}
			continue;
		}
		if (inString) {
			output += character;
			if (character === '\\') {
				output += next ?? '';
				index += 1;
			} else if (character === '"') {
				inString = false;
			}
			continue;
		}
		if (character === '"') {
			inString = true;
			output += character;
			continue;
		}
		if (character === '/' && next === '/') {
			inLineComment = true;
			index += 1;
			continue;
		}
		if (character === '/' && next === '*') {
			inBlockComment = true;
			index += 1;
			continue;
		}
		output += character;
	}

	try {
		return JSON.parse(output.replace(/,(\s*[}\]])/g, '$1')) as WranglerConfig;
	} catch (error) {
		throw new Error(`${file}: not valid JSONC -- ${(error as Error).message}`, { cause: error });
	}
}

function entriesByKey(
	config: WranglerConfig,
	section: string,
	key: string
): Map<string, ResourceEntry> {
	const raw = config[section];
	const list = Array.isArray(raw) ? raw : [];
	const byKey = new Map<string, ResourceEntry>();
	for (const entry of list) {
		if (typeof entry !== 'object' || entry === null) continue;
		const identifier = (entry as ResourceEntry)[key];
		if (typeof identifier === 'string') byKey.set(identifier, entry as ResourceEntry);
	}
	return byKey;
}

function queueEntries(config: WranglerConfig, list: 'producers' | 'consumers', key: string) {
	return entriesByKey((config.queues ?? {}) as WranglerConfig, list, key);
}

function describe(value: unknown): string {
	return value === undefined ? 'absent' : JSON.stringify(value);
}

function compareFields(
	file: string,
	label: string,
	fields: readonly string[],
	expected: ResourceEntry,
	actual: ResourceEntry,
	why = 'a binding that resolves to a different resource per config splits local state'
): void {
	for (const field of fields) {
		if (expected[field] === actual[field]) continue;
		violations.push(
			`${file}: ${label} ${field} is ${describe(actual[field])}, but ${productionConfig} has ` +
				`${describe(expected[field])}; ${why}`
		);
	}
}

const configs = new Map<string, WranglerConfig>();
for (const file of allConfigs) {
	configs.set(file, parseJsonc(await readFile(path.join(root, file), 'utf8'), file));
}

const production = configs.get(productionConfig)!;

// A worker that compiles against a different compatibility date is not the same worker. This one
// applies to the adapter build config too, since it is what ships.
for (const file of allConfigs.slice(1)) {
	const config = configs.get(file)!;
	if (config.compatibility_date !== production.compatibility_date) {
		violations.push(
			`${file}: compatibility_date ${describe(config.compatibility_date)} does not match ` +
				`${productionConfig} (${describe(production.compatibility_date)})`
		);
	}
	if (
		JSON.stringify(config.compatibility_flags) !== JSON.stringify(production.compatibility_flags)
	) {
		violations.push(
			`${file}: compatibility_flags ${describe(config.compatibility_flags)} do not match ` +
				`${productionConfig} (${describe(production.compatibility_flags)})`
		);
	}
}

// A queue with a producer and no consumer fills silently: messages wait out their retention and are
// dropped. And a consumer without an explicit `max_concurrency` scales out on backlog, multiplying
// model spend and contention on the homes it calls. Both hold in every config that runs a worker.
for (const file of [productionConfig, ...derivedConfigs]) {
	const config = configs.get(file)!;
	const consumers = queueEntries(config, 'consumers', 'queue');
	for (const [binding, producer] of queueEntries(config, 'producers', 'binding')) {
		if (!consumers.has(producer.queue as string)) {
			violations.push(
				`${file}: queue producer ${binding} sends to ${describe(producer.queue)}, which no ` +
					`consumer in this config reads`
			);
		}
	}
	for (const [queue, consumer] of consumers) {
		if (typeof consumer.max_concurrency !== 'number') {
			violations.push(
				`${file}: queue consumer ${queue} has no max_concurrency; an unbounded consumer scales ` +
					`out on backlog`
			);
		}
	}
}

// Only bindings a derived config actually declares are checked. Omitting a binding is a deliberate
// local/production difference -- `ai` and `send_email` have no local equivalent, and dev has no
// `assets` because Vite serves them. Declaring one with the wrong identity is the bug.
for (const file of derivedConfigs) {
	const config = configs.get(file)!;

	for (const [section, fields] of Object.entries(identityFields)) {
		const expected = entriesByKey(production, section, 'binding');
		for (const [binding, entry] of entriesByKey(config, section, 'binding')) {
			const productionEntry = expected.get(binding);
			if (!productionEntry) {
				violations.push(
					`${file}: ${section} declares binding ${binding}, which ${productionConfig} does not; ` +
						`a local-only binding cannot be deployed`
				);
				continue;
			}
			compareFields(file, `${section} binding ${binding}`, fields, productionEntry, entry);
		}
	}

	const productionProducers = queueEntries(production, 'producers', 'binding');
	for (const [binding, entry] of queueEntries(config, 'producers', 'binding')) {
		const productionEntry = productionProducers.get(binding);
		if (!productionEntry) {
			violations.push(
				`${file}: queues declares producer ${binding}, which ${productionConfig} does not`
			);
			continue;
		}
		compareFields(file, `queue producer ${binding}`, queueProducerFields, productionEntry, entry);
	}
	const productionConsumers = queueEntries(production, 'consumers', 'queue');
	for (const [queue, entry] of queueEntries(config, 'consumers', 'queue')) {
		const productionEntry = productionConsumers.get(queue);
		if (!productionEntry) {
			violations.push(
				`${file}: queues declares a consumer of ${queue}, which ${productionConfig} does not`
			);
			continue;
		}
		compareFields(
			file,
			`queue consumer ${queue}`,
			queueConsumerFields,
			productionEntry,
			entry,
			'preview and E2E would batch and retry differently from production'
		);
	}

	const productionObjects = entriesByKey(
		(production.durable_objects ?? {}) as WranglerConfig,
		'bindings',
		'name'
	);
	const localObjects = entriesByKey(
		(config.durable_objects ?? {}) as WranglerConfig,
		'bindings',
		'name'
	);
	for (const [name, entry] of localObjects) {
		const productionEntry = productionObjects.get(name);
		if (!productionEntry) {
			violations.push(
				`${file}: durable_objects declares binding ${name}, which ${productionConfig} does not`
			);
			continue;
		}
		compareFields(
			file,
			`durable_objects binding ${name}`,
			durableObjectFields,
			productionEntry,
			entry
		);
	}
}

// worker.js marks each Queue's final attempt itself (`x-turn-final`, `x-extract-final`), so the route
// can settle a turn's message `failed` instead of leaving it `thinking`, or acknowledge an extraction
// batch with nothing written. Its count must be the consumer's, or the last attempt is never marked
// (or is marked too soon).
const workerSource = await readFile(path.join(root, 'worker.js'), 'utf8');
for (const [constant, queue] of [
	['turnRetries', 'address-turns'],
	['extractRetries', 'address-extract']
] as const) {
	const workerRetries = new RegExp(String.raw`const ${constant} = (\d+);`).exec(workerSource)?.[1];
	const consumer = queueEntries(production, 'consumers', 'queue').get(queue);
	if (consumer && Number(workerRetries) !== consumer.max_retries) {
		violations.push(
			`worker.js: ${constant} is ${describe(workerRetries === undefined ? undefined : Number(workerRetries))}, ` +
				`but the ${queue} consumer has max_retries ${describe(consumer.max_retries)}`
		);
	}
}

if (violations.length > 0) {
	console.error(`Wrangler config check failed:\n- ${violations.join('\n- ')}`);
	process.exit(1);
}

console.info('Wrangler config check passed.');
