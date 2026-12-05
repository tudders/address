import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export interface DatabasePolicyViolation {
	code: 'DB001' | 'DB002';
	file: string;
	line: number;
	queryCount: number;
	message: string;
}

// Drizzle's aggregate helpers, and the SQL they stand for. Every one of them reads rows it does not
// return.
const countHelpers = new Set(['count', 'countDistinct']);
const countInSql = /\bcount\s*\(/i;

// The escape hatch, for a file whose subject *is* counting — the diagnostics inspector reports row
// counts and cannot answer from a list it already holds. It is file-scoped and demands a reason:
// `db-policy: allow-count — <why>`. An opt-out nobody has to justify stops being a decision.
const allowCount = /db-policy:\s*allow-count\s*[—-]\s*\S/;

function isGetDbCall(node: ts.Node | undefined): node is ts.CallExpression {
	return (
		!!node &&
		ts.isCallExpression(node) &&
		ts.isIdentifier(node.expression) &&
		node.expression.text === 'getDb'
	);
}

function containsIdentifier(node: ts.Node, names: ReadonlySet<string>): boolean {
	if (ts.isIdentifier(node) && names.has(node.text)) return true;

	let found = false;
	node.forEachChild((child) => {
		if (!found && containsIdentifier(child, names)) found = true;
	});
	return found;
}

function isPromiseAll(node: ts.CallExpression): boolean {
	return (
		ts.isPropertyAccessExpression(node.expression) &&
		ts.isIdentifier(node.expression.expression) &&
		node.expression.expression.text === 'Promise' &&
		node.expression.name.text === 'all'
	);
}

/**
 * Finds D1 queries that are launched with Promise.all (DB001) and row counts (DB002).
 *
 * DB001 — the queries may overlap, but each remains a separate network call. A D1 adapter should use
 * one query or db.batch() so its section pays for one database round trip.
 *
 * DB002 — D1 bills rows *scanned*, not rows returned, and a count scans every row it counts while
 * returning one number. `count(*) from base_auth_member` was costing a whole table to render a
 * caption that `members.length` already answers, on a list the same page was fetching anyway
 * (docs/diag/people fetch 1.png). Count in memory over a list you are already rendering; if a real
 * aggregate is unavoidable, it needs an index that covers it and a comment saying so.
 */
export function inspectDatabaseSource(source: string, file: string): DatabasePolicyViolation[] {
	const sourceFile = ts.createSourceFile(
		file,
		source,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TS
	);
	const databaseIdentifiers = new Set<string>();
	const violations: DatabasePolicyViolation[] = [];
	const countsAllowed = allowCount.test(source);

	function collectDatabaseIdentifiers(node: ts.Node): void {
		if (
			ts.isVariableDeclaration(node) &&
			ts.isIdentifier(node.name) &&
			isGetDbCall(node.initializer)
		) {
			databaseIdentifiers.add(node.name.text);
		}
		node.forEachChild(collectDatabaseIdentifiers);
	}

	function report(node: ts.Node, code: 'DB002', message: string): void {
		if (countsAllowed) return;
		const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
		violations.push({ code, file, line: line + 1, queryCount: 0, message });
	}

	function inspect(node: ts.Node): void {
		// `count(...)` / `countDistinct(...)` — Drizzle's aggregates.
		if (
			ts.isCallExpression(node) &&
			ts.isIdentifier(node.expression) &&
			countHelpers.has(node.expression.text)
		) {
			report(
				node,
				'DB002',
				`${node.expression.text}() scans every row it counts; count in memory over a list the section already fetches, or justify the aggregate against an index that covers it`
			);
		}

		// The same thing written as raw SQL, which the check above cannot see.
		if (
			(ts.isNoSubstitutionTemplateLiteral(node) ||
				ts.isTemplateExpression(node) ||
				ts.isStringLiteral(node)) &&
			countInSql.test(node.getText(sourceFile))
		) {
			report(
				node,
				'DB002',
				'raw SQL count() scans every row it counts; count in memory over a list the section already fetches, or justify the aggregate against an index that covers it'
			);
		}

		if (ts.isCallExpression(node) && isPromiseAll(node)) {
			const list = node.arguments[0];
			if (list && ts.isArrayLiteralExpression(list)) {
				const queryCount = list.elements.filter((element) =>
					containsIdentifier(element, databaseIdentifiers)
				).length;

				if (queryCount > 1) {
					const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
					violations.push({
						code: 'DB001',
						file,
						line: line + 1,
						queryCount,
						message: `${queryCount} D1 queries are grouped with Promise.all; use one query or db.batch() so the section makes one database round trip`
					});
				}
			}
		}
		node.forEachChild(inspect);
	}

	collectDatabaseIdentifiers(sourceFile);
	inspect(sourceFile);
	return violations;
}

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

function isD1Adapter(file: string): boolean {
	const normalized = file.replaceAll('\\', '/');
	return (
		/^src\/lib\/modules\/[^/]+\/adapters\/d1\/.*\.ts$/.test(normalized) &&
		!/\.(?:spec|test)\.ts$/.test(normalized)
	);
}

async function filesToCheck(root: string, arguments_: readonly string[]): Promise<string[]> {
	const requested = arguments_
		.filter((argument) => argument !== '--')
		.map((argument) => path.resolve(root, argument));

	if (requested.length > 0) {
		return requested.filter((file) => isD1Adapter(path.relative(root, file)));
	}

	const moduleRoot = path.join(root, 'src', 'lib', 'modules');
	return (await walk(moduleRoot)).filter((file) => isD1Adapter(path.relative(root, file)));
}

export async function checkDatabase(
	root: string,
	arguments_: readonly string[] = []
): Promise<number> {
	const violations: DatabasePolicyViolation[] = [];

	for (const file of await filesToCheck(root, arguments_)) {
		const relativeFile = path.relative(root, file).replaceAll('\\', '/');
		violations.push(...inspectDatabaseSource(await readFile(file, 'utf8'), relativeFile));
	}

	if (violations.length > 0) {
		console.error(
			`Database policy check failed:\n${violations
				.map(
					(violation) =>
						`- ${violation.code} ${violation.file}:${violation.line} ${violation.message}`
				)
				.join('\n')}`
		);
		return 1;
	}

	console.info('Database policy check passed.');
	return 0;
}

const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedFile === fileURLToPath(import.meta.url)) {
	process.exitCode = await checkDatabase(process.cwd(), process.argv.slice(2));
}
