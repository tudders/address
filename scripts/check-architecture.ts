import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const sourceRoot = path.join(root, 'src');
const moduleRoot = path.join(sourceRoot, 'lib', 'modules');
const violations: string[] = [];

async function walk(directory: string): Promise<string[]> {
	const entries = await readdir(directory, { withFileTypes: true });
	const nested = await Promise.all(
		entries.map((entry) => {
			const target = path.join(directory, entry.name);
			return entry.isDirectory() ? walk(target) : [target];
		})
	);
	return nested.flat();
}

function relative(file: string): string {
	return path.relative(root, file).replaceAll('\\', '/');
}

// `domain`, `application`, and `ports` describe the product in its own language. A vendor SDK
// imported into any of them is the failure this whole architecture exists to prevent: it is how
// `stripe` ends up in a pricing rule and the provider becomes impossible to change. Vendor code
// belongs behind a port, in `adapters/`.
const pureLayers = new Set(['domain', 'application', 'ports']);

// Test runners and pure validation carry no vendor semantics, so they are not the coupling we care
// about. Keep this list short: every addition is a crack in the rule.
const packagesAllowedInPureLayers = new Set(['vitest']);

// Vendor SDKs must not appear in app-wide code: `shared`, `platform`, `components`, routes, hooks,
// module UI, and any module's browser-facing `client.ts`. Everything listed here is framework or
// infrastructure the whole app is built on -- a UI runtime, a component primitive, a validator, a
// database driver, a test harness -- not a client for somebody's product API.
//
// The rule earns its keep when one vendor serves two roles. An app can hold both an operator-owned
// Stripe account (how `billing` charges its own customers) and tenant-owned Stripe connections (how
// an analytics feature reads a customer's revenue). Those are two clients for two different accounts
// with two different lifecycles, and the tempting cleanup -- hoisting a shared Stripe client into
// `shared/` or `platform/` to "de-duplicate" them -- merges the operator's credentials with the
// tenant's and couples two modules through a vendor. It also keeps vendor SDKs out of the browser
// bundle. Keep this list short for the same reason as the one above.
//
// A module constructs its vendors in `adapters/` and re-exports the result through `server.ts`, so a
// barrel never needs the SDK itself.
const packagesAllowedInAppWideCode = new Set([
	'@cloudflare/cabidela',
	'@lucide/svelte',
	'@sveltejs/kit',
	'bits-ui',
	'clsx',
	'drizzle-orm',
	'miniflare',
	'svelte',
	'tailwind-merge',
	'tailwind-variants',
	'vitest'
]);

function isBarePackage(imported: string): boolean {
	return !imported.startsWith('.') && !imported.startsWith('$');
}

// `drizzle-orm/d1` and `svelte/store` are the same dependency as their root; allowlist the package,
// not every entry point it happens to publish.
function packageRoot(imported: string): string {
	const segments = imported.split('/');
	return imported.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0];
}

function resolveImport(file: string, imported: string): string | undefined {
	if (imported.startsWith('$lib/')) {
		return `src/lib/${imported.slice('$lib/'.length)}`;
	}
	if (imported.startsWith('.')) {
		return relative(path.resolve(path.dirname(file), imported));
	}
	return undefined;
}

const sourceFiles = (await walk(sourceRoot)).filter((file) => /\.(?:ts|svelte)$/.test(file));
for (const file of sourceFiles) {
	const content = await readFile(file, 'utf8');
	const fileName = relative(file);
	const imports = [...content.matchAll(/(?:from\s+|import\s*\()\s*['"]([^'"]+)['"]/g)].map(
		(match) => match[1]
	);
	const sourceModule = fileName.match(/^src\/lib\/modules\/([^/]+)\//)?.[1];
	const sourceLayer = fileName.match(
		/^src\/lib\/modules\/[^/]+\/(domain|application|ports|adapters|ui)\//
	)?.[1];

	// App-wide code: everything outside a module, plus a module's presentation and its public
	// `client.ts`/`server.ts` barrels. Together with the pure-layer rule above and the layout rule
	// below, this leaves `adapters/` as the only place in the repository a vendor SDK can be imported.
	const isAppWide = sourceLayer === undefined || sourceLayer === 'ui';

	for (const imported of imports) {
		if (
			sourceLayer &&
			pureLayers.has(sourceLayer) &&
			isBarePackage(imported) &&
			!packagesAllowedInPureLayers.has(imported)
		) {
			violations.push(
				`${fileName}: ${sourceLayer} code must not import a vendor SDK (${imported}); wrap it in an adapter behind a port`
			);
		}

		// Pure layers are covered above by a stricter list, so they are skipped here rather than
		// reported twice for one import.
		if (
			isAppWide &&
			!(sourceLayer && pureLayers.has(sourceLayer)) &&
			isBarePackage(imported) &&
			!packagesAllowedInAppWideCode.has(packageRoot(imported))
		) {
			violations.push(
				`${fileName}: vendor SDKs belong in a module's adapters/ (${imported}); app-wide code must not hold a vendor client, because one shared client merges accounts that have to stay separate`
			);
		}

		const targetFile = resolveImport(file, imported);
		const targetModule = targetFile?.match(/^src\/lib\/modules\/([^/]+)(?:\/(.*))?$/);
		if (sourceModule && targetModule && sourceModule !== targetModule[1]) {
			const publicEntry = targetModule[2]?.replace(/\.(?:ts|js)$/, '');
			if (publicEntry !== 'client' && publicEntry !== 'server') {
				violations.push(
					`${fileName}: cross-module imports must use client.ts or server.ts (${imported})`
				);
			}
		}

		const targetLayer = targetFile?.match(
			/^src\/lib\/modules\/[^/]+\/(domain|application|ports|adapters|ui)\//
		)?.[1];
		if (sourceLayer === 'domain' && targetLayer && targetLayer !== 'domain') {
			violations.push(`${fileName}: domain code must not depend on outer layers (${imported})`);
		}
		if (sourceLayer === 'application' && ['adapters', 'ui'].includes(targetLayer ?? '')) {
			violations.push(
				`${fileName}: application code must not depend on adapters or UI (${imported})`
			);
		}
		if (sourceLayer === 'ports' && ['application', 'adapters', 'ui'].includes(targetLayer ?? '')) {
			violations.push(`${fileName}: ports must not depend on implementations (${imported})`);
		}
		if (/^src\/lib\/(platform|shared)\//.test(fileName) && targetModule) {
			violations.push(
				`${fileName}: platform/shared code must not depend on product modules (${imported})`
			);
		}
		if (fileName.startsWith('src/routes/') && targetModule) {
			const targetEntry = targetModule[2]?.replace(/\.(?:ts|js)$/, '');
			if (targetEntry !== 'client' && targetEntry !== 'server') {
				violations.push(
					`${fileName}: routes may only use a module's public client/server entry (${imported})`
				);
			}
		}

		// A route is an endpoint, not a library. Importing one route from another makes a shared helper
		// out of a file SvelteKit reserves -- and `+server.ts`/`+page.server.ts` may only export the
		// handlers SvelteKit knows, so the import fails at runtime, not at build. Shared logic between
		// two routes belongs in the module they both adapt.
		if (
			fileName.startsWith('src/routes/') &&
			targetFile?.startsWith('src/routes/') &&
			// `resolveImport` keeps whatever the import wrote, so the extension is optional here.
			/\/\+(?:page|layout)(?:\.server)?(?:\.ts)?$|\/\+server(?:\.ts)?$/.test(targetFile)
		) {
			violations.push(
				`${fileName}: routes must not import another route (${imported}); move the shared code into a module entry point`
			);
		}
	}

	// The app is server-rendered once and progressively hydrated, so the document has to survive the
	// whole session. Every pattern below ends that session: the browser re-requests the page, the
	// Worker re-runs every layout load, hydrated state is discarded, and the shell flashes -- the exact
	// cost SSR + hydration was chosen to avoid (ADR 0002). Navigate with `goto`, refresh server data
	// with `invalidate`/`invalidateAll`, and enhance every form. Reaching for a reload is a symptom:
	// state changed somewhere the router cannot see, and the fix is to tell the router, not to restart
	// the app.
	for (const [pattern, remedy] of [
		[
			/\blocation\s*\.\s*reload\s*\(/,
			'use invalidate("app:thing") or invalidateAll() to re-run loads'
		],
		[/\blocation\s*\.\s*(?:assign|replace)\s*\(/, 'use goto(resolve(path)) from $app/navigation'],
		[/\blocation\s*\.\s*href\s*=(?!=)/, 'use goto(resolve(path)) from $app/navigation'],
		[/\bwindow\s*\.\s*location\s*=(?!=)/, 'use goto(resolve(path)) from $app/navigation'],
		[/data-sveltekit-reload/, 'let the SvelteKit router handle the link'],
		[/http-equiv\s*=\s*["']?refresh/i, 'use a load function plus invalidate()']
	] as const) {
		if (pattern.test(content)) {
			violations.push(
				`${fileName}: this app is progressively hydrated -- never force a full-page refresh; ${remedy}`
			);
		}
	}

	// Every write in the app goes through `SubmitForm`, which carries two guarantees that were
	// previously up to whoever wrote the markup.
	//
	// The first is `use:enhance`. An unenhanced POST form is a full-document round trip wearing
	// different clothes: the browser navigates away and back, discarding the hydrated app. The server
	// action and plain markup stay -- the no-JS path is the enhancement's whole point -- and
	// `use:enhance` upgrades that same form in the browser. The exception is a form whose action hands
	// off to a third-party host (Stripe Checkout, an OAuth authorize URL): leaving is the intended
	// outcome and `use:enhance` actively breaks it, because `applyAction` routes the redirect through
	// `goto`, which refuses external URLs. `SubmitForm external` marks that in the markup.
	//
	// The second is pending feedback. A submit button that stays live while its action runs invites
	// the double-click, and a double-click on these actions means two invitations or two checkout
	// sessions. `SubmitForm` publishes in-flight state and `SubmitButton` disables and spins on it, so
	// the feedback arrives with the form rather than being remembered per feature -- which is what it
	// was, unevenly, before this rule.
	//
	// The primitives themselves are the one place a raw `<form>` is allowed to appear.
	if (fileName.endsWith('.svelte') && !fileName.startsWith('src/lib/components/ui/form/')) {
		const rawPostForms = [...content.matchAll(/<form\b[^>]*>/gi)].filter((match) =>
			/method\s*=\s*["']?post/i.test(match[0])
		);
		if (rawPostForms.length > 0) {
			violations.push(
				`${fileName}: POST forms must use <SubmitForm> from $lib/components/ui/form (${rawPostForms.length} raw <form method="POST">); it carries use:enhance so a submit never discards the hydrated app, and the in-flight state <SubmitButton> needs to disable itself against a double submit. A form that redirects to a third-party host passes \`external\` instead of dropping enhancement`
			);
		}

		// A `SubmitForm` whose buttons are plain `Button type="submit"` has the enhancement and none of
		// the feedback, which is the half of the rule that is invisible until someone double-clicks.
		if (/<SubmitForm\b/.test(content) && /<Button\b[^>]*type\s*=\s*["']submit["']/.test(content)) {
			violations.push(
				`${fileName}: use <SubmitButton> inside a <SubmitForm>, not <Button type="submit">; only SubmitButton reads the form's in-flight state, so a plain submit button stays clickable while the action runs`
			);
		}
	}

	const receivesStructuredRequest =
		/^src\/routes\/.*(?:\+(?:page|layout)\.server|\+server)\.ts$/.test(fileName) &&
		/request\.(?:formData|json)\s*\(|(?:url|request\.url)\.searchParams/.test(content);
	if (
		receivesStructuredRequest &&
		(!imports.includes('$lib/shared/validation') || !/\bcreateValidator\b/.test(content))
	) {
		violations.push(
			`${fileName}: form, JSON, and query payloads must use createValidator from $lib/shared/validation`
		);
	}
}

// A module has exactly these five layers. The rule exists because an extra top-level directory is
// how the layer rules get quietly opted out of: code in `server/` or `services/` matches no layer, so
// every check keyed on a layer name skips it, and a vendor SDK lands somewhere nothing is watching.
const moduleLayers = new Set(['domain', 'application', 'ports', 'adapters', 'ui']);

for (const entry of await readdir(moduleRoot, { withFileTypes: true })) {
	if (!entry.isDirectory()) continue;
	const contents = await readdir(path.join(moduleRoot, entry.name), { withFileTypes: true });
	const files = new Set(contents.filter((item) => item.isFile()).map((item) => item.name));
	for (const required of ['README.md', 'client.ts', 'server.ts']) {
		if (!files.has(required)) violations.push(`src/lib/modules/${entry.name}: missing ${required}`);
	}
	for (const item of contents) {
		if (item.isDirectory() && !moduleLayers.has(item.name)) {
			violations.push(
				`src/lib/modules/${entry.name}/${item.name}: not a module layer; use domain, application, ports, adapters, or ui`
			);
		}
	}
}

const providerRoot = path.join(moduleRoot, 'integrations', 'adapters', 'providers');
for (const entry of await readdir(providerRoot, { withFileTypes: true })) {
	if (!entry.isDirectory() || entry.name.startsWith('_')) continue;
	const files = new Set(await readdir(path.join(providerRoot, entry.name)));
	for (const required of [
		'README.md',
		'auth.ts',
		'client.ts',
		'manifest.ts',
		'mapper.ts',
		'operations.ts',
		'provider.ts',
		'provider.contract.test.ts'
	]) {
		if (!files.has(required))
			violations.push(`integration provider ${entry.name}: missing ${required}`);
	}
	const manifest = await readFile(path.join(providerRoot, entry.name, 'manifest.ts'), 'utf8');
	if (/webhooks:\s*true/.test(manifest) && !files.has('webhook.ts')) {
		violations.push(
			`integration provider ${entry.name}: webhook.ts required when webhooks are enabled`
		);
	}
}

// Thinking and its composition never name a model vendor (Sam, 2026-12-14: other providers will be
// added). A provider is whatever connection an owner chose as an agent's key; its plug-in lives in
// `integrations/adapters/providers/`, and that is the only place its name belongs. Code and comments
// both count: a comment that says "OpenRouter" is how the next change assumes it. The one exception
// is a comment in a test, which may say where a recorded response came from; the recording itself
// must not reach for the vendor by name. Docs (`README.md`) describe the system as deployed and are
// not scanned.
const vendorNames = ['openrouter'];
const vendorPattern = new RegExp(vendorNames.join('|'), 'i');
const vendorFree = [path.join(moduleRoot, 'thinking'), path.join(sourceRoot, 'lib', 'composition')];

/** The source without its comments, so a test may say where a recording came from. */
function withoutComments(source: string): string {
	let output = '';
	let quote: string | null = null;
	for (let index = 0; index < source.length; index += 1) {
		const character = source[index];
		const next = source[index + 1];
		if (quote) {
			output += character;
			if (character === '\\') {
				output += next ?? '';
				index += 1;
			} else if (character === quote) {
				quote = null;
			}
			continue;
		}
		if (character === '"' || character === "'" || character === '`') {
			quote = character;
			output += character;
			continue;
		}
		// A regular expression literal, which may hold a quote: a `/` where a value starts. Kept
		// whole, so its contents are scanned like code.
		if (
			character === '/' &&
			next !== '/' &&
			next !== '*' &&
			/(?:^|[(,=:[!&|?{};])\s*$/.test(output.slice(-80))
		) {
			let inClass = false;
			let end = index + 1;
			for (; end < source.length && source[end] !== '\n'; end += 1) {
				const inside = source[end];
				if (inside === '\\') end += 1;
				else if (inside === '[') inClass = true;
				else if (inside === ']') inClass = false;
				else if (inside === '/' && !inClass) break;
			}
			output += source.slice(index, end + 1);
			index = end;
			continue;
		}
		const closer =
			character === '/' && next === '/'
				? '\n'
				: character === '/' && next === '*'
					? '*/'
					: source.startsWith('<!--', index)
						? '-->'
						: null;
		if (closer) {
			// The comment goes; its line breaks stay, so a line number still points at the source.
			const found = source.indexOf(closer, index + 2);
			const end = found === -1 ? source.length : found + closer.length;
			output += source.slice(index, end).replace(/[^\n]/g, '');
			index = end - 1;
			continue;
		}
		output += character;
	}
	return output;
}

for (const directory of vendorFree) {
	for (const file of await walk(directory)) {
		if (!/\.(?:ts|js|svelte)$/.test(file)) continue;
		const fileName = relative(file);
		const isTest = /\.(?:test|testing)\.ts$/.test(fileName);
		const content = await readFile(file, 'utf8');
		const scanned = isTest ? withoutComments(content) : content;
		const line = scanned.split('\n').findIndex((text) => vendorPattern.test(text));
		if (line !== -1) {
			violations.push(
				`${fileName}:${line + 1}: thinking and composition must not name a model vendor (${vendorNames.join(', ')}); the agent's key is any connection whose provider declares ai.generate, and the vendor's name belongs only in its integrations plug-in${isTest ? ' (a comment in a test may name it)' : ''}`
			);
		}
	}
}

const rootTypescript = (await readdir(root)).filter((file) => file.endsWith('.ts'));
for (const file of rootTypescript) {
	if (!file.endsWith('.config.ts') && file !== 'worker-configuration.d.ts') {
		violations.push(`${file}: root-level TypeScript is forbidden; use src/ or tooling/`);
	}
}

if (violations.length > 0) {
	console.error(`Architecture check failed:\n- ${violations.join('\n- ')}`);
	process.exit(1);
}

console.info('Architecture check passed.');
